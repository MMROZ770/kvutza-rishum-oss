// תלמידים: הוספה (טופס "תלמיד חדש", עוזר ה־AI, חיבור MCP), עדכון של כמה תלמידים יחד, מחיקה לסל המחזור,
// המספר המזהה (קידומת לכל ישיבה) ושיוך קבצים לתלמידים לפי המספר המזהה שבשם הקובץ.
// תלמיד שנוצר כאן אינו מדעתא (אין לו daata_id), ולכן הסנכרון מדעתא לעולם לא נוגע בו: לא מעדכן ולא מוחק.
import { audit, getSetting, displayNames } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { studentsInScope } from './staff.mjs';
import { cacheFor } from './cache.mjs';
import { newId } from './security.mjs';
import { localDate } from './schedule.mjs';
import { loadLookups, normalizeStudent } from './student-fields.mjs';
import { toBin } from './recycle-bin.mjs';
import { DOC_CATEGORIES } from './documents.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const STATUS_LABEL = { active: 'פעיל', suspended: 'מושהה', trial: 'ניסיון', left: 'עזב' };
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const SOURCES = new Set(['manual', 'import', 'ai', 'mcp']);
const PREFIX = /^[A-Z]{2}$/;

/** תמונה מ־data URL (מהדפדפן), עם אותן מגבלות כמו בהעלאה מהכרטיס */
export function photoFromDataUrl(dataUrl, maxBytes) {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl ?? ''));
  if (!m) throw fail(400, 'קובץ התמונה לא תקין');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw fail(413, 'התמונה גדולה מדי');
  if (!PHOTO_TYPES.has(m[1].toLowerCase())) throw fail(400, 'אפשר להעלות תמונה מסוג JPEG, PNG או WebP');
  return { mime: m[1].toLowerCase(), bytes };
}

export async function savePhoto(q, studentId, { mime, bytes, thumb = null }, by) {
  await q.query(`INSERT INTO student_photos (student_id, mime, bytes, thumb, updated_by) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (student_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, thumb = EXCLUDED.thumb, updated_at = now(), updated_by = EXCLUDED.updated_by`,
  [studentId, mime, bytes, thumb, by]);
}

/**
 * יצירת תלמיד אחד מנתונים שכבר נבדקו (normalizeStudent), בתוך עסקה. מקבל מספר מזהה אוטומטית (טריגר במסד).
 * @returns {Promise<{ id: string, studentNo: string }>}
 */
export async function insertStudent(q, me, norm, { source = 'manual' } = {}) {
  const id = `st-${newId(9)}`;
  const student = { ...norm.student, enrolled_on: norm.student.enrolled_on ?? localDate() };
  const cols = Object.keys(student);
  const row = (await q.query(`INSERT INTO students (id, ${cols.join(', ')}, source, created_by) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, $${cols.length + 2}, $${cols.length + 3})
    RETURNING student_no`, [id, ...cols.map(c => student[c]), SOURCES.has(source) ? source : 'manual', me.id])).rows[0];
  const status = norm.status ?? 'active';
  await q.query('INSERT INTO student_status_periods (student_id, status, starts_on, reason, created_by) VALUES ($1,$2,$3,$4,$5)',
    [id, status, student.enrolled_on, 'תלמיד חדש', me.id]);
  if (status === 'left') await q.query('UPDATE students SET exit_on = $2 WHERE id = $1', [id, student.enrolled_on]);
  const fcols = Object.keys(norm.family ?? {});
  if (fcols.length) {
    const familyId = `f-${newId(8)}`;
    await q.query(`INSERT INTO families (id, ${fcols.join(', ')}) VALUES ($1, ${fcols.map((_, i) => `$${i + 2}`).join(', ')})`, [familyId, ...fcols.map(c => norm.family[c])]);
    await q.query('INSERT INTO student_families (student_id, family_id) VALUES ($1,$2)', [id, familyId]);
  }
  await audit(q, { userId: me.id, action: 'student.create', entity: 'student', entityId: id, after: { ...student, studentNo: row.student_no, status, family: norm.family, source } });
  return { id, studentNo: row.student_no };
}

/**
 * עדכון תלמיד קיים מנתונים שכבר נבדקו: רק השדות שנשלחו. משפחה חדשה נוצרת אם אין.
 * (העריכה מהכרטיס עוברת ב־people.mjs; זה משמש את הייבוא.)
 */
