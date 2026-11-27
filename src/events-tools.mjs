// אסיפות ומבחנים בחיבור MCP (Claude, ChatGPT) ובעוזר ה־AI הפנימי.
// הכל עובר דרך הנתיבים של src/events.mjs, ולכן אותן בדיקות הרשאה ואותו יומן כמו במסכים.
// ב־MCP הפעולות שמשנות נתונים מבוצעות מיד (בלי שלב אישור נוסף בשרת): Claude ו־ChatGPT מחליטים לפי ההגדרה של המשתמש אצלם,
// לפי הסימונים readOnlyHint / destructiveHint. בעוזר הפנימי כל שינוי מוצג קודם ככרטיס אישור, כמו שאר הפעולות שלו.
import { eventRoutes, normalizeAudience, resolveAudience, EVENT_KINDS } from './events.mjs';
import { can } from './permissions.mjs';
import { describeFilter } from '../public/filter-core.mjs';
import { hebrewDate } from '../public/hebrew.mjs';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const date = description => ({ type: 'string', description: `${description} (YYYY-MM-DD)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const ids = description => ({ type: 'array', items: { type: 'string' }, description });

const FILTER_HELP = 'עץ הסינון המתקדם: { op: "and" | "or", rules: [כלל או קבוצת כללים] }. כלל: { field, cmp, value, value2, values, period }. '
  + 'field: group / yeshiva / status (עם values: מזהים מ־lookups_get, cmp: in | notIn), attendance (אחוז), attended / absences / lates / approved (מספר סדרים), absentStreak, '
  + 'absentToday / hasPhone / hasParentsPhone / hasEmail / parentSameContact (value: true/false), name (value: טקסט). cmp למספרים: between (עם value2), lte, lt, gte, gt, eq, neq, notBetween. '
  + 'period: { kind: year | week | lastweek | month | lastmonth | today | yesterday | days (עם days) | ranges (עם ranges: [{ from, to }]) }.';

const AUDIENCE = obj({
  mode: str('איך נבחרים המוזמנים: all = כל התלמידים (שלא עזבו ולא מושהים), groups / yeshivot = לפי קבוצות רישום או ישיבות, attendance = לפי אחוז נוכחות, filter = סינון מתקדם, manual = רק studentIds',
    { enum: ['all', 'groups', 'yeshivot', 'attendance', 'filter', 'manual'] }),
  groups: ids('מזהי קבוצות רישום (מ־lookups_get), עם mode: groups'),
  yeshivot: ids('מזהי ישיבות (מ־lookups_get), עם mode: yeshivot'),
  attendanceMin: { type: 'number', minimum: 0, maximum: 100, description: 'עם mode: attendance: אחוז נוכחות מינימלי' },
  attendanceMax: { type: 'number', minimum: 0, maximum: 100, description: 'עם mode: attendance: אחוז נוכחות מרבי' },
  attendanceDays: { type: 'integer', minimum: 1, maximum: 400, description: 'עם mode: attendance: הנוכחות של X הימים האחרונים (בלי: מתחילת השנה)' },
  filter: { type: 'object', description: `עם mode: filter. ${FILTER_HELP}` },
}, ['mode']);

/** קלט של הכלים (שטוח, נוח למודל) → audience של הנתיב */
export function audienceFromTool(a = {}) {
  return {
    mode: a.mode, groups: a.groups, yeshivot: a.yeshivot, filter: a.filter,
    attendance: { min: a.attendanceMin, max: a.attendanceMax, period: a.attendanceDays ? { kind: 'days', days: a.attendanceDays } : { kind: 'year' } },
  };
}

const MARK = obj({ studentId: str('מזהה התלמיד'), status: str('הרישום', { enum: ['present', 'late', 'absent', 'clear'] }), lateMinutes: { type: 'integer', minimum: 0, maximum: 600 } }, ['studentId', 'status']);
const GRADE = obj({ studentId: str('מזהה התלמיד'), grade: { type: ['number', 'null'], description: 'הציון (null מוחק)' }, note: str('הערה לציון') }, ['studentId']);

const brief = ev => ({ id: ev.id, kind: ev.kind, title: ev.title, date: ev.date, hebrewDate: ev.hebrewDate, time: ev.time, endTime: ev.endTime, place: ev.place, notes: ev.notes, summary: ev.summary,
  audience: ev.audienceText, cancelled: ev.cancelled || undefined, maxGrade: ev.maxGrade ?? undefined, counts: ev.counts });
const inviteeBrief = s => ({ id: s.id, name: s.name, group: s.group, attendance: s.attendance ?? null, ...(s.lateMinutes != null ? { lateMinutes: s.lateMinutes } : {}),
  ...('grade' in s ? { grade: s.grade, gradeNote: s.gradeNote ?? undefined, hasScan: !!s.documentId } : {}) });

/** הכלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs: perm, write, destructive, idempotent. */
export function eventMcpTools() {
  return [
    { name: 'events_list', title: 'אסיפות ומבחנים', description: 'רשימת האסיפות והמבחנים: תאריך (גם עברי), שעה, מקום, למי מיועד, מספר המוזמנים, כמה נכחו וכמה קיבלו ציון. רושם רואה רק את האירועים מאתמול עד שבועיים קדימה.',
      perm: 'attendance.mark', input: obj({ kind: str('סוג', { enum: ['meeting', 'exam'] }), from: date('מתאריך'), to: date('עד תאריך') }),
      run: async (a, api) => {
        const r = await api.call('GET /api/events', { query: { kind: a.kind } });
        return { today: r.today, events: r.events.filter(e => (!a.from || e.date >= a.from) && (!a.to || e.date <= a.to)).map(brief) };
      } },
    { name: 'event_get', title: 'אסיפה או מבחן', description: 'פרטי אסיפה או מבחן ורשימת המוזמנים: לכל תלמיד הנוכחות באירוע (present / late / absent / null = טרם נרשם), ובמבחן גם הציון, ההערה והאם יש מבחן סרוק.',
      perm: 'attendance.mark', input: obj({ id: str('מזהה האירוע (מ־events_list)') }, ['id']),
      run: async (a, api) => { const r = await api.call('GET /api/event', { query: { id: a.id } }); return { event: brief(r.event), invitees: r.invitees.map(inviteeBrief) }; } },
    { name: 'event_create', title: 'יצירת אסיפה או מבחן', description: 'יצירת אסיפה (meeting) או מבחן (exam) עם רשימת מוזמנים לפי סינון. נשמרים גם הסינון וגם רשימת המוזמנים שהתקבלה. כדי לשלוח הודעה למוזמנים משתמשים אחר כך ב־messages_send עם המזהים מ־event_get.',
      perm: 'events.manage', write: true,
      input: obj({ kind: str('סוג', { enum: ['meeting', 'exam'] }), title: str('כותרת, למשל "אסיפת הורים" או "מבחן בגמרא"'), date: date('התאריך'), time: str('שעת ההתחלה HH:MM', { pattern: '^\\d{2}:\\d{2}$' }),
        endTime: str('שעת הסיום HH:MM', { pattern: '^\\d{2}:\\d{2}$' }), place: str('מקום'), notes: str('הערות'), maxGrade: { type: 'number', description: 'במבחן: הציון המרבי (ברירת מחדל 100)' },
        audience: AUDIENCE, studentIds: ids('תלמידים להוסיף ביד (בנוסף לסינון)') }, ['kind', 'title', 'date', 'audience']),
      run: (a, api) => api.call('POST /api/events/save', { body: { ...a, audience: audienceFromTool(a.audience) } }) },
    { name: 'event_invitees_update', title: 'עדכון רשימת המוזמנים', description: 'הוספה או הסרה של תלמידים מרשימת המוזמנים של אסיפה או מבחן. הסרה לא מוחקת את מה שכבר נרשם לתלמיד, ואפשר להוסיף אותו שוב.',
      perm: 'events.manage', write: true, idempotent: true, destructive: true,
      input: obj({ id: str('מזהה האירוע'), add: ids('מזהי תלמידים להוספה'), remove: ids('מזהי תלמידים להסרה') }, ['id']),
      run: (a, api) => api.call('POST /api/events/invitees', { body: { id: a.id, add: a.add ?? [], remove: a.remove ?? [] } }) },
    { name: 'event_attendance_set', title: 'רישום נוכחות באסיפה או במבחן', description: 'רישום נוכחות של מוזמנים לאסיפה או למבחן: present, late (אפשר עם lateMinutes), absent, או clear לניקוי. רק למוזמנים, גם מקבוצות אחרות. רושם יכול לרשום ביום האירוע ולמחרת. לא משפיע על אחוזי הנוכחות בסדרים.',
      perm: 'attendance.mark', write: true, idempotent: true, destructive: true,
      input: obj({ id: str('מזהה האירוע'), marks: { type: 'array', items: MARK, minItems: 1 } }, ['id', 'marks']),
      run: (a, api) => api.call('POST /api/events/mark', { body: { id: a.id, marks: a.marks } }) },
    { name: 'event_grades_set', title: 'רישום ציונים במבחן', description: 'רישום או תיקון ציונים במבחן (ובחירה: הערה לכל תלמיד). שדה שלא נשלח לא משתנה; grade: null מוחק את הציון. רק לתלמידים שבהיקף של המשתמש.',
      perm: 'grades.manage', write: true, idempotent: true, destructive: true,
      input: obj({ id: str('מזהה המבחן'), grades: { type: 'array', items: GRADE, minItems: 1 } }, ['id', 'grades']),
      run: (a, api) => api.call('POST /api/events/grade', { body: { id: a.id, grades: a.grades } }) },
  ];
}

/**
 * הכלים לעוזר הפנימי (src/ai.mjs): קריאה ישירה, וכל שינוי כהצעה שממתינה לאישור המשתמש בכרטיס.
 * @param {{ db: any, me: any, propose: Function|null, nameOf: (id: string) => Promise<string|null> }} deps
 */
export function eventAiTools({ db, me, propose, nameOf }) {
  const r = eventRoutes({ db });
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return r[key]({ me, url, body });
  };
  const names = async list => { const out = []; for (const id of list.slice(0, 6)) out.push((await nameOf(id)) ?? id); return list.length > 6 ? `${out.join(', ')} ועוד ${list.length - 6}` : out.join(', '); };
  const tools = [];
  const canSee = ['events.manage', 'attendance.mark', 'students.view_full', 'grades.manage'].some(p => can(me, p));
  if (canSee) tools.push({
    name: 'list_events', label: () => 'בודק את האסיפות והמבחנים',
    description: 'רשימת האסיפות והמבחנים: תאריך עברי ולועזי, שעה, מקום, למי מיועד, כמה מוזמנים, כמה נכחו וכמה קיבלו ציון. kind: meeting (אסיפה) או exam (מבחן).',
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['meeting', 'exam'] }, from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } } },
    run: async input => {
      const res = await call('GET /api/events', { query: { kind: input.kind } });
      return { today: res.today, events: res.events.filter(e => (!input.from || e.date >= input.from) && (!input.to || e.date <= input.to)).slice(0, 60).map(brief) };
    },
  }, {
    name: 'get_event', label: () => 'קורא את פרטי האירוע',
    description: 'פרטי אסיפה או מבחן לפי event_id (מ־list_events) ורשימת המוזמנים: נוכחות באירוע, ובמבחן ציון והערה.',
    input_schema: { type: 'object', properties: { event_id: { type: 'string' } }, required: ['event_id'] },
    run: async input => { const res = await call('GET /api/event', { query: { id: String(input.event_id) } }); return { event: brief(res.event), invitees: res.invitees.map(inviteeBrief) }; },
  });
  if (!propose) return tools;
  if (can(me, 'events.manage')) tools.push({
    name: 'propose_event', label: input => `מכין ${input.kind === 'exam' ? 'מבחן' : 'אסיפה'} לאישורך`,
    description: `הצעת יצירה של אסיפה (meeting) או מבחן (exam) עם מוזמנים לפי סינון. לא נשמר דבר עד שהמשתמש מאשר בכרטיס. audience.mode: all / groups (עם groups: מזהי קבוצות) / yeshivot (עם yeshivot) / attendance (attendanceMin, attendanceMax, attendanceDays) / filter (עם filter) / manual (רק student_ids). ${FILTER_HELP}`,
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['meeting', 'exam'] }, title: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' }, time: { type: 'string', description: 'HH:MM' },
      place: { type: 'string' }, notes: { type: 'string' }, audience: AUDIENCE, student_ids: { type: 'array', items: { type: 'string' } } }, required: ['kind', 'title', 'date', 'audience'] },
    run: async input => {
      const audience = normalizeAudience(audienceFromTool(input.audience));
      const extra = (Array.isArray(input.student_ids) ? input.student_ids : []).map(String);
      const { ids: chosen } = await resolveAudience(db, me, audience, { extraIds: extra });
      if (!chosen.length) throw new Error('אין אף תלמיד שמתאים לבחירה');
      const groups = (await db.query('SELECT id, name FROM registration_groups')).rows.map(x => ({ id: String(x.id), name: x.name }));
      const yeshivot = (await db.query('SELECT id, name FROM yeshivot')).rows.map(x => ({ id: String(x.id), name: x.name }));
      const who = audience.mode === 'all' ? 'כל התלמידים' : audience.mode === 'manual' ? 'רשימה ידנית' : describeFilter(audience.filter, { groups, yeshivot });
      const kind = input.kind === 'exam' ? 'exam' : 'meeting';
      const body = { kind, title: String(input.title ?? '').slice(0, 160), date: String(input.date ?? ''), time: input.time || null, place: input.place || null, notes: input.notes || null, audience, studentIds: extra };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) throw new Error('תאריך לא תקין (YYYY-MM-DD)');
      return propose('event', { route: 'POST /api/events/save', body },
        { title: kind === 'exam' ? 'יצירת מבחן' : 'יצירת אסיפה', icon: 'calendar', to: `${chosen.length} מוזמנים`,
          fields: [['כותרת', body.title], ['מתי', `${hebrewDate(body.date, { weekday: true })}${body.time ? ` · ${body.time}` : ''}`], ...(body.place ? [['מקום', body.place]] : []), ['למי', who]], confirm: 'מאשר ויוצר' });
    },
  });
  if (can(me, 'attendance.mark')) tools.push({
    name: 'propose_event_attendance', label: () => 'מכין רישום נוכחות לאירוע לאישורך',
    description: 'הצעת רישום נוכחות באסיפה או במבחן (רק למוזמנים). לא נשמר דבר עד שהמשתמש מאשר. status: present / late / absent / clear.',
    input_schema: { type: 'object', properties: { event_id: { type: 'string' }, marks: { type: 'array', items: { type: 'object', properties: { student_id: { type: 'string' }, status: { type: 'string', enum: ['present', 'late', 'absent', 'clear'] } }, required: ['student_id', 'status'] } } }, required: ['event_id', 'marks'] },
    run: async input => {
      const res = await call('GET /api/event', { query: { id: String(input.event_id) } });
      const invited = new Set(res.invitees.map(s => s.id));
      const marks = (Array.isArray(input.marks) ? input.marks : []).map(m => ({ studentId: String(m.student_id), status: String(m.status) })).filter(m => invited.has(m.studentId));
      if (!marks.length) throw new Error('אף אחד מהתלמידים אינו מוזמן לאירוע הזה');
      const LABEL = { present: 'נוכח', late: 'איחור', absent: 'חסר', clear: 'ניקוי' };
      const byStatus = Object.entries(Object.groupBy(marks, m => m.status));
      const fields = [];
      for (const [status, list] of byStatus) fields.push([LABEL[status] ?? status, await names(list.map(m => m.studentId))]);
      return propose('event_attendance', { route: 'POST /api/events/mark', body: { id: res.event.id, marks } },
        { title: 'רישום נוכחות באירוע', icon: 'checkCircle', to: `${res.event.title} · ${res.event.hebrewDate}`, fields, confirm: 'מאשר ורושם' });
    },
  });
  if (can(me, 'events.manage') || can(me, 'grades.manage')) tools.push({
    name: 'propose_event_grades', label: () => 'מכין ציונים לאישורך',
    description: 'הצעת רישום ציונים במבחן (ובחירה: הערה לכל תלמיד). לא נשמר דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { event_id: { type: 'string' }, grades: { type: 'array', items: { type: 'object', properties: { student_id: { type: 'string' }, grade: { type: 'number' }, note: { type: 'string' } }, required: ['student_id', 'grade'] } } }, required: ['event_id', 'grades'] },
    run: async input => {
      const res = await call('GET /api/event', { query: { id: String(input.event_id) } });
      if (res.event.kind !== 'exam') throw new Error('ציונים נרשמים רק למבחן');
      const invited = new Set(res.invitees.map(s => s.id));
      const grades = (Array.isArray(input.grades) ? input.grades : []).filter(g => invited.has(String(g.student_id)))
        .map(g => ({ studentId: String(g.student_id), grade: Number(g.grade), ...(g.note ? { note: String(g.note).slice(0, 500) } : {}) }));
      if (!grades.length) throw new Error('אף אחד מהתלמידים אינו מוזמן למבחן הזה');
      const fields = [];
      for (const g of grades.slice(0, 12)) fields.push([(await nameOf(g.studentId)) ?? g.studentId, `${g.grade}${g.note ? ` · ${g.note}` : ''}`]);
      if (grades.length > 12) fields.push(['ועוד', `${grades.length - 12} תלמידים`]);
      return propose('event_grades', { route: 'POST /api/events/grade', body: { id: res.event.id, grades } },
        { title: 'רישום ציונים', icon: 'edit', to: `${res.event.title} · ${res.event.hebrewDate}`, fields, confirm: 'מאשר ושומר' });
    },
  });
  return tools;
}

export { EVENT_KINDS };
