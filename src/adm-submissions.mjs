// קבלת תלמידים: שכבת הנתונים של טפסים שמולאו (שאלון של מועמד, המלצה) ושל קבצים מצורפים.
// כל מי שכותב תשובות (האתר הציבורי, הצוות, ייבוא) עובר דרך כאן: בדיקה מול הגדרת הטופס, הצפנה של תשובות רגישות, וחילוץ הפרטים המזהים.
import { newId } from './security.mjs';
import { fail, admSettings } from './adm-core.mjs';
import { validateAnswers, extractIdent, inputItems, describeAnswers } from '../public/adm-form-core.mjs';

// ===== הגדרות טפסים =====
const DEF_CACHE = new WeakMap();           // db → Map('form:version' → definition). גרסה שפורסמה אינה משתנה, ולכן אפשר לשמור.

/** שורת טופס מהמסד בשמות camelCase */
export function formOut(row) {
  if (!row) return null;
  return { id: row.id, kind: row.kind, slug: row.slug, title: row.title, draft: row.draft, published: row.published, version: row.version,
    isOpen: row.is_open, settings: row.settings ?? {}, updatedBy: row.updated_by, updatedAt: row.updated_at };
}
export async function formById(q, id) { return formOut((await q.query('SELECT * FROM adm_forms WHERE id = $1', [String(id ?? '')])).rows[0]); }
export async function formBySlug(q, slug) { return formOut((await q.query('SELECT * FROM adm_forms WHERE slug = $1', [String(slug ?? '')])).rows[0]); }
/** הטופס הראשון מהסוג (applicant | recommendation) */
export async function formByKind(q, kind) { return formOut((await q.query('SELECT * FROM adm_forms WHERE kind = $1 ORDER BY created_at, id LIMIT 1', [kind])).rows[0]); }

/** הגדרת הטופס בגרסה מסוימת (כפי שפורסמה אז). טופס שמולא בגרסה ישנה מוצג ונבדק מול הגרסה שלו. */
export async function definitionFor(db, formId, version) {
  let cache = DEF_CACHE.get(db);
  if (!cache) { cache = new Map(); DEF_CACHE.set(db, cache); }
  const key = `${formId}:${version}`;
  if (cache.has(key)) return cache.get(key);
  const row = (await db.query('SELECT definition FROM adm_form_versions WHERE form_id = $1 AND version = $2', [formId, version])).rows[0];
  if (!row) return null;
  if (cache.size > 200) cache.clear();
  cache.set(key, row.definition);
  return row.definition;
}

// ===== טפסים שמולאו =====
export function submissionOut(row) {
  if (!row) return null;
  return { id: row.id, formId: row.form_id, formVersion: row.form_version, season: row.season, status: row.status, answers: row.answers ?? {},
    hasSecrets: !!row.secret_answers, ident: row.ident ?? {}, contacts: row.contacts ?? [], applicantId: row.applicant_id, linkState: row.link_state,
    source: row.source, inviteId: row.invite_id, recommenderId: row.recommender_id, createdAt: row.created_at, updatedAt: row.updated_at, submittedAt: row.submitted_at };
}

