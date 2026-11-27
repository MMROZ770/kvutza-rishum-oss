import { approvalCovers } from './attendance.mjs';
// אישורים: יצירה וביטול. כל אישור יכול לכלול כמה תלמידים.
import { newId } from './security.mjs';
import { audit } from './store.mjs';
import { canAccessStudent, can } from './permissions.mjs';

export const REASONS = ['home', 'family_event', 'medical', 'shlichus', 'ohel', 'military', 'other'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const bad = message => Object.assign(new Error(message), { status: 400 });

/**
 * @param {import('./db.mjs').Db} db
 * @param {any} me principal
 * @param {any} body
 * @param {{ encrypt: (s: string) => string|null }} cipher
 */
async function checked(db, me, body) {
  if (!can(me, 'approvals.create')) throw Object.assign(new Error('אין הרשאה'), { status: 403 });
  const ids = [...new Set(Array.isArray(body.studentIds) ? body.studentIds.map(String) : [])];
  if (!ids.length || ids.length > 1000) throw bad('צריך לבחור לפחות תלמיד אחד');
  // סיבה אחת או כמה (reasons). בלי סיבה: 'other'. הראשונה נשמרת ב־reason, השאר ב־extra_reasons.
  let reasons = [...new Set((Array.isArray(body.reasons) ? body.reasons : [body.reason ?? 'other']).map(String))];
  if (reasons.some(r => !REASONS.includes(r))) throw bad('סיבה לא תקינה');
  if (reasons.length > 1) reasons = reasons.filter(r => r !== 'other');
  if (!reasons.length) reasons = ['other'];
  body.reason = reasons[0];
  body.extraReasons = reasons.length > 1 ? reasons.slice(1) : null;
  if (!validDate(body.startsOn) || !validDate(body.endsOn)) throw bad('תאריך לא תקין');
  const sedarim = new Map((await db.query('SELECT id, sort_order FROM sedarim')).rows.map(r => [r.id, r.sort_order]));
  if (!sedarim.has(body.startSeder) || !sedarim.has(body.endSeder)) throw bad('סדר לא תקין');
  const start = `${body.startsOn}|${String(sedarim.get(body.startSeder)).padStart(3, '0')}`;
  const end = `${body.endsOn}|${String(sedarim.get(body.endSeder)).padStart(3, '0')}`;
  if (end < start) throw bad('סוף האישור לפני תחילתו');
  let weekdays = null;
  if (Array.isArray(body.recurrenceWeekdays) && body.recurrenceWeekdays.length) {
    weekdays = [...new Set(body.recurrenceWeekdays.map(Number))].filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
    if (!weekdays.length || !validDate(body.recurrenceUntil)) throw bad('אישור חוזר צריך ימים ותאריך סיום');
  }
  // the classes count too: a rabbi scoped to a class may give approvals to his class's students
  const students = (await db.query('SELECT s.id, s.group_id, coalesce(array_agg(m.class_id) FILTER (WHERE m.class_id IS NOT NULL), ARRAY[]::text[]) AS class_ids FROM students s LEFT JOIN class_members m ON m.student_id = s.id WHERE s.id = ANY($1) GROUP BY s.id, s.group_id', [ids])).rows;
  if (students.length !== ids.length) throw bad('תלמיד לא נמצא');
  for (const s of students) if (!canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.class_ids ?? [] })) throw Object.assign(new Error('אין הרשאה לאחד התלמידים'), { status: 403 });
  return { ids, weekdays };
}

