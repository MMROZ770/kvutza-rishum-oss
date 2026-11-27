// מסמכי תלמיד: חיצוני (נשמר כמות שהוא) או פנימי (מוצפן במפתח של מערכת הרישום בלבד).
// מערכת הרישום היא מקור האמת למסמכים: האזור האישי מציג להורים רק מה שמסווג כאן "חיצוני".
// שינוי סיווג (למי שמורשה) מצפין או מפענח את הקובץ, והמסמך נעלם מהאזור האישי או מופיע בו מיד.
// מחיקה היא "רכה": המסמך מוסתר, והפעולה נרשמת ביומן.
import { audit } from './store.mjs';
import { can } from './permissions.mjs';
import { studentInScope } from './staff.mjs';
import { newId } from './security.mjs';
import { toBin } from './recycle-bin.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const TYPES = new Map([['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['text/plain', 'txt'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'], ['application/msword', 'doc']]);
/** סוגים שאי אפשר להעלות כאן אבל קיימים בארכיון של האזור האישי הישן: רק כדי לתת לקובץ שיורד סיומת נכונה */
const MORE_EXTENSIONS = new Map([['image/gif', 'gif'], ['image/heic', 'heic'], ['image/tiff', 'tif'], ['application/rtf', 'rtf'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'], ['application/vnd.ms-excel', 'xls']]);
/**
 * שם הקובץ להורדה: שם המסמך עם הסיומת של הסוג שלו, פעם אחת בלבד (בלי סיומת הטלפון והמחשב לא יודעים לפתוח את הקובץ).
 * משמש גם את ההורדה כאן וגם את ההורדה מהאזור האישי (src/portal-api.mjs), כדי שהשם יהיה זהה בשני המקומות.
 */
export function downloadName(title, mime) {
  const type = String(mime ?? '').split(';')[0].trim().toLowerCase();
  const ext = TYPES.get(type) ?? MORE_EXTENSIONS.get(type) ?? 'bin';
  const name = String(title ?? '').trim() || 'מסמך';
  const has = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1].toLowerCase();
  return has === ext || (has === 'jpeg' && ext === 'jpg') ? name : `${name}.${ext}`;
}
export const DOC_CATEGORIES = ['טופס רישום', 'טופס היכרות (תקנון)', 'המלצת ראש ישיבה', 'אישור הורים', 'רפואי', 'תקנון חתום', 'התכתבות', 'מבחן', 'אחר'];
const MAX_BYTES = 15_000_000;

export const canSeeDoc = (me, visibility) => can(me, visibility === 'internal' ? 'documents.internal' : 'documents.external');

// ===== מסמכים מהאזור האישי =====
// טופסי הרישום ושאר המסמכים שהועלו באזור האישי שמורים בטבלה שלו (portal_documents), באותו מסד נתונים.
// המערכת קוראת אותם משם בלי להעתיק: כך יש עותק אחד, ומה שמתווסף באזור האישי מופיע כאן מיד.
// הם מוצגים כמסמכים חיצוניים (ההורים רואים אותם באזור האישי), לקריאה בלבד. המזהה שלהם כאן מתחיל ב־"portal:".
const PORTAL = 'portal:';
const portalCheck = new WeakMap();
async function hasPortalDocuments(db) {
  const hit = portalCheck.get(db);
  if (hit && Date.now() - hit.at < 300_000) return hit.exists;
  let exists = false;
  try { exists = !!(await db.query("SELECT to_regclass('public.portal_documents') AS t")).rows[0]?.t; } catch { exists = false; }
  portalCheck.set(db, { at: Date.now(), exists });
  return exists;
}
const portalCategory = name => (/רישום|registration/i.test(name ?? '') ? 'טופס רישום' : /המלצ/.test(name ?? '') ? 'המלצת ראש ישיבה' : /תקנון/.test(name ?? '') ? 'תקנון חתום' : /אישור/.test(name ?? '') ? 'אישור הורים' : 'אחר');
// מסמך בלי שם קובץ הוא טופס ההיכרות (התקנון) שמולא באזור האישי עצמו
const portalTitle = name => String(name ?? '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').trim() || 'טופס היכרות (תקנון)';
const portalDoc = (r, o) => ({ id: `${PORTAL}${r.id}`, title: o?.title || portalTitle(r.local_name), category: o?.category || (r.local_name ? portalCategory(r.local_name) : 'טופס היכרות (תקנון)'),
  visibility: o?.visibility || 'external', mime: r.mime, source: 'portal' });
async function overridesFor(db, ids) {
  if (!ids.length) return new Map();
  return new Map((await db.query('SELECT doc_id, title, category, visibility, deleted_at FROM document_overrides WHERE doc_id = ANY($1)', [ids])).rows.map(r => [r.doc_id, r]));
}
const portalDate = v => { const d = new Date(v); return v && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

export async function listDocuments(db, me, studentId) {
  const rows = (await db.query(`SELECT d.id, d.title, d.category, d.visibility, d.mime, d.size_bytes, d.created_at, u.display_name AS by_name
    FROM documents d LEFT JOIN users u ON u.id = d.created_by WHERE d.student_id = $1 AND d.deleted_at IS NULL ORDER BY d.created_at DESC`, [studentId])).rows;
  const own = rows.filter(r => canSeeDoc(me, r.visibility)).map(r => ({ id: r.id, title: r.title, category: r.category, visibility: r.visibility, mime: r.mime,
    size: r.size_bytes, createdAt: r.created_at, by: r.by_name }));
  if (!canSeeDoc(me, 'external') || !(await hasPortalDocuments(db))) return own;
  const portal = (await db.query(`SELECT id, mime, local_name, local_date, octet_length(data) AS size FROM public.portal_documents WHERE student = $1 ORDER BY local_date DESC NULLS LAST, id`, [studentId])).rows;
  const over = await overridesFor(db, portal.map(r => `${PORTAL}${r.id}`));
  return [...own, ...portal.filter(r => !over.get(`${PORTAL}${r.id}`)?.deleted_at)      // round 15: deleted here = hidden everywhere
    .map(r => ({ ...portalDoc(r, over.get(`${PORTAL}${r.id}`)), size: Number(r.size), createdAt: portalDate(r.local_date), by: 'האזור האישי' }))
    .filter(d => canSeeDoc(me, d.visibility))];
}

export async function readDocument(db, me, cipher, id) {
  if (String(id).startsWith(PORTAL)) {
    if (!(await hasPortalDocuments(db))) return null;
    const r = (await db.query('SELECT id, student, mime, data, local_name FROM public.portal_documents WHERE id = $1', [String(id).slice(PORTAL.length)])).rows[0];
    if (!r || !(await studentInScope(db, me, r.student))) return null;
    const o = (await overridesFor(db, [`${PORTAL}${r.id}`])).get(`${PORTAL}${r.id}`);
    if (o?.deleted_at) return null;
    const doc = portalDoc(r, o);
    if (!canSeeDoc(me, doc.visibility)) return null;
    return { ...doc, student_id: r.student, bytes: Buffer.from(r.data) };
  }
  const d = (await db.query('SELECT * FROM documents WHERE id = $1 AND deleted_at IS NULL', [String(id)])).rows[0];
  if (!d || !canSeeDoc(me, d.visibility)) return null;
  if (!(await studentInScope(db, me, d.student_id))) return null;
  const bytes = d.visibility === 'internal' ? cipher.decryptBytes(d.bytes_enc) : Buffer.from(d.bytes_plain);
  return { ...d, bytes };
}

export function documentRoutes({ db, cipher }) {
  return {
    'GET /api/documents': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'documents.external') && !can(me, 'documents.internal')) throw fail(403, 'אין הרשאה');
      const id = url.searchParams.get('studentId');
      if (!(await studentInScope(db, me, id))) throw fail(404, 'התלמיד לא נמצא');
      return { documents: await listDocuments(db, me, id), categories: DOC_CATEGORIES, canInternal: can(me, 'documents.internal'), canUpload: can(me, 'students.edit'),
        canClassify: can(me, 'classification.change') && can(me, 'documents.internal') && can(me, 'documents.external') };
    },

    'GET /api/document': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const d = await readDocument(db, me, cipher, url.searchParams.get('id'));
      if (!d) throw fail(404, 'המסמך לא נמצא');
      await audit(db, { userId: me.id, action: 'document.view', entity: 'document', entityId: d.id, after: { studentId: d.student_id, visibility: d.visibility } });
      const inline = d.mime === 'application/pdf' || d.mime.startsWith('image/') || d.mime === 'text/plain';
      return { raw: d.bytes, type: d.mime, filename: downloadName(d.title, d.mime), inline: inline && url.searchParams.get('download') !== '1' };
    },

    'POST /api/documents/upload': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.edit')) throw fail(403, 'אין הרשאה');
      const visibility = body.visibility === 'external' ? 'external' : 'internal';       // ברירת מחדל: פנימי
      if (!canSeeDoc(me, visibility)) throw fail(403, 'אין הרשאה למסמכים מהסוג הזה');
      const student = await studentInScope(db, me, body.studentId);
      if (!student) throw fail(404, 'התלמיד לא נמצא');
      const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(body.dataUrl ?? ''));
      if (!m || !TYPES.has(m[1].toLowerCase())) throw fail(400, 'סוג הקובץ לא נתמך. אפשר להעלות PDF, תמונה, Word או טקסט.');
      const bytes = Buffer.from(m[2], 'base64');
      if (!bytes.length || bytes.length > MAX_BYTES) throw fail(413, 'הקובץ גדול מדי (עד 15MB)');
      const title = String(body.title ?? '').trim().slice(0, 160);
      if (!title) throw fail(400, 'צריך לתת שם למסמך');
      const category = DOC_CATEGORIES.includes(body.category) ? body.category : 'אחר';
      const id = `doc-${newId(10)}`;
      await db.tx(async q => {
        await q.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain, bytes_enc, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, student.id, title, category, visibility, m[1].toLowerCase(), bytes.length,
          visibility === 'external' ? bytes : null, visibility === 'internal' ? cipher.encryptBytes(bytes) : null, me.id]);
        await audit(q, { userId: me.id, action: 'document.upload', entity: 'document', entityId: id, after: { studentId: student.id, title, visibility, category } });
      });
      return { id };
    },

    // שינוי שם, קטגוריה או סיווג של מסמך. שינוי סיווג דורש הרשאה נפרדת ואישור מפורש:
    // מסמך שהופך ל"חיצוני" יוצג להורים באזור האישי, ומסמך שהופך ל"פנימי" ייעלם משם.
    'POST /api/documents/update': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.edit')) throw fail(403, 'אין הרשאה');
      const d = await readDocument(db, me, cipher, body.id);
      if (!d) throw fail(404, 'המסמך לא נמצא');
      const title = 'title' in body ? String(body.title ?? '').trim().slice(0, 160) : d.title;
      if (!title) throw fail(400, 'צריך לתת שם למסמך');
      const category = 'category' in body ? (DOC_CATEGORIES.includes(body.category) ? body.category : 'אחר') : d.category;
      const visibility = 'visibility' in body ? (body.visibility === 'external' ? 'external' : 'internal') : d.visibility;
      if (visibility !== d.visibility) {
        if (!can(me, 'classification.change')) throw fail(403, 'אין הרשאה לשנות סיווג של מסמך');
        if (!canSeeDoc(me, visibility)) throw fail(403, 'אין הרשאה למסמכים מהסוג הזה');
        if (body.confirm !== true) throw fail(409, 'נדרש אישור מפורש לשינוי סיווג');
      }
      await db.tx(async q => {
        if (d.source === 'portal') {
          await q.query(`INSERT INTO document_overrides (doc_id, title, category, visibility, updated_by) VALUES ($1,$2,$3,$4,$5)
            ON CONFLICT (doc_id) DO UPDATE SET title = EXCLUDED.title, category = EXCLUDED.category, visibility = EXCLUDED.visibility, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [d.id, title, category, visibility, me.id]);
        } else {
          await q.query('UPDATE documents SET title = $2, category = $3, visibility = $4, bytes_plain = $5, bytes_enc = $6 WHERE id = $1',
            [d.id, title, category, visibility, visibility === 'external' ? d.bytes : null, visibility === 'internal' ? cipher.encryptBytes(d.bytes) : null]);
        }
        await audit(q, { userId: me.id, action: visibility !== d.visibility ? 'document.classify' : 'document.update', entity: 'document', entityId: d.id,
          before: { title: d.title, category: d.category, visibility: d.visibility }, after: { studentId: d.student_id, title, category, visibility } });
      });
      return { ok: true };
    },

    'POST /api/documents/delete': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.edit')) throw fail(403, 'אין הרשאה');
      const d = await readDocument(db, me, cipher, body.id);
      if (!d) throw fail(404, 'המסמך לא נמצא');
      // round 15: a document from the old portal's archive is deleted here too: hidden everywhere (the file stays where it is), restorable
      if (d.source === 'portal') {
        await db.tx(async q => {
          await q.query(`INSERT INTO document_overrides (doc_id, deleted_at, updated_by) VALUES ($1, now(), $2)
            ON CONFLICT (doc_id) DO UPDATE SET deleted_at = now(), updated_by = EXCLUDED.updated_by, updated_at = now()`, [d.id, me.id]);
          await toBin(q, { kind: 'portal-document', refId: d.id, studentId: d.student_id, label: d.title, by: me.id });
          await audit(q, { userId: me.id, action: 'document.delete', entity: 'document', entityId: d.id, after: { studentId: d.student_id, title: d.title, source: 'portal' } });
        });
        return { ok: true };
      }
      await db.tx(async q => {
        await q.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [d.id]);
        await toBin(q, { kind: 'document', refId: d.id, studentId: d.student_id, label: d.title, by: me.id });     // אדמין יכול לשחזר מסל המחזור
        await audit(q, { userId: me.id, action: 'document.delete', entity: 'document', entityId: d.id, after: { studentId: d.student_id, title: d.title } });
      });
      return { ok: true };
    },
  };
}
