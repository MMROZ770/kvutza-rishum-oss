// ייבוא תלמידים מגיליון Google (קישור), מקובץ Excel (.xlsx) או מקובץ CSV.
// 1. קוראים את הקובץ ושומרים אותו כ"טיוטה" (student_imports), עם ניחוש של השדה לכל עמודה לפי הכותרת.
// 2. המשתמש מתאים לכל עמודה שדה (או קובע ערך קבוע לשדה לכל השורות), ורואה תצוגה מקדימה עם הבעיות שנמצאו.
// 3. הייבוא רץ ברקע. כל שורה נשמרת בנפרד: שורה שנכשלה מקבלת קוד שגיאה וסיבה, והשאר ממשיכות.
//    המסך מציג מה נוצר, מה עודכן, מה נכשל ומה נשאר. שורה שנכשלה אפשר לתקן ולנסות שוב.
// תמונה: קישור ל־Google Drive בעמודת התמונה מיובא כתמונת התלמיד, דרך חשבון Google של ההנהלה (החיבור של המערכת).
// להרשאה drive.file אין גישה לקבצים שהמערכת לא יצרה, ולכן תמונה ששותפה רק עם אנשים מסוימים תסומן "אין גישה" בשורה שלה,
// ותמונה ששותפה ב"כל מי שיש לו את הקישור" תיובא. אותו דבר לגיליון עצמו (או מורידים אותו כקובץ ומעלים).
import { readXlsx, readCsv, toTable } from './xlsx-read.mjs';
import { FIELDS, FIELD_KEYS, FIELD_LABEL, ERROR_TEXT, guessMapping, normalizeStudent, loadLookups, fieldError } from './student-fields.mjs';
import { insertStudent, patchStudent, savePhoto, noKey } from './student-records.mjs';
import { audit } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { newId } from './security.mjs';
import { createGoogleApi } from './sheets.mjs';
import { loadToken } from './integrations/google.mjs';
import { recordFault } from './faults.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const coded = (code, message) => Object.assign(new Error(message ?? ERROR_TEXT[code] ?? code), { code });
const MODES = ['create', 'upsert', 'update'];
const DONE = new Set(['created', 'updated', 'skipped']);
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** נתיבים שמקבלים גוף גדול (קובץ, תמונה) */
export const STUDENT_BIG_BODY = ['POST /api/students/import/parse', 'POST /api/students/create'];
/** החלפה בבדיקות: importDeps.google = { readSheet, fetchPhoto } */
export const importDeps = { google: null };

// ===== Google: גיליון ותמונות =====
const ALLOWED = host => /(^|\.)googleusercontent\.com$/.test(host) || ['drive.google.com', 'docs.google.com', 'www.googleapis.com', 'sheets.googleapis.com', 'drive.usercontent.google.com'].includes(host);
export const driveFileId = link => {
  let u;
  try { u = new URL(String(link ?? '').trim()); } catch { return null; }
  if (!['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com'].includes(u.hostname)) return null;
  const id = /\/file\/d\/([\w-]{10,})/.exec(u.pathname)?.[1] ?? (/^\/(open|uc|thumbnail|download)$/.test(u.pathname) || u.hostname === 'drive.usercontent.google.com' ? u.searchParams.get('id') : null);
  return id && /^[\w-]{10,}$/.test(id) ? id : null;
};
const sheetIdOf = url => /\/spreadsheets\/d\/([\w-]{10,})/.exec(String(url ?? ''))?.[1] ?? null;