export async function createApproval(db, me, body, cipher) {
  const { ids, weekdays } = await checked(db, me, body);
  const id = newId(10);
  await db.tx(async q => {
    await q.query(`INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, recurrence_weekdays, recurrence_until,
      note_internal_enc, note_parents, created_by, extra_reasons) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, body.reason, body.startsOn, body.startSeder, body.endsOn, body.endSeder, weekdays, weekdays ? body.recurrenceUntil : null,
        clean(body.noteInternal, 500) ? cipher.encrypt(clean(body.noteInternal, 500)) : null, clean(body.noteParents, 300), me.id, body.extraReasons?.length ? body.extraReasons : null]);
    for (const sid of ids) await q.query('INSERT INTO approval_students (approval_id, student_id) VALUES ($1,$2)', [id, sid]);
    await audit(q, { userId: me.id, action: 'approval.create', entity: 'approval', entityId: id,
      after: { studentIds: ids, reason: body.reason, extraReasons: body.extraReasons, startsOn: body.startsOn, startSeder: body.startSeder, endsOn: body.endsOn, endSeder: body.endSeder, weekdays } });
  });
  return { id, present: await presentUnder(db, id) };
}

/**
 * Round 15: the marks of present or late that an approval covers. A real mark of present beats the approval (the student came after
 * all), so the screen tells the mashgiach, and he may clear them if he meant "he was not there, with approval" (src/attendance.mjs).
 */
export async function presentUnder(db, approvalId) {
  const a = (await db.query(`SELECT a.starts_on, a.ends_on, a.recurrence_weekdays, a.recurrence_until,
      (SELECT sort_order FROM sedarim WHERE id = a.start_seder) AS start_order, (SELECT sort_order FROM sedarim WHERE id = a.end_seder) AS end_order
    FROM approvals a WHERE a.id = $1`, [approvalId])).rows[0];
  if (!a) return [];
  const day = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
  const appr = { startsOn: day(a.starts_on), endsOn: day(a.ends_on), startOrder: a.start_order, endOrder: a.end_order,
    recurrenceWeekdays: a.recurrence_weekdays, recurrenceUntil: a.recurrence_until && day(a.recurrence_until) };
  const rows = (await db.query(`SELECT m.student_id, m.seder_id, m.on_date, m.status, se.sort_order, se.name AS seder_name, s.first_name, s.last_name
    FROM attendance_marks m JOIN approval_students x ON x.student_id = m.student_id AND x.approval_id = $1
    JOIN sedarim se ON se.id = m.seder_id JOIN students s ON s.id = m.student_id
    WHERE m.status IN ('present', 'late') AND m.on_date >= $2 AND m.on_date <= $3 ORDER BY m.on_date, se.sort_order`,
  [approvalId, appr.startsOn, appr.recurrenceUntil && appr.recurrenceUntil > appr.endsOn ? appr.recurrenceUntil : appr.endsOn])).rows;
  return rows.filter(r => approvalCovers(appr, day(r.on_date), r.sort_order)).slice(0, 200)
    .map(r => ({ studentId: r.student_id, name: [r.last_name, r.first_name].filter(Boolean).join(' '), date: day(r.on_date), sederId: r.seder_id, sederName: r.seder_name, status: r.status }));
}

/** עריכת אישור קיים: סיבה, טווח, ימים חוזרים, הערות ורשימת התלמידים. המצב הקודם נשמר ביומן, כך שאפשר לשחזר. */
export async function updateApproval(db, me, body, cipher) {
  const { ids, weekdays } = await checked(db, me, body);
  const id = String(body.id ?? '');
  const result = await db.tx(async q => {
    const cur = (await q.query('SELECT * FROM approvals WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!cur) return null;
    if (cur.cancelled_at) return 'cancelled';
    // round 11 P6: a change proposed earlier (the bot's code) carries the version it was made from; changed since: refused, never overwritten
    if (body.expectedVersion && new Date(cur.updated_at ?? cur.created_at).toISOString() !== String(body.expectedVersion)) return 'changed';
    const prevIds = (await q.query('SELECT student_id FROM approval_students WHERE approval_id = $1 ORDER BY student_id', [id])).rows.map(r => r.student_id);
    const internal = 'noteInternal' in body ? (clean(body.noteInternal, 500) ? cipher.encrypt(clean(body.noteInternal, 500)) : null) : cur.note_internal_enc;
    await q.query(`UPDATE approvals SET reason = $2, starts_on = $3, start_seder = $4, ends_on = $5, end_seder = $6, recurrence_weekdays = $7, recurrence_until = $8,
      note_internal_enc = $9, note_parents = $10, updated_at = now(), updated_by = $11, extra_reasons = $12 WHERE id = $1`,
      [id, body.reason, body.startsOn, body.startSeder, body.endsOn, body.endSeder, weekdays, weekdays ? body.recurrenceUntil : null, internal,
        'noteParents' in body ? clean(body.noteParents, 300) : cur.note_parents, me.id, body.extraReasons?.length ? body.extraReasons : null]);
    await q.query('DELETE FROM approval_students WHERE approval_id = $1', [id]);
    for (const sid of ids) await q.query('INSERT INTO approval_students (approval_id, student_id) VALUES ($1,$2)', [id, sid]);
    const day = d => (d instanceof Date ? d.toISOString().slice(0, 10) : d == null ? null : String(d).slice(0, 10));
    await audit(q, { userId: me.id, action: 'approval.update', entity: 'approval', entityId: id,
      before: { studentIds: prevIds, reason: cur.reason, extraReasons: cur.extra_reasons ?? null, startsOn: day(cur.starts_on), startSeder: cur.start_seder, endsOn: day(cur.ends_on), endSeder: cur.end_seder, weekdays: cur.recurrence_weekdays, recurrenceUntil: day(cur.recurrence_until), noteParents: cur.note_parents },
      after: { studentIds: ids, reason: body.reason, extraReasons: body.extraReasons, startsOn: body.startsOn, startSeder: body.startSeder, endsOn: body.endsOn, endSeder: body.endSeder, weekdays, recurrenceUntil: weekdays ? body.recurrenceUntil : null, noteParents: 'noteParents' in body ? clean(body.noteParents, 300) : cur.note_parents } });
    return 'ok';
  });
  if (!result) throw Object.assign(new Error('האישור לא נמצא'), { status: 404 });
  if (result === 'cancelled') throw bad('אישור שבוטל אי אפשר לערוך. אפשר ליצור אישור חדש.');
  if (result === 'changed') throw Object.assign(new Error('האישור השתנה מאז שהוצע העדכון. צריך לבקש הצעה חדשה.'), { status: 409 });
  return { ok: true, id, present: await presentUnder(db, id) };
}

/** round 11 P6: cancel / restore by id also need every student of the approval in the user's scope (as create and update do) */
async function inScope(db, me, approvalId) {
  const rows = (await db.query(`SELECT s.id, s.group_id, coalesce(array_agg(m.class_id) FILTER (WHERE m.class_id IS NOT NULL), ARRAY[]::text[]) AS class_ids
    FROM approval_students x JOIN students s ON s.id = x.student_id LEFT JOIN class_members m ON m.student_id = s.id WHERE x.approval_id = $1 GROUP BY s.id, s.group_id`, [String(approvalId)])).rows;
  if (rows.some(s => !canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.class_ids ?? [] }))) throw Object.assign(new Error('אין הרשאה לאחד התלמידים'), { status: 403 });
}

/** החזרת אישור שבוטל (למשל ביטול בטעות) */
export async function restoreApproval(db, me, approvalId) {
  if (!can(me, 'approvals.create')) throw Object.assign(new Error('אין הרשאה'), { status: 403 });
  await inScope(db, me, approvalId);
  const r = await db.query('UPDATE approvals SET cancelled_at = NULL, cancelled_by = NULL WHERE id = $1 AND cancelled_at IS NOT NULL RETURNING id', [String(approvalId)]);
  if (!r.rows.length) throw Object.assign(new Error('האישור לא נמצא או שאינו מבוטל'), { status: 404 });
  await audit(db, { userId: me.id, action: 'approval.restore', entity: 'approval', entityId: String(approvalId) });
  return { ok: true };
}

export async function cancelApproval(db, me, approvalId) {
  if (!can(me, 'approvals.create')) throw Object.assign(new Error('אין הרשאה'), { status: 403 });
  await inScope(db, me, approvalId);
  const r = await db.query('UPDATE approvals SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1 AND cancelled_at IS NULL RETURNING id', [String(approvalId), me.id]);
  if (!r.rows.length) throw Object.assign(new Error('האישור לא נמצא'), { status: 404 });
  await audit(db, { userId: me.id, action: 'approval.cancel', entity: 'approval', entityId: String(approvalId) });
  return { ok: true };
}

const clean = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
