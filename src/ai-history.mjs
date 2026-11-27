// היסטוריית השיחות עם עוזר ה־AI הפנימי.
// - השיחות נשמרות כבר ב־ai_conversations / ai_messages (src/ai.mjs): השאלה, התשובה (מוצפנות) והעלות של כל תשובה (usage.cost).
// - כל משתמש רואה את השיחות שלו, קורא אותן וממשיך אותן (ההמשך עצמו בחלונית העוזר, POST /api/ai/chat).
// - מי שיש לו ai.history_all (מנהל ואדמין כברירת מחדל) רואה את השיחות של כולם, לקריאה בלבד, ויכול לסנן לפי משתמש.
//   שיחה שהמשתמש מחק מהרשימה שלו מסומנת אצלו "הוסתרה", ונמחקת לגמרי בתקופת השמירה.
// - העלות מוצגת למי שמנהל את ההגדרות (settings.manage).
// - תקופת השמירה (הגדרה ai_history.retentionDays, ברירת מחדל 365 יום, 0 = לשמור תמיד): שיחה שלא נגעו בה יותר מזה נמחקת לצמיתות,
//   פעם ביום ברקע וגם מיד כשמשנים את ההגדרה.
import { can } from './permissions.mjs';
import { audit, getSetting } from './store.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const RETENTION_CHOICES = [30, 90, 180, 365, 730, 0];
const DEFAULT_RETENTION = 365;
const PAGE = 50;

export const canSeeAllAi = me => can(me, 'ai.history_all');
const canUse = me => can(me, 'ai.use') || canSeeAllAi(me);
const showCost = me => can(me, 'settings.manage');

export async function retentionDays(db) {
  const v = await getSetting(db, 'ai_history', null);
  const n = Number(v?.retentionDays);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_RETENTION;
}

/** מחיקה לצמיתות של שיחות שלא נגעו בהן יותר מ־days ימים. dryRun: רק לספור. מחזיר את מספר השיחות. */
export async function purgeAiHistory(db, { days, now = new Date(), dryRun = false }) {
  if (!days) return 0;
  const before = new Date(now.getTime() - days * 86_400_000);
  const ids = (await db.query('SELECT id FROM ai_conversations WHERE updated_at < $1', [before])).rows.map(r => r.id);
  if (dryRun || !ids.length) return ids.length;
  await db.tx(async q => {
    await q.query('DELETE FROM ai_actions WHERE conversation_id = ANY($1)', [ids]);
    await q.query('DELETE FROM ai_messages WHERE conversation_id = ANY($1)', [ids]);
    await q.query('DELETE FROM ai_conversations WHERE id = ANY($1)', [ids]);
  });
  return ids.length;
}

