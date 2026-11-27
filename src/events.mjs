// אסיפות ומבחנים ("אירועים"): למי, מתי ואיפה, רישום נוכחות באירוע, ציונים ומבחנים סרוקים.
// - המוזמנים נבחרים בסינון (כולם / קבוצות / ישיבות / אחוז נוכחות / הסינון המתקדם). נשמרים גם הסינון וגם הרשימה עצמה,
//   כך שאפשר לרענן לפי הסינון או לערוך את הרשימה ביד.
// - רישום נוכחות לאירוע: כל מי שרושם נוכחות, גם לתלמידים מקבוצות אחרות (אסיפה מזמינה כמה ישיבות וקבוצות),
//   אבל רק למוזמנים, ובלי הצהרת רושם. הנוכחות באירוע נפרדת מהסדרים, ואינה משנה את אחוזי הנוכחות.
// - ציונים ומבחנים סרוקים: למי שמנהל אירועים או ציונים, לתלמידים שבהיקף שלו. הסריקה נשמרת בתיק האישי (מסמכים)
//   כמסמך חיצוני, ולכן מוצגת באזור האישי.
// - מודל כללי: kind = meeting / exam, ו־summons שמור לקריאה אישית למשגיח שתהפוך לאירוע עם מוזמן אחד.
import { audit, displayNames, getSetting } from './store.mjs';
import { can, canAccessStudent } from './permissions.mjs';
import { studentsInScope, studentInScope } from './staff.mjs';
import { matchStudents } from './filters.mjs';
import { normalizeFilter, flatRules, describeFilter } from '../public/filter-core.mjs';
import { expandName } from '../public/names.mjs';
import { hebrewDate } from '../public/hebrew.mjs';
import { cacheFor } from './cache.mjs';
import { localDate, addDays } from './schedule.mjs';
import { newId } from './security.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
export const EVENT_KINDS = { meeting: 'אסיפה', exam: 'מבחן' };
const MODES = ['all', 'groups', 'yeshivot', 'attendance', 'filter', 'manual'];
const MARKS = ['present', 'late', 'absent', 'clear'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const validDate = d => ISO.test(d ?? '') && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const SCAN_TYPES = new Map([['application/pdf', 'pdf'], ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]);
const MAX_SCAN_BYTES = 15_000_000;
const MAX_INVITEES = 3000;
export const EXAM_CATEGORY = 'מבחן';

/** מי רואה את מסך האירועים */
export const canSeeEvents = me => !!me && ['events.manage', 'attendance.mark', 'students.view_full', 'grades.manage'].some(p => can(me, p));
export const canManageEvents = me => can(me, 'events.manage');
export const canGradeEvents = me => can(me, 'events.manage') || can(me, 'grades.manage');
/**
 * רואה את כל האירועים. רושם (בלי צפייה בפרטים) רואה אירוע רק ביום שלו, רק אם מוזמנים אליו תלמידים מהקבוצות שלו,
 * ורק את התלמידים שלו: בלי ההערות הפנימיות, בלי הסיכום, ובלי מוזמנים מקבוצות אחרות.
 */
const wide = me => can(me, 'students.view_full') || can(me, 'events.manage');
/**
 * רישום נוכחות לאירוע: כל יום האירוע (אסיפות ומבחנים לא תמיד מתחילים בשעה קבועה), ועוד daysAfter ימים אם הוגדר.
 * מי שמנהל אירועים או מתקן סדרים קודמים, בכל זמן.
 */
export const markWindowOk = (me, day, today, daysAfter = 0) => can(me, 'events.manage') || can(me, 'attendance.fix_past') || (today >= day && today <= addDays(day, daysAfter));

const need = (me, ok, message = 'אין הרשאה') => { if (!me) throw fail(401, 'לא מחובר'); if (!ok) throw fail(403, message); };
const clean = (v, max) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const num = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const idList = (v, max = MAX_INVITEES) => [...new Set((Array.isArray(v) ? v : []).map(String).filter(Boolean))].slice(0, max);

/**
 * איך נבחרים המוזמנים. כל מצב (חוץ מ"כולם" ו"ביד") נשמר כעץ של הסינון המתקדם, כדי שרענון יחשב אותו מחדש.
 * אפשר לשלוח את העץ עצמו (filter), או קיצורים: groups, yeshivot, attendance { min, max, period }.
 */
export function normalizeAudience(a) {
  const mode = MODES.includes(a?.mode) ? a.mode : (a?.filter ? 'filter' : 'manual');
  if (mode === 'all' || mode === 'manual') return { mode, filter: null };
  let filter = a?.filter ? normalizeFilter(a.filter) : null;
  if (!filter && mode === 'groups') filter = normalizeFilter({ op: 'and', rules: [{ field: 'group', values: a.groups ?? [] }] });
  if (!filter && mode === 'yeshivot') filter = normalizeFilter({ op: 'and', rules: [{ field: 'yeshiva', values: a.yeshivot ?? [] }] });
  if (!filter && mode === 'attendance') {
    const min = num(a.attendance?.min), max = num(a.attendance?.max);
    const rule = min != null && max != null ? { cmp: 'between', value: min, value2: max } : max != null ? { cmp: 'lte', value: max } : min != null ? { cmp: 'gte', value: min } : null;
    if (rule) filter = normalizeFilter({ op: 'and', rules: [{ field: 'attendance', ...rule, period: a.attendance?.period ?? { kind: 'year' } }] });
  }
  return { mode, filter };
}

/**
 * מזהי המוזמנים לפי הסינון, מתוך התלמידים שהמשתמש רשאי לראות. תלמידים שעזבו או מושהים לא נכללים,
 * אלא אם הסינון בוחר לפי סטטוס. extraIds: תלמידים שנוספו ביד (גם הם רק מתוך ההיקף).
 */
export async function resolveAudience(db, me, audience, { extraIds = [], excludeIds = [] } = {}) {
  const rows = await studentsInScope(db, me);
  const byId = new Map(rows.map(s => [s.id, s]));
  let ids;
  if (audience.mode === 'all') ids = new Set(rows.map(s => s.id));
  else if (audience.mode === 'manual') ids = new Set();
  else {
    if (!audience.filter) throw fail(400, 'צריך לבחור למי האירוע מיועד');
    if (JSON.stringify(audience.filter).length > 20_000) throw fail(400, 'הסינון ארוך מדי');
    if (!can(me, 'smart.view') && flatRules(audience.filter).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
    ids = (await matchStudents(db, me, audience.filter, { students: rows })) ?? new Set();
  }
  const byStatus = !!audience.filter && flatRules(audience.filter).some(r => r.field === 'status');
  // excludeIds: תלמידים שהוסרו ביד מהרשימה שהתקבלה (במשולש "יוזמנו N תלמידים"), לפני השמירה
  const drop = new Set(excludeIds);
  const matched = [...ids].filter(id => { const s = byId.get(id); return s && !s.deleted_at && (byStatus || !['left', 'suspended'].includes(s.status ?? 'active')); });
  const out = matched.filter(id => !drop.has(id));
  const set = new Set(out);
  for (const id of extraIds) if (byId.has(id) && !set.has(id) && !drop.has(id)) { set.add(id); out.push(id); }
  if (out.length > MAX_INVITEES) throw fail(400, `יותר מדי מוזמנים (עד ${MAX_INVITEES})`);
  return { ids: out, filterIds: new Set([...ids].filter(id => set.has(id))), removedIds: matched.filter(id => drop.has(id)) };
}

/** כל התלמידים (בלי הגבלת היקף), שורה אחת לכל תלמיד, עם השם לתצוגה: לרשימת המוזמנים של אירוע */
async function allStudents(db) {
  const base = await cacheFor(db).base();
  const first = new Map();
  for (const s of base.rows) if (!first.has(s.id)) first.set(s.id, s);
  const list = [...first.values()];
  return { byId: first, names: displayNames(list) };
}

const studentCode = s => s?.student_no ?? s?.code ?? null;

/** התאמת קובצי סריקה לתלמידים: לפי המספר המזהה בשם הקובץ, ואם אין, לפי השם. */
export function matchScanNames(fileNames, students, names) {
  const words = text => new Set(expandName(String(text ?? '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-+.,]+/g, ' ')).split(' ').filter(Boolean));
  const has = (set, text) => { const w = [...words(text)]; return w.length > 0 && w.every(x => set.has(x)); };
  const codeKey = c => { const m = /^([A-Z]+)0*(\d+)$/.exec(String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')); return m ? `${m[1]}${m[2]}` : null; };
  const byCode = new Map(students.map(s => [codeKey(studentCode(s)), s]).filter(([k]) => k));
  return fileNames.map(name => {
    const raw = String(name ?? '');
    const upper = raw.toUpperCase();
    for (const token of upper.match(/[A-Z]{1,4}[-_ ]?\d{1,8}/g) ?? []) {
      const s = byCode.get(codeKey(token));
      if (s) return { name: raw, studentId: s.id, by: 'code' };
    }
    const fw = words(raw);
    const full = students.filter(s => [`${s.last_name} ${s.first_name}`, s.first_name_full ? `${s.last_name} ${s.first_name_full}` : null,
      s.last_name_en && s.first_name_en ? `${s.last_name_en} ${s.first_name_en}` : null, s.nickname ? `${s.last_name} ${s.nickname}` : null].some(form => form && has(fw, form)));
    if (full.length === 1) return { name: raw, studentId: full[0].id, by: 'name' };
    if (full.length > 1) return { name: raw, studentId: null, by: null, candidates: full.map(s => ({ id: s.id, name: names.get(s.id) })) };
    const partial = students.filter(s => has(fw, s.last_name) || (s.last_name_en && has(fw, s.last_name_en)));
    if (partial.length === 1) return { name: raw, studentId: partial[0].id, by: 'partial' };
    return { name: raw, studentId: null, by: null, candidates: partial.slice(0, 12).map(s => ({ id: s.id, name: names.get(s.id) })) };
  });
}

const EVENT_SELECT = `SELECT e.*, e.on_date::text AS day, u.display_name AS by_name,
    count(i.student_id) FILTER (WHERE i.removed_at IS NULL)::int AS invited,
    count(i.student_id) FILTER (WHERE i.removed_at IS NULL AND i.attendance = 'present')::int AS present,
    count(i.student_id) FILTER (WHERE i.removed_at IS NULL AND i.attendance = 'late')::int AS late,
    count(i.student_id) FILTER (WHERE i.removed_at IS NULL AND i.attendance = 'absent')::int AS absent,
    count(i.student_id) FILTER (WHERE i.removed_at IS NULL AND i.grade IS NOT NULL)::int AS graded,
    count(i.student_id) FILTER (WHERE i.removed_at IS NULL AND i.document_id IS NOT NULL)::int AS scanned
  FROM events e LEFT JOIN event_invitees i ON i.event_id = e.id LEFT JOIN users u ON u.id = e.created_by`;

function eventJson(e, lookups = {}) {
  return {
    id: e.id, kind: e.kind, kindLabel: EVENT_KINDS[e.kind] ?? e.kind, title: e.title, date: e.day, hebrewDate: hebrewDate(e.day, { weekday: true }),
    time: e.at_time ?? null, endTime: e.end_time ?? null, place: e.place ?? null, notes: e.notes ?? null, summary: e.summary ?? null,
    maxGrade: e.max_grade == null ? (e.kind === 'exam' ? 100 : null) : Number(e.max_grade),
    ...(e.kind === 'exam' ? { gradesToParents: e.grades_to_parents !== false } : {}),
    audience: e.audience ?? null, audienceText: e.audience?.mode === 'all' ? 'כל התלמידים' : e.audience?.mode === 'manual' ? 'רשימה ידנית' : describeFilter(e.audience?.filter, lookups),
    cancelled: !!e.cancelled_at, createdBy: e.by_name ?? null, createdAt: e.created_at,
    counts: { invited: e.invited ?? 0, present: e.present ?? 0, late: e.late ?? 0, absent: e.absent ?? 0, graded: e.graded ?? 0, scanned: e.scanned ?? 0 },
  };
}

/** קבוצות וישיבות בשמותיהן, לתיאור הסינון בעברית */
async function lookupNames(db) {
  const [groups, yeshivot] = await Promise.all([db.query('SELECT id, name FROM registration_groups'), db.query('SELECT id, name FROM yeshivot')]);
  return { groups: groups.rows.map(r => ({ id: String(r.id), name: r.name })), yeshivot: yeshivot.rows.map(r => ({ id: String(r.id), name: r.name })) };
}

export function eventRoutes({ db, now = () => new Date() }) {
  const today = () => localDate(now());
  const loadEvent = async id => (await db.query(`${EVENT_SELECT} WHERE e.id = $1 AND e.deleted_at IS NULL GROUP BY e.id, u.display_name`, [String(id ?? '')])).rows[0] ?? null;
  /** כמה ימים אחרי האירוע רושם עוד רואה אותו ורושם בו (ברירת מחדל 0: ביום האירוע בלבד) */
  const daysAfter = async () => { const v = Number((await getSetting(db, 'event_registrar_window', {}))?.daysAfter); return v === 1 ? 1 : 0; };
  const visibleTo = (me, e, after = 0) => wide(me) || (e.day >= addDays(today(), -after) && e.day <= today() && !e.cancelled_at);
  const activeInvitees = async (q, id) => (await q.query('SELECT * FROM event_invitees WHERE event_id = $1 AND removed_at IS NULL', [id])).rows;
  const counts = async id => eventJson(await loadEvent(id)).counts;
  /** התלמידים שהמשתמש רשאי לראות (למי שלא רואה הכל: רושם) */
  const scopeOf = async me => new Set((await studentsInScope(db, me)).map(s => s.id));
  /** אירוע כפי שרושם רואה אותו: רק מה שצריך לרישום, והמונים רק של התלמידים שלו */
  const narrowJson = (e, mine) => ({
    id: e.id, kind: e.kind, kindLabel: EVENT_KINDS[e.kind] ?? e.kind, title: e.title, date: e.day, hebrewDate: hebrewDate(e.day, { weekday: true }),
    time: e.at_time ?? null, endTime: e.end_time ?? null, place: e.place ?? null, notes: null, summary: null, maxGrade: null, audience: null, audienceText: '',
    cancelled: !!e.cancelled_at, createdBy: null, createdAt: null, limited: true,
    counts: { invited: mine.length, present: mine.filter(r => r.attendance === 'present').length, late: mine.filter(r => r.attendance === 'late').length,
      absent: mine.filter(r => r.attendance === 'absent').length, graded: 0, scanned: 0 },
  });

  /** אירוע שהמשתמש רשאי לראות, או 404 */
  async function eventFor(me, id) {
    need(me, canSeeEvents(me));
    const e = await loadEvent(id);
    if (!e || !visibleTo(me, e, wide(me) ? 0 : await daysAfter())) throw fail(404, 'האירוע לא נמצא');
    // רושם: רק אירוע שמוזמנים אליו תלמידים מהקבוצות שלו
    if (!wide(me)) {
      const scope = await scopeOf(me);
      if (!(await activeInvitees(db, e.id)).some(r => scope.has(r.student_id))) throw fail(404, 'האירוע לא נמצא');
    }
    return e;
  }

  function readFields(body, current = null) {
    const kind = body.kind ?? current?.kind ?? 'meeting';
    if (!EVENT_KINDS[kind]) throw fail(400, 'סוג לא מוכר (אסיפה או מבחן)');
    const title = 'title' in body ? clean(body.title, 160) : current?.title;
    if (!title) throw fail(400, 'צריך כותרת (למשל "אסיפת הורים" או "מבחן בגמרא")');
    const date = 'date' in body ? String(body.date ?? '') : current?.day;
    if (!validDate(date)) throw fail(400, 'תאריך לא תקין');
    const time = 'time' in body ? (body.time ? String(body.time) : null) : current?.at_time ?? null;
    const endTime = 'endTime' in body ? (body.endTime ? String(body.endTime) : null) : current?.end_time ?? null;
    if ((time && !TIME.test(time)) || (endTime && !TIME.test(endTime))) throw fail(400, 'שעה לא תקינה (HH:MM)');
    const maxGrade = kind !== 'exam' ? null : 'maxGrade' in body ? num(body.maxGrade) : current?.max_grade == null ? 100 : Number(current.max_grade);
    if (kind === 'exam' && (maxGrade == null || maxGrade <= 0 || maxGrade > 1000)) throw fail(400, 'ציון מרבי לא תקין');
    // במבחן: האם הציונים מוצגים להורים באזור האישי (ברירת מחדל: כן)
    const gradesToParents = kind !== 'exam' ? true : 'gradesToParents' in body ? body.gradesToParents !== false : current?.grades_to_parents !== false;
    return {
      kind, title, date, time, endTime, maxGrade, gradesToParents,
      place: 'place' in body ? clean(body.place, 160) : current?.place ?? null,
      notes: 'notes' in body ? clean(body.notes, 2000) : current?.notes ?? null,
      summary: 'summary' in body ? clean(body.summary, 2000) : current?.summary ?? null,
    };
  }

  return {
    // ===== כמה זמן רושם רואה אירוע ורושם בו (ברירת מחדל: ביום האירוע בלבד) =====
    'GET /api/events/settings': async ({ me }) => {
      need(me, canManageEvents(me));
      return { registrarDaysAfter: await daysAfter(), canEdit: can(me, 'settings.manage') };
    },
    'POST /api/events/settings': async ({ me, body }) => {
      need(me, can(me, 'settings.manage'));
      const v = Number(body?.registrarDaysAfter) === 1 ? 1 : 0;
      await db.query("INSERT INTO settings (key, value) VALUES ('event_registrar_window', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ daysAfter: v })]);
      await audit(db, { userId: me.id, action: 'events.settings', entity: 'settings', after: { registrarDaysAfter: v } });
      return { ok: true, registrarDaysAfter: v };
    },

    // ===== רשימה ופרטים =====
    'GET /api/events': async ({ me, url }) => {
      need(me, canSeeEvents(me));
      const kind = url.searchParams.get('kind');
      const params = [];
      let where = 'e.deleted_at IS NULL';
      if (EVENT_KINDS[kind]) { params.push(kind); where += ` AND e.kind = $${params.length}`; }
      const after = wide(me) ? 0 : await daysAfter();
      if (!wide(me)) { params.push(addDays(today(), -after), today()); where += ` AND e.on_date BETWEEN $${params.length - 1} AND $${params.length} AND e.cancelled_at IS NULL`; }
      const rows = (await db.query(`${EVENT_SELECT} WHERE ${where} GROUP BY e.id, u.display_name ORDER BY e.on_date DESC, e.at_time DESC NULLS LAST LIMIT 500`, params)).rows;
      if (!wide(me)) {
        // רושם: רק אירועים של היום שיש בהם תלמידים מהקבוצות שלו, ורק המונים שלהם
        const scope = await scopeOf(me);
        const inv = rows.length ? (await db.query('SELECT event_id, student_id, attendance FROM event_invitees WHERE event_id = ANY($1) AND removed_at IS NULL', [rows.map(e => e.id)])).rows.filter(r => scope.has(r.student_id)) : [];
        const mine = rows.map(e => [e, inv.filter(r => r.event_id === e.id)]).filter(([, list]) => list.length);
        return { today: today(), events: mine.map(([e, list]) => narrowJson(e, list)), canManage: false, canGrade: false, canMark: can(me, 'attendance.mark'), limited: true };
      }
      const lookups = await lookupNames(db);
      return { today: today(), events: rows.map(e => eventJson(e, lookups)), canManage: canManageEvents(me), canGrade: canGradeEvents(me), canMark: can(me, 'attendance.mark') };
    },

    'GET /api/event': async ({ me, url }) => {
      const e = await eventFor(me, url.searchParams.get('id'));
      const all = await activeInvitees(db, e.id);
      const { byId, names } = await allStudents(db);
      // רושם רואה רק את המוזמנים מהקבוצות שלו (גם לא את השמות של האחרים)
      const narrowScope = wide(me) ? null : await scopeOf(me);
      const rows = narrowScope ? all.filter(r => narrowScope.has(r.student_id)) : all;
      const after = narrowScope ? await daysAfter() : 0;
      const showGrades = canGradeEvents(me) || can(me, 'students.view_full');
      const inScope = s => !!s && canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.classIds });
      const invitees = rows.map(r => {
        const s = byId.get(r.student_id);
        const mine = inScope(s);
        return {
          id: r.student_id, name: names.get(r.student_id) ?? r.student_id, group: s?.group_name ?? null, groupId: s?.group_id ?? null, yeshiva: s?.yeshiva_name ?? null,
          studentNo: studentCode(s), source: r.source, attendance: r.attendance, lateMinutes: r.late_minutes, markedAt: r.marked_at,
          ...(mine ? { inScope: true, photoV: s.photo_v == null ? null : Number(s.photo_v) } : {}),
          ...(mine && showGrades ? { grade: r.grade == null ? null : Number(r.grade), gradeNote: r.grade_note, documentId: r.document_id } : {}),
        };
      }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'he'));
      const t = today();
      return {
        event: narrowScope ? narrowJson(e, rows) : eventJson(e, await lookupNames(db)), invitees, today: t,
        canManage: canManageEvents(me), canGrade: canGradeEvents(me) && e.kind === 'exam', canUpload: canGradeEvents(me) && can(me, 'documents.external') && e.kind === 'exam',
        canMark: can(me, 'attendance.mark') && !e.cancelled_at && markWindowOk(me, e.day, t, after), canMessage: can(me, 'messages.send'),
      };
    },

    /** מי יוזמן לפי הבחירה (לפני השמירה) */
    'POST /api/events/preview': async ({ me, body }) => {
      need(me, canManageEvents(me));
      const audience = normalizeAudience(body.audience);
      const { ids } = await resolveAudience(db, me, audience, { extraIds: idList(body.studentIds) });
      const { byId, names } = await allStudents(db);
      return { count: ids.length, students: ids.map(id => ({ id, name: names.get(id), group: byId.get(id)?.group_name ?? null })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'he')) };
    },

    // ===== יצירה ועריכה =====
    'POST /api/events/save': async ({ me, body }) => {
      need(me, canManageEvents(me));
      if (body.id) {
        const current = await loadEvent(body.id);
        if (!current) throw fail(404, 'האירוע לא נמצא');
        const f = readFields(body, current);
        await db.tx(async q => {
          await q.query(`UPDATE events SET kind = $2, title = $3, on_date = $4, at_time = $5, end_time = $6, place = $7, notes = $8, summary = $9, max_grade = $10, updated_by = $11, updated_at = now(), grades_to_parents = $12 WHERE id = $1`,
            [current.id, f.kind, f.title, f.date, f.time, f.endTime, f.place, f.notes, f.summary, f.maxGrade, me.id, f.gradesToParents]);
          await audit(q, { userId: me.id, action: 'event.update', entity: 'event', entityId: current.id,
            before: { kind: current.kind, title: current.title, date: current.day, time: current.at_time, place: current.place }, after: { kind: f.kind, title: f.title, date: f.date, time: f.time, place: f.place } });
        });
        return { id: current.id, counts: await counts(current.id) };
      }
      const f = readFields(body);
      const audience = normalizeAudience(body.audience);
      const { ids, filterIds, removedIds } = await resolveAudience(db, me, audience, { extraIds: idList(body.studentIds), excludeIds: idList(body.excludeIds) });
      if (!ids.length) throw fail(400, 'אין אף תלמיד שמתאים לבחירה. אפשר לשנות את הסינון או להוסיף תלמידים ביד.');
      const id = `ev-${newId(10)}`;
      await db.tx(async q => {
        await q.query(`INSERT INTO events (id, kind, title, on_date, at_time, end_time, place, notes, summary, audience, max_grade, created_by, grades_to_parents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [id, f.kind, f.title, f.date, f.time, f.endTime, f.place, f.notes, f.summary, JSON.stringify(audience), f.maxGrade, me.id, f.gradesToParents]);
        await q.query(`INSERT INTO event_invitees (event_id, student_id, source, added_by) SELECT $1, u.sid, u.src, $4 FROM unnest($2::text[], $3::text[]) AS u(sid, src)`,
          [id, ids, ids.map(x => (filterIds.has(x) ? 'filter' : 'manual')), me.id]);
        // מי שהוסר ביד לפני השמירה נרשם כהסרה ידנית, כדי שרענון הרשימה לפי הסינון לא יחזיר אותו
        if (removedIds.length) await q.query(`INSERT INTO event_invitees (event_id, student_id, source, added_by, removed_at, removed_by) SELECT $1, x, 'manual', $3, now(), $3 FROM unnest($2::text[]) AS x
          ON CONFLICT (event_id, student_id) DO NOTHING`, [id, removedIds, me.id]);
        await audit(q, { userId: me.id, action: 'event.create', entity: 'event', entityId: id, after: { kind: f.kind, title: f.title, date: f.date, time: f.time, place: f.place, audience, invited: ids.length } });
      });
      return { id, counts: await counts(id) };
    },

    /** עריכה ידנית של רשימת המוזמנים: הוספה (מתוך ההיקף) והסרה. הסרה שומרת את מה שנרשם לתלמיד. */
    'POST /api/events/invitees': async ({ me, body }) => {
      need(me, canManageEvents(me));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      const scope = new Set((await studentsInScope(db, me)).map(s => s.id));
      const add = idList(body.add).filter(id => scope.has(id));
      const remove = idList(body.remove);
      if (!add.length && !remove.length) throw fail(400, 'לא נבחרו תלמידים להוספה או להסרה');
      if (e.invited + add.length > MAX_INVITEES) throw fail(400, `יותר מדי מוזמנים (עד ${MAX_INVITEES})`);
      await db.tx(async q => {
        if (add.length) await q.query(`INSERT INTO event_invitees (event_id, student_id, source, added_by) SELECT $1, x, 'manual', $3 FROM unnest($2::text[]) AS x
          ON CONFLICT (event_id, student_id) DO UPDATE SET removed_at = NULL, removed_by = NULL, source = 'manual', added_by = EXCLUDED.added_by, added_at = now() WHERE event_invitees.removed_at IS NOT NULL`, [e.id, add, me.id]);
        // source = 'manual' on a hand removal: a refresh by the filter will not bring the student back
        if (remove.length) await q.query(`UPDATE event_invitees SET removed_at = now(), removed_by = $3, source = 'manual' WHERE event_id = $1 AND student_id = ANY($2) AND removed_at IS NULL`, [e.id, remove, me.id]);
        await audit(q, { userId: me.id, action: 'event.invitees', entity: 'event', entityId: e.id, after: { added: add, removed: remove } });
      });
      return { ok: true, counts: await counts(e.id) };
    },

    /**
     * רענון הרשימה לפי הסינון שנשמר: מי נוסף ומי כבר לא מתאים. apply: false = רק להציג; true = לבצע.
     * מי שנוסף ביד נשאר תמיד, ומי שהוסר ביד לא חוזר. מי שכבר נרשמה לו נוכחות, ציון או סריקה לא מוסר.
     */
    'POST /api/events/refresh': async ({ me, body }) => {
      need(me, canManageEvents(me));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      const audience = normalizeAudience(e.audience ?? { mode: 'manual' });
      if (audience.mode === 'manual') throw fail(400, 'הרשימה של האירוע הזה נבנתה ביד, ואין סינון לרענן לפיו');
      const { ids } = await resolveAudience(db, me, audience);
      const next = new Set(ids);
      const scope = new Set((await studentsInScope(db, me)).map(s => s.id));
      const all = (await db.query('SELECT * FROM event_invitees WHERE event_id = $1', [e.id])).rows;
      const active = new Set(all.filter(r => !r.removed_at).map(r => r.student_id));
      const removedByHand = new Set(all.filter(r => r.removed_at && r.source === 'manual').map(r => r.student_id));
      const add = ids.filter(id => !active.has(id) && !removedByHand.has(id));
      const gone = all.filter(r => !r.removed_at && r.source === 'filter' && scope.has(r.student_id) && !next.has(r.student_id));
      const hasData = r => r.attendance || r.grade != null || r.document_id;
      const remove = gone.filter(r => !hasData(r)).map(r => r.student_id);
      const kept = gone.filter(hasData).map(r => r.student_id);
      const { names } = await allStudents(db);
      const named = list => list.map(id => ({ id, name: names.get(id) ?? id }));
      if (body.apply === true && (add.length || remove.length)) {
        await db.tx(async q => {
          if (add.length) await q.query(`INSERT INTO event_invitees (event_id, student_id, source, added_by) SELECT $1, x, 'filter', $3 FROM unnest($2::text[]) AS x
            ON CONFLICT (event_id, student_id) DO UPDATE SET removed_at = NULL, removed_by = NULL, source = 'filter', added_at = now()`, [e.id, add, me.id]);
          if (remove.length) await q.query('UPDATE event_invitees SET removed_at = now(), removed_by = $3 WHERE event_id = $1 AND student_id = ANY($2) AND removed_at IS NULL', [e.id, remove, me.id]);
          await audit(q, { userId: me.id, action: 'event.refresh', entity: 'event', entityId: e.id, after: { added: add, removed: remove, kept } });
        });
      }
      return { applied: body.apply === true, add: named(add), remove: named(remove), kept: named(kept), skipped: named(ids.filter(id => removedByHand.has(id))), counts: await counts(e.id) };
    },

    'POST /api/events/cancel': async ({ me, body }) => {
      need(me, canManageEvents(me));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      const cancel = body.cancelled !== false;
      await db.query('UPDATE events SET cancelled_at = $2, updated_by = $3, updated_at = now() WHERE id = $1', [e.id, cancel ? now() : null, me.id]);
      await audit(db, { userId: me.id, action: cancel ? 'event.cancel' : 'event.restore', entity: 'event', entityId: e.id, after: { title: e.title, date: e.day } });
      return { ok: true };
    },

    'POST /api/events/delete': async ({ me, body }) => {
      need(me, canManageEvents(me));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      await db.query('UPDATE events SET deleted_at = now(), updated_by = $2, updated_at = now() WHERE id = $1', [e.id, me.id]);
      await audit(db, { userId: me.id, action: 'event.delete', entity: 'event', entityId: e.id, after: { title: e.title, date: e.day, invited: e.invited } });
      return { ok: true };
    },

    // ===== נוכחות באירוע =====
    /** { id, studentId, status, lateMinutes } או { id, marks: [{ studentId, status, lateMinutes }] }. status: present / late / absent / clear */
    'POST /api/events/mark': async ({ me, body }) => {
      need(me, can(me, 'attendance.mark'));
      const e = await eventFor(me, body.id);
      if (e.cancelled_at) throw fail(400, 'האירוע בוטל');
      if (!markWindowOk(me, e.day, today(), await daysAfter())) throw fail(403, 'רישום נוכחות לאירוע אפשרי ביום האירוע. תיקון מאוחר יותר: מי שמנהל אירועים או מתקן סדרים קודמים.');
      const marks = (Array.isArray(body.marks) ? body.marks : [{ studentId: body.studentId, status: body.status, lateMinutes: body.lateMinutes }]).slice(0, MAX_INVITEES + 1);
      if (!marks.length || marks.length > MAX_INVITEES) throw fail(400, 'לא נבחרו תלמידים');
      const invited = new Set((await activeInvitees(db, e.id)).map(r => r.student_id));
      // רושם רושם רק תלמידים מהקבוצות שלו
      const markScope = wide(me) ? null : await scopeOf(me);
      const list = marks.map(m => {
        const status = String(m?.status ?? '');
        if (!MARKS.includes(status)) throw fail(400, 'רישום לא תקין (נוכח, איחור, חסר או ניקוי)');
        const studentId = String(m.studentId ?? '');
        if (!invited.has(studentId)) throw fail(400, 'התלמיד לא מוזמן לאירוע הזה');
        if (markScope && !markScope.has(studentId)) throw fail(403, 'אפשר לרשום רק תלמידים מהקבוצות שלך');
        const late = status === 'late' ? num(m.lateMinutes) : null;
        if (late != null && (!Number.isInteger(late) || late < 0 || late > 600)) throw fail(400, 'מספר דקות לא תקין');
        return { studentId, status, late };
      });
      await db.tx(async q => {
        for (const m of list) {
          if (m.status === 'clear') await q.query('UPDATE event_invitees SET attendance = NULL, late_minutes = NULL, marked_by = $3, marked_at = now() WHERE event_id = $1 AND student_id = $2', [e.id, m.studentId, me.id]);
          else await q.query('UPDATE event_invitees SET attendance = $3, late_minutes = $4, marked_by = $5, marked_at = now() WHERE event_id = $1 AND student_id = $2', [e.id, m.studentId, m.status, m.late, me.id]);
        }
        await audit(q, { userId: me.id, action: 'event.mark', entity: 'event', entityId: e.id, after: { marks: list.slice(0, 200).map(m => ({ studentId: m.studentId, status: m.status, ...(m.late != null ? { lateMinutes: m.late } : {}) })), count: list.length } });
      });
      return { ok: true, counts: await counts(e.id) };
    },

    // ===== ציונים =====
    /** { id, studentId, grade, note } או { id, grades: [{ studentId, grade?, note? }] }. שדה שלא נשלח לא משתנה; grade: null מוחק את הציון. */
    'POST /api/events/grade': async ({ me, body }) => {
      need(me, canGradeEvents(me));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      if (e.kind !== 'exam') throw fail(400, 'ציונים נרשמים רק למבחן');
      const max = e.max_grade == null ? 100 : Number(e.max_grade);
      const list = (Array.isArray(body.grades) ? body.grades : [{ studentId: body.studentId, ...('grade' in body ? { grade: body.grade } : {}), ...('note' in body ? { note: body.note } : {}) }]).slice(0, MAX_INVITEES + 1);
      if (!list.length || list.length > MAX_INVITEES) throw fail(400, 'לא נבחרו תלמידים');
      const rows = new Map((await activeInvitees(db, e.id)).map(r => [r.student_id, r]));
      const scope = new Set((await studentsInScope(db, me)).map(s => s.id));
      // בהזנה של כמה ציונים יחד, ההודעה אומרת של מי הציון שנפסל
      const names = list.length > 1 ? (await allStudents(db)).names : new Map();
      const updates = list.map(g => {
        const studentId = String(g?.studentId ?? '');
        const who = list.length > 1 ? ` (${names.get(studentId) ?? studentId})` : '';
        const row = rows.get(studentId);
        if (!row) throw fail(400, `התלמיד לא מוזמן למבחן הזה${who}`);
        if (!scope.has(studentId)) throw fail(403, `אין לך הרשאה לתלמיד הזה${who}`);
        let grade = row.grade == null ? null : Number(row.grade);
        if ('grade' in g) {
          grade = g.grade === '' || g.grade == null ? null : num(g.grade);
          if (g.grade !== '' && g.grade != null && grade == null) throw fail(400, `ציון לא תקין${who}`);
          if (grade != null && (grade < 0 || grade > max)) throw fail(400, `הציון צריך להיות בין 0 ל־${max}${who}`);
        }
        const note = 'note' in g ? clean(g.note, 500) : row.grade_note;
        return { studentId, grade, note };
      });
      await db.tx(async q => {
        for (const u of updates) await q.query('UPDATE event_invitees SET grade = $3, grade_note = $4, graded_by = $5, graded_at = now() WHERE event_id = $1 AND student_id = $2', [e.id, u.studentId, u.grade, u.note, me.id]);
        await audit(q, { userId: me.id, action: 'event.grade', entity: 'event', entityId: e.id, after: { grades: updates.slice(0, 200), count: updates.length } });
      });
      return { ok: true, saved: updates.map(u => ({ studentId: u.studentId, grade: u.grade, note: u.note })), counts: await counts(e.id) };
    },

    // ===== מבחנים סרוקים =====
    /** התאמת שמות קבצים לתלמידים המוזמנים (לפי מספר מזהה או שם). הקבצים עצמם נשלחים אחר כך אחד אחד. */
    'POST /api/events/scans/match': async ({ me, body }) => {
      need(me, canGradeEvents(me));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      const files = (Array.isArray(body.files) ? body.files : []).map(String).slice(0, 500);
      const invited = new Set((await activeInvitees(db, e.id)).map(r => r.student_id));
      const scope = (await studentsInScope(db, me)).filter(s => invited.has(s.id));
      const seen = new Set();
      const mine = scope.filter(s => !seen.has(s.id) && seen.add(s.id));
      const { names } = await allStudents(db);
      return { matches: matchScanNames(files, mine, names), students: mine.map(s => ({ id: s.id, name: names.get(s.id) ?? s.id })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'he')) };
    },

    /** מבחן סרוק של תלמיד: נשמר בתיק האישי כמסמך חיצוני (גלוי באזור האישי). סריקה חדשה מחליפה את הקודמת. */
    'POST /api/events/scan': async ({ me, body }) => {
      need(me, canGradeEvents(me) && can(me, 'documents.external'));
      const e = await loadEvent(body.id);
      if (!e) throw fail(404, 'האירוע לא נמצא');
      if (e.kind !== 'exam') throw fail(400, 'סריקה נשמרת רק למבחן');
      const studentId = String(body.studentId ?? '');
      const row = (await activeInvitees(db, e.id)).find(r => r.student_id === studentId);
      if (!row) throw fail(400, 'התלמיד לא מוזמן למבחן הזה');
      if (!(await studentInScope(db, me, studentId))) throw fail(403, 'אין לך הרשאה לתלמיד הזה');
      const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(body.dataUrl ?? ''));
      if (!m || !SCAN_TYPES.has(m[1].toLowerCase())) throw fail(400, 'אפשר להעלות PDF או תמונה (JPG, PNG, WEBP)');
      const bytes = Buffer.from(m[2], 'base64');
      if (!bytes.length || bytes.length > MAX_SCAN_BYTES) throw fail(413, 'הקובץ גדול מדי (עד 15MB)');
      const title = `${EXAM_CATEGORY}: ${e.title} · ${hebrewDate(e.day)}`.slice(0, 160);
      const docId = `doc-${newId(10)}`;
      await db.tx(async q => {
        if (row.document_id) {
          const old = await q.query('UPDATE documents SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id', [row.document_id]);
          if (old.rows.length) await audit(q, { userId: me.id, action: 'document.delete', entity: 'document', entityId: row.document_id, after: { studentId, reason: 'replaced', eventId: e.id } });
        }
        await q.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain, created_by) VALUES ($1,$2,$3,$4,'external',$5,$6,$7,$8)`,
          [docId, studentId, title, EXAM_CATEGORY, m[1].toLowerCase(), bytes.length, bytes, me.id]);
        await q.query('UPDATE event_invitees SET document_id = $3 WHERE event_id = $1 AND student_id = $2', [e.id, studentId, docId]);
        await audit(q, { userId: me.id, action: 'document.upload', entity: 'document', entityId: docId, after: { studentId, title, visibility: 'external', category: EXAM_CATEGORY, eventId: e.id, fileName: clean(body.fileName, 200) } });
      });
      return { documentId: docId };
    },

    // ===== כרטיס התלמיד: האסיפות והמבחנים שלו, ליד הקריאות למשגיח =====
    'GET /api/events/student': async ({ me, url }) => {
      need(me, can(me, 'students.view_full'));
      const id = url.searchParams.get('id');
      if (!(await studentInScope(db, me, id))) throw fail(404, 'התלמיד לא נמצא');
      const [events, summons] = await Promise.all([
        db.query(`SELECT e.id, e.kind, e.title, e.on_date::text AS day, e.at_time, e.place, e.max_grade, e.cancelled_at, i.attendance, i.late_minutes, i.grade, i.grade_note, i.document_id
          FROM event_invitees i JOIN events e ON e.id = i.event_id WHERE i.student_id = $1 AND i.removed_at IS NULL AND e.deleted_at IS NULL ORDER BY e.on_date DESC, e.at_time DESC NULLS LAST LIMIT 200`, [id]),
        db.query(`SELECT s.id, s.title, s.created_at, s.message_id, ss.appeared, ss.recommendation FROM summons_students ss JOIN summons s ON s.id = ss.summons_id
          WHERE ss.student_id = $1 ORDER BY s.created_at DESC LIMIT 100`, [id]),
      ]);
      return {
        events: events.rows.map(e => ({ id: e.id, kind: e.kind, kindLabel: EVENT_KINDS[e.kind] ?? e.kind, title: e.title, date: e.day, hebrewDate: hebrewDate(e.day), time: e.at_time, place: e.place,
          cancelled: !!e.cancelled_at, attendance: e.attendance, lateMinutes: e.late_minutes, grade: e.grade == null ? null : Number(e.grade),
          maxGrade: e.max_grade == null ? (e.kind === 'exam' ? 100 : null) : Number(e.max_grade), gradeNote: e.grade_note, documentId: e.document_id })),
        summons: summons.rows.map(s => ({ id: s.id, title: s.title, at: s.created_at, messageId: can(me, 'messages.send') ? s.message_id : null, appeared: s.appeared, recommendation: s.recommendation })),
        today: today(),
      };
    },
  };
}