/** גישה ל־Google דרך החיבור של המערכת (חשבון ההנהלה), ובלעדיו: רק קבצים ששותפו לכל מי שיש לו את הקישור */
export function googleAccess({ tokenOf = loadToken, account = 'hanhala', fetchImpl = fetch } = {}) {
  let api = null;
  async function accessToken() {
    const t = await tokenOf(account).catch(() => null);
    if (!t?.refreshToken) return null;
    api ??= createGoogleApi({ ...t, fetchImpl });
    try { return await api.token(); } catch { return null; }
  }
  async function get(url, token) {
    const res = await fetchImpl(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    let host = '';
    try { host = new URL(res.url || url).hostname; } catch { host = ''; }
    return { res, allowed: ALLOWED(host) };
  }
  async function image(url, token, max) {
    const { res, allowed } = await get(url, token);
    const type = String(res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase().replace('image/jpg', 'image/jpeg');
    if (!res.ok || !allowed || !type.startsWith('image/')) throw coded('PHOTO_NO_ACCESS');
    if (!PHOTO_TYPES.has(type)) throw coded('PHOTO_NOT_IMAGE');
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > max) throw coded('PHOTO_TOO_BIG');
    return { mime: type, bytes };
  }
  const sized = async (base, token) => {
    const full = await image(`${base}=s900`, token, 1_500_000);
    const thumb = await image(`${base}=s200-c`, token, 120_000).catch(() => null);
    return { mime: full.mime, bytes: full.bytes, thumb: thumb?.bytes ?? null };
  };
  return {
    async readSheet(url) {
      const id = sheetIdOf(url);
      if (!id) throw coded('BAD_LINK', 'הקישור אינו קישור לגיליון Google (docs.google.com/spreadsheets/...)');
      const gid = /[#&?]gid=(\d+)/.exec(String(url))?.[1] ?? null;
      const token = await accessToken();
      if (token) {
        const meta = await get(`https://sheets.googleapis.com/v4/spreadsheets/${id}?fields=properties.title,sheets.properties(sheetId,title)`, token);
        if (meta.res.ok) {
          const m = await meta.res.json();
          const sh = m.sheets?.find(s => String(s.properties?.sheetId) === gid) ?? m.sheets?.[0];
          if (sh) {
            const vals = await get(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(`'${String(sh.properties.title).replace(/'/g, "''")}'`)}?valueRenderOption=FORMATTED_VALUE`, token);
            if (vals.res.ok) return { title: `${m.properties?.title ?? 'גיליון Google'} · ${sh.properties.title}`, rows: (await vals.res.json()).values ?? [] };
          }
        }
      }
      const { res, allowed } = await get(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv${gid ? `&gid=${gid}` : ''}`);
      const type = String(res.headers.get('content-type') ?? '');
      if (!res.ok || !allowed || /text\/html/i.test(type)) throw coded('NO_ACCESS', 'אין גישה לגיליון. משתפים אותו ב"כל מי שיש לו את הקישור – צפייה", או מורידים אותו כקובץ Excel (קובץ ← הורדה ← xlsx) ומעלים כאן.');
      return { title: 'גיליון Google', rows: readCsv(Buffer.from(await res.arrayBuffer())).rows };
    },
    async fetchPhoto(link) {
      const fileId = driveFileId(link);
      if (!fileId) throw coded('PHOTO_BAD_LINK');
      const token = await accessToken();
      if (token) {
        const meta = await get(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=mimeType,size,thumbnailLink&supportsAllDrives=true`, token);
        if (meta.res.ok) {
          const m = await meta.res.json();
          if (!String(m.mimeType ?? '').startsWith('image/')) throw coded('PHOTO_NOT_IMAGE');
          if (m.thumbnailLink) { try { return await sized(String(m.thumbnailLink).replace(/=s\d+(-[a-z]+)*$/, ''), null); } catch { /* ננסה את הקובץ עצמו */ } }
          if (Number(m.size) > 1_500_000) throw coded('PHOTO_TOO_BIG');
          const original = await image(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`, token, 1_500_000);
          return { ...original, thumb: original.bytes.length <= 120_000 ? original.bytes : null };
        }
      }
      // קובץ ששותף לכל מי שיש לו את הקישור: התמונה המוקטנת של Drive (גם גודל מלא וגם קטנה לרשימות)
      const full = await image(`https://drive.google.com/thumbnail?id=${fileId}&sz=w900`, null, 1_500_000);
      const thumb = await image(`https://drive.google.com/thumbnail?id=${fileId}&sz=w200-h200`, null, 120_000).catch(() => null);
      return { mime: full.mime, bytes: full.bytes, thumb: thumb?.bytes ?? null };
    },
  };
}

/** בהדגמה: גיליון לדוגמה ותמונות מצוירות, בלי Google */
export function demoGoogle() {
  const svg = (text, color) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="${color}"/><text x="100" y="120" font-family="Arial" font-size="64" font-weight="700" fill="#fff" text-anchor="middle">${text}</text></svg>`);
  return {
    async readSheet(url) {
      if (!sheetIdOf(url)) throw coded('BAD_LINK', 'הקישור אינו קישור לגיליון Google (docs.google.com/spreadsheets/...)');
      return { title: 'גיליון לדוגמה · תלמידים חדשים', rows: [
        ['שם משפחה', 'שם פרטי', 'קבוצה', 'ישיבה', 'פלאפון', 'מייל', 'תאריך לידה', 'שם האב', 'טלפון האב', 'תמונה'],
        ['ברקוביץ', 'מנחם מענדל', 'פרידמן', 'צפת', '929-555-0141', 'mm.b@example.test', '14/03/2007', 'יוסף', '718-555-0141', 'https://drive.google.com/file/d/demo-photo-0001/view'],
        ['גרינברג', 'שמואל', 'ארשינוב', 'לוד', '347-555-0142', '', '2006-11-02', 'דוד', '+972-50-555-0142', 'https://drive.google.com/file/d/no-access-0002/view'],
        ['', 'אברהם', 'פרידמן', 'ירושלים', '', '', '', '', '', ''],
        ['טייטלבוים', 'לוי יצחק', 'בוגרים', 'ישיבה שלא קיימת', '929-555-0144', 'not-an-email', '', 'חיים', '', ''],
        ['הלפרין', 'ישראל', 'ארשינוב', 'טבריה', '646-555-0145', 'israel.h@example.test', '31/01/2007', 'אהרן', '', 'https://drive.google.com/file/d/demo-photo-0005/view'],
      ] };
    },
    async fetchPhoto(link) {
      const id = driveFileId(link);
      if (!id) throw coded('PHOTO_BAD_LINK');
      if (!id.startsWith('demo')) throw coded('PHOTO_NO_ACCESS');
      const b = svg(id.slice(-2), '#3f5a48');
      return { mime: 'image/svg+xml', bytes: b, thumb: b };
    },
  };
}

// ===== עזרים =====
const parseDataUrl = dataUrl => {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(String(dataUrl ?? ''));
  if (!m || !m[2]) throw fail(400, 'הקובץ לא תקין');
  const bytes = Buffer.from(m[3], 'base64');
  if (!bytes.length) throw fail(400, 'הקובץ ריק');
  if (bytes.length > 15_000_000) throw fail(413, 'הקובץ גדול מדי (עד 15MB)');
  return bytes;
};
const cleanMapping = (mapping, width) => {
  const out = {};
  const used = new Set();
  for (const [col, field] of Object.entries(mapping ?? {})) {
    const i = Number(col);
    if (!Number.isInteger(i) || i < 0 || i >= width || !FIELD_KEYS.includes(field) || used.has(field)) continue;
    out[i] = field; used.add(field);
  }
  return out;
};
const cleanFixed = fixed => Object.fromEntries(Object.entries(fixed ?? {}).filter(([k, v]) => FIELD_KEYS.includes(k) && k !== 'studentNo' && v != null && String(v).trim() !== '').map(([k, v]) => [k, String(v).trim().slice(0, 300)]));
const cleanOptions = o => ({ mode: MODES.includes(o?.mode) ? o.mode : 'create', dateOrder: o?.dateOrder === 'mdy' ? 'mdy' : 'dmy' });
/** הערכים של שורה לפי ההתאמה: עמודות, ואחריהן ערכים קבועים (ערך קבוע גובר) */
const valuesOf = (row, mapping, fixed) => {
  const v = {};
  for (const [col, field] of Object.entries(mapping)) { const x = row[Number(col)]; if (x != null && String(x).trim() !== '' && v[field] == null) v[field] = x; }
  return { ...v, ...fixed };
};
const STATUS_LABEL = { active: 'פעיל', suspended: 'מושהה', trial: 'ניסיון', left: 'עזב' };
const COL_FIELD = { last_name: 'lastName', first_name: 'firstName', first_name_full: 'firstNameFull', nickname: 'nickname', first_name_en: 'firstNameEn', last_name_en: 'lastNameEn',
  group_id: 'groupId', yeshiva_id: 'yeshivaId', kvutza_year: 'kvutzaYear', birth_date: 'birthDate', birth_hebrew: 'birthHebrew', phone: 'phone', phone_alt: 'phoneAlt', email: 'email',
  dorm_id: 'dormId', dorm_room: 'dormRoom', enrolled_on: 'enrolledOn', father_name: 'father', mother_name: 'mother', father_phone: 'fatherPhone', mother_phone: 'motherPhone',
  father_email: 'fatherEmail', mother_email: 'motherEmail', father_occupation: 'fatherOccupation', mother_occupation: 'motherOccupation', parents_phone_alt: 'parentsPhoneAlt',
  address: 'address', city: 'city', country: 'country', postal_code: 'postalCode' };

export function importRoutes({ db, demo = false }) {
  let access = null;
  const google = () => importDeps.google ?? (access ??= demo ? demoGoogle() : googleAccess());
  const workers = new Map();             // מזהה ייבוא -> { stop }
  const needAny = me => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, 'students.create') && !can(me, 'students.edit')) throw fail(403, 'אין הרשאה לייבא תלמידים'); };
  const needMode = (me, mode) => {
    if (mode !== 'update' && !can(me, 'students.create')) throw fail(403, 'אין לך הרשאה להוסיף תלמידים');
    if (mode !== 'create' && !can(me, 'students.edit')) throw fail(403, 'אין לך הרשאה לעדכן תלמידים');
  };
  const loadJob = async (me, id, { write = false } = {}) => {
    needAny(me);
    const job = (await db.query('SELECT * FROM student_imports WHERE id = $1', [String(id ?? '')])).rows[0];
    if (!job) throw fail(404, 'הייבוא לא נמצא');
    if (job.created_by !== me.id && !can(me, 'settings.manage')) throw fail(403, 'הייבוא הזה שייך למשתמש אחר');
    if (write && job.status === 'running' && workers.has(job.id)) throw fail(409, 'הייבוא כבר רץ');
    return job;
  };
  /** התלמידים הקיימים לפי המספר המזהה (כולם, בלי אלה שבסל) */
  const existingIndex = async () => {
    const rows = (await db.query(`SELECT s.*, (SELECT status FROM student_status_periods p WHERE p.student_id = s.id AND p.starts_on <= CURRENT_DATE ORDER BY starts_on DESC, id DESC LIMIT 1) AS status,
        array(SELECT class_id FROM class_members m WHERE m.student_id = s.id) AS class_ids
      FROM students s WHERE s.deleted_at IS NULL`)).rows;
    const byNo = new Map();
    const names = new Set();
    for (const r of rows) { const k = noKey(r.student_no); if (k) byNo.set(k, r); names.add(`${r.last_name}|${r.first_name}`); }
    return { byNo, names };
  };
  const dupKeys = (job, mapping) => {
    const col = Object.entries(mapping).find(([, f]) => f === 'studentNo')?.[0];
    if (col == null) return new Map();
    const first = new Map();
    job.rows.forEach((r, i) => { const k = noKey(String(r[Number(col)] ?? '').replace(/[\s.\-_]/g, '')); if (k && !first.has(k)) first.set(k, i); });
    return first;
  };

  /** בדיקה של שורה אחת (בלי לשמור): מה ייעשה בה, ואילו שגיאות יש */
  function planRow(job, i, ctx) {
    const { mapping, fixed, options, look, index, first, me } = ctx;
    const values = valuesOf(job.rows[i], mapping, fixed);
    const key = values.studentNo ? noKey(String(values.studentNo).replace(/[\s.\-_]/g, '')) : null;
    let target = null;
    const pre = [];
    if (options.mode === 'update' && !values.studentNo) pre.push(fieldError('MISSING_ID', 'studentNo'));
    if (options.mode !== 'create' && values.studentNo) {
      target = key ? index.byNo.get(key) ?? null : null;
      if (!target) pre.push(fieldError('NOT_FOUND', 'studentNo', values.studentNo));
      else if (first.get(key) !== i) pre.push(fieldError('DUPLICATE_IN_FILE', 'studentNo', values.studentNo));
    }
    const norm = normalizeStudent(values, look, { lenient: true, dateOrder: options.dateOrder, requireNames: !target && !pre.length });
    const errors = [...pre, ...norm.errors];
    if (!errors.length) {
      if (target && !canAccessStudent(me, { id: target.id, groupId: target.group_id, classIds: target.class_ids ?? [] })) errors.push(fieldError('OUT_OF_SCOPE'));
      else if (target && !can(me, 'students.edit')) errors.push(fieldError('NO_PERMISSION'));
      else if (!target && !can(me, 'students.create')) errors.push(fieldError('NO_PERMISSION'));
      else if (!target && !canAccessStudent(me, { id: '-', groupId: norm.student.group_id ?? null, classIds: [] })) errors.push(fieldError('OUT_OF_SCOPE', 'groupId'));
    }
    return { values, norm, target, errors };
  }
  const failure = errors => ({ status: 'failed', code: errors[0].code, reason: errors.map(e => e.reason).join(' · '), errors });

  async function photoFor(studentId, link, me) {
    try {
      const photo = await google().fetchPhoto(link);
      await savePhoto(db, studentId, photo, me.id);
      return 'ok';
    } catch (error) {
      if (!error.code) console.error('import photo', error.message);
      return error.code && ERROR_TEXT[error.code] ? error.code : 'PHOTO_FAILED';
    }
  }

  /** העבודה ברקע: כל שורה שממתינה נבדקת ונשמרת בנפרד, והתוצאות נשמרות במסד כל כמה שורות */
  function startWorker(jobId, me) {
    if (workers.has(jobId)) return;
    const worker = { stop: false };
    workers.set(jobId, worker);
    (async () => {
      const job = (await db.query('SELECT * FROM student_imports WHERE id = $1', [jobId])).rows[0];
      const mapping = cleanMapping(job.mapping, job.headers.length);
      const ctx = { mapping, fixed: cleanFixed(job.fixed), options: cleanOptions(job.options), look: await loadLookups(db), index: await existingIndex(), first: dupKeys(job, mapping), me };
      const results = { ...(job.results ?? {}) };
      let batch = {};
      let last = Date.now();
      const flush = async (force = false) => {
        if (!force && Object.keys(batch).length < 20 && Date.now() - last < 800) return;
        await db.query('UPDATE student_imports SET results = results || $2::jsonb, heartbeat = now() WHERE id = $1', [jobId, JSON.stringify(batch)]);
        batch = {}; last = Date.now();
        cacheFor(db).noteWrite();
      };
      const put = async (i, r) => { results[i] = r; batch[i] = r; await flush(); };
      for (let i = 0; i < job.rows.length; i++) {
        if (worker.stop) break;
        const prev = results[i];
        if (prev && DONE.has(prev.status)) {
          // שורה שנשמרה ורק התמונה שלה נכשלה: ניסיון חוזר לתמונה בלבד
          if (prev.photoRetry && prev.id) await put(i, { ...prev, photoRetry: undefined, photo: await photoFor(prev.id, valuesOf(job.rows[i], mapping, ctx.fixed).photo, me) });
          continue;
        }
        const plan = planRow(job, i, ctx);
        if (plan.errors.length) { await put(i, failure(plan.errors)); continue; }
        try {
          const name = `${plan.norm.student.last_name ?? plan.target?.last_name ?? ''} ${plan.norm.student.first_name ?? plan.target?.first_name ?? ''}`.trim();
          let r;
          if (plan.target) {
            const changed = await db.tx(q => patchStudent(q, me, { ...plan.target, status: plan.target.status }, plan.norm));
            r = { status: 'updated', id: plan.target.id, studentNo: plan.target.student_no, name, changed };
          } else {
            const made = await db.tx(q => insertStudent(q, me, plan.norm, { source: 'import' }));
            const same = ctx.index.names.has(`${plan.norm.student.last_name}|${plan.norm.student.first_name}`);
            ctx.index.names.add(`${plan.norm.student.last_name}|${plan.norm.student.first_name}`);
            r = { status: 'created', id: made.id, studentNo: made.studentNo, name, ...(same ? { warning: 'SAME_NAME' } : {}) };
          }
          if (plan.norm.photo) r.photo = await photoFor(r.id, plan.norm.photo, me);
          await put(i, r);
        } catch (error) {
          console.error('import row failed', jobId, i, error.message);
          await put(i, { status: 'failed', code: 'SERVER', reason: `${ERROR_TEXT.SERVER}: ${String(error.message).slice(0, 120)}` });
        }
      }
      await flush(true);
      const counts = countsOf(job.rows.length, results);
      await db.query('UPDATE student_imports SET status = $2, finished_at = now(), heartbeat = now() WHERE id = $1', [jobId, worker.stop ? 'stopped' : 'done']);
      await audit(db, { userId: me.id, action: 'student.import', entity: 'student_import', entityId: jobId, after: { ...counts, mode: ctx.options.mode, source: job.source?.kind, stopped: worker.stop || undefined } });
    })().catch(async error => {
      console.error('import failed', jobId, error);
      await db.query("UPDATE student_imports SET status = 'stopped', heartbeat = now() WHERE id = $1", [jobId]).catch(() => {});
      await recordFault(db, { kind: 'import', severity: 'error', summary: 'ייבוא תלמידים נעצר בגלל תקלה. אפשר להמשיך אותו ממסך הייבוא.', details: { jobId, error: String(error.message).slice(0, 200) }, userId: me.id });
    }).finally(() => { workers.delete(jobId); cacheFor(db).noteWrite(); });
  }

  const countsOf = (total, results) => {
    const c = { total, created: 0, updated: 0, failed: 0, pending: 0, photoFailed: 0, photos: 0 };
    for (let i = 0; i < total; i++) {
      const r = results?.[i];
      if (!r || r.status === 'pending') c.pending++;
      else if (r.status === 'created') c.created++;
      else if (r.status === 'updated') c.updated++;
      else if (r.status === 'failed') c.failed++;
      if (r?.photo === 'ok') c.photos++;
      else if (r?.photo) c.photoFailed++;
    }
    return c;
  };
  /** מצב הייבוא למסך: עבודה שרצה אבל לא מתעדכנת (השרת הופעל מחדש) מוצגת כ"נעצר", ואפשר להמשיך אותה */
  const view = (job, { full = true } = {}) => {
    const stale = job.status === 'running' && !workers.has(job.id) && (!job.heartbeat || Date.now() - new Date(job.heartbeat).getTime() > 90_000);
    const results = job.results ?? {};
    const counts = countsOf(job.rows.length, results);
    const line = i => job.source?.lines?.[i] ?? i + 2;          // מספר השורה בקובץ המקורי
    const out = { id: job.id, status: stale ? 'stopped' : job.status, running: workers.has(job.id), source: job.source, headers: job.headers, total: job.rows.length,
      mapping: job.mapping ?? {}, fixed: job.fixed ?? {}, options: cleanOptions(job.options), counts, createdAt: job.created_at, startedAt: job.started_at, finishedAt: job.finished_at };
    if (!full) return out;
    out.fields = FIELDS.map(([key, label]) => ({ key, label }));
    out.codes = ERROR_TEXT;
    out.sample = job.rows.slice(0, 8);
    out.failed = [];
    out.done = [];
    for (let i = 0; i < job.rows.length; i++) {
      const r = results[i];
      if (r?.status === 'failed') out.failed.push({ index: i, line: line(i), code: r.code, reason: r.reason, errors: r.errors ?? [], values: job.rows[i] });
      else if (r && DONE.has(r.status)) out.done.push({ index: i, line: line(i), status: r.status, id: r.id, studentNo: r.studentNo, name: r.name, photo: r.photo ?? null, warning: r.warning ?? null, changed: r.changed });
    }
    out.done = out.done.slice(-300);
    out.photoProblems = Object.entries(results).filter(([, r]) => r.photo && r.photo !== 'ok').length;
    return out;
  };

  async function createDraft(me, { raw, source, sheets = null, sheet = null }) {
    const { headers, rows, lines } = toTable(raw);
    if (!headers.length || !rows.length) throw fail(400, 'לא נמצאו שורות. השורה הראשונה צריכה להיות שורת כותרות, ומתחתיה שורה לכל תלמיד.');
    const id = `imp-${newId(8)}`;
    const mapping = guessMapping(headers);
    await db.query('INSERT INTO student_imports (id, created_by, source, headers, rows, mapping, fixed, options) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, me.id, JSON.stringify({ ...source, ...(sheet ? { sheet } : {}), lines }), JSON.stringify(headers), JSON.stringify(rows), JSON.stringify(mapping), '{}', JSON.stringify(cleanOptions({}))]);
    await audit(db, { userId: me.id, action: 'student.import.read', entity: 'student_import', entityId: id, after: { source: source.kind, name: source.name, rows: rows.length, columns: headers.length } });
    const job = (await db.query('SELECT * FROM student_imports WHERE id = $1', [id])).rows[0];
    return { ...view(job), sheets, sheet };
  }
  const readSheet = async url => {
    try { return await google().readSheet(String(url ?? '').trim()); }
    catch (error) { if (error.code) throw fail(400, error.message); throw error; }
  };
  /** שמירת ההתאמה וההגדרות, והפעלת העבודה ברקע */
  async function start(me, job, body) {
    const mapping = cleanMapping(body.mapping ?? job.mapping, job.headers.length);
    const fixed = cleanFixed(body.fixed ?? job.fixed);
    const options = cleanOptions(body.options ?? job.options);
    needMode(me, options.mode);
    const fields = new Set([...Object.values(mapping), ...Object.keys(fixed)]);
    if (options.mode !== 'update' && !(fields.has('lastName') && (fields.has('firstName') || fields.has('firstNameFull')))) throw fail(400, 'צריך להתאים עמודה לשם המשפחה ועמודה לשם הפרטי');
    if (options.mode !== 'create' && !fields.has('studentNo')) throw fail(400, 'לעדכון תלמידים קיימים צריך להתאים עמודה למספר המזהה');
    await db.query("UPDATE student_imports SET mapping = $2, fixed = $3, options = $4, status = 'running', started_at = COALESCE(started_at, now()), finished_at = NULL, heartbeat = now() WHERE id = $1",
      [job.id, JSON.stringify(mapping), JSON.stringify(fixed), JSON.stringify(options)]);
    startWorker(job.id, me);
  }

  return {
    /** קריאת קובץ (xlsx / csv, כ־data URL) או גיליון Google (קישור), ושמירה כטיוטה עם ניחוש ההתאמה */
    'POST /api/students/import/parse': async ({ me, body }) => {
      needAny(me);
      if (body.kind === 'sheet') {
        const r = await readSheet(body.url);
        return createDraft(me, { raw: r.rows, source: { kind: 'sheet', url: String(body.url).trim().slice(0, 500), name: r.title } });
      }
      const bytes = parseDataUrl(body.dataUrl);
      const name = String(body.name ?? 'קובץ').slice(0, 200);
      if (/\.xls$/i.test(name) && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw fail(400, 'זה קובץ Excel בפורמט הישן (xls). פותחים אותו ושומרים כ־xlsx, או כ־CSV, ומעלים שוב.');
      const isXlsx = bytes[0] === 0x50 && bytes[1] === 0x4b;
      let parsed;
      try { parsed = isXlsx ? readXlsx(bytes, { sheet: body.sheet ?? 0 }) : readCsv(bytes); }
      catch { throw fail(400, 'לא הצלחנו לקרוא את הקובץ. אפשר להעלות קובץ Excel (xlsx) או CSV.'); }
      return createDraft(me, { raw: parsed.rows, source: { kind: isXlsx ? 'xlsx' : 'csv', name }, sheets: parsed.sheets ?? null, sheet: parsed.sheet ?? null });
    },

    'GET /api/students/import/job': async ({ me, url }) => view(await loadJob(me, url.searchParams.get('id')), { full: url.searchParams.get('brief') !== '1' }),

    'GET /api/students/imports': async ({ me }) => {
      needAny(me);
      const all = can(me, 'settings.manage');
      const rows = (await db.query(`SELECT i.*, u.display_name AS by_name FROM student_imports i LEFT JOIN users u ON u.id = i.created_by
        WHERE ($1 OR i.created_by = $2) ORDER BY i.created_at DESC LIMIT 30`, [all, me.id])).rows;
      return { imports: rows.map(j => ({ ...view(j, { full: false }), by: j.by_name })) };
    },

    /** תצוגה מקדימה לפי ההתאמה: השורות הראשונות אחרי בדיקה, וסיכום הבעיות בכל הקובץ. לא נשמר דבר. */
    'POST /api/students/import/preview': async ({ me, body }) => {
      const job = await loadJob(me, body.id);
      const mapping = cleanMapping(body.mapping ?? job.mapping, job.headers.length);
      const ctx = { mapping, fixed: cleanFixed(body.fixed ?? job.fixed), options: cleanOptions(body.options ?? job.options), look: await loadLookups(db), index: await existingIndex(), first: dupKeys(job, mapping), me };
      await db.query('UPDATE student_imports SET mapping = $2, fixed = $3, options = $4 WHERE id = $1 AND status = $5', [job.id, JSON.stringify(mapping), JSON.stringify(ctx.fixed), JSON.stringify(ctx.options), 'draft']);
      const byCode = {};
      let bad = 0, create = 0, update = 0;
      const examples = [];
      const sample = [];
      const fields = [...new Set([...Object.values(mapping), ...Object.keys(ctx.fixed)])].filter(f => f !== 'studentNo' || ctx.options.mode !== 'create');
      for (let i = 0; i < job.rows.length; i++) {
        const plan = planRow(job, i, ctx);
        if (plan.errors.length) {
          bad++;
          for (const e of plan.errors) byCode[e.code] = (byCode[e.code] ?? 0) + 1;
          if (examples.length < 30) examples.push({ index: i, line: job.source?.lines?.[i] ?? i + 2, reason: plan.errors.map(e => e.reason).join(' · ') });
        } else if (plan.target) update++; else create++;
        if (i < 8) {
          const shown = {};
          for (const [col, v] of [...Object.entries(plan.norm.student), ...Object.entries(plan.norm.family)]) if (COL_FIELD[col] && fields.includes(COL_FIELD[col])) shown[COL_FIELD[col]] = v;
          if (plan.norm.studentNo && fields.includes('studentNo')) shown.studentNo = plan.norm.studentNo;
          if (plan.norm.status) shown.status = STATUS_LABEL[plan.norm.status];
          if (plan.norm.photo) shown.photo = plan.norm.photo;
          for (const f of ['groupId', 'yeshivaId', 'dormId']) if (shown[f]) shown[f] = { groupId: ctx.look.group, yeshivaId: ctx.look.yeshiva, dormId: ctx.look.dorm }[f](shown[f])?.name ?? shown[f];
          sample.push({ index: i, line: job.source?.lines?.[i] ?? i + 2, values: shown, action: plan.errors.length ? 'failed' : plan.target ? 'update' : 'create', errors: plan.errors.map(e => e.reason) });
        }
      }
      return { fields: fields.map(f => ({ key: f, label: FIELD_LABEL[f] })), sample, total: job.rows.length, create, update, bad, byCode: Object.entries(byCode).map(([code, n]) => ({ code, n, text: ERROR_TEXT[code] ?? code })), examples };
    },

    'POST /api/students/import/start': async ({ me, body }) => {
      const job = await loadJob(me, body.id, { write: true });
      await start(me, job, body);
      return { ok: true, id: job.id };
    },

    /**
     * ניסיון חוזר: rows [{ index, values: [ערך לכל עמודה] }] (תיקון ערכים של שורות שנכשלו), indexes [..] (בלי שינוי),
     * photos: true = גם תמונות שלא יובאו (למשל אחרי ששיתפו אותן). שורה שכבר נשמרה לא נוצרת שוב.
     */
    'POST /api/students/import/retry': async ({ me, body }) => {
      const job = await loadJob(me, body.id, { write: true });
      needMode(me, cleanOptions(job.options).mode);
      const rows = job.rows;
      const results = { ...(job.results ?? {}) };
      const touched = new Set();
      for (const fix of Array.isArray(body.rows) ? body.rows.slice(0, 5000) : []) {
        const i = Number(fix?.index);
        if (!Number.isInteger(i) || i < 0 || i >= rows.length || !Array.isArray(fix.values)) continue;
        if (results[i] && DONE.has(results[i].status)) continue;
        rows[i] = job.headers.map((_, c) => String(fix.values[c] ?? '').trim().slice(0, 500));
        touched.add(i);
      }
      for (const i of Array.isArray(body.indexes) ? body.indexes.map(Number) : []) if (Number.isInteger(i) && i >= 0 && i < rows.length) touched.add(i);
      if (body.failed === true) for (let i = 0; i < rows.length; i++) if (results[i]?.status === 'failed') touched.add(i);
      for (const i of touched) if (!results[i] || !DONE.has(results[i].status)) results[i] = { status: 'pending' };
      let photos = 0;
      if (body.photos === true) for (const [i, r] of Object.entries(results)) if (DONE.has(r.status) && r.photo && r.photo !== 'ok') { results[i] = { ...r, photoRetry: true }; photos++; }
      if (!touched.size && !photos) throw fail(400, 'אין שורות לנסות שוב');
      await db.query('UPDATE student_imports SET rows = $2, results = $3 WHERE id = $1', [job.id, JSON.stringify(rows), JSON.stringify(results)]);
      await audit(db, { userId: me.id, action: 'student.import.retry', entity: 'student_import', entityId: job.id, after: { rows: touched.size, photos } });
      await start(me, { ...job, rows }, {});
      return { ok: true, rows: touched.size, photos };
    },

    'POST /api/students/import/stop': async ({ me, body }) => {
      const job = await loadJob(me, body.id);
      const w = workers.get(job.id);
      if (w) w.stop = true;
      else if (job.status === 'running') await db.query("UPDATE student_imports SET status = 'stopped' WHERE id = $1", [job.id]);
      return { ok: true };
    },

    /**
     * ייבוא מגיליון בפעולה אחת (לעוזר ה־AI ולחיבור MCP): קריאה, התאמה אוטומטית לפי הכותרות (או mapping: { כותרת: שדה }),
     * ערכים קבועים (fixed), ומצב (mode). start: false = רק קריאה ותצוגה מקדימה, בלי להתחיל.
     */
    'POST /api/students/import/sheet': async ({ me, body }) => {
      needAny(me);
      const options = cleanOptions({ mode: body.mode, dateOrder: body.dateOrder });
      needMode(me, options.mode);
      const r = await readSheet(body.url);
      const draft = await createDraft(me, { raw: r.rows, source: { kind: 'sheet', url: String(body.url).trim().slice(0, 500), name: r.title } });
      let mapping = draft.mapping;
      if (body.mapping && typeof body.mapping === 'object') {
        mapping = {};
        for (const [header, field] of Object.entries(body.mapping)) { const i = draft.headers.findIndex(h => h.trim() === String(header).trim()); if (i >= 0) mapping[i] = field; }
      }
      const job = (await db.query('SELECT * FROM student_imports WHERE id = $1', [draft.id])).rows[0];
      const named = m => Object.fromEntries(Object.entries(cleanMapping(m, draft.headers.length)).map(([i, f]) => [draft.headers[Number(i)], f]));
      if (body.start === false) {
        await db.query('UPDATE student_imports SET mapping = $2, fixed = $3, options = $4 WHERE id = $1', [job.id, JSON.stringify(cleanMapping(mapping, draft.headers.length)), JSON.stringify(cleanFixed(body.fixed)), JSON.stringify(options)]);
        return { id: job.id, started: false, total: draft.total, headers: draft.headers, mapping: named(mapping), unmapped: draft.headers.filter((_, i) => !cleanMapping(mapping, draft.headers.length)[i]) };
      }
      await start(me, job, { mapping, fixed: body.fixed, options });
      return { id: job.id, started: true, total: draft.total, headers: draft.headers, mapping: named(mapping), unmapped: draft.headers.filter((_, i) => !cleanMapping(mapping, draft.headers.length)[i]),
        note: 'הייבוא רץ ברקע. המצב: student_import_status, או במסך מסד תלמידים ← ייבוא.' };
    },
  };
}