export function aiHistoryModule({ db, cipher, now = () => new Date() }) {
  const need = me => { if (!me) throw fail(401, 'לא מחובר'); if (!canUse(me)) throw fail(403, 'אין הרשאה לעוזר ה־AI'); };
  const decrypt = enc => { try { return cipher.decrypt(enc); } catch { return ''; } };
  const money = v => (v == null ? null : Math.round(Number(v) * 10_000) / 10_000);

  /** שיחה שהמשתמש רשאי לקרוא: שלו, או של כל אחד למי שרואה את כל השיחות */
  async function conversationFor(me, id) {
    const c = (await db.query(`SELECT c.*, u.display_name AS user_name FROM ai_conversations c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = $1`, [String(id ?? '')])).rows[0];
    if (!c) throw fail(404, 'השיחה לא נמצאה');
    const mine = c.user_id === me.id;
    if (mine && c.deleted_at && !canSeeAllAi(me)) throw fail(404, 'השיחה לא נמצאה');
    if (!mine && !canSeeAllAi(me)) throw fail(404, 'השיחה לא נמצאה');
    return { ...c, mine };
  }

  const routes = {
    /**
     * רשימת השיחות. user: מזהה משתמש או all (רק למי שרואה את כולם; לכל השאר תמיד השיחות שלו).
     * q: חיפוש בשאלה הראשונה. before: להמשך הרשימה (updated_at של השורה האחרונה). hidden=1: גם שיחות שהמשתמש הסתיר.
     */
    'GET /api/ai/history': async ({ me, url }) => {
      need(me);
      const all = canSeeAllAi(me);
      const wanted = url.searchParams.get('user') ?? '';
      const user = all ? (wanted === '' || wanted === 'all' ? null : wanted) : me.id;
      const params = [];
      const where = [];
      if (user) { params.push(user); where.push(`c.user_id = $${params.length}`); }
      if (!all || url.searchParams.get('hidden') !== '1') where.push('c.deleted_at IS NULL');
      const q = String(url.searchParams.get('q') ?? '').trim().slice(0, 80);
      if (q) { params.push(`%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`); where.push(`c.title ILIKE $${params.length}`); }
      const before = url.searchParams.get('before');
      if (before && !Number.isNaN(Date.parse(before))) { params.push(new Date(before)); where.push(`c.updated_at < $${params.length}`); }
      const rows = (await db.query(`SELECT c.id, c.user_id, u.display_name AS user_name, c.title, c.created_at, c.updated_at, c.deleted_at,
          (SELECT count(*)::int FROM ai_messages m WHERE m.conversation_id = c.id AND m.role = 'assistant') AS answers,
          (SELECT COALESCE(sum((m.usage->>'cost')::numeric), 0)::float FROM ai_messages m WHERE m.conversation_id = c.id AND m.role = 'assistant') AS cost,
          (SELECT m.content_enc FROM ai_messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_enc
        FROM ai_conversations c LEFT JOIN users u ON u.id = c.user_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.updated_at DESC, c.id DESC LIMIT ${PAGE + 1}`, params)).rows;
      const page = rows.slice(0, PAGE);
      const cost = showCost(me);
      const users = all ? (await db.query(`SELECT DISTINCT u.id, u.display_name AS name FROM ai_conversations c JOIN users u ON u.id = c.user_id ORDER BY u.display_name`)).rows : [];
      return {
        conversations: page.map(r => {
          const first = r.first_enc ? decrypt(r.first_enc) : '';
          return { id: r.id, title: r.title, firstQuestion: (first || r.title || '').replace(/\s+/g, ' ').slice(0, 240), createdAt: r.created_at, updatedAt: r.updated_at,
            answers: r.answers, mine: r.user_id === me.id, hidden: !!r.deleted_at, ...(all ? { userId: r.user_id, userName: r.user_name } : {}), ...(cost ? { cost: money(r.cost) } : {}) };
        }),
        next: rows.length > PAGE ? new Date(page.at(-1).updated_at).toISOString() : null,
        users, canAll: all, showCost: cost, canManage: can(me, 'settings.manage'), retentionDays: await retentionDays(db),
        ...(cost && all ? { total: money((await db.query(`SELECT COALESCE(sum((m.usage->>'cost')::numeric), 0)::float AS c FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id
          WHERE m.role = 'assistant' AND m.created_at >= date_trunc('month', now()) ${user ? 'AND c.user_id = $1' : ''}`, user ? [user] : [])).rows[0].c) } : {}),
      };
    },

    /** שיחה אחת לקריאה: השאלות והתשובות, ולמי שרואה עלויות גם העלות של כל תשובה */
    'GET /api/ai/history/conversation': async ({ me, url }) => {
      need(me);
      const c = await conversationFor(me, url.searchParams.get('id'));
      const cost = showCost(me);
      const rows = (await db.query('SELECT role, content_enc, usage, created_at FROM ai_messages WHERE conversation_id = $1 ORDER BY id', [c.id])).rows;
      const actions = (await db.query('SELECT id, kind, status, result, created_at FROM ai_actions WHERE conversation_id = $1 ORDER BY id', [c.id])).rows;
      return {
        id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at, mine: c.mine, hidden: !!c.deleted_at, canContinue: c.mine && !c.deleted_at && can(me, 'ai.use'),
        user: { id: c.user_id, name: c.user_name ?? null }, context: c.context?.screen ? { screen: String(c.context.screen).slice(0, 80) } : null,
        messages: rows.map(r => ({ role: r.role, text: decrypt(r.content_enc), at: r.created_at,
          ...(r.role === 'assistant' && r.usage ? { model: r.usage.model ?? null, mode: r.usage.mode ?? null, ...(cost ? { cost: money(r.usage.cost) } : {}) } : {}) })),
        actions: actions.map(a => ({ id: Number(a.id), kind: a.kind, status: a.status, result: a.result, at: a.created_at })),
        ...(cost ? { cost: money(rows.reduce((s, r) => s + (r.role === 'assistant' ? Number(r.usage?.cost ?? 0) : 0), 0)) } : {}),
      };
    },

    /** תקופת השמירה. dryRun: true = רק כמה שיחות יימחקו. בשמירה, שיחות ישנות יותר נמחקות לצמיתות מיד. */
    'POST /api/ai/history/settings': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      const days = Number(body.retentionDays);
      if (!RETENTION_CHOICES.includes(days)) throw fail(400, `תקופת שמירה לא תקינה (אחת מ: ${RETENTION_CHOICES.join(', ')}; 0 = לשמור תמיד)`);
      const wouldDelete = await purgeAiHistory(db, { days, now: now(), dryRun: true });
      if (body.dryRun === true) return { retentionDays: days, wouldDelete };
      await db.query("INSERT INTO settings (key, value) VALUES ('ai_history', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ retentionDays: days })]);
      const deleted = await purgeAiHistory(db, { days, now: now() });
      await audit(db, { userId: me.id, action: 'settings.ai_history', entity: 'settings', entityId: 'ai_history', after: { retentionDays: days, deleted } });
      return { ok: true, retentionDays: days, deleted };
    },
  };

  let timer = null;
  return {
    routes,
    /** פעם ביום: מחיקת שיחות ישנות מתקופת השמירה */
    start() {
      const run = async () => {
        const days = await retentionDays(db);
        const n = await purgeAiHistory(db, { days, now: now() });
        if (n) await audit(db, { userId: null, action: 'ai.history_purge', entity: 'ai_conversation', after: { deleted: n, retentionDays: days } }).catch(() => {});
      };
      setTimeout(() => run().catch(error => console.error('ai history purge', error.message)), 60_000).unref();
      timer = setInterval(() => run().catch(error => console.error('ai history purge', error.message)), 24 * 3_600_000);
      timer.unref();
    },
  };
}
