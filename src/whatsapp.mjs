// וואטסאפ בתוך המערכת: שיחות עם תלמידים והורים, שליחה, וקבלת הודעות נכנסות (webhook).
// הודעה נכנסת מגיעה פעם אחת בלבד מ־Meta ואי אפשר לקרוא אותה שוב, ולכן ההודעות נשמרות כאן, מוצפנות במפתח של מערכת הרישום.
import { audit } from './store.mjs';
import { can } from './permissions.mjs';
import { studentsInScope, studentInScope } from './staff.mjs';
import { intlPhone } from './phones.mjs';
import { recordFault } from './faults.mjs';
import { onceEvery } from './throttle.mjs';   // a bad signature is recorded once per address per 10 minutes, not on every request of a flood
import { phoneIndex } from './sms.mjs';
import { parseWebhook } from './integrations/whatsapp.mjs';
import { markWaPresence, waPresenceMap, NOT_ON_WHATSAPP } from './wa-presence.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WINDOW_MS = 24 * 3_600_000;
const RANK = { failed: 0, sent: 1, delivered: 2, read: 3 };
/** בקשה להפסיק לקבל הודעות, וחזרה לקבל (כפי שמופיע במדיניות הפרטיות) */
export const STOP_WORDS = /^\s*(הסר|הסרה|הסירו|stop|unsubscribe)\s*[.!]?\s*$/i;
export const START_WORDS = /^\s*(התחל|הצטרף|start)\s*[.!]?\s*$/i;

/** בהדגמה ובבדיקות: לא נשלח דבר, ההודעות רק נשמרות */
export function demoWhatsApp() {
  let n = 0;
  const submitted = [];
  return { configured: true, demo: true, hasSecret: true, verifyToken: 'demo-verify',
    allTemplates: async () => [{ id: 'demo-1', name: 'hodaa_klalit', language: 'he', category: 'UTILITY', status: 'APPROVED', body: 'שלום {{1}}, הודעה מהנהלת הישיבה: {{2}}', params: 2, reason: null }, ...submitted],
    createTemplate: async t => { submitted.push({ id: `demo-t${submitted.length + 2}`, name: t.name, language: t.language, category: t.category, status: 'PENDING', body: t.body, params: t.examples.length, reason: null }); return { id: submitted.at(-1).id, status: 'PENDING', category: t.category }; },
    sendText: async () => ({ id: `demo-wa-${++n}` }), sendTemplate: async () => ({ id: `demo-wa-${++n}` }), sendButtons: async () => ({ id: `demo-wa-${++n}` }), sendDocument: async () => ({ id: `demo-wa-${++n}` }), markRead: async () => null,
    templates: async () => [{ name: 'hodaa_klalit', language: 'he', category: 'UTILITY', body: 'שלום {{1}}, הודעה מהנהלת הישיבה: {{2}}', params: 2 }],
    profile: async () => ({ display_phone_number: '+1 555-010-0199', verified_name: 'ישיבה (הדגמה)' }), validSignature: () => true,
    businessProfile: async () => ({ about: 'הישיבה המרכזית', vertical: 'EDU' }), updateBusinessProfile: async () => true, uploadProfilePicture: async () => true };
}

