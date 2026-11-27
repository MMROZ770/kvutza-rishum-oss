// קבלת תלמידים: האתר הציבורי (talmidim.school.example). החוזה: r12-adm-spec.md, חלק B.
// כל בקשה למתחם הציבורי מגיעה ל־handle ונענית כאן בלבד: דפי האתר (site/talmidim), קבצים משותפים מרשימה סגורה, והנתיבים ‎/api/apply/*‎.
// שום דבר של הצוות לא זמין במתחם הזה, והנתיבים שכאן אינם קיימים במתחם של הצוות (הם לא נכנסים לטבלת routes של השרת).
//
// כללי האבטחה, ואיפה כל אחד נאכף (הרשימה המלאה עם הבדיקות: r12-adm-public.md):
//   מקור הבקשה (Origin) בכל POST: api() · גודל גוף: readBody (64KB, תשובות 300KB וקבצים 12MB רק אחרי שהחיבור אומת)
//   חיבור: עוגייה עם מפתח אקראי, במסד רק הגיבוב: sessionOf / startSession · מגבלות קצב: RATES / RULES, במפתחות adm…
//   קודים: גיבוב בלבד, 10 דקות, 5 ניסיונות, מימוש אטומי: consumeCode · קישורים: גיבוב בלבד, עם תפוגה: link / open
//   בעלות: טופס נגיש רק לחיבור שפרט הקשר שלו מאומת בו: owns / ownSubmission (טופס של אחר נענה כמו טופס שלא קיים)
//   אף תשובה לא מגלה אם טלפון, מייל או אדם קיימים: בקשת קוד וקישור נענות תמיד { sent: true }
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { readFile as readDisk } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { brotliCompress, gzip, constants as zlibConst } from 'node:zlib';
import { promisify } from 'node:util';
import { newId, sha256, newCode } from './security.mjs';
import { recordFault } from './faults.mjs';
import { audit } from './store.mjs';
import { errorCode, onceEvery } from './throttle.mjs';
import { fail, admSettings, publicSiteMode, seasonTitle, maskContact, logEvent, recompute, applyIdent, applicantOut, applicantFacts, admAudit } from './adm-core.mjs';
import { formOut, formById, formBySlug, definitionFor, createSubmission, readAnswers, storeAnswers, markVerified, FILE_LIMITS, fileFromDataUrl, saveFile, readFile } from './adm-submissions.mjs';
import { inputItems, itemById, typeOf, isVisible, isEmpty, cleanAnswer, validateAnswers, answerText, stripInvisible, validEmail, ROLES, LIMITS } from '../public/adm-form-core.mjs';
import { intlPhone } from '../public/phones.mjs';
import { decisionLabel, openRequests } from '../public/adm-shared.mjs';
import { viaPortal } from './adm-proxy.mjs';
import { codeChannels, sendEach } from './wa-codes.mjs';   // round 22: "קודי אימות גם בוואטסאפ"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site', 'talmidim');
const PUBLIC = path.join(ROOT, 'public');
/** הקבצים המשותפים היחידים שמוגשים מתיקיית public (באותן כתובות). שום קובץ אחר של הצוות. */
const SHARED = ['hebrew.woff2', 'latin.woff2', 'logo-160.png', 'favicon.png', 'hebrew.mjs', 'phones.mjs', 'adm-form-core.mjs', 'altcha-client.mjs', 'altcha-worker.js'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
/** דפי האתר הקבועים (מעבר לכתובות של הטפסים עצמם): כולם מקבלים את אותו שלד, והניתוב נעשה בדפדפן */
const PAGES = new Set(['/', '/sheli', '/c']);
const SITE_TITLE = 'הישיבה המרכזית תומכי תמימים ליובאוויטש 770';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const SESSION_MS = 30 * DAY;           // חיבור: 30 יום בלי שימוש
const CODE_TTL_MS = 10 * MIN;
const CODE_MAX_ATTEMPTS = 5;
const RESUME_MS = 14 * DAY;            // קישור להמשך מילוי
const BODY = { small: 64_000, answers: 300_000, upload: 12_000_000 };
const MAX_FILES = 12;                  // קבצים לטופס אחד
const MAX_CONTACTS = 12;               // פרטי קשר מאומתים לטופס אחד
const MAX_FORMS = 6;                   // טפסים לאותו פרט קשר, לאותו טופס ולאותו מחזור (אחים)
/** מגבלות קצב (חלון נע). לכל כתובת IP המכסות נדיבות: תלמידים של ישיבה אחת ממלאים מאותה כתובת. */
const RATES = {
  apiIp: { max: 3000, windowMs: 5 * MIN },
  codeSendIp: { max: 30, windowMs: 15 * MIN }, codeSend: { max: 4, windowMs: 15 * MIN }, codeSendDay: { max: 12, windowMs: DAY },
  linkIp: { max: 20, windowMs: 15 * MIN }, link: { max: 3, windowMs: 15 * MIN }, linkDay: { max: 8, windowMs: DAY },
  uploadSession: { max: 40, windowMs: 60 * MIN }, uploadIp: { max: 300, windowMs: 60 * MIN },
  submitIp: { max: 60, windowMs: 15 * MIN }, draftNew: { max: 20, windowMs: 60 * MIN },
  message: { max: 5, windowMs: 60 * MIN }, messageDay: { max: 20, windowMs: DAY },
  sign: { max: 12, windowMs: 60 * MIN }, signIp: { max: 120, windowMs: 60 * MIN },
};
/** ניסיונות כושלים: הראשונים חופשיים, ואחריהם המתנה שמכפילה את עצמה */
const RULES = {
  code: { free: 5, windowMs: 15 * MIN, baseMs: 30_000, maxMs: 30 * MIN },
  codeIp: { free: 20, windowMs: 15 * MIN, baseMs: 10_000, maxMs: 15 * MIN },
  tokenIp: { free: 15, windowMs: 15 * MIN, baseMs: 10_000, maxMs: 15 * MIN },
};
const TEXT = {
  notFound: 'לא נמצא', badRequest: 'בקשה לא תקינה', tooBig: 'הקובץ או הבקשה גדולים מדי', origin: 'בקשה ממקור לא מוכר',
  noSession: 'כדי להמשיך צריך לאמת מספר טלפון או כתובת מייל', noForm: 'הטופס לא נמצא', notPublished: 'הטופס עוד לא נפתח למילוי',
  staffOnly: 'האתר עוד לא נפתח להרשמה. בינתיים הוא פתוח רק לצוות הישיבה, לבדיקות.',
  maintenance: 'האתר סגור כרגע. נעדכן כשייפתח.',
  pilotOnly: 'האתר פתוח כרגע רק למוזמנים. מי שקיבל הזמנה נכנס מהקישור שבהזמנה.',
  blocked: 'לא ניתן להירשם מהכתובת הזו. לבירור אפשר לפנות להנהלת הישיבה.',
  closed: 'הטופס סגור כרגע למילוי', wrongCode: 'הקוד שגוי או שפג תוקפו', badLink: 'הקישור אינו בתוקף: פג תוקפו, או שכבר נעשה בו שימוש',
  badPhone: 'מספר הטלפון לא תקין. מספר מחוץ לארה״ב ולישראל כותבים עם קידומת המדינה, למשל ‎+44…', badEmail: 'כתובת המייל לא תקינה',
  noCondition: 'התנאי לא נמצא',
};
const brotli = promisify(brotliCompress);
const gz = promisify(gzip);
const etagOf = buffer => `"${createHash('sha1').update(buffer).digest('base64url')}"`;
const plain = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const RECOMMENDER_ROLES = new Set(ROLES.filter(r => r.who === 'recommender').map(r => r.key));

/** הגדרות של טופס שהאתר צריך, עם ברירות מחדל בטוחות (בלי הגדרה: אימות בהתחלה) */
function formSettings(form) {
  const s = form?.settings ?? {};
  const channels = (Array.isArray(s.channels) ? s.channels : []).filter(c => ['sms', 'whatsapp', 'email'].includes(c));
  return { verify: ['start', 'submit', 'none'].includes(s.verify) ? s.verify : 'start', channels: channels.length ? channels : ['sms', 'whatsapp', 'email'],
    editAfter: ['missing', 'all', 'none'].includes(s.editAfter) ? s.editAfter : 'missing', closedText: String(s.closedText ?? '').slice(0, 2000) };
}
/** ההגדרה כפי שהציבור מקבל אותה: בלי שאלות כבויות ובלי סימונים פנימיים */
function publicDefinition(def) {
  const text = o => ({ title: String(o?.title ?? ''), text: String(o?.text ?? '') });
  return { intro: text(def?.intro), done: text(def?.done), items: (def?.items ?? []).filter(i => !i.off).map(({ sensitive, off, ...item }) => item) };
}
/** מספר או כתובת מנורמלים, או שגיאה 400 */
function normTarget(kind, value) {
  if (kind === 'phone') { const phone = intlPhone(stripInvisible(value)); if (!phone) throw fail(400, TEXT.badPhone); return { kind, target: phone }; }
  if (kind === 'email') { const email = stripInvisible(value).replace(/\s+/g, '').toLowerCase(); if (!validEmail(email)) throw fail(400, TEXT.badEmail); return { kind, target: email }; }
  throw fail(400, TEXT.badRequest);
}
const studentName = ident => `${ident?.lastName ?? ''} ${ident?.firstName ?? ''}`.trim();

// ===== חתימה על תנאי הקבלה =====
// אותו כלל כמו signableOnline ב־src/adm-pipeline.mjs (חלק לא מייבא קובץ של חלק אחר): "תנאים", או "תנאי אחר" שסומן לחתימה, עם נוסח. משכון: לעולם לא.
const signableOnline = c => !!c && c.kind !== 'deposit' && (c.kind === 'terms' || c.signable === true) && !!String(c.terms ?? '').trim();
const ACCEPTED = ['accepted', 'conditional'];
/**
 * תנאי הקבלה שהמועמד רואה באזור האישי, תמיד (לא תלוי בהגדרות "מה המועמד רואה"): הוא צריך לעמוד בהם. רק אחרי שהתקבל (גם בתנאי).
 * פתוחים: תנאים לחתימה (עם הנוסח המלא), ומשכון ותנאים אחרים לידיעה (משכון: עם הסכום). מולאו: מסומנים "מולא" (ונחתמו: עם הנוסח שנחתם).
 * תנאי שוויתרו עליו לא מוצג. בלי ההערה הפנימית, בלי מי מהצוות סימן, ובלי פרטי החתימה מעבר לשם, לתפקיד ולמועד.
 */
function conditionsOut(applicant) {
  if (!applicant || !ACCEPTED.includes(applicant.decision)) return [];
  return (applicant.conditions ?? []).filter(c => c.status === 'open' || c.status === 'done').map(c => {
    const out = { id: c.id, kind: ['terms', 'deposit', 'other'].includes(c.kind) ? c.kind : 'other', title: String(c.text ?? ''), state: c.status, doneAt: c.status === 'done' ? c.doneAt ?? null : null,
      signable: false, signer: null, terms: null, signed: null };
    if (c.kind === 'deposit') return { ...out, amount: typeof c.amount === 'number' ? c.amount : null, currency: c.amount != null ? (c.currency === 'USD' ? 'USD' : 'ILS') : null };
    if (c.signed && c.status === 'done') return { ...out, signer: c.signed.role === 'student' ? 'student' : 'parent', terms: String(c.termsSnapshot ?? ''), signed: { at: c.signed.at, name: c.signed.name, role: c.signed.role } };
    if (c.status === 'open' && signableOnline(c)) return { ...out, signable: true, signer: c.signer === 'student' ? 'student' : 'parent', terms: String(c.terms) };
    return out;
  });
}

/** פרטי הקשר שבתשובות (שאלות מסוג טלפון ומייל). recommenderOnly: רק פרטי הממליץ (בטופס המלצה) */
function contactAnswers(def, answers, { recommenderOnly = false } = {}) {
  const out = [];
  for (const item of inputItems(def)) {
    const kind = typeOf(item)?.contact;
    const value = answers?.[item.id];
    if (!kind || typeof value !== 'string' || !value) continue;
    if (recommenderOnly && !RECOMMENDER_ROLES.has(item.role)) continue;
    if (!out.some(c => c.kind === kind && c.value === value)) out.push({ kind, value, itemId: item.id });
  }
  return out;
}

/**
 * אילו שאלות המועמד רשאי לשנות אחרי השליחה. missing: שאלות שלא נענו · all: הכל · none: כלום.
 * שאלה שההנהלה ביקשה במפורש (בקשת השלמה פתוחה) פתוחה תמיד, גם ב־none: הבקשה היא החלטה של ההנהלה.
 * visibleWith: התשובות שלפיהן נבדק אם שאלה מותנית מוצגת (כדי ששאלת המשך שנפתחה מתשובה חדשה תהיה פתוחה גם היא).
 */
function editableItems(def, before, mode, requests, visibleWith = before) {
  const asked = new Set(requests.filter(r => !r.doneAt).flatMap(r => r.items ?? []));
  const out = new Set();
  for (const item of inputItems(def)) {
    if (asked.has(item.id)) { out.add(item.id); continue; }
    if (mode === 'none' || !isVisible(item, visibleWith, def)) continue;
    if (mode === 'all' || isEmpty(item, before?.[item.id]) || (item.type === 'grid' && (item.rows ?? []).some(r => !before[item.id]?.[r.id]))) out.add(item.id);
  }
  return out;
}

export function admPublic(ctx) {
  const { db, cipher } = ctx;
  const now = () => ctx.now?.() ?? new Date();
  const demo = !!ctx.demo;
  const cookieName = demo ? 'talmidim' : '__Host-talmidim';
  const cookieOf = (key, maxAge = SESSION_MS / 1000) => `${cookieName}=${key}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${demo ? '' : '; Secure'}`;
  const rate = (kind, key, rule, info) => ctx.guard.rate(kind, key, rule, info);

  // ===== קבצים =====
  // רשימה סגורה שנבנית בהפעלה. בייצור הקבצים נשמרים בזיכרון (עם גרסה דחוסה), ובהדגמה נקראים מהדיסק בכל בקשה.
  const store = new Map();
  function listFiles() {
    const map = new Map();
    for (const name of SHARED) map.set(`/${name}`, path.join(PUBLIC, name));
    let entries = [];
    try { entries = readdirSync(SITE, { recursive: true, withFileTypes: true }); } catch { /* התיקייה עוד לא קיימת */ }
    for (const d of entries) {
      if (!d.isFile() || !TYPES[path.extname(d.name)]) continue;
      const rel = path.relative(SITE, path.join(d.parentPath ?? d.path, d.name)).split(path.sep).join('/');
      map.set(`/site/${rel}`, path.join(SITE, rel));
    }
    return map;
  }
  let files = listFiles();
  async function sendFile(req, res, urlPath, { status = 200, cache = null } = {}) {
    if (demo) files = listFiles();
    const file = files.get(urlPath);
    if (!file) return false;
    let entry = demo ? null : store.get(urlPath);
    if (!entry) {
      const body = await readDisk(file);
      entry = { body, etag: etagOf(body), type: TYPES[path.extname(file)], packed: new Map(), compressible: /\.(html|mjs|css|svg)$/.test(file) };
      if (!demo) store.set(urlPath, entry);
    }
    const headers = { 'Content-Type': entry.type, ETag: entry.etag, Vary: 'Accept-Encoding', 'Cache-Control': cache ?? (/\.(woff2|png)$/.test(file) ? 'public, max-age=604800' : 'no-cache') };
    if (status === 200 && req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); res.end(); return true; }
    let body = entry.body;
    if (entry.compressible && body.length > 900) {
      const accept = String(req.headers['accept-encoding'] ?? '');
      const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
      if (encoding) {
        if (!entry.packed.has(encoding)) entry.packed.set(encoding, encoding === 'br' ? await brotli(entry.body, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: demo ? 4 : 9 } }) : await gz(entry.body));
        body = entry.packed.get(encoding);
        headers['Content-Encoding'] = encoding;
      }
    }
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }
  /** השלד של האתר: לא נשמר בדפדפן (no-store), כדי שגרסה חדשה של האתר תגיע מיד */
  const sendShell = (req, res) => sendFile(req, res, '/site/index.html', { cache: 'no-store' });

  // כתובות של טפסים (‎/rishum, ‎/hamlatza וכל טופס אחר): נשמרות לכמה שניות, כדי שסריקה של כתובות לא תגיע למסד בכל בקשה
  let slugs = { at: 0, set: new Set() };
  async function isFormPath(pathname) {
    if (!/^\/[a-z0-9][a-z0-9-]{0,39}$/.test(pathname)) return false;
    if (Date.now() - slugs.at > 15_000) slugs = { at: Date.now(), set: new Set((await db.query('SELECT slug FROM adm_forms')).rows.map(r => r.slug)) };
    return slugs.set.has(pathname.slice(1));
  }

  // ===== תשובות =====
  async function send(req, res, status, payload) {
    let body = Buffer.from(JSON.stringify(payload ?? {}));
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', Vary: 'Accept-Encoding' };
    if (body.length > 1200) {
      const accept = String(req.headers['accept-encoding'] ?? '');
      const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
      if (encoding) { body = encoding === 'br' ? await brotli(body, { params: { [zlibConst.BROTLI_PARAM_QUALITY]: 4 } }) : await gz(body); headers['Content-Encoding'] = encoding; }
    }
    res.writeHead(status, headers);
    res.end(body);
  }
  // the visitor's address: from the portal app when the request came through it (round 21), else the last entry Heroku added
  const ipOf = req => viaPortal(req)?.ip || (req.headers['x-forwarded-for']?.split(',').pop() ?? req.socket?.remoteAddress ?? '').trim();
  const cookies = req => Object.fromEntries(String(req.headers.cookie ?? '').split(';').map(c => c.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, v.join('=')]));
  /** הכתובת של האתר כפי שהגולש רואה אותה: לבדיקת Origin ולקישורים שנשלחים אליו */
  const baseOf = req => (demo ? `http://${req.headers.host}` : ctx.publicBase(req));

  /** גוף הבקשה, עם תקרת גודל שנבדקת עוד לפני הקריאה (לפי Content-Length) וגם תוך כדי */
  async function readBody(req, limit) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) throw fail(413, TEXT.tooBig);
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw fail(413, TEXT.tooBig);
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) throw fail(415, TEXT.badRequest);
    let value;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail(400, TEXT.badRequest); }
    if (!plain(value)) throw fail(400, TEXT.badRequest);
    return value;
  }

  // ===== חיבור =====
  async function sessionOf(req) {
    const key = cookies(req)[cookieName];
    if (!key || key.length > 80) return null;
    const hash = sha256(key);
    const row = (await db.query('SELECT * FROM adm_sessions WHERE key_hash = $1', [hash])).rows[0];
    const t = now();
    if (!row || new Date(row.expires_at) <= t) return null;
    let invite = null;
    if (row.contact_kind === 'invite') {
      invite = (await db.query('SELECT * FROM adm_invites WHERE id = $1', [row.invite_id])).rows[0];
      if (!invite || invite.revoked_at || new Date(invite.expires_at) <= t) return null;
    }
    const renew = t.getTime() - new Date(row.last_seen_at).getTime() > 10 * MIN;
    if (renew) await db.query('UPDATE adm_sessions SET last_seen_at = $2, expires_at = $3 WHERE key_hash = $1', [hash, t, new Date(t.getTime() + SESSION_MS)]);
    return { hash, key, kind: row.contact_kind, value: row.contact_value, inviteId: row.invite_id, invite, renew: renew && t.getTime() - new Date(row.last_seen_at).getTime() > DAY };
  }
  /** חיבור חדש (אחרי אימות בקוד או פתיחת קישור). חיבור קודם של אותו דפדפן נסגר. */
  async function startSession(req, res, kind, value, inviteId = null) {
    const old = cookies(req)[cookieName];
    if (old && old.length <= 80) await db.query('DELETE FROM adm_sessions WHERE key_hash = $1', [sha256(old)]);
    const key = newId(32);
    const t = now();
    await db.query('INSERT INTO adm_sessions (key_hash, contact_kind, contact_value, invite_id, created_at, last_seen_at, expires_at) VALUES ($1,$2,$3,$4,$5,$5,$6)',
      [sha256(key), kind, value, inviteId, t, new Date(t.getTime() + SESSION_MS)]);
    res.setHeader('Set-Cookie', cookieOf(key));
    const invite = inviteId ? (await db.query('SELECT * FROM adm_invites WHERE id = $1', [inviteId])).rows[0] : null;
    return { hash: sha256(key), key, kind, value, inviteId, invite };
  }
  const sessionOut = async session => (!session ? null : session.kind === 'invite'
    ? { kind: 'invite', masked: (await db.query('SELECT name FROM adm_recommenders WHERE id = $1', [session.invite?.recommender_id ?? ''])).rows[0]?.name ?? '' }
    : { kind: session.kind, masked: maskContact(session.kind, session.value) });

  /** האם הטופס שייך לחיבור: פרט הקשר של החיבור מאומת בו (או, בהזמנה של ממליץ: הטופס נוצר מההזמנה הזו) */
  const owns = (session, row) => (session.kind === 'invite' ? !!row.invite_id && row.invite_id === session.inviteId
    : (row.contacts ?? []).some(c => c.kind === session.kind && c.value === session.value && c.verifiedAt));
  /** הטופס של החיבור, או 404. טופס של אדם אחר נענה בדיוק כמו טופס שלא קיים. */
  async function ownSubmission(q, session, id, { lock = false } = {}) {
    if (!session) throw fail(401, TEXT.noSession);
    if (typeof id !== 'string' || !/^sub-[\w-]{6,40}$/.test(id)) throw fail(404, TEXT.noForm);
    const row = (await q.query(`SELECT * FROM adm_submissions WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
    if (!row || row.status === 'withdrawn' || !owns(session, row)) throw fail(404, TEXT.noForm);
    return row;
  }
  const alreadyOut = row => ({ id: row.id, submittedAt: row.submitted_at, name: studentName(row.ident) });
  /** המועמדים שהחיבור "שלהם": יש להם שאלון שנשלח, ופרט הקשר של החיבור מאומת בו (אחרי מיזוג: המועמד שאליו מוזג). הורה של שני אחים: שניהם. */
  async function ownedApplicants(session) {
    const out = new Map();
    if (!session || session.kind === 'invite') return out;
    const rows = (await db.query(`SELECT s.applicant_id, s.contacts, s.invite_id FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id
      WHERE s.status = 'submitted' AND f.kind = 'applicant' AND s.applicant_id IS NOT NULL AND s.contacts @> $1::jsonb`,
      [JSON.stringify([{ kind: session.kind, value: session.value }])])).rows.filter(r => owns(session, r));
    for (const id of new Set(rows.map(r => r.applicant_id))) {
      const a = await applicantOf(id);
      if (a && !a.mergedInto) out.set(a.id, a);
    }
    return out;
  }

  // ===== בדיקת "אני לא רובוט" =====
  // round 21: ALTCHA from this server (src/altcha.mjs), as in the sign-in of the system and of the portal: nothing from another
  // site, so a filtered line (NetFree, Rimon) is not blocked, and there is no way around it. The answer travels in botToken.
  async function botGate(action, body, ip) {
    if (!(await ctx.altchaOn?.())) return;
    const v = ctx.altcha.verify(body.botToken);
    const r = v.ok ? { ok: true } : { ok: false, reason: v.reason };
    if (r.outage) {
      if (onceEvery('adm-bot-outage')) await recordFault(db, { kind: 'admissions', severity: 'warn', summary: 'האתר הציבורי: בדיקת "אני לא רובוט" של Cloudflare לא הייתה זמינה. הבקשות הותרו בלעדיה (מגבלות הקצב עדיין חלות).', details: { action } });
      return;
    }
    if (r.ok) return;
    const code = errorCode(403);
    if (ctx.throttle.firstBlock(`admbot:${ip}`, 60)) audit(db, { action: 'auth.bot_failed', entity: 'auth', entityId: 'bot-check', after: { kind: 'bot-check', route: `talmidim:${action}`, reason: r.reason, ip, code } }).catch(() => {});
    throw fail(403, r.reason === 'missing' ? 'בדיקת האבטחה (אני לא רובוט) עוד לא הסתיימה. חכה רגע ונסה שוב.' : 'בדיקת האבטחה (אני לא רובוט) נכשלה. רענן את הדף ונסה שוב.', { code, botCheck: true });
  }

  // ===== קודי אימות =====
  const smsIsraelOn = () => demo || !!ctx.transports?.smsIsrael;
  // round 22 (src/wa-codes.mjs): the one switch "קודי אימות גם בוואטסאפ" (and a template the server can send). On: a phone gets the
  // code by SMS and by WhatsApp together, with no choice (a number SMS does not reach: WhatsApp only). Off: no WhatsApp at all.
  const waOn = async () => !!(await ctx.waCodes?.());
  /**
   * התקרה היומית של הודעות SMS מהאתר (קודים וקישורים), לכל המספרים יחד. נספרת במסד, ולכן שורדת הפעלה מחדש.
   * round 22: also the portal's codes sent from here by SMS to an Israeli number (portal_activity, action code-sms).
   */
  async function smsCap(settings, t) {
    const since = new Date(t.getTime() - DAY);
    const sent = (await db.query(`SELECT (SELECT count(*)::int FROM adm_codes WHERE channel = 'sms' AND created_at > $1)
      + (SELECT count(*)::int FROM adm_links WHERE purpose = 'resume' AND contact_kind = 'phone' AND created_at > $1)
      + (SELECT count(*)::int FROM portal_activity WHERE action = 'code-sms' AND at > $1) AS n`, [since])).rows[0].n;
    if (sent < Number(settings.smsDailyCap ?? 0)) return;
    if (onceEvery('adm-sms-cap', 60 * MIN)) recordFault(db, { kind: 'admissions', severity: 'warn', summary: 'התקרה היומית של הודעות SMS (האתר הציבורי, וקודי האזור האישי למספרים ישראליים) הושגה. קודים וקישורים ב־SMS לא נשלחים עד שהיא מתפנה (אפשר להגדיל אותה בהגדרות קבלת התלמידים).', details: { cap: settings.smsDailyCap, sent } }).catch(() => {});
    throw fail(429, 'כרגע אי אפשר לשלוח SMS. אפשר להשתמש בכתובת מייל, או לנסות שוב מאוחר יותר.');
  }
  /** בדיקת קוד וסימונו כמשומש בפעולה אטומית אחת: שתי בקשות במקביל לא יעברו שתיהן. קוד שגוי נספר (5 ניסיונות לקוד). */
  async function consumeCode(kind, target, code, ip) {
    await ctx.guard.gate('adm-code', [`admvip:${ip}`, `admv:${target}`], { ip, ident: target });
    const guess = String(code ?? '').replace(/\s/g, '');
    const t = now();
    const ok = /^\d{6}$/.test(guess) && await db.tx(async q => {
      const row = (await q.query('SELECT * FROM adm_codes WHERE kind = $1 AND target = $2 AND used_at IS NULL AND expires_at > $3 ORDER BY id DESC LIMIT 1 FOR UPDATE', [kind, target, t])).rows[0];
      if (!row || row.attempts >= CODE_MAX_ATTEMPTS) return false;
      if (row.code_hash !== sha256(`${target}:${guess}`)) { await q.query('UPDATE adm_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]); return false; }
      const used = await q.query('UPDATE adm_codes SET used_at = $2 WHERE id = $1 AND used_at IS NULL AND attempts < $3 RETURNING id', [row.id, t, CODE_MAX_ATTEMPTS]);
      return used.rows.length > 0;
    });
    if (!ok) {
      await ctx.guard.failed('adm-code', [[`admvip:${ip}`, RULES.codeIp], [`admv:${target}`, RULES.code]], { ip, reason: 'wrong-code' });
      throw fail(401, TEXT.wrongCode);
    }
    ctx.guard.success(`admv:${target}`);
  }

  // ===== טפסים =====
  async function publishedForm(slug) {
    const form = typeof slug === 'string' && slug.length <= 60 ? await formBySlug(db, slug) : null;
    return form?.published && form.version > 0 ? form : null;
  }
  const closedError = form => fail(409, formSettings(form).closedText || TEXT.closed, { closed: true });
  /** ההגדרה שלפיה הטופס נבדק ומוצג: טיוטה לפי הגרסה שפורסמה עכשיו, טופס שנשלח לפי הגרסה שבה נשלח */
  const definitionOf = async (row, form) => (row.status === 'draft' ? form?.published : await definitionFor(db, row.form_id, row.form_version));

  /** מה שהממלא רואה מהטופס שלו */
  async function submissionView(session, row, form, { full = false } = {}) {
    const def = await definitionOf(row, form);
    if (!def) return null;
    const draft = row.status === 'draft';
    const answers = readAnswers(cipher, row, { secrets: draft });       // תשובות רגישות חוזרות לממלא רק בטיוטה, כדי שיוכל להמשיך
    const { missing } = validateAnswers(def, answers, { partial: true });
    const st = formSettings(form);
    let applicant = null;
    if (!draft && row.applicant_id && form.kind === 'applicant') applicant = await applicantOf(row.applicant_id);
    const requests = applicant ? openRequests(applicant).map(r => ({ id: r.id, text: String(r.text ?? ''), at: r.at ?? null,
      items: (r.items ?? []).map(id => itemById(def, id)).filter(i => i && !i.off).map(i => ({ id: i.id, label: i.label, answered: (r.answered ?? []).includes(i.id) })) })) : [];
    const editable = draft ? null : [...editableItems(def, answers, st.editAfter, applicant ? applicant.requests : [])];
    const out = { id: row.id, slug: form.slug, kind: form.kind, title: form.title, status: row.status, name: studentName(row.ident), open: !!form.isOpen,
      updatedAt: row.updated_at, submittedAt: row.submitted_at, missing: missing.map(id => ({ id, label: itemById(def, id)?.label ?? '' })),
      contacts: (row.contacts ?? []).filter(c => c.verifiedAt).map(c => ({ kind: c.kind, value: c.value })), requests, editable, editAfter: st.editAfter,
      forApplicant: session.kind === 'invite' ? row.applicant_id : null };
    if (!full) return out;
    const fileIds = inputItems(def).filter(i => typeOf(i)?.upload).flatMap(i => (Array.isArray(answers[i.id]) ? answers[i.id] : []));
    const fileRows = fileIds.length ? (await db.query('SELECT id, question_id, filename, mime, size FROM adm_files WHERE submission_id = $1 AND id = ANY($2)', [row.id, fileIds])).rows : [];
    return { ...out, version: draft ? form.version : row.form_version, definition: publicDefinition(def), settings: st, answers,
      files: fileRows.map(f => ({ id: f.id, itemId: f.question_id, filename: f.filename, mime: f.mime, size: f.size })) };
  }
  /** המועמד שאליו הטופס משויך (אחרי מיזוג: המועמד שאליו מוזג) */
  async function applicantOf(id) {
    let a = null;
    for (let i = 0; i < 5 && id; i++) {
      a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]);
      if (!a?.mergedInto) break;
      id = a.mergedInto;
    }
    return a;
  }
  /** מצב התיק, כפי שמותר להציג למועמד עצמו: מה התקבל ומה חסר. בלי דרגה, בלי הערות ובלי תוכן ההמלצה. ההחלטה רק כשההגדרה מתירה. */
  async function fileStatus(applicant, settings) {
    const facts = await applicantFacts(db, applicant.id);
    const wantsOffice = ['office', 'both'].includes(applicant.track);
    const out = { no: applicant.no, questionnaireAt: facts.firstSubmittedAt, recommendation: facts.recommendations > 0, verified: facts.verified,
      photo: !!applicant.photoFile, office: wantsOffice || facts.office ? facts.office : null, answers: applicant.missing.includes('answers'), requests: openRequests(applicant).length };
    // ההחלטה רק כשההגדרה מתירה. התנאים מוצגים תמיד, בחלק משלהם (conditionsOut).
    if (settings.showDecisionToApplicant && applicant.decision) out.decision = { key: applicant.decision, label: decisionLabel(applicant.decision) };
    return out;
  }
  async function mineOf(session) {
    const contact = await sessionOut(session);
    if (session.kind === 'invite') return { contact, invite: true, items: [] };
    const settings = await admSettings(db);
    const rows = (await db.query(`SELECT * FROM adm_submissions WHERE status IN ('draft', 'submitted') AND contacts @> $1::jsonb ORDER BY updated_at DESC LIMIT 40`,
      [JSON.stringify([{ kind: session.kind, value: session.value }])])).rows.filter(r => owns(session, r));
    const forms = new Map();
    const items = [];
    const shown = new Set();
    for (const row of rows) {
      if (!forms.has(row.form_id)) forms.set(row.form_id, await formById(db, row.form_id));
      const form = forms.get(row.form_id);
      const view = form && await submissionView(session, row, form);
      if (!view) continue;
      // מצב התיק והתנאים לחתימה מוצגים פעם אחת לכל מועמד (גם אם מילא שני שאלונים), ורק בשאלון של מועמד: ממליץ לא רואה את התיק של התלמיד
      if (row.status === 'submitted' && form.kind === 'applicant' && row.applicant_id) {
        const applicant = await applicantOf(row.applicant_id);
        if (applicant && !shown.has(applicant.id)) {
          shown.add(applicant.id);
          if (settings.showStatusToApplicant) view.file = await fileStatus(applicant, settings);
          const conditions = conditionsOut(applicant);
          if (conditions.length) view.conditions = { applicantId: applicant.id, items: conditions };
        }
      }
      view.canMessage = row.status === 'submitted' && form.kind === 'applicant' && !!row.applicant_id;
      items.push(view);
    }
    return { contact, invite: false, items, season: { id: settings.season, title: seasonTitle(settings, settings.season) } };
  }

  // ===== הנתיבים של ‎/api/apply/*‎ =====
  // session: חובה חיבור מאומת · answers / big: גוף גדול יותר, ורק לחיבור מאומת · bot: בדיקת "אני לא רובוט" (כשהיא מוגדרת)
  const API = {
    // round 21: the bot check's challenge, from this server (no session needed; never cached)
    'GET altcha': { run: async ({ res }) => { res.setHeader('Cache-Control', 'no-store'); return ctx.altcha.challenge(); } },
    'GET site': { run: async ({ session }) => {
      const settings = await admSettings(db);
      const forms = (await db.query('SELECT * FROM adm_forms WHERE published IS NOT NULL AND version > 0 ORDER BY created_at, id')).rows.map(formOut);
      return { title: SITE_TITLE, season: { id: settings.season, title: seasonTitle(settings, settings.season) },
        forms: forms.map(f => ({ slug: f.slug, kind: f.kind, title: f.title, open: !!f.isOpen, closedText: formSettings(f).closedText })),
        bot: { altcha: !!(await ctx.altchaOn?.()) },
        channels: { sms: true, smsIsrael: smsIsraelOn(), whatsapp: await waOn(), email: true }, session: await sessionOut(session), demo,
        mode: publicSiteMode(settings, demo), staffOnly: publicSiteMode(settings, demo) === 'staff', pilotOnly: publicSiteMode(settings, demo) === 'pilot',
        maintenance: publicSiteMode(settings, demo) === 'maintenance', maintenanceText: TEXT.maintenance };
    } },

    // הגדרת הטופס שפורסמה. עם preview: הטיוטה שבבונה השאלות, לצפייה בלבד (האסימון לא פותח חיבור, ושום נתיב כתיבה לא מקבל אותו).
    'GET form': { run: async ({ query, ip }) => {
      const preview = query.get('preview');
      if (preview != null) {
        await ctx.guard.gate('adm-link', [`admtok:${ip}`], { ip });
        const link = /^[\w-]{20,100}$/.test(preview) ? (await db.query("SELECT * FROM adm_links WHERE token_hash = $1 AND purpose = 'preview' AND expires_at > $2", [sha256(preview), now()])).rows[0] : null;
        const form = link?.form_id ? await formById(db, link.form_id) : null;
        if (!form) { await ctx.guard.failed('adm-link', [[`admtok:${ip}`, RULES.tokenIp]], { ip, reason: 'bad-preview' }); throw fail(404, TEXT.badLink, { expired: true }); }
        return { preview: true, slug: form.slug, kind: form.kind, title: form.title, version: form.version, open: true, closedText: '', settings: formSettings(form), definition: publicDefinition(form.draft) };
      }
      const form = typeof query.get('slug') === 'string' ? await formBySlug(db, query.get('slug').slice(0, 60)) : null;
      if (!form) throw fail(404, TEXT.noForm);
      const st = formSettings(form);
      if (!form.published || !form.version) throw fail(404, TEXT.notPublished, { notPublished: true });
      return { slug: form.slug, kind: form.kind, title: form.title, version: form.version, open: !!form.isOpen, closedText: st.closedText, settings: st, definition: publicDefinition(form.published) };
    } },

    'POST code/request': { bot: 'adm-code', run: async ({ body, ip }) => {
      const { kind, target } = normTarget(body.kind, body.value);
      await accessGate(kind, target);
      // channel: email for an address; for a phone sms (whatsapp from an older page; auto from this site with the switch on)
      const asked = body.channel ?? null;
      if (asked != null && (kind === 'email' ? asked !== 'email' : !['sms', 'whatsapp', 'auto'].includes(asked))) throw fail(400, TEXT.badRequest);
      const wa = kind === 'phone' && await waOn();
      const israelNoSms = kind === 'phone' && target.startsWith('+972') && !smsIsraelOn();
      if (kind === 'phone' && !wa) {
        if (asked === 'whatsapp') throw fail(400, 'קוד בוואטסאפ אינו זמין כרגע. אפשר לקבל את הקוד ב־SMS או במייל.');
        if (israelNoSms) throw fail(400, 'למספר ישראלי אי אפשר לשלוח קוד ב־SMS כרגע. אפשר לאמת כתובת מייל.');
      }
      await rate('adm-code-send', `admip:${ip}`, RATES.codeSendIp, { ip, ident: target });
      await rate('adm-code-send', `adm:${target}`, RATES.codeSend, { ip, ident: target });
      await rate('adm-code-send', `admday:${target}`, RATES.codeSendDay, { ip, ident: target });
      const t = now();
      // the switch on: SMS and WhatsApp (SMS only where it reaches and may go); off: SMS, or the address
      let channels = kind === 'email' ? ['email'] : wa ? codeChannels(target, { sms: !israelNoSms }) : ['sms'];
      if (channels.includes('sms')) {
        try { await smsCap(await admSettings(db), t); } catch (error) {
          // with the switch on the daily SMS cap stops only the SMS: the code still goes by WhatsApp
          if (!wa || error.status !== 429) throw error;
          channels = channels.filter(c => c !== 'sms');
        }
      }
      const code = newCode();
      // one code for every channel; the row says SMS when an SMS is part of it (the daily SMS cap counts those)
      await db.query('INSERT INTO adm_codes (kind, target, channel, code_hash, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [kind, target, channels.includes('sms') ? 'sms' : channels[0], sha256(`${target}:${code}`), new Date(t.getTime() + CODE_TTL_MS), t]);
      // השליחה ברקע: התשובה זהה תמיד וחוזרת מיד, וכישלון נרשם ברשימת התקלות (בלי המספר או הכתובת המלאים).
      // כל ערוץ לחוד: SMS שנכשל לא עוצר את הוואטסאפ, וההפך.
      if (ctx.sendCode) {
        sendEach(channels, ch => ctx.sendCode(kind === 'email' ? { email: target } : { phone: target }, ch, code), (ch, error) => {
          console.error('admission code not sent', ch, error?.message);
          recordFault(db, { kind: 'admissions', severity: 'warn', summary: ch === 'sms' ? 'האתר הציבורי: קוד אימות ב־SMS לא נשלח' : ch === 'whatsapp' ? 'האתר הציבורי: קוד אימות בוואטסאפ לא נשלח' : 'האתר הציבורי: קוד אימות במייל לא נשלח',
            details: { channel: ch, also: channels.filter(c => c !== ch), to: maskContact(kind, target), reason: String(error?.message ?? '').slice(0, 200) } }).catch(() => {});
        }).catch(() => {});
      } else if (!demo && onceEvery('adm-no-sender')) recordFault(db, { kind: 'admissions', severity: 'error', summary: 'האתר הציבורי: שליחת קודי אימות לא הוגדרה', details: { channels } }).catch(() => {});
      // via: how this code went (the site says "ב־SMS ובוואטסאפ" or "בוואטסאפ")
      const out = kind === 'phone' ? { sent: true, via: channels } : { sent: true };
      return demo ? { ...out, demoCode: code } : out;
    } },

    'POST code/verify': { run: async ({ body, ip, req, res }) => {
      const { kind, target } = normTarget(body.kind, body.value);
      await accessGate(kind, target);
      await consumeCode(kind, target, body.code, ip);
      const session = await startSession(req, res, kind, target);
      return { ok: true, mine: await mineOf(session) };
    } },

    'GET mine': { session: true, run: ({ session }) => mineOf(session) },

    // טופס אחד של החיבור, עם ההגדרה והתשובות: להמשך מילוי, לצפייה במה שנשלח, ולהשלמה
    'GET submission': { session: true, run: async ({ session, query }) => {
      const row = await ownSubmission(db, session, query.get('id'));
      const view = await submissionView(session, row, await formById(db, row.form_id), { full: true });
      if (!view) throw fail(404, TEXT.noForm);
      return view;
    } },

    // טיוטה: יצירה או המשך (בלי id), ושמירה (עם id). טיוטה פתוחה אחת לכל טופס ולכל פרט קשר; מי שכבר שלח מקבל already במקום טופס שני.
    'POST draft': { session: true, answers: true, run: async ({ body, session, ip }) => {
      const answers = plain(body.answers);
      const settings = await admSettings(db);
      const t = now();
      let form, id = null, resumed = false;
      if (body.id) {
        const row = await ownSubmission(db, session, body.id);
        if (row.status === 'submitted') return { already: alreadyOut(row) };
        form = await formById(db, row.form_id);
        id = row.id;
      } else {
        form = await publishedForm(body.slug);
        if (!form) throw fail(404, TEXT.notPublished, { notPublished: true });
        if (!form.isOpen) throw closedError(form);
        const invited = session.kind === 'invite';
        if (invited && (form.kind !== 'recommendation' || typeof body.forApplicant !== 'string' || !(session.invite.applicant_ids ?? []).includes(body.forApplicant))) throw fail(404, TEXT.noForm);
        const made = await db.tx(async q => {
          await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`admdraft:${form.id}:${session.kind}:${session.value}:${invited ? body.forApplicant : ''}`]);
          const rows = (invited
            ? await q.query("SELECT * FROM adm_submissions WHERE form_id = $1 AND invite_id = $2 AND applicant_id = $3 AND status IN ('draft', 'submitted') ORDER BY created_at DESC", [form.id, session.inviteId, body.forApplicant])
            : await q.query("SELECT * FROM adm_submissions WHERE form_id = $1 AND season = $2 AND status IN ('draft', 'submitted') AND contacts @> $3::jsonb ORDER BY created_at DESC",
              [form.id, settings.season, JSON.stringify([{ kind: session.kind, value: session.value }])])).rows.filter(r => owns(session, r));
          const another = body.another === true && !invited;
          const sent = rows.find(r => r.status === 'submitted');
          // ממליץ (בלי הזמנה) שולח הרבה המלצות, אחת לכל תלמיד; בכל טופס אחר, מי שכבר שלח מופנה לטופס שלו
          if (sent && !another && (invited || form.kind !== 'recommendation')) return { already: alreadyOut(sent) };
          const open = rows.find(r => r.status === 'draft');
          if (open && !another) return { row: open, resumed: true };
          if (!invited && form.kind !== 'recommendation' && rows.length >= MAX_FORMS) throw fail(409, 'כבר יש כמה טפסים לפרט הקשר הזה. אפשר להמשיך אותם באזור האישי.');
          // בתוך טרנזקציה בודקים את המכסה ישירות (guard.rate כותב ליומן בחיבור אחר, וזה נתקע ב־PGlite)
          const quota = ctx.throttle.rate(`admnew:${session.hash.slice(0, 16)}`, RATES.draftNew);
          if (!quota.ok) throw fail(429, 'נפתחו יותר מדי טפסים חדשים בזמן קצר. נסה שוב מאוחר יותר.', { retryAfter: quota.retryAfter });
          const row = await createSubmission(q, { form, season: settings.season, source: invited ? 'invite' : 'public', inviteId: invited ? session.inviteId : null,
            recommenderId: invited ? session.invite.recommender_id ?? null : null, applicantId: invited ? body.forApplicant : null });
          if (!invited) await markVerified(q, row.id, session.kind, session.value, 'session', t);
          else {
            // ההזמנה נשלחה לטלפון או למייל של הממליץ: מי שפתח אותה הוכיח שהם בידיו
            const sentTo = (await q.query("SELECT contact_kind, contact_value FROM adm_links WHERE purpose = 'invite' AND invite_id = $1 AND contact_value IS NOT NULL ORDER BY created_at DESC LIMIT 1", [session.inviteId])).rows[0];
            if (sentTo && ['phone', 'email'].includes(sentTo.contact_kind)) await markVerified(q, row.id, sentTo.contact_kind, sentTo.contact_value, 'link', t);
          }
          return { row, resumed: false };
        });
        if (made.already) return { already: made.already };
        id = made.row.id;
        resumed = made.resumed;
      }
      if (!form?.published) throw closedError(form);
      const def = form.published;
      // טיוטה שנמצאה (המשך ממכשיר אחר), או בקשה בלי תשובות: התשובות השמורות חוזרות לדפדפן, ושום דבר לא נדרס
      const echo = resumed || !answers;
      const saved = await db.tx(async q => {
        const row = (await q.query('SELECT * FROM adm_submissions WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (row.status !== 'draft') return { already: alreadyOut(row) };
        if (row.form_version !== form.version) await q.query('UPDATE adm_submissions SET form_version = $2 WHERE id = $1', [id, form.version]);
        if (echo) { const current = readAnswers(cipher, row); return { ...validateAnswers(def, current, { partial: true }), answers: current, row }; }
        return { ...(await storeAnswers(q, cipher, row, def, answers, { partial: true, settings })), row };
      });
      if (saved.already) return { already: saved.already };
      return { id, resumed, version: form.version, missing: saved.missing, errors: saved.errors, savedAt: t.toISOString(),
        contacts: (saved.row.contacts ?? []).filter(c => c.verifiedAt).map(c => ({ kind: c.kind, value: c.value })), ...(echo ? { answers: saved.answers } : {}) };
    } },

    // העלאת קובץ או תמונה: רק חיבור מאומת, רק לטופס שלו, והסוג נקבע לפי תוכן הקובץ עצמו
    'POST upload': { session: true, big: true, run: async ({ body, session, ip }) => {
      const row0 = await ownSubmission(db, session, body.id);
      const form = await formById(db, row0.form_id);
      const def = await definitionOf(row0, form);
      const item = def && itemById(def, String(body.itemId ?? ''));
      if (!item || item.off || !typeOf(item)?.upload) throw fail(400, TEXT.badRequest);
      const photo = item.type === 'photo';
      await rate('adm-upload', `admup:${session.hash.slice(0, 16)}`, RATES.uploadSession, { ip });
      await rate('adm-upload', `admupip:${ip}`, RATES.uploadIp, { ip });
      const file = fileFromDataUrl(body.dataUrl, { accept: photo ? 'image' : item.accept ?? 'any', maxBytes: photo ? FILE_LIMITS.photo : FILE_LIMITS.file });
      const max = Math.min(item.maxFiles || (photo ? 1 : 3), LIMITS.files);
      const settings = await admSettings(db);
      return db.tx(async q => {
        const row = (await q.query('SELECT * FROM adm_submissions WHERE id = $1 FOR UPDATE', [row0.id])).rows[0];
        const answers = readAnswers(cipher, row);
        const draft = row.status === 'draft';
        if (!draft) {
          const requests = row.applicant_id && form.kind === 'applicant' ? (await q.query('SELECT requests FROM adm_applicants WHERE id = $1', [row.applicant_id])).rows[0]?.requests ?? [] : [];
          if (!editableItems(def, answers, formSettings(form).editAfter, requests).has(item.id)) throw fail(403, 'אי אפשר לשנות את התשובה הזו אחרי שהטופס נשלח');
        }
        const kept = Array.isArray(answers[item.id]) ? answers[item.id] : [];
        const used = new Set(inputItems(def).filter(i => typeOf(i)?.upload).flatMap(i => (Array.isArray(answers[i.id]) ? answers[i.id] : [])));
        const mine = (await q.query('SELECT id, question_id, created_at FROM adm_files WHERE submission_id = $1', [row.id])).rows;
        // קובץ שהוחלף נמחק (כך החלפת תמונה לא ממלאת את המכסה), וגם קובץ שהועלה ולא נכנס לשום תשובה:
        // בטיוטה מיד; בטופס שנשלח (שם קובץ ממתין לשמירת ההשלמה) רק של שאלה עם קובץ אחד, או כזה שננטש לפני יותר משעה
        const hourAgo = now().getTime() - 60 * MIN;
        const stale = mine.filter(f => (f.question_id === item.id && max === 1 && (draft || !used.has(f.id)))
          || (!used.has(f.id) && (draft || new Date(f.created_at).getTime() < hourAgo))).map(f => f.id);
        if (stale.length) await q.query('DELETE FROM adm_files WHERE submission_id = $1 AND id = ANY($2)', [row.id, stale]);
        const list = kept.filter(x => !stale.includes(x));
        if (list.length >= max && max > 1) throw fail(409, `אפשר לצרף עד ${max} קבצים. כדי להוסיף קובץ צריך להסיר אחד.`);
        if (mine.length - stale.length >= MAX_FILES) throw fail(409, `אפשר לצרף עד ${MAX_FILES} קבצים לטופס`);
        const saved = await saveFile(q, { kind: photo ? 'photo' : 'answer', submissionId: row.id, questionId: item.id, filename: String(body.filename ?? '').slice(0, 200), mime: file.mime, bytes: file.bytes });
        // בטיוטה הקובץ נכנס לתשובה מיד. בטופס שנשלח הוא ממתין לשמירת ההשלמה (complete), שם השינוי גם נרשם בתיק.
        const value = max === 1 ? [saved.id] : [...list, saved.id];
        const stored = draft ? await storeAnswers(q, cipher, row, def, { [item.id]: value }, { partial: true, keepOthers: true, settings }) : null;
        return { file: { id: saved.id, itemId: item.id, filename: saved.filename, mime: saved.mime, size: saved.size }, value, ...(stored ? { missing: stored.missing } : {}) };
      });
    } },

    'POST file/remove': { session: true, run: async ({ body, session }) => {
      const row0 = await ownSubmission(db, session, body.id);
      if (row0.status !== 'draft') throw fail(403, 'אי אפשר להסיר קובץ אחרי שהטופס נשלח');
      const form = await formById(db, row0.form_id);
      const settings = await admSettings(db);
      return db.tx(async q => {
        const row = (await q.query('SELECT * FROM adm_submissions WHERE id = $1 FOR UPDATE', [row0.id])).rows[0];
        const gone = (await q.query('DELETE FROM adm_files WHERE submission_id = $1 AND id = $2 RETURNING question_id', [row.id, String(body.fileId ?? '')])).rows[0];
        if (!gone) throw fail(404, 'הקובץ לא נמצא');
        const answers = readAnswers(cipher, row);
        const list = (Array.isArray(answers[gone.question_id]) ? answers[gone.question_id] : []).filter(x => x !== body.fileId);
        if (form?.published && itemById(form.published, gone.question_id)) await storeAnswers(q, cipher, row, form.published, { [gone.question_id]: list }, { partial: true, keepOthers: true, settings });
        return { ok: true, itemId: gone.question_id, value: list };
      });
    } },

    // קובץ של הטופס של החיבור בלבד. קובץ של אחר וקובץ שלא קיים נענים אותו דבר.
    'GET file': { session: true, run: async ({ session, query }) => {
      const id = query.get('id');
      const file = typeof id === 'string' && /^f-[\w-]{6,40}$/.test(id) ? await readFile(db, id) : null;
      if (!file?.submissionId) throw fail(404, 'הקובץ לא נמצא');
      try { await ownSubmission(db, session, file.submissionId); } catch { throw fail(404, 'הקובץ לא נמצא'); }
      return { raw: file.bytes, type: file.mime, filename: file.filename };
    } },

    // שליחת הטופס: בדיקה מלאה, ולפחות פרט קשר אחד מאומת (אלא אם הטופס הוגדר בלי אימות)
    'POST submit': { answers: true, bot: 'adm-submit', run: async ({ body, session, ip }) => {
      await rate('adm-submit', `admsub:${ip}`, RATES.submitIp, { ip });
      const settings = await admSettings(db);
      const t = now();
      let id = body.id, form;
      if (!id) {
        // טופס שהוגדר "בלי אימות": נשלח בבקשה אחת, בלי חיבור ובלי טיוטה בשרת (וגם בלי קבצים)
        form = await publishedForm(body.slug);
        if (!form) throw fail(404, TEXT.notPublished, { notPublished: true });
        if (formSettings(form).verify !== 'none') throw fail(401, TEXT.noSession);
        if (!form.isOpen) throw closedError(form);
        id = await db.tx(async q => {
          const row = await createSubmission(q, { form, season: settings.season, source: 'public' });
          const r = await storeAnswers(q, cipher, row, form.published, plain(body.answers) ?? {}, { settings });
          if (Object.keys(r.errors).length) throw fail(400, 'יש שאלות שצריך לתקן או להשלים', { errors: r.errors, missing: r.missing });     // הטרנזקציה מתבטלת: לא נשאר טופס חלקי
          await q.query("UPDATE adm_submissions SET status = 'submitted', submitted_at = $2, updated_at = $2 WHERE id = $1", [row.id, t]);
          return row.id;
        });
      } else {
        const row0 = await ownSubmission(db, session, id);
        form = await formById(db, row0.form_id);
        if (!form?.published) throw closedError(form);
        const done = { title: form.published.done?.title || 'הטופס התקבל', text: form.published.done?.text || '' };
        if (row0.status === 'submitted') return { ok: true, repeated: true, id, done };       // לחיצה כפולה: אותה תשובה, בלי טופס שני
        if (!form.isOpen) throw closedError(form);
        const result = await db.tx(async q => {
          const row = (await q.query('SELECT * FROM adm_submissions WHERE id = $1 FOR UPDATE', [id])).rows[0];
          if (row.status !== 'draft') return { repeated: true };
          if (row.form_version !== form.version) await q.query('UPDATE adm_submissions SET form_version = $2 WHERE id = $1', [id, form.version]);
          const r = await storeAnswers(q, cipher, row, form.published, plain(body.answers) ?? readAnswers(cipher, row), { settings });
          if (Object.keys(r.errors).length) return { errors: r.errors, missing: r.missing };
          if (formSettings(form).verify !== 'none' && session.kind !== 'invite' && !(row.contacts ?? []).some(c => c.verifiedAt)) return { unverified: true };
          await q.query("UPDATE adm_submissions SET status = 'submitted', submitted_at = $2, updated_at = $2 WHERE id = $1 AND status = 'draft'", [id, t]);
          return { ok: true };
        });
        if (result.repeated) return { ok: true, repeated: true, id, done };
        if (result.errors) throw fail(400, 'יש שאלות שצריך לתקן או להשלים', { errors: result.errors, missing: result.missing });
        if (result.unverified) throw fail(403, 'לפני השליחה צריך לאמת מספר טלפון או כתובת מייל');
      }
      // שיוך למועמד (או פתיחת תיק חדש). הטופס כבר שמור: תקלה כאן נרשמת, והממלא לא מתבקש לשלוח שוב.
      try {
        const linked = await ctx.match.linkSubmission(id);
        if (linked?.applicantId) await ctx.emit('submission.received', linked.applicantId, { submissionId: id, formKind: form.kind });
      } catch (error) {
        console.error('admissions link after submit', error);
        await recordFault(db, { kind: 'admissions', severity: 'error', summary: 'האתר הציבורי: טופס נשלח ונשמר, אבל השיוך למועמד נכשל', details: { submissionId: id, message: String(error.message ?? '').slice(0, 300) } });
      }
      return { ok: true, id, done: { title: form.published.done?.title || 'הטופס התקבל', text: form.published.done?.text || '' } };
    } },

    // אימות של טלפון או מייל נוסף שנכתב בטופס (הקוד מתבקש ב־code/request)
    'POST verify-contact': { session: true, run: async ({ body, session, ip }) => {
      const row0 = await ownSubmission(db, session, body.id);
      const { kind, target } = normTarget(body.kind, body.value);
      const form = await formById(db, row0.form_id);
      // בטופס המלצה מאמתים רק את פרטי הממליץ עצמו: פרט קשר מאומת פותח את הטופס למי שמחזיק בו, והמלצה לא מוצגת לתלמיד
      if (form?.kind === 'recommendation') {
        const def = await definitionOf(row0, form);
        if (!contactAnswers(def, readAnswers(cipher, row0), { recommenderOnly: true }).some(c => c.kind === kind && c.value === target)) throw fail(400, 'בטופס המלצה אפשר לאמת רק את הטלפון או המייל של הממליץ');
      }
      if ((row0.contacts ?? []).length >= MAX_CONTACTS && !(row0.contacts ?? []).some(c => c.kind === kind && c.value === target)) throw fail(409, 'כבר אומתו מספיק פרטי קשר בטופס הזה');
      await consumeCode(kind, target, body.code, ip);
      const t = now();
      const contacts = await db.tx(async q => {
        await markVerified(q, row0.id, kind, target, 'code', t);
        if (row0.applicant_id && row0.status === 'submitted') await logEvent(q, row0.applicant_id, 'contact.verified', { submissionId: row0.id, kind, contact: maskContact(kind, target) }, { actor: form?.kind === 'recommendation' ? 'recommender' : 'applicant' });
        return (await q.query('SELECT contacts FROM adm_submissions WHERE id = $1', [row0.id])).rows[0].contacts ?? [];
      });
      if (row0.applicant_id && row0.status === 'submitted') await recompute(db, row0.applicant_id, { now });
      return { ok: true, contacts: contacts.filter(c => c.verifiedAt).map(c => ({ kind: c.kind, value: c.value })) };
    } },

    // "שלח לי קישור להמשך": רק לטלפון או מייל שמופיע בטופס או שהוא פרט הקשר של החיבור. התשובה זהה תמיד.
    'POST link': { session: true, bot: 'adm-link', run: async ({ body, session, ip, req }) => {
      if (session.kind === 'invite') throw fail(400, 'אפשר לחזור בכל עת לקישור האישי שקיבלת');
      const { kind, target } = normTarget(body.kind, body.value);
      const row = body.id ? await ownSubmission(db, session, body.id) : null;
      const form = row ? await formById(db, row.form_id) : null;
      const def = row ? await definitionOf(row, form) : null;
      const allowed = [{ kind: session.kind, value: session.value }, ...(def ? contactAnswers(def, readAnswers(cipher, row), { recommenderOnly: form.kind === 'recommendation' }) : [])];
      await rate('adm-link', `admlnkip:${ip}`, RATES.linkIp, { ip, ident: target });
      await rate('adm-link', `admlnk:${target}`, RATES.link, { ip, ident: target });
      await rate('adm-link', `admlnkday:${target}`, RATES.linkDay, { ip, ident: target });
      if (!allowed.some(c => c.kind === kind && c.value === target)) return { sent: true };
      const t = now();
      if (kind === 'phone') {
        if (target.startsWith('+972') && !smsIsraelOn()) throw fail(400, 'למספר ישראלי אי אפשר לשלוח SMS כרגע. אפשר לשלוח את הקישור למייל.');
        await smsCap(await admSettings(db), t);
      }
      const token = newId(32);
      await db.query("INSERT INTO adm_links (token_hash, purpose, submission_id, contact_kind, contact_value, form_id, created_at, expires_at) VALUES ($1, 'resume', $2, $3, $4, $5, $6, $7)",
        [sha256(token), row?.id ?? null, kind, target, row?.form_id ?? null, t, new Date(t.getTime() + RESUME_MS)]);
      const url = `${baseOf(req)}/c?t=${token}`;
      const text = `קישור אישי להמשך מילוי הטופס של ישיבת תומכי תמימים 770:\n${url}\nהקישור תקף ל־14 יום, ולפתיחה אחת.`;
      Promise.resolve().then(() => (kind === 'phone' ? ctx.transports.sms(target, text) : ctx.transports.email(target, 'קישור להמשך מילוי הטופס', text))).catch(error => {
        console.error('admission link not sent', kind, error.message);
        recordFault(db, { kind: 'admissions', severity: 'warn', summary: kind === 'phone' ? 'האתר הציבורי: קישור להמשך מילוי לא נשלח ב־SMS' : 'האתר הציבורי: קישור להמשך מילוי לא נשלח במייל',
          details: { to: maskContact(kind, target), reason: String(error.message).slice(0, 200) } }).catch(() => {});
      });
      return demo ? { sent: true, demoLink: url } : { sent: true };
    } },

    // פתיחת קישור אישי: המשך מילוי (פתיחה אחת) או הזמנה של ממליץ (עד שפג תוקפה). אסימון של תצוגה מקדימה לא פותח כלום.
    'POST open': { run: async ({ body, ip, req, res, session }) => {
      await ctx.guard.gate('adm-link', [`admtok:${ip}`], { ip });
      const token = String(body.token ?? '');
      const t = now();
      const bad = async () => { await ctx.guard.failed('adm-link', [[`admtok:${ip}`, RULES.tokenIp]], { ip, reason: 'bad-link' }); return fail(410, TEXT.badLink, { expired: true }); };
      const link = /^[\w-]{20,100}$/.test(token) ? (await db.query('SELECT * FROM adm_links WHERE token_hash = $1', [sha256(token)])).rows[0] : null;
      if (!link || !['resume', 'invite'].includes(link.purpose) || new Date(link.expires_at) <= t) throw await bad();
      await accessGate(link.purpose === 'invite' ? 'invite' : link.contact_kind, link.contact_value);
      if (link.purpose === 'invite') {
        const invite = (await db.query('SELECT * FROM adm_invites WHERE id = $1', [link.invite_id])).rows[0];
        if (!invite || invite.revoked_at || new Date(invite.expires_at) <= t) throw await bad();
        await db.query('UPDATE adm_invites SET last_opened_at = $2 WHERE id = $1', [invite.id, t]);
        await db.query('UPDATE adm_links SET opened_at = COALESCE(opened_at, $2) WHERE token_hash = $1', [link.token_hash, t]);
        await startSession(req, res, 'invite', invite.id, invite.id);
        const form = (await db.query("SELECT slug FROM adm_forms WHERE kind = 'recommendation' AND published IS NOT NULL ORDER BY created_at, id LIMIT 1")).rows[0];
        return { ok: true, purpose: 'invite', slug: form?.slug ?? null };
      }
      if (!['phone', 'email'].includes(link.contact_kind) || !link.contact_value) throw await bad();
      const sub = link.submission_id ? (await db.query("SELECT s.id, s.status, f.slug FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id WHERE s.id = $1 AND s.status <> 'withdrawn'", [link.submission_id])).rows[0] : null;
      const out = { ok: true, purpose: 'resume', id: sub?.id ?? null, slug: sub?.slug ?? null, status: sub?.status ?? null };
      const used = await db.query('UPDATE adm_links SET opened_at = $2 WHERE token_hash = $1 AND opened_at IS NULL AND expires_at > $2 RETURNING token_hash', [link.token_hash, t]);
      if (!used.rows.length) {
        // הקישור כבר נפתח. בדפדפן שבו הוא נפתח (אותו פרט קשר עדיין מחובר) ממשיכים כרגיל; בכל מקום אחר הוא כבר לא פותח כלום.
        if (session && session.kind === link.contact_kind && session.value === link.contact_value) return out;
        throw await bad();
      }
      await startSession(req, res, link.contact_kind, link.contact_value);
      if (sub) await db.tx(q => markVerified(q, sub.id, link.contact_kind, link.contact_value, 'link', t));
      return out;
    } },

    // השלמה ותיקון אחרי השליחה, לפי ההגדרה editAfter של הטופס. כל שינוי נרשם בתיק (מה היה ומה עכשיו).
    'POST complete': { session: true, answers: true, run: async ({ body, session }) => {
      const row0 = await ownSubmission(db, session, body.id);
      if (row0.status !== 'submitted') throw fail(409, 'הטופס עוד לא נשלח');
      const incoming = plain(body.answers);
      if (!incoming || !Object.keys(incoming).length) throw fail(400, 'לא נשלחו תשובות');
      const form = await formById(db, row0.form_id);
      const def = await definitionOf(row0, form);
      if (!def) throw fail(409, TEXT.noForm);
      const settings = await admSettings(db);
      const mode = formSettings(form).editAfter;
      const forApplicant = form.kind === 'applicant';
      const actor = form.kind === 'recommendation' ? 'recommender' : 'applicant';
      const t = now();
      const out = await db.tx(async q => {
        const row = (await q.query('SELECT * FROM adm_submissions WHERE id = $1 FOR UPDATE', [row0.id])).rows[0];
        const applicant = row.applicant_id ? (await q.query('SELECT id, requests FROM adm_applicants WHERE id = $1 FOR UPDATE', [row.applicant_id])).rows[0] : null;
        const requests = forApplicant ? applicant?.requests ?? [] : [];
        const before = readAnswers(cipher, row);
        // שני מעברים: שאלת המשך שנפתחת מתשובה חדשה (שאלה מותנית) פתוחה גם היא
        let allowed = editableItems(def, before, mode, requests);
        allowed = editableItems(def, before, mode, requests, { ...before, ...Object.fromEntries(Object.entries(incoming).filter(([k]) => allowed.has(k))) });
        const patch = Object.fromEntries(Object.entries(incoming).filter(([k]) => allowed.has(k)));
        const rejected = Object.keys(incoming).filter(k => !allowed.has(k));
        if (!Object.keys(patch).length) return { refused: true };
        const fileIds = new Set((await q.query('SELECT id FROM adm_files WHERE submission_id = $1', [row.id])).rows.map(r => r.id));
        const errors = {};
        for (const [k, v] of Object.entries(patch)) {
          const item = itemById(def, k);
          const r = cleanAnswer(item, v, { fileOk: fid => fileIds.has(fid) });
          if (r.error) errors[k] = r.error;
          else if (item.required && isEmpty(item, r.value) && !isEmpty(item, before[k])) errors[k] = 'שאלת חובה: אי אפשר למחוק את התשובה';
        }
        if (Object.keys(errors).length) return { errors };
        const stored = await storeAnswers(q, cipher, row, def, patch, { partial: true, keepOthers: true, settings });
        // קבצים שהועלו ולא נכנסו לשום תשובה (הוחלפו, או שההשלמה נשמרה בלעדיהם) נמחקים
        const inUse = inputItems(def).filter(i => typeOf(i)?.upload).flatMap(i => (Array.isArray(stored.answers[i.id]) ? stored.answers[i.id] : []));
        const orphans = [...fileIds].filter(fid => !inUse.includes(fid));
        if (orphans.length) await q.query('DELETE FROM adm_files WHERE submission_id = $1 AND id = ANY($2)', [row.id, orphans]);
        const changes = [];
        for (const item of inputItems(def)) {
          if (same(before[item.id], stored.answers[item.id])) continue;
          const secret = !!item.sensitive;
          changes.push({ itemId: item.id, label: item.label, role: item.role ?? null, from: secret ? '' : answerText(item, before[item.id]), to: secret ? '' : answerText(item, stored.answers[item.id]), sensitive: secret });
        }
        const closed = [];
        if (applicant) {
          for (const c of changes) await logEvent(q, applicant.id, 'answer.changed', { submissionId: row.id, formKind: form.kind, itemId: c.itemId, label: c.label, from: c.from, to: c.to, sensitive: c.sensitive }, { actor });
          if (forApplicant) {
            // הפרטים המזהים שהמועמד תיקן עכשיו מעדכנים את התיק (השינוי כבר רשום בהיסטוריה)
            const roles = changes.map(c => c.role).filter(role => role && stored.ident[role] != null && !RECOMMENDER_ROLES.has(role));
            if (roles.length) await applyIdent(q, applicant.id, { ...Object.fromEntries(roles.map(role => [role, stored.ident[role]])), phones: stored.ident.phones, emails: stored.ident.emails }, { overwrite: true });
            // בקשת השלמה נסגרת כשהמועמד ענה מחדש על כל השאלות שבה (גם אישור של תשובה קיימת נחשב: answered זוכר על מה כבר ענה)
            const next = requests.map(r => {
              const items = (r.items ?? []).map(id => itemById(def, id)).filter(i => i && !i.off);
              if (r.doneAt || !items.length) return r;
              const answered = [...new Set([...(r.answered ?? []), ...items.map(i => i.id).filter(iid => Object.hasOwn(patch, iid))])];
              if (items.every(i => !isVisible(i, stored.answers, def) || (answered.includes(i.id) && !isEmpty(i, stored.answers[i.id])))) {
                closed.push(r.id);
                return { ...r, answered, doneAt: t.toISOString(), doneBy: 'applicant' };
              }
              return answered.length ? { ...r, answered } : r;
            });
            if (!same(next, requests)) await q.query('UPDATE adm_applicants SET requests = $2, updated_at = now() WHERE id = $1', [applicant.id, JSON.stringify(next)]);
            for (const rid of closed) await logEvent(q, applicant.id, 'request.done', { id: rid, by: 'applicant', submissionId: row.id }, { actor });
          }
        }
        return { changes, closed, rejected, missing: stored.missing, applicantId: applicant?.id ?? null };
      });
      if (out.refused) throw fail(403, mode === 'none' ? 'אי אפשר לשנות את הטופס אחרי שנשלח. אם צריך לתקן משהו, כתוב להנהלה.' : 'אחרי השליחה אפשר להשלים רק שאלות שלא נענו, או שאלות שההנהלה ביקשה');
      if (out.errors) throw fail(400, 'יש תשובות שצריך לתקן', { errors: out.errors });
      if (out.applicantId) {
        await recompute(db, out.applicantId, { now, ...(forApplicant ? { extraMissing: out.missing.length ? ['answers'] : [] } : {}) });
        for (const rid of out.closed) await ctx.emit('request.done', out.applicantId, { id: rid });
        if (out.changes.length) await ctx.emit('submission.completed', out.applicantId, { submissionId: row0.id, formKind: form.kind, items: out.changes.map(c => c.itemId) });
      }
      return { ok: true, changed: out.changes.map(c => c.itemId), rejected: out.rejected, closedRequests: out.closed, missing: out.missing };
    } },

    // הודעה להנהלה מהאזור האישי: נכנסת לתכתובת של המועמד (חלק F) ומסמנת שהוא ממתין לתשובה
    'POST message': { session: true, run: async ({ body, session, ip }) => {
      if (session.kind === 'invite') throw fail(400, TEXT.badRequest);
      const text = String(body.text ?? '').trim();
      if (!text) throw fail(400, 'ההודעה ריקה');
      if (text.length > 2000) throw fail(400, 'ההודעה ארוכה מדי (עד 2000 תווים)');
      const rows = (await db.query(`SELECT s.id, s.applicant_id, s.contacts FROM adm_submissions s JOIN adm_forms f ON f.id = s.form_id
        WHERE s.status = 'submitted' AND f.kind = 'applicant' AND s.applicant_id IS NOT NULL AND s.contacts @> $1::jsonb ORDER BY s.submitted_at DESC`,
        [JSON.stringify([{ kind: session.kind, value: session.value }])])).rows.filter(r => owns(session, r));
      const chosen = body.id ? rows.filter(r => r.id === body.id) : rows;
      const ids = [...new Set((await Promise.all(chosen.map(r => applicantOf(r.applicant_id)))).filter(Boolean).map(a => a.id))];
      if (!ids.length) throw fail(409, 'אפשר לכתוב להנהלה מכאן אחרי שהטופס נשלח');
      if (ids.length > 1) throw fail(400, 'צריך לבחור על איזה טופס ההודעה');
      await rate('adm-message', `admmsg:${session.hash.slice(0, 16)}`, RATES.message, { ip });
      await rate('adm-message', `admmsgday:${session.hash.slice(0, 16)}`, RATES.messageDay, { ip });
      if (!ctx.messages?.siteMessage) throw fail(503, 'אי אפשר לשלוח הודעה כרגע. נסה שוב מאוחר יותר.');
      await ctx.messages.siteMessage(ids[0], text);
      return { ok: true };
    } },

    // חתימה על תנאי קבלה מהאזור האישי: רק חיבור שיש לו שאלון שנשלח של אותו מועמד. החותם (הורה או תלמיד, לפי התנאי) כותב את שמו ומסמן הסכמה.
    // נשמרים: מי, מתי, דרך איזה פרט קשר מאומת, מאיזו כתובת IP, והנוסח המדויק שנחתם. התנאי מסומן "מולא", והתיק מחושב מחדש.
    // תנאי של מועמד אחר נענה בדיוק כמו תנאי שלא קיים.
    'POST condition/sign': { session: true, bot: 'adm-sign', run: async ({ body, session, ip }) => {
      if (session.kind === 'invite') throw fail(404, TEXT.noCondition);
      const conditionId = body.conditionId;
      if (typeof conditionId !== 'string' || !/^c-[\w-]{1,40}$/.test(conditionId)) throw fail(404, TEXT.noCondition);
      if (body.applicantId != null && (typeof body.applicantId !== 'string' || !/^[\w-]{1,40}$/.test(body.applicantId))) throw fail(404, TEXT.noCondition);
      const name = stripInvisible(String(body.name ?? '')).replace(/\s+/g, ' ').trim();
      if (name.length < 2 || !/\p{L}/u.test(name)) throw fail(400, 'צריך לכתוב את השם המלא של החותם/ת', { errors: { name: 'צריך לכתוב שם מלא' } });
      if (name.length > 120) throw fail(400, 'השם ארוך מדי (עד 120 תווים)', { errors: { name: 'השם ארוך מדי' } });
      if (body.agree !== true) throw fail(400, 'צריך לסמן "קראתי ואני מסכים/ה לתנאים"', { errors: { agree: 'צריך לסמן כדי לחתום' } });
      await rate('adm-sign', `admsign:${session.hash.slice(0, 16)}`, RATES.sign, { ip });
      await rate('adm-sign', `admsignip:${ip}`, RATES.signIp, { ip });
      const owned = await ownedApplicants(session);
      const hits = body.applicantId != null ? [owned.get(body.applicantId)].filter(Boolean)
        : [...owned.values()].filter(a => (a.conditions ?? []).some(c => c.id === conditionId));
      if (!hits.length || !hits[0].conditions.some(c => c.id === conditionId)) throw fail(404, TEXT.noCondition);
      if (hits.length > 1) throw fail(400, 'צריך לבחור על איזה תלמיד החתימה');
      const t = now();
      const done = await db.tx(async q => {
        const a = applicantOut((await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [hits[0].id])).rows[0]);
        if (!a || a.mergedInto) throw fail(404, TEXT.noCondition);
        const list = [...(a.conditions ?? [])];
        const i = list.findIndex(c => c.id === conditionId);
        if (i < 0) throw fail(404, TEXT.noCondition);
        const c = list[i];
        if (c.signed) throw fail(409, 'על התנאים האלה כבר נחתם. אין צורך לחתום שוב.');
        if (!signableOnline(c)) throw fail(409, 'על התנאי הזה לא חותמים באתר. לשאלות אפשר לכתוב להנהלה.');
        if (c.status !== 'open' || !ACCEPTED.includes(a.decision)) throw fail(409, 'התנאי הזה אינו פתוח לחתימה כרגע');
        const snapshot = String(c.terms);
        const role = c.signer === 'student' ? 'student' : 'parent';
        const signed = { at: t.toISOString(), name, role, contact: { kind: session.kind, value: session.value }, ip, hash: sha256(snapshot) };
        list[i] = { ...c, status: 'done', doneAt: t.toISOString(), doneBy: 'applicant', signed, termsSnapshot: snapshot };
        await q.query('UPDATE adm_applicants SET conditions = $2, updated_at = now() WHERE id = $1', [a.id, JSON.stringify(list)]);
        await logEvent(q, a.id, 'condition.signed', { id: c.id, kind: c.kind, text: c.text, name, role, contact: maskContact(session.kind, session.value) }, { actor: 'applicant' });
        await admAudit(q, null, 'condition.sign', a.id, { id: c.id, status: 'done', signed: { ...signed, contact: { kind: session.kind, value: maskContact(session.kind, session.value) } } }, { id: c.id, status: c.status });
        return { applicantId: a.id, approvedBefore: !!a.approvedAt, signed };
      });
      const after = await recompute(db, done.applicantId, { now });
      if (after && !done.approvedBefore && after.approvedAt) await ctx.emit('placement.approved', done.applicantId, { auto: after.approvedBy === 'auto' });
      await ctx.emit('condition.done', done.applicantId, { id: conditionId, signed: true });
      return { ok: true, signed: { at: done.signed.at, name: done.signed.name, role: done.signed.role }, applicantId: done.applicantId, conditions: conditionsOut(after) };
    } },

    // ממליץ שנכנס מהזמנה: השם שלו, והתלמידים שביקשו ממנו המלצה עליהם (שם וישיבה בלבד)
    'GET invite': { session: true, run: async ({ session }) => {
      if (session.kind !== 'invite') throw fail(404, TEXT.notFound);
      const invite = session.invite;
      const ids = invite.applicant_ids ?? [];
      const people = ids.length ? (await db.query('SELECT id, first_name, last_name, yeshiva FROM adm_applicants WHERE id = ANY($1)', [ids])).rows : [];
      const subs = (await db.query("SELECT id, applicant_id, status, submitted_at FROM adm_submissions WHERE invite_id = $1 AND status IN ('draft', 'submitted') ORDER BY created_at", [invite.id])).rows;
      const form = (await db.query("SELECT slug, title, is_open FROM adm_forms WHERE kind = 'recommendation' AND published IS NOT NULL ORDER BY created_at, id LIMIT 1")).rows[0];
      return { recommender: { name: (await sessionOut(session)).masked }, form: form ? { slug: form.slug, title: form.title, open: form.is_open } : null,
        students: ids.map(id => people.find(p => p.id === id)).filter(Boolean).map(p => {
          const sent = subs.find(s => s.applicant_id === p.id && s.status === 'submitted');
          const open = subs.find(s => s.applicant_id === p.id && s.status === 'draft');
          return { id: p.id, firstName: p.first_name, lastName: p.last_name, yeshiva: p.yeshiva ?? '', done: !!sent, submittedAt: sent?.submitted_at ?? null, draftId: open?.id ?? null };
        }) };
    } },

    'POST logout': { run: async ({ req, res }) => {
      const key = cookies(req)[cookieName];
      if (key && key.length <= 80) await db.query('DELETE FROM adm_sessions WHERE key_hash = $1', [sha256(key)]);
      res.setHeader('Set-Cookie', cookieOf('', 0));
      return { ok: true };
    } },
  };

  // ===== round 15/16: who may get a code (the setting publicSite: maintenance / staff / pilot / open; the real server starts as staff) =====
  const contactKey = (kind, value) => (kind === 'email' ? String(value ?? '').trim().toLowerCase() : String(value ?? '').replace(/\D/g, '').slice(-10));
  const listHas = (list, kind, value) => {
    if (kind !== 'email' && kind !== 'phone') return false;
    const key = contactKey(kind, value);
    return !!key && (list ?? []).some(x => (String(x).includes('@') ? 'email' : 'phone') === kind && contactKey(kind, x) === key);
  };
  /** null when this contact may go on, or why not: { error, flag }. kind 'invite' = a recommender's invite link. */
  async function refusal(kind, value) {
    const settings = await admSettings(db);
    const mode = publicSiteMode(settings, demo);
    // round 21 (the user: closed means nobody, staff included, except whoever is named): the list of who still gets a code
    if (mode === 'maintenance') return listHas(settings.publicClosedAllow, kind, value) ? null : { error: TEXT.maintenance, maintenance: true };
    if (mode === 'open') return listHas(settings.publicBlocked, kind, value) ? { error: TEXT.blocked, blocked: true } : null;
    if (kind !== 'invite' && await isStaff(kind, value)) return null;
    if (mode === 'pilot') return kind === 'invite' || listHas(settings.publicPilot, kind, value) ? null : { error: TEXT.pilotOnly, pilotOnly: true };
    return { error: TEXT.staffOnly, staffOnly: true };
  }
  async function accessGate(kind, value) {
    const why = await refusal(kind, value);
    if (why) { const { error, ...flag } = why; throw fail(403, error, { closed: true, ...flag }); }
  }
  /** an active staff member's main or extra email or phone */
  async function isStaff(kind, value) {
    // a staff member's main or extra address / number (users.extra_emails, extra_phones)
    if (kind === 'email') return (await db.query('SELECT 1 FROM users WHERE is_active AND deleted_at IS NULL AND (lower(email) = lower($1) OR EXISTS (SELECT 1 FROM unnest(extra_emails) e WHERE lower(e) = lower($1))) LIMIT 1', [String(value ?? '')])).rows.length > 0;
    const digits = String(value ?? '').replace(/\D/g, '');
    if (kind === 'phone' && digits.length >= 7) return (await db.query("SELECT 1 FROM users WHERE is_active AND deleted_at IS NULL AND (regexp_replace(coalesce(phone, ''), '\\D', '', 'g') = $1 OR EXISTS (SELECT 1 FROM unnest(extra_phones) p WHERE regexp_replace(p, '\\D', '', 'g') = $1)) LIMIT 1", [digits])).rows.length > 0;
    return false;
  }

  async function api(req, res, url) {
    const route = API[`${req.method} ${url.pathname.slice('/api/apply/'.length)}`];
    if (!route) return send(req, res, 404, { error: TEXT.notFound });
    const ip = ipOf(req);
    await rate('adm-api', `admapi:${ip}`, RATES.apiIp, { ip });
    // POST: רק מהאתר עצמו (Origin שווה בדיוק לכתובת האתר). בלי Origin, או ממקור אחר (גם מהמתחם של הצוות): נדחה לפני שהגוף נקרא.
    if (req.method === 'POST' && req.headers.origin !== baseOf(req)) return send(req, res, 403, { error: TEXT.origin });
    const session = await sessionOf(req);
    if (!session && cookies(req)[cookieName]) res.setHeader('Set-Cookie', cookieOf('', 0));          // עוגייה של חיבור שפג: נמחקת
    else if (session?.renew) res.setHeader('Set-Cookie', cookieOf(session.key));
    if (route.session && !session) return send(req, res, 401, { error: TEXT.noSession, noSession: true });
    // round 15: while the site is for staff only, a session of anyone else (made while it was open) reaches only the routes that need no session
    if (route.session) { const why = await refusal(session.kind, session.value); if (why) { const { error, ...flag } = why; return send(req, res, 403, { error, closed: true, ...flag }); } }
    // גוף גדול (תשובות, קובץ) נקרא רק אחרי שהחיבור אומת
    const body = req.method === 'POST' ? await readBody(req, !session ? BODY.small : route.big ? BODY.upload : route.answers ? BODY.answers : BODY.small) : {};
    if (route.bot) await botGate(route.bot, body, ip);
    const result = await route.run({ req, res, url, query: url.searchParams, body, ip, session });
    if (result?.raw) {
      res.writeHead(200, { 'Content-Type': result.type, 'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(result.filename || 'file')}` });
      return res.end(result.raw);
    }
    return send(req, res, 200, result);
  }

  return {
    /** round 22: whether the daily SMS cap is reached now (the portal's codes by SMS to an Israeli number count against the same cap) */
    async smsCapReached() {
      try { await smsCap(await admSettings(db), now()); return false; } catch (error) { if (error.status === 429) return true; throw error; }
    },
    /** @returns {Promise<true>} תמיד true: הבקשה נענתה כאן (גם אם ב־404), ושום דבר של הצוות לא עונה במתחם הזה */
    async handle(req, res, url) {
      try {
        if (url.pathname.startsWith('/api/apply/')) {
          if (req.method !== 'GET' && req.method !== 'POST') { await send(req, res, 405, { error: TEXT.notFound }); return true; }
          await api(req, res, url);
          return true;
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
          if (PAGES.has(url.pathname) || await isFormPath(url.pathname)) { if (await sendShell(req, res)) return true; }
          else if (url.pathname !== '/site/index.html' && await sendFile(req, res, url.pathname)) return true;
          // דף שלא קיים: דף קטן ומנומס לדפדפן. כל כתובת אחרת (כולל ‎/api/…‎ של הצוות): 404 בלי תוכן של המערכת.
          if (!url.pathname.startsWith('/api/') && !/\.[a-z0-9]+$/i.test(url.pathname) && await sendFile(req, res, '/site/notfound.html', { status: 404, cache: 'no-store' })) return true;
        }
        await send(req, res, 404, { error: TEXT.notFound });
      } catch (error) {
        // שגיאה צפויה (4xx) נענית כאן, עם הפרטים שהאתר צריך (שגיאות לפי שאלה, already). תקלה (5xx) עוברת לשרת: קוד שגיאה ורישום ברשימת התקלות.
        if (!error.status || error.status >= 500 || res.headersSent) throw error;
        if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
        const extra = {};
        for (const k of ['code', 'retryAfter', 'botCheck', 'errors', 'missing', 'closed', 'notPublished', 'expired', 'title', 'staffOnly', 'pilotOnly', 'maintenance', 'blocked']) if (error[k] !== undefined) extra[k] = error[k];
        await send(req, res, error.status, { error: error.message, ...extra });
      }
      return true;
    },
    /** עבודת רקע (רק בשרת האמיתי): ניקוי קודים, חיבורים וקישורים שפג תוקפם */
    start() {
      const sweep = async () => {
        const t = now();
        await db.query('DELETE FROM adm_codes WHERE created_at < $1', [new Date(t.getTime() - 2 * DAY)]);
        await db.query('DELETE FROM adm_sessions WHERE expires_at < $1', [t]);
        await db.query('DELETE FROM adm_links WHERE expires_at < $1', [new Date(t.getTime() - 30 * DAY)]);
      };
      setInterval(() => sweep().catch(error => console.error('admissions public sweep', error.message)), 6 * 60 * MIN).unref();
    },
  };
}