/** טופס חדש (טיוטה). season: ברירת המחדל היא המחזור הנוכחי. */
export async function createSubmission(q, { form, season = null, source = 'public', inviteId = null, recommenderId = null, applicantId = null, db = null }) {
  if (!form?.version) throw fail(409, 'הטופס עוד לא פורסם');
  const id = `sub-${newId(10)}`;
  const s = season ?? (await admSettings(db ?? q)).season;
  const row = (await q.query(`INSERT INTO adm_submissions (id, form_id, form_version, season, source, invite_id, recommender_id, applicant_id, link_state)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [id, form.id, form.version, s, source, inviteId, recommenderId, applicantId, applicantId ? 'confirmed' : 'none'])).rows[0];
  return row;
}

/** כל התשובות של טופס, כולל הרגישות (מפוענחות). secrets: false מחזיר בלי הרגישות. */
export function readAnswers(cipher, row, { secrets = true } = {}) {
  const answers = { ...(row.answers ?? {}) };
  if (secrets && row.secret_answers) {
    try { Object.assign(answers, JSON.parse(cipher.decrypt(row.secret_answers))); } catch { /* מפתח אחר או נתון פגום: מציגים בלי התשובות הרגישות */ }
  }
  return answers;
}

/**
 * בדיקה ושמירה של תשובות בטופס. לא משנה את הסטטוס.
 * partial: טיוטה (שאלות חובה חסרות אינן שגיאה). keepOthers: תשובות קיימות של שאלות שלא נשלחו עכשיו נשארות (השלמה אחרי שליחה).
 * תשובות לשאלות שסומנו "רגיש" נשמרות מוצפנות, ורק אם ההגדרה sensitiveAnswers פעילה; אחרת הן נזרקות ולא נשמרות בכלל.
 * @returns {{ answers, errors, missing, ident }} answers: כל התשובות התקינות (כולל רגישות), errors: { itemId: הודעה }
 */
export async function storeAnswers(q, cipher, row, def, raw, { partial = false, keepOthers = false, settings = null, fileOk = null } = {}) {
  const base = keepOthers ? { ...readAnswers(cipher, row), ...(raw ?? {}) } : (raw ?? {});
  const files = fileOk ?? (await fileChecker(q, row.id));
  const { answers, errors, missing } = validateAnswers(def, base, { partial, fileOk: files });
  const st = settings ?? (await admSettings(q));
  const plain = {};
  const secret = {};
  for (const item of inputItems(def)) {
    if (answers[item.id] === undefined) continue;
    if (item.sensitive) { if (st.sensitiveAnswers) secret[item.id] = answers[item.id]; else delete answers[item.id]; } else plain[item.id] = answers[item.id];
  }
  const ident = extractIdent(def, answers);
  await q.query('UPDATE adm_submissions SET answers = $2, secret_answers = $3, ident = $4, updated_at = now() WHERE id = $1',
    [row.id, JSON.stringify(plain), Object.keys(secret).length ? cipher.encrypt(JSON.stringify(secret)) : null, JSON.stringify(ident)]);
  return { answers, errors, missing, ident };
}

/** הטופס כרשימה לתצוגה (שאלה, תשובה, כותרת העמוד), בגרסה שבה מולא. secrets: האם להציג תשובות רגישות (אחרת הן מוסתרות). */
export async function describeSubmission(db, cipher, row, { secrets = false } = {}) {
  const def = await definitionFor(db, row.form_id, row.form_version);
  if (!def) return [];
  // קוראים הכל (כדי לדעת שיש תשובה), ומסתירים את התוכן של תשובה רגישה ממי שאינו מורשה
  const list = describeAnswers(def, readAnswers(cipher, row));
  return secrets ? list : list.map(x => (x.sensitive ? { ...x, text: x.empty ? '' : 'מוסתר', value: null, hidden: !x.empty } : x));
}

/** סימון פרט קשר כמאומת בטופס (או הוספה שלו). kind: phone | email · via: code | link | staff */
export async function markVerified(q, submissionId, kind, value, via, at = new Date()) {
  const row = (await q.query('SELECT contacts FROM adm_submissions WHERE id = $1 FOR UPDATE', [submissionId])).rows[0];
  if (!row) return;
  const contacts = (row.contacts ?? []).filter(c => !(c.kind === kind && c.value === value));
  contacts.push({ kind, value, verifiedAt: at.toISOString(), via });
  await q.query('UPDATE adm_submissions SET contacts = $2, updated_at = now() WHERE id = $1', [submissionId, JSON.stringify(contacts)]);
}

// ===== קבצים =====
export const FILE_LIMITS = { photo: 1_800_000, file: 8_000_000, intro: 15_000_000 };
const SIGNATURES = [
  ['image/jpeg', b => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF],
  ['image/png', b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))],
  ['image/webp', b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
  ['application/pdf', b => b.subarray(0, 5).toString('latin1') === '%PDF-'],
];
/** סוג הקובץ לפי התוכן עצמו (לא לפי מה שהדפדפן הצהיר). null = סוג שלא מתקבל. */
export function sniffMime(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
  if (b.length < 12) return null;
  return SIGNATURES.find(([, test]) => test(b))?.[0] ?? null;
}
const DATA_URL = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/**
 * קובץ מ־data URL: נבדקים הגודל והסוג האמיתי. accept: 'image' | 'pdf' | 'any' (תמונה או PDF).
 * @returns {{ mime, bytes, ext }}
 */
export function fileFromDataUrl(dataUrl, { accept = 'any', maxBytes = FILE_LIMITS.file } = {}) {
  const m = DATA_URL.exec(String(dataUrl ?? ''));
  if (!m) throw fail(400, 'הקובץ לא התקבל כראוי. נסה שוב.');
  if (m[2].length > maxBytes * 1.4) throw fail(413, 'הקובץ גדול מדי');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) throw fail(400, 'הקובץ ריק');
  if (bytes.length > maxBytes) throw fail(413, `הקובץ גדול מדי (עד ${Math.round(maxBytes / 100_000) / 10}MB)`);
  const mime = sniffMime(bytes);
  const ok = mime && (accept === 'any' || (accept === 'image' && mime.startsWith('image/')) || (accept === 'pdf' && mime === 'application/pdf'));
  if (!ok) throw fail(400, accept === 'image' ? 'אפשר להעלות רק תמונה (JPG, PNG או WebP)' : accept === 'pdf' ? 'אפשר להעלות רק קובץ PDF' : 'אפשר להעלות תמונה (JPG, PNG, WebP) או קובץ PDF');
  return { mime, bytes, ext: EXT[mime] };
}

/** שמירת קובץ. kind: answer | photo | intro | condition | office | attachment */
export async function saveFile(q, { kind, submissionId = null, applicantId = null, questionId = null, filename = '', mime, bytes, createdBy = null }) {
  const id = `f-${newId(12)}`;
  const name = String(filename || `file.${EXT[mime] ?? 'bin'}`).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 120) || `file.${EXT[mime] ?? 'bin'}`;
  await q.query('INSERT INTO adm_files (id, kind, submission_id, applicant_id, question_id, filename, mime, size, bytes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [id, kind, submissionId, applicantId, questionId, name, mime, bytes.length, bytes, createdBy]);
  return { id, filename: name, mime, size: bytes.length };
}
export async function readFile(q, id) {
  const row = (await q.query('SELECT * FROM adm_files WHERE id = $1', [String(id ?? '')])).rows[0];
  if (!row) return null;
  return { id: row.id, kind: row.kind, submissionId: row.submission_id, applicantId: row.applicant_id, questionId: row.question_id, filename: row.filename,
    mime: row.mime, size: row.size, bytes: Buffer.from(row.bytes), createdAt: row.created_at };
}
/** תשובת קובץ לנתיב: תמונה ו־PDF מוצגים בדפדפן, כל השאר להורדה */
export const fileResult = (file, { download = false } = {}) => ({ raw: file.bytes, type: file.mime, filename: file.filename, inline: !download, cache: 'private, no-store' });

/** בודק שמזהי קבצים שבתשובות שייכים לטופס הזה */
async function fileChecker(q, submissionId) {
  const ids = new Set((await q.query('SELECT id FROM adm_files WHERE submission_id = $1', [submissionId])).rows.map(r => r.id));
  return id => ids.has(id);
}