export async function patchStudent(q, me, current, norm, { action = 'student.update' } = {}) {
  const cols = Object.keys(norm.student).filter(c => (current[c] instanceof Date ? current[c].toISOString().slice(0, 10) : current[c] ?? null) !== norm.student[c]);
  if (cols.length) {
    const before = Object.fromEntries(cols.map(c => [c, current[c] instanceof Date ? current[c].toISOString().slice(0, 10) : current[c] ?? null]));
    await q.query(`UPDATE students SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [current.id, ...cols.map(c => norm.student[c])]);
    await audit(q, { userId: me.id, action, entity: 'student', entityId: current.id, before, after: Object.fromEntries(cols.map(c => [c, norm.student[c]])) });
  }
  const fcols = Object.keys(norm.family ?? {});
  if (fcols.length) {
    let familyId = (await q.query('SELECT family_id FROM student_families WHERE student_id = $1 LIMIT 1', [current.id])).rows[0]?.family_id;
    if (!familyId) {
      familyId = `f-${newId(8)}`;
      await q.query('INSERT INTO families (id) VALUES ($1)', [familyId]);
      await q.query('INSERT INTO student_families (student_id, family_id) VALUES ($1,$2)', [current.id, familyId]);
    }
    await q.query(`UPDATE families SET ${fcols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [familyId, ...fcols.map(c => norm.family[c])]);
    await audit(q, { userId: me.id, action: 'family.update', entity: 'student', entityId: current.id, after: norm.family });
  }
  if (norm.status && norm.status !== (current.status ?? 'active')) {
    await q.query('INSERT INTO student_status_periods (student_id, status, starts_on, reason, created_by) VALUES ($1,$2,$3,$4,$5)', [current.id, norm.status, localDate(), 'עדכון מייבוא', me.id]);
    if (norm.status === 'left') await q.query('UPDATE students SET exit_on = $2 WHERE id = $1', [current.id, localDate()]);
    await audit(q, { userId: me.id, action: 'student.status', entity: 'student', entityId: current.id, after: { status: norm.status, startsOn: localDate() } });
  }
  return cols.length + fcols.length + (norm.status ? 1 : 0);
}

/** מחיקה לסל המחזור (מחיקה רכה). התלמיד נעלם מכל המסכים, מהרישום, מהדוחות, מהייצוא ומהעוזר, עד שאדמין משחזר. */
export async function binStudent(q, me, s, names) {
  const r = await q.query('UPDATE students SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id', [s.id, me.id]);
  if (!r.rows.length) return false;
  await toBin(q, { kind: 'student', refId: s.id, studentId: s.id, label: `${names.get(s.id) ?? `${s.last_name} ${s.first_name}`}${s.student_no ? ` · ${s.student_no}` : ''}`, by: me.id });
  await audit(q, { userId: me.id, action: 'student.delete', entity: 'student', entityId: s.id, before: { name: names.get(s.id), studentNo: s.student_no, group: s.group_name } });
  return true;
}

// ===== שיוך קבצים לתלמידים לפי המספר המזהה שבשם הקובץ =====
// מספר מזהה = שתי אותיות ומספר. בשם הקובץ הוא יכול להופיע באותיות קטנות או גדולות, עם מקף, נקודה או רווח בין האותיות למספר,
// ועם תווים נוספים לפניו ואחריו ("scan_oy-0123 (2).pdf"). קובץ ששני מספרים שונים בו מתאימים לשני תלמידים לא משויך (לא ברור למי).
const FILE_ID = /(?=([A-Za-z]{2})[\s._-]{0,2}(\d{1,6})(?!\d))/g;
export const noKey = no => { const m = /^([A-Za-z]{2})\s*0*(\d+)$/.exec(String(no ?? '').trim()); return m ? `${m[1].toUpperCase()}${Number(m[2])}` : null; };
export function matchFileName(name, index) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{1,6}$/i, '');
  const hits = new Map();
  for (const m of base.matchAll(FILE_ID)) {
    const s = index.get(`${m[1].toUpperCase()}${Number(m[2])}`);
    if (s) hits.set(s.id, s);
  }
  if (hits.size === 1) return { student: [...hits.values()][0] };
  return hits.size > 1 ? { reason: 'ambiguous', candidates: [...hits.values()] } : { reason: 'none' };
}

