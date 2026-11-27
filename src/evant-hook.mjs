// הודעות סמס נכנסות מאיבנט, בזמן אמת (Incoming Message Webhook).
// איבנט שולחת POST עם JSON לכתובת שמזינים אצלה (Settings ← Webhooks). אין חתימה על הבקשה: הכתובת עצמה היא הסוד.
// לכן: (1) הכתובת כוללת מפתח אקראי ארוך שנוצר כאן ונשמר מוצפן; (2) לפני שהודעה נשמרת, המערכת מוודאת מול איבנט
// (דרך החיבור הקיים לקריאת שיחות) שההודעה באמת קיימת אצלה. כך גם מי שהשיג את הכתובת לא יכול להכניס הודעה מזויפת.
// ההודעה נשמרת מוצפנת בטבלה sms_incoming, משויכת לתלמיד או להורה לפי מספר הטלפון, ונמסרת לבוט (אם הוא פעיל).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { audit } from './store.mjs';
import { can } from './permissions.mjs';
import { intlPhone } from './phones.mjs';
import { recordFault } from './faults.mjs';
import { onceEvery } from './throttle.mjs';   // a bad key is recorded once per address per 10 minutes, not on every request of a flood
import { getSecret, setSecret } from './secrets.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const PREFIX = '/api/evant/hook/';
// השוואת טקסט סלחנית: רווחים, סימני כיוון (RLM/LRM), גרשיים מסוגים שונים ושבירות שורה לא משנים
const normText = v => String(v ?? '').normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[״“”]/g, '"').replace(/[׳‘’]/g, "'").replace(/\s+/g, ' ').trim();
const sameText = (a, b) => normText(a) === normText(b);

/** מי השולח: תלמיד, הורה או איש צוות, לפי מספר הטלפון */
export async function senderOf(db, phone) {
  const key = intlPhone(phone);
  if (!key) return { who: 'unknown', studentId: null, userId: null };
  const staff = (await db.query('SELECT id, phone FROM users WHERE is_active AND phone IS NOT NULL')).rows.find(u => intlPhone(u.phone) === key);
  if (staff) return { who: 'staff', studentId: null, userId: staff.id };
  const rows = (await db.query(`SELECT s.id, s.phone, s.phone_alt, f.father_phone, f.mother_phone, f.parents_phone_alt
    FROM students s LEFT JOIN student_families sf ON sf.student_id = s.id LEFT JOIN families f ON f.id = sf.family_id WHERE s.deleted_at IS NULL`)).rows;
  for (const r of rows) if (intlPhone(r.phone) === key || intlPhone(r.phone_alt) === key) return { who: 'student', studentId: r.id, userId: null };
  for (const r of rows) {
    if (intlPhone(r.father_phone) === key) return { who: 'father', studentId: r.id, userId: null };
    if (intlPhone(r.mother_phone) === key) return { who: 'mother', studentId: r.id, userId: null };
    if (intlPhone(r.parents_phone_alt) === key) return { who: 'parents', studentId: r.id, userId: null };
  }
  return { who: 'unknown', studentId: null, userId: null };
}

/**
 * @param {{ db: any, cipher: any, sms?: { conversation: (userId: number, limit?: number) => Promise<any> } | null, onIncoming?: (row: object) => void, waits?: { quick: number[], later: number[] } }} deps
 */
// Evant sometimes calls the webhook a minute before the message shows in its conversation listing (seen in production:
// two student questions dropped as "not found"). So: two quick checks while Evant waits for our answer, then more
// checks in the background for about a minute before a message counts as unverified.
const WAITS = { quick: [0, 2000], later: [5000, 10000, 20000, 30000] };
const pause = ms => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });

// round 11 (bot-selfreg): onJoin = the handler of Evant's "Join Organization" webhook ({ userID, orgID, name, phone_number, email }, no
// message and no event), on this same secret address. It answers quickly (true = taken, false = ignored) and checks the contact against
// Evant itself in the background (src/evant-selfreg.mjs): nothing in the payload is trusted.
export function evantHook({ db, cipher, sms = null, onIncoming = null, onJoin = null, waits = WAITS }) {
  const origin = req => `${String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0]}://${req.headers.host}`;

  /** שמירת הודעה נכנסת (פעם אחת לכל מזהה). מחזיר את השורה, או null אם כבר נשמרה. */
  async function store(m) {
    const who = await senderOf(db, m.phone);
    const row = (await db.query(`INSERT INTO sms_incoming (inbox_id, evant_user, phone, name, body_enc, received_at, student_id, who)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (inbox_id) DO NOTHING RETURNING id`,
    [m.inboxId, m.userId, intlPhone(m.phone) ?? m.phone ?? null, String(m.name ?? '').slice(0, 120) || null, cipher.encrypt(String(m.text).slice(0, 4000)), m.at, who.studentId, who.who])).rows[0];
    if (!row) return null;
    const saved = { id: Number(row.id), ...m, ...who };
    try { onIncoming?.(saved); } catch (error) { console.error('incoming sms listener', error.message); }
    return saved;
  }

  /** בדיקה מול איבנט שההודעה קיימת: בין ההודעות האחרונות שהתקבלו מאיש הקשר יש אחת עם אותו טקסט */
  async function confirmed(m, list) {
    if (!sms) return true;                       // בלי חיבור קריאה לאיבנט אין מול מה לבדוק: המפתח שבכתובת הוא האימות
    // איבנט שולחת את ההודעה לכאן לפעמים לפני שהיא מופיעה אצלה בשיחה (גם דקה לפני). לכן בודקים כמה פעמים לפני שקובעים שהיא לא קיימת.
    let answered = false;
    for (const wait of list) {
      if (wait) await pause(wait);
      try {
        const data = await sms.conversation(m.userId, 25);
        answered = true;
        if ((data.items ?? []).some(x => x.received === true && sameText(x.message, m.text))) return true;
      } catch { /* איבנט לא ענתה הפעם */ }
    }
    return answered ? false : null;              // null: איבנט לא ענתה בכלל, לא יודעים
  }

  const routes = {
    /** מצב החיבור, והכתובת להזנה אצל איבנט (לאדמין בלבד) */
    'GET /api/evant/webhook': async ({ me, req }) => {
      need(me, 'settings.manage');
      const secret = await getSecret(db, cipher, 'evant_webhook');
      const last = (await db.query('SELECT max(created_at) AS at, count(*)::int AS n FROM sms_incoming')).rows[0];
      return { configured: !!secret, url: secret ? `${origin(req)}${PREFIX}${secret}` : null, received: last.n, lastAt: last.at, verifies: !!sms };
    },
    /** יצירת כתובת חדשה. הכתובת הקודמת מפסיקה לעבוד, ולכן צריך לעדכן אותה אצל איבנט. */
    'POST /api/evant/webhook/new': async ({ me, req }) => {
      need(me, 'settings.manage');
      const secret = randomBytes(32).toString('base64url');
      await setSecret(db, cipher, 'evant_webhook', secret, me.id);
      await audit(db, { userId: me.id, action: 'evant.webhook.new', entity: 'settings' });
      return { ok: true, url: `${origin(req)}${PREFIX}${secret}` };
    },
    /** ההודעות האחרונות שהגיעו דרך ה־webhook (למסך ההודעות ולבוט) */
    'GET /api/sms/incoming': async ({ me, url }) => {
      need(me, 'sms.inbox');
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
      const rows = (await db.query(`SELECT i.id, i.evant_user, i.phone, i.name, i.body_enc, i.received_at, i.student_id, i.who, i.draft_enc, i.draft_state, i.draft_at, i.draft_meta,
          s.last_name, s.first_name FROM sms_incoming i LEFT JOIN students s ON s.id = i.student_id ORDER BY i.received_at DESC LIMIT $1`, [limit])).rows;
      return { messages: rows.map(r => ({ id: Number(r.id), contactId: r.evant_user == null ? null : Number(r.evant_user), phone: r.phone, name: r.name, text: cipher.decrypt(r.body_enc) ?? '', at: r.received_at,
        who: r.who, studentId: r.student_id, student: r.student_id ? `${r.last_name ?? ''} ${r.first_name ?? ''}`.trim() : null,
        draft: r.draft_enc ? cipher.decrypt(r.draft_enc) : null, draftState: r.draft_state, draftAt: r.draft_at, draftMeta: r.draft_meta ?? null })) };
    },
  };

  /** הטיפול בבקשה של איבנט. מחזיר true אם הכתובת שייכת לכאן. */
  async function handle(req, res, url) {
    if (!url.pathname.startsWith(PREFIX)) return false;
    const plain = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(text); return true; };
    if (req.method !== 'POST') return plain(405, 'method not allowed');
    const given = Buffer.from(url.pathname.slice(PREFIX.length));
    const secret = await getSecret(db, cipher, 'evant_webhook').catch(() => null);
    const want = Buffer.from(secret ?? '');
    if (!secret || given.length !== want.length || !timingSafeEqual(given, want)) {
      if (onceEvery(`evant-bad:${req.headers['x-forwarded-for'] ?? req.socket?.remoteAddress ?? ''}`)) recordFault(db, { kind: 'evant', severity: 'warn', summary: 'התקבלה בקשה לכתובת ההודעות הנכנסות של איבנט עם מפתח שגוי. היא נדחתה.', details: { ip: req.headers['x-forwarded-for'] ?? null } }).catch(() => {});
      return plain(404, 'not found');
    }
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 100_000) return plain(413, 'too large'); chunks.push(chunk); }
    let p;
    try { p = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return plain(400, 'bad json'); }
    const inboxId = Number(p?.inboxID);
    const userId = Number(p?.userID);
    const text = typeof p?.message === 'string' ? p.message : '';
    // Join Organization (round 11, bot-selfreg): a user id with a name or a number, and no message, inbox id or event
    if (onJoin && Number.isInteger(userId) && userId > 0 && p?.inboxID == null && p?.message == null && p?.eventID == null && (p?.phone_number || p?.name)) {
      try {
        const taken = await onJoin({ userId, name: typeof p.name === 'string' ? p.name.slice(0, 200) : null, phone: typeof p.phone_number === 'string' ? p.phone_number.slice(0, 40) : null });
        return plain(200, taken ? 'ok' : 'ignored');
      } catch (error) {
        console.error('evant webhook (join)', error.message);
        return plain(200, 'ignored');
      }
    }
    // סוגי webhook אחרים של איבנט (אירוע חדש, הצטרפות, הרשמה לאירוע) מתקבלים ונזנחים בשקט
    if (!Number.isInteger(inboxId) || !Number.isInteger(userId) || !text) return plain(200, 'ignored');
    const at = Number(p.date) > 0 ? new Date(Number(p.date) * 1000) : new Date();
    const m = { inboxId, userId, phone: p.phone_number ?? null, name: p.name ?? null, text, at: Number.isNaN(at.getTime()) ? new Date() : at };
    try {
      const ok = await confirmed(m, waits.quick);
      if (ok === false) {
        // not in the conversation yet: answer Evant now and keep checking in the background
        (async () => {
          const later = await confirmed(m, waits.later);
          if (later === false) {
            await recordFault(db, { kind: 'evant', severity: 'warn', summary: 'התקבלה הודעת סמס נכנסת שלא נמצאה אצל איבנט גם אחרי דקה. היא לא נשמרה.', details: { inboxId, userId } });
            return;
          }
          await store(m);
        })().catch(error => {
          console.error('evant webhook (later)', error.message);
          recordFault(db, { kind: 'evant', severity: 'error', summary: 'הודעת סמס נכנסת מאיבנט לא נשמרה.', details: { error: String(error.message).slice(0, 200) } }).catch(() => {});
        });
        return plain(200, 'ok');
      }
      await store(m);
    } catch (error) {
      console.error('evant webhook', error.message);
      recordFault(db, { kind: 'evant', severity: 'error', summary: 'הודעת סמס נכנסת מאיבנט לא נשמרה.', details: { error: String(error.message).slice(0, 200) } }).catch(() => {});
      return plain(500, 'error');
    }
    return plain(200, 'ok');
  }

  return { routes, handle, store };
}