/** onIncoming: נקרא פעם אחת לכל הודעה נכנסת חדשה (הבוט) */
export function whatsappModule({ db, wa, cipher, demo = false, onIncoming = null }) {
  const service = () => { if (!wa) throw fail(503, 'החיבור לוואטסאפ עדיין לא הוגדר בשרת'); return wa; };
  const dec = token => { try { return token ? cipher.decrypt(token) : ''; } catch { return '(לא ניתן לפענח)'; } };
  const row = m => ({ id: Number(m.id), at: m.at, text: dec(m.body_enc), incoming: m.direction === 'in', status: m.status ?? null, error: m.error ?? null, kind: m.kind, template: m.template ?? null });
  const isOpen = async phone => {
    const last = (await db.query("SELECT max(at) AS at FROM wa_messages WHERE phone = $1 AND direction = 'in'", [phone])).rows[0]?.at;
    return !!last && Date.now() - new Date(last).getTime() < WINDOW_MS;
  };
  /** until when free text may go to this number (24 hours from his last message), or null. The window only grows, never shrinks. */
  const openUntil = async phone => {
    const last = (await db.query("SELECT max(at) AS at FROM wa_messages WHERE phone = $1 AND direction = 'in'", [phone])).rows[0]?.at;
    return last ? new Date(new Date(last).getTime() + WINDOW_MS) : null;
  };

  async function store(incoming, statuses) {
    for (const m of incoming) {
      const added = (await db.query(`INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, at, profile) VALUES ($1,'in',$2,$3,$4,$5,$6) ON CONFLICT (wa_id) DO NOTHING RETURNING id`,
        [m.waId, m.phone, m.kind, cipher.encrypt(m.text), m.at, m.profile ? String(m.profile).slice(0, 120) : null])).rows.length > 0;
      if (added) { try { onIncoming?.(m); } catch (error) { console.error('incoming whatsapp listener', error.message); } }
      // מי שכתב אלינו בוואטסאפ: המספר שלו בוואטסאפ
      await markWaPresence(db, { phone: m.phone, on: true, at: m.at, source: 'incoming', waId: m.waId }).catch(() => {});
      if (m.kind === 'text' && STOP_WORDS.test(m.text)) await db.query("INSERT INTO wa_optouts (phone, source) VALUES ($1, 'message') ON CONFLICT (phone) DO NOTHING", [m.phone]);
      else if (m.kind === 'text' && START_WORDS.test(m.text)) await db.query('DELETE FROM wa_optouts WHERE phone = $1', [m.phone]);
    }
    for (const s of statuses) {
      if (!(s.status in RANK)) continue;
      const cur = (await db.query("SELECT id, status, phone FROM wa_messages WHERE wa_id = $1 AND direction = 'out'", [s.waId])).rows[0];
      // "בוואטסאפ": הודעה שנמסרה או נקראה מסמנת את המספר (גם הודעה לרבים, שלא נשמרת בשיחות); "המספר לא בוואטסאפ" מבטל
      const phone = s.phone ?? cur?.phone ?? null;
      if (phone && (s.status === 'delivered' || s.status === 'read')) await markWaPresence(db, { phone, on: true, at: s.at, source: s.status, waId: s.waId }).catch(() => {});
      else if (phone && s.status === 'failed' && NOT_ON_WHATSAPP.has(Number(s.code))) await markWaPresence(db, { phone, on: false, at: s.at, source: 'failed', waId: s.waId }).catch(() => {});
      if (!cur || (RANK[cur.status] ?? -1) > RANK[s.status]) continue;            // עדכון ישן שהגיע באיחור לא מחזיר "נקרא" ל"נמסר"
      await db.query('UPDATE wa_messages SET status = $2, error = COALESCE($3, error) WHERE id = $1', [cur.id, s.status, s.error]);
    }
  }

  const routes = {
    // מצב החיבור, למסך החיבורים
    'GET /api/wa/status': async ({ me }) => {
      need(me, 'settings.manage');
      if (!wa) return { configured: false };
      const out = { configured: true, demo: !!wa.demo, viaServer: !!process.env.WHATSAPP_TOKEN, hasSecret: wa.hasSecret, hasVerifyToken: !!wa.verifyToken, loginTemplate: process.env.WHATSAPP_LOGIN_TEMPLATE || null };
      try { const p = await wa.profile(); out.number = p.display_phone_number ?? null; out.name = p.verified_name ?? null; out.quality = p.quality_rating ?? null; }
      catch (error) { out.error = String(error.message).slice(0, 200); }
      const stats = (await db.query("SELECT count(*) FILTER (WHERE direction = 'in')::int AS received, count(*) FILTER (WHERE direction = 'out')::int AS sent, max(at) FILTER (WHERE direction = 'in') AS last_in FROM wa_messages")).rows[0];
      return { ...out, received: stats.received, sent: stats.sent, lastIncomingAt: stats.last_in };
    },

    'GET /api/wa/inbox': async ({ me, url }) => {
      need(me, 'sms.inbox');
      if (!wa) return { configured: false, conversations: [] };
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 80);
      const rows = (await db.query(`SELECT DISTINCT ON (phone) phone, id, direction, body_enc, at, profile, status,
          (SELECT count(*)::int FROM wa_messages u WHERE u.phone = m.phone AND u.direction = 'in' AND u.read_at IS NULL) AS unread,
          (SELECT max(at) FROM wa_messages i WHERE i.phone = m.phone AND i.direction = 'in') AS last_in
        FROM wa_messages m ORDER BY phone, at DESC, id DESC`)).rows;
      const index = await phoneIndex(db, me);
      let conversations = rows.map(r => ({ phone: r.phone, profile: r.profile, at: r.at, text: dec(r.body_enc), incoming: r.direction === 'in', unread: r.unread,
        open: !!r.last_in && Date.now() - new Date(r.last_in).getTime() < WINDOW_MS, lastIn: r.last_in ? new Date(r.last_in).getTime() : null, students: index.get(r.phone) ?? [] }))
        // ההודעה הנכנסת האחרונה קובעת את המקום ברשימה; שיחה שרק שלחנו בה יורדת לסוף
        .sort((a, b) => (b.lastIn ?? 0) - (a.lastIn ?? 0) || new Date(b.at) - new Date(a.at));
      if (q) conversations = conversations.filter(c => c.phone.includes(q.replace(/\D/g, '') || '\u0000') || (c.profile ?? '').toLowerCase().includes(q) || c.students.some(s => s.name.toLowerCase().includes(q)) || c.text.toLowerCase().includes(q));
      return { configured: true, conversations: conversations.slice(0, 200), canReply: can(me, 'messages.send') };
    },

    'GET /api/wa/conversation': async ({ me, url }) => {
      need(me, 'sms.inbox');
      const phone = intlPhone(url.searchParams.get('phone'));
      if (!phone) throw fail(400, 'מספר לא תקין');
      const optedOut = (await db.query('SELECT at FROM wa_optouts WHERE phone = $1', [phone])).rows[0]?.at ?? null;
      const rows = (await db.query('SELECT * FROM (SELECT * FROM wa_messages WHERE phone = $1 ORDER BY at DESC, id DESC LIMIT 200) t ORDER BY at, id', [phone])).rows;
      const unread = rows.filter(r => r.direction === 'in' && !r.read_at);
      if (unread.length) {
        await db.query("UPDATE wa_messages SET read_at = now() WHERE phone = $1 AND direction = 'in' AND read_at IS NULL", [phone]);
        if (wa && unread.at(-1).wa_id) wa.markRead(unread.at(-1).wa_id);          // הוי הכחול אצל השולח; ברקע
      }
      const index = await phoneIndex(db, me);
      return { phone, profile: rows.findLast(r => r.profile)?.profile ?? null, students: index.get(phone) ?? [], messages: rows.map(row), open: await isOpen(phone), optedOut, canReply: can(me, 'messages.send') && !optedOut };
    },

    // ההתכתבות בוואטסאפ עם תלמיד אחד והוריו (לכרטיס התלמיד)
    'GET /api/wa/student': async ({ me, url }) => {
      need(me, 'sms.inbox');
      if (!wa) return { configured: false, threads: [] };
      const s = await studentInScope(db, me, url.searchParams.get('id'));
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      const phones = new Map();
      for (const [phone, who] of [[s.phone, 'תלמיד'], [s.phone_alt, 'תלמיד'], [s.father_phone, 'אב'], [s.mother_phone, 'אם'], [s.parents_phone_alt, 'הורים']]) {
        const key = intlPhone(phone);
        if (key && !phones.has(key)) phones.set(key, who);
      }
      const list = [...phones.keys()];
      const rows = list.length ? (await db.query('SELECT * FROM wa_messages WHERE phone = ANY($1) ORDER BY at, id', [list])).rows : [];
      // האם במעקב המכשירים החכמים נרשם שלמספר הזה יש וואטסאפ. זה מידע בלבד: אפשר לשלוח לכל מספר.
      const checks = (await db.query("SELECT phone, result FROM smart_device_checks WHERE student_id = $1 AND kind = 'whatsapp' ORDER BY checked_on NULLS FIRST, id", [s.id])).rows;
      // "בוואטסאפ" (הודעה שנמסרה) גובר על הבדיקות הידניות
      const presence = await waPresenceMap(db);
      const listed = phone => { const p = presence.get(phone); if (p) return p.on ? 'yes' : 'no'; const last = checks.filter(c => intlPhone(c.phone) === phone).at(-1); return last ? (last.result === 'positive' ? 'yes' : last.result === 'negative' ? 'no' : 'unknown') : 'unknown'; };
      const threads = await Promise.all(list.map(async phone => ({ phone, who: phones.get(phone), open: await isOpen(phone), listed: listed(phone), wa: presence.get(phone) ?? null, messages: rows.filter(r => r.phone === phone).map(row) })));
      return { configured: true, threads, canReply: can(me, 'messages.send') };
    },

    // פרופיל העסק בוואטסאפ (מה שהנמענים רואים): קריאה ועדכון, כולל תמונת פרופיל
    'GET /api/wa/profile': async ({ me }) => {
      need(me, 'settings.manage');
      const svc = service();
      if (!svc.businessProfile) return { profile: {}, demo: true };
      try { return { profile: await svc.businessProfile() }; } catch (error) { throw fail(502, String(error.message).slice(0, 200)); }
    },
    'POST /api/wa/profile': async ({ me, body }) => {
      need(me, 'settings.manage');
      const svc = service();
      const text = (v, max) => (v == null ? undefined : String(v).trim().slice(0, max));
      const fields = Object.fromEntries(Object.entries({ about: text(body.about, 139), description: text(body.description, 512), address: text(body.address, 256), email: text(body.email, 128),
        vertical: ['EDU', 'NONPROFIT', 'OTHER', 'GOVT'].includes(body.vertical) ? body.vertical : undefined,
        websites: Array.isArray(body.websites) ? body.websites.map(w => String(w).trim()).filter(w => /^https?:\/\/\S+$/i.test(w)).slice(0, 2) : undefined }).filter(([, v]) => v !== undefined));
      if (fields.about === '') delete fields.about;
      let photo = null;
      if (body.photo) {
        const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.photo));
        if (!m) throw fail(400, 'התמונה צריכה להיות JPG או PNG');
        photo = { mime: m[1], bytes: Buffer.from(m[2], 'base64') };
        if (photo.bytes.length > 5_000_000) throw fail(413, 'התמונה גדולה מדי (עד 5MB)');
      }
      try {
        if (Object.keys(fields).length && svc.updateBusinessProfile) await svc.updateBusinessProfile(fields);
        if (photo && svc.uploadProfilePicture) await svc.uploadProfilePicture(photo.bytes, photo.mime);
      } catch (error) { throw fail(502, String(error.message).slice(0, 300)); }
      await audit(db, { userId: me.id, action: 'wa.profile', entity: 'settings', after: { fields: Object.keys(fields), photo: !!photo } });
      return { ok: true };
    },

    'GET /api/wa/templates': async ({ me }) => {
      need(me, 'messages.send');
      try { return { templates: await service().templates() }; } catch (error) { if (error.status === 503) throw error; throw fail(502, String(error.message).slice(0, 200)); }
    },

    // שליחה למספר אחד. טקסט חופשי בתוך חלון 24 השעות, או תבנית מאושרת בכל זמן. מפתח חד־פעמי מונע שליחה כפולה.
    // dryRun ({ at }, scheduling: src/send-queue.mjs): every check without sending, and free text only if the 24-hour window will
    // still be open at that time (it only grows: if it is open then now, it is open then at the send). Otherwise E_WA_WINDOW, with
    // what can be done instead: an approved template, or SMS. (The general template of the plan's question 5 is another task.)
    'POST /api/wa/send': async ({ me, body, dryRun }) => {
      need(me, 'messages.send');
      const svc = service();
      const phone = intlPhone(body.phone);
      if (!phone) throw fail(400, 'מספר לא תקין. צריך מספר עם קידומת מדינה.');
      if (!UUID.test(String(body.idempotencyKey ?? ''))) throw fail(400, 'חסר מזהה שליחה');
      const template = body.template ? String(body.template).slice(0, 120) : null;
      const params = Array.isArray(body.params) ? body.params.slice(0, 10).map(p => String(p).slice(0, 500)) : [];
      const text = String(body.text ?? '').trim();
      if (!template && !text) throw fail(400, 'ההודעה ריקה');
      if (text.length > 4000) throw fail(400, 'ההודעה ארוכה מדי');
      if ((await db.query('SELECT 1 FROM wa_optouts WHERE phone = $1', [phone])).rows.length) throw Object.assign(fail(409, 'המספר הזה ביקש להפסיק לקבל הודעות בוואטסאפ (שלח "הסר"). אפשר לשלוח אליו שוב רק אחרי שיכתוב "התחל".'), { code: 'E_OPTED_OUT' });
      const shown = template ? (text || `תבנית: ${template}${params.length ? ` (${params.join(' · ')})` : ''}`) : text;
      if (dryRun) {
        const until = template ? null : await openUntil(phone);
        if (!template && !(until && until.getTime() > new Date(dryRun.at).getTime())) {
          throw Object.assign(fail(409, `${until ? 'חלון 24 השעות של וואטסאפ עם הנמען ייסגר לפני המועד' : 'הנמען עוד לא כתב אלינו בוואטסאפ, ולכן אין חלון פתוח'}: במועד שנבחר אפשר לשלוח רק תבנית מאושרת. אפשר לבחור תבנית, לשלוח בסמס במקום, או לבחור מועד מוקדם יותר.`),
            { code: 'E_WA_WINDOW', extra: { windowClosesAt: until ? until.toISOString() : null, suggest: ['template', 'sms', ...(until ? ['earlier'] : [])] } });
        }
        const who = ((await phoneIndex(db, me)).get(phone) ?? [])[0] ?? null;
        return { ok: true, dryRun: true, channel: 'whatsapp', to: phone, studentIds: who ? [who.id] : [], recipients: 1, preview: shown.slice(0, 160),
          summary: `וואטסאפ ל${who ? `${who.name} (${who.who})` : phone}`, window: template ? null : { openAtSendTime: true, closesAt: until.toISOString() } };
      }
      if (!template && !(await isOpen(phone))) throw Object.assign(fail(409, 'עברו יותר מ־24 שעות מההודעה האחרונה של הנמען (או שהוא עוד לא כתב אלינו). לפי כללי וואטסאפ אפשר לשלוח עכשיו רק תבנית מאושרת.'), { code: 'E_WA_WINDOW' });
      const claim = await db.query(`INSERT INTO wa_messages (direction, phone, kind, body_enc, template, status, user_id, client_key) VALUES ('out',$1,$2,$3,$4,'sending',$5,$6)
        ON CONFLICT (client_key) DO NOTHING RETURNING id`, [phone, template ? 'template' : 'text', cipher.encrypt(shown), template, me.id, body.idempotencyKey]);
      if (!claim.rows.length) return { ok: true, repeated: true };
      const id = claim.rows[0].id;
      // only Meta's call is the send (what runs after it never turns a message that went out into "failed")
      let r;
      try {
        r = template ? await svc.sendTemplate(phone, template, String(body.language ?? 'he').slice(0, 10), params) : await svc.sendText(phone, text);
      } catch (error) {
        const uncertain = error.uncertain === true;
        await db.query('UPDATE wa_messages SET status = $2, error = $3 WHERE id = $1', [id, uncertain ? 'uncertain' : 'failed', String(error.message).slice(0, 300)]);
        await recordFault(db, { kind: 'whatsapp', severity: 'error', summary: uncertain ? 'וואטסאפ: לא ברור אם ההודעה יצאה.' : 'שליחת וואטסאפ נכשלה.', details: { phone, error: error.message, code: error.code ?? null }, userId: me.id });
        throw Object.assign(fail(502, uncertain ? 'החיבור נותק באמצע השליחה. בדוק בשיחה אם ההודעה יצאה לפני שתשלח שוב.' : error.message), { uncertain });
      }
      await db.query("UPDATE wa_messages SET status = 'sent', wa_id = $2 WHERE id = $1", [id, r.id]);
      const student = ((await phoneIndex(db, me)).get(phone) ?? [])[0] ?? null;
      await audit(db, { userId: me.id, action: 'wa.send', entity: 'wa_message', entityId: String(id), after: { phone, studentId: student?.id ?? null, template } });
      return { ok: true, id: Number(id) };
    },
  };

  /** ה־webhook של Meta: אימות הכתובת (GET) וקבלת הודעות ועדכוני סטטוס (POST). מחזיר true אם הבקשה טופלה. */
  async function handle(req, res, url) {
    if (url.pathname !== '/api/wa/webhook') return false;
    const plain = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(text); return true; };
    if (!wa) return plain(503, 'not configured');
    if (req.method === 'GET') {
      const p = url.searchParams;
      const ok = p.get('hub.mode') === 'subscribe' && wa.verifyToken && p.get('hub.verify_token') === wa.verifyToken;
      return plain(ok ? 200 : 403, ok ? String(p.get('hub.challenge') ?? '') : 'forbidden');
    }
    if (req.method !== 'POST') return plain(405, 'method not allowed');
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 2_000_000) return plain(413, 'too large'); chunks.push(chunk); }
    const raw = Buffer.concat(chunks);
    if (!wa.validSignature(raw, req.headers['x-hub-signature-256'])) {
      if (onceEvery(`wa-bad:${req.headers['x-forwarded-for'] ?? req.socket?.remoteAddress ?? ''}`)) recordFault(db, { kind: 'whatsapp', severity: 'warn', summary: 'התקבלה בקשה לכתובת של וואטסאפ בלי חתימה תקינה. היא נדחתה.', details: { ip: req.headers['x-forwarded-for'] ?? null } }).catch(() => {});
      return plain(401, 'bad signature');
    }
    let payload;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { return plain(400, 'bad json'); }
    try { const { incoming, statuses } = parseWebhook(payload); await store(incoming, statuses); }
    catch (error) {
      console.error('whatsapp webhook', error.message);
      recordFault(db, { kind: 'whatsapp', severity: 'error', summary: 'הודעת וואטסאפ נכנסת לא נשמרה.', details: { error: String(error.message).slice(0, 200) } }).catch(() => {});
      return plain(500, 'error');                                   // Meta תנסה שוב
    }
    return plain(200, 'ok');
  }

  return { routes, handle, store, demo, /** החלפת החיבור בזמן ריצה (חיבור שהוגדר מתוך המערכת) */ setClient(next) { wa = next ?? null; }, client: () => wa };
}