export function studentRecordRoutes({ db, routes }) {
  const scope = me => studentsInScope(db, me);
  const fresh = () => cacheFor(db).noteWrite();

  return {
    /**
     * הוספת תלמיד אחד או יותר. students: [{ lastName, firstName, firstNameFull, ..., status, enrolledOn, family: {...}, photo: { full, thumb } }].
     * כל תלמיד נבדק ונשמר בנפרד: שגיאה באחד לא עוצרת את האחרים. source: manual / ai / mcp.
     */
    'POST /api/students/create': async ({ me, body }) => {
      need(me, 'students.create');
      const list = Array.isArray(body.students) ? body.students.slice(0, 500) : body.student ? [body.student] : [];
      if (!list.length) throw fail(400, 'לא נשלחו תלמידים');
      const look = await loadLookups(db);
      const source = SOURCES.has(body.source) ? body.source : me.mcp ? 'mcp' : 'manual';
      const results = [];
      for (const [index, input] of list.entries()) {
        const norm = normalizeStudent(input, look);
        if (!norm.errors.length && !canAccessStudent(me, { id: '-', groupId: norm.student.group_id ?? null, classIds: [] }))
          norm.errors.push({ code: 'OUT_OF_SCOPE', field: 'groupId', reason: 'אפשר להוסיף תלמיד רק לקבוצות שלך' });
        let photo = null;
        try {
          if (input?.photo?.full) photo = { ...photoFromDataUrl(input.photo.full, 1_500_000), thumb: input.photo.thumb ? photoFromDataUrl(input.photo.thumb, 120_000).bytes : null };
        } catch (error) { norm.errors.push({ code: 'PHOTO_FAILED', field: 'photo', reason: error.message }); }
        if (norm.errors.length) { results.push({ index, ok: false, errors: norm.errors }); continue; }
        const made = await db.tx(async q => {
          const r = await insertStudent(q, me, norm, { source });
          if (photo) await savePhoto(q, r.id, photo, me.id);
          return r;
        });
        results.push({ index, ok: true, id: made.id, studentNo: made.studentNo, name: `${norm.student.last_name} ${norm.student.first_name}` });
      }
      fresh();
      return { created: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
    },

    /**
     * עדכון של כמה תלמידים יחד: items [{ id, changes: {...שדות התלמיד}, family: {...שדות ההורים} }].
     * כל פריט עובר דרך אותה עריכה ואותן בדיקות כמו בכרטיס התלמיד (people.mjs). שגיאה בפריט אחד לא עוצרת את האחרים.
     */
    'POST /api/students/update': async ({ me, body }) => {
      need(me, 'students.edit');
      const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
      if (!items.length) throw fail(400, 'לא נשלחו תלמידים לעדכון');
      const results = [];
      for (const [index, it] of items.entries()) {
        try {
          if (it?.changes && Object.keys(it.changes).length) await routes['POST /api/student/save']({ me, body: { id: it.id, changes: it.changes } });
          if (it?.family && Object.keys(it.family).length) await routes['POST /api/family/save']({ me, body: { studentId: it.id, changes: it.family } });
          if (it?.status) await routes['POST /api/student/status']({ me, body: { id: it.id, status: it.status, startsOn: it.statusFrom ?? localDate(), reason: it.statusReason } });
          results.push({ index, id: it?.id, ok: true });
        } catch (error) {
          if (!error.status || error.status >= 500) throw error;
          results.push({ index, id: it?.id, ok: false, error: error.message });
        }
        fresh();
      }
      return { updated: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
    },

    /** מחיקה לסל המחזור של תלמיד אחד או יותר. רק אדמין יכול לשחזר או למחוק לצמיתות (סל המחזור). */
    'POST /api/students/delete': async ({ me, body }) => {
      need(me, 'students.delete');
      const ids = [...new Set((Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : []).map(String))].slice(0, 500);
      if (!ids.length) throw fail(400, 'לא נבחרו תלמידים');
      const visible = await studentsInScope(db, me, { tests: true });   // round 22: students picked by id, test group or not
      const names = displayNames(visible);
      const byId = new Map(visible.map(s => [s.id, s]));
      const results = [];
      for (const id of ids) {
        const s = byId.get(id);
        if (!s) { results.push({ id, ok: false, error: 'התלמיד לא נמצא' }); continue; }
        const done = await db.tx(q => binStudent(q, me, s, names));
        results.push({ id, ok: done, name: names.get(id), ...(done ? {} : { error: 'התלמיד כבר בסל המחזור' }) });
      }
      fresh();
      return { deleted: results.filter(r => r.ok).length, results };
    },

    // ===== המספר המזהה: קידומת לכל ישיבה =====
    'GET /api/students/numbers': async ({ me }) => {
      need(me, 'students.view_full');
      const rows = (await db.query(`SELECT y.id, y.name, y.id_prefix, student_prefix_default(y.name) AS def,
          (SELECT count(*)::int FROM students s WHERE s.yeshiva_id = y.id AND s.deleted_at IS NULL) AS n
        FROM yeshivot y ORDER BY y.sort_order, y.name`)).rows;
      const setting = await getSetting(db, 'student_no', {});
      const next = Number((await db.query("SELECT last_value, is_called FROM student_no_seq")).rows.map(r => (r.is_called ? Number(r.last_value) + 1 : Number(r.last_value)))[0]);
      return { yeshivot: rows.map(r => ({ id: r.id, name: r.name, prefix: r.id_prefix, defaultPrefix: r.def, students: r.n })), fallback: PREFIX.test(setting.fallback ?? '') ? setting.fallback : 'KV',
        next, canEdit: can(me, 'settings.manage') };
    },

    /**
     * קביעת הקידומות. prefixes: { yeshivaId: 'AB' | null (ברירת מחדל) }, fallback: קידומת לתלמיד בלי ישיבה.
     * apply: true = גם המספרים הקיימים מקבלים את הקידומת של הישיבה הנוכחית של כל תלמיד (המספר עצמו לא משתנה).
     */
    'POST /api/students/numbers': async ({ me, body }) => {
      need(me, 'settings.manage');
      const prefixes = body.prefixes && typeof body.prefixes === 'object' ? body.prefixes : {};
      for (const [id, p] of Object.entries(prefixes)) if (p != null && p !== '' && !PREFIX.test(String(p).toUpperCase())) throw fail(400, `קידומת לא תקינה: ${String(p).slice(0, 10)}. צריך שתי אותיות באנגלית.`);
      if (body.fallback != null && !PREFIX.test(String(body.fallback).toUpperCase())) throw fail(400, 'קידומת לא תקינה לתלמיד בלי ישיבה');
      let applied = 0;
      await db.tx(async q => {
        for (const [id, p] of Object.entries(prefixes)) await q.query('UPDATE yeshivot SET id_prefix = $2 WHERE id = $1', [id, p ? String(p).toUpperCase() : null]);
        if (body.fallback != null) {
          const cur = (await q.query("SELECT value FROM settings WHERE key = 'student_no'")).rows[0]?.value ?? {};
          await q.query("INSERT INTO settings (key, value) VALUES ('student_no', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...cur, fallback: String(body.fallback).toUpperCase() })]);
        }
        if (body.apply === true) {
          applied = (await q.query(`UPDATE students SET student_no = student_prefix(yeshiva_id) || substring(student_no FROM 3)
            WHERE student_no ~ '^[A-Z]{2}\\d+$' AND purged_at IS NULL AND left(student_no, 2) <> student_prefix(yeshiva_id) RETURNING id`)).rows.length;
        }
        await audit(q, { userId: me.id, action: 'student_no.settings', entity: 'settings', entityId: 'student_no', after: { prefixes, fallback: body.fallback, applied } });
      });
      fresh();
      return { ok: true, applied };
    },

    /** לאיזה תלמיד שייך כל קובץ, לפי המספר המזהה שבשם הקובץ. names: [שם קובץ]. */
    'POST /api/students/match-files': async ({ me, body }) => {
      need(me, 'students.edit');
      if (!can(me, 'documents.external') && !can(me, 'documents.internal')) throw fail(403, 'אין הרשאה למסמכים');
      const names = (Array.isArray(body.names) ? body.names : []).slice(0, 5000).map(n => String(n ?? '').slice(0, 300));
      const visible = await scope(me);
      const display = displayNames(visible);
      const index = new Map();
      for (const s of visible) { const k = noKey(s.student_no); if (k) index.set(k, s); }
      const brief = s => ({ id: s.id, studentNo: s.student_no, name: display.get(s.id) });
      return { categories: DOC_CATEGORIES, canInternal: can(me, 'documents.internal'), canExternal: can(me, 'documents.external'), matches: names.map(name => {
        const m = matchFileName(name, index);
        return m.student ? { name, student: brief(m.student) } : { name, reason: m.reason, candidates: (m.candidates ?? []).map(brief) };
      }) };
    },
  };
}
