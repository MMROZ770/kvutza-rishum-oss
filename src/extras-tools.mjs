// סבב 10, תוספות: הכלים של חיבור ה־MCP (src/mcp.mjs) ושל העוזר הפנימי (src/ai.mjs).
// הכל עובר דרך אותם נתיבים ואותן בדיקות הרשאה כמו המסכים (src/extras.mjs). בעוזר הפנימי פעולת כתיבה היא הצעה שהמשתמש מאשר בכרטיס.
import { listTemplates, BULK_MAX } from './extras.mjs';
import { cacheFor } from './cache.mjs';
import { hebrewDate } from './schedule.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const REASON = s('סיבה', { enum: ['home', 'family_event', 'medical', 'shlichus', 'ohel', 'military', 'other'] });
const STATUS_WORD = { present: 'נוכח', late: 'איחור', absent: 'חסר', clear: 'ניקוי הרישום' };
const templateInput = { id: { type: 'integer', description: 'תבנית קיימת (לעדכון)' }, name: s('שם התבנית, כפי שיופיע על הכפתור'), reasons: { type: 'array', items: REASON },
  startSeder: s('מזהה הסדר הראשון (ריק = הראשון של היום)'), endSeder: s('מזהה הסדר האחרון, כולל (ריק = האחרון של היום)'),
  days: { type: 'integer', minimum: 1, maximum: 60, description: 'כמה ימים האישור נמשך בדרך כלל (1 = אותו יום)' }, startOffset: { type: 'integer', minimum: 0, maximum: 30, description: 'בכמה ימים אחרי התאריך שנבחר הוא מתחיל (0 = באותו יום)' },
  note: s('הערה לצוות בלבד (לא מוצגת להורים ולתלמידים)'), shared: { type: 'boolean', description: 'משותפת לכל הצוות (רק למי שמורשה לקבוע ברירות מחדל)' } };

/** כלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs (perm, write, destructive, idempotent) */
export function extrasMcpTools() {
  return [
    { name: 'filter_from_text', title: 'סינון תלמידים לפי תיאור במילים', description: 'הופך תיאור במילים ("נוכחות מתחת ל־40% בחסידות בוקר בחודש שעבר, מישיבת כפר חב״ד") לעץ הסינון המתקדם של המערכת, ומחזיר גם כמה ומי מתאימים עכשיו. את העץ אפשר לשמור בתצוגה או בהתראה קבועה.', perm: 'students.view_full',
      input: obj({ text: s('התיאור במילים'), limit: { type: 'integer', minimum: 0, maximum: 300, description: 'כמה תלמידים להחזיר (0 = רק המספר)' } }, ['text']),
      run: async (a, api) => {
        const r = await api.call('POST /api/filters/from-text', { body: { text: a.text } });
        const m = await api.call('POST /api/filters/match', { body: { filter: r.filter } });
        const ids = new Set(m.ids ?? []);
        const limit = a.limit ?? 60;
        const list = limit ? (await api.call('GET /api/students')).students.filter(st => ids.has(st.id)).slice(0, limit).map(st => ({ id: st.id, name: st.name, group: st.group ?? undefined })) : undefined;
        return { filter: r.filter, description: r.text, count: m.count ?? 0, students: list };
      } },
    { name: 'approval_templates_list', title: 'תבניות אישור', description: 'תבניות האישור של המשתמש ואלה ששותפו עם כל הצוות: שם, סיבות, סדרים, משך רגיל והערה.', perm: 'approvals.create', input: obj({}),
      run: (_a, api) => api.call('GET /api/approval-templates') },
    { name: 'approval_template_save', title: 'שמירת תבנית אישור', description: 'הוספה או עדכון של תבנית אישור (קיצור בחלונית האישור). shared: true משתף עם כל הצוות.', perm: 'approvals.create', write: true,
      input: obj(templateInput, ['name']), run: (a, api) => api.call('POST /api/approval-templates/save', { body: a }) },
    { name: 'approval_template_delete', title: 'מחיקת תבנית אישור', description: 'מחיקה של תבנית אישור (שלי, או משותפת למי שמורשה).', perm: 'approvals.create', write: true, destructive: true, idempotent: true,
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('POST /api/approval-templates/delete', { body: { id: a.id } }) },
    { name: 'approval_draft_from_message', title: 'טיוטת אישור מתוך הודעה', description: 'מבין מהודעה של תלמיד או הורה (סמס, וואטסאפ, מייל) מי השולח ומה מבוקש, ומחזיר טיוטת אישור: תלמידים, תאריכים, סדרים, סיבה והערה. לא נשמר דבר; לשמירה: approval_create עם הפרטים (אחרי שהמשתמש אישר).', perm: 'approvals.create',
      input: obj({ text: s('נוסח ההודעה'), phone: s('הטלפון של השולח'), email: s('המייל של השולח'), at: s('מתי ההודעה נשלחה (ISO 8601)'), studentIds: { type: 'array', items: { type: 'string' }, description: 'תלמידים שכבר ידוע שההודעה עליהם' } }, ['text']),
      run: (a, api) => api.call('POST /api/approvals/from-message', { body: { ...a, channel: 'mcp' } }) },
    { name: 'attendance_bulk_set', title: 'תיקון רישום לכמה משבצות', description: `קביעת רישום לכמה משבצות יחד (תלמיד + סדר + תאריך), עם אותם כללים כמו attendance_set. status לכל המשבצות, או לכל משבצת בנפרד. עד ${BULK_MAX} משבצות; או שכולן נשמרות או שאף אחת. מחזיר את המצב הקודם (before) לביטול.`, perm: 'attendance.fix_past', write: true, idempotent: true, destructive: true,
      input: obj({ items: { type: 'array', minItems: 1, items: obj({ studentId: s('מזהה התלמיד'), sederId: s('מזהה הסדר'), date: s('תאריך', { format: 'date' }), status: s('רישום למשבצת הזו', { enum: ['present', 'late', 'absent', 'clear'] }), lateMinutes: { type: 'integer', minimum: 0, maximum: 600 } }, ['studentId', 'sederId', 'date']) },
        status: s('רישום לכל המשבצות', { enum: ['present', 'late', 'absent', 'clear'] }), lateMinutes: { type: 'integer', minimum: 0, maximum: 600 } }, ['items']),
      run: (a, api) => api.call('POST /api/attendance/bulk-set', { body: a }) },
    { name: 'student_note_delete', title: 'מחיקת הערה מהתיק', description: 'מחיקה של הערה מתיק תלמיד (מי שכתב אותה, או מנהל). אפשר לשחזר עם student_note_restore.', perm: 'students.edit', write: true, destructive: true, idempotent: true,
      input: obj({ id: { type: 'integer', description: 'מזהה ההערה (מ־fetch / student_get)' } }, ['id']), run: (a, api) => api.call('POST /api/student/note/delete', { body: { id: a.id } }) },
    { name: 'student_note_restore', title: 'שחזור הערה שנמחקה', description: 'החזרת הערה שנמחקה מתיק תלמיד.', perm: 'students.edit', write: true, idempotent: true,
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('POST /api/student/note/restore', { body: { id: a.id } }) },
  ];
}

/** כלים לעוזר הפנימי (toolset ב־src/ai.mjs) */
export function extrasAiTools({ db, me, propose, nameOf, can }) {
  const tools = [];
  if (can(me, 'approvals.create')) tools.push({
    name: 'approval_templates', label: () => 'בודק את תבניות האישור',
    description: 'תבניות האישור של המשתמש ואלה ששותפו עם כולם (סיבות, סדרים, משך רגיל והערה). שימושי כשמבקשים אישור "כמו תמיד" או לפי תבנית.',
    input_schema: { type: 'object', properties: {} },
    run: async () => listTemplates(db, me),
  });
  if (propose && can(me, 'attendance.fix_past')) tools.push({
    name: 'propose_attendance_bulk', label: () => 'מכין תיקון רישום לכמה משבצות לאישורך',
    description: `הצעת תיקון רישום לכמה תלמידים, סדרים ותאריכים יחד: כל צירוף של student_ids × seder_ids × dates (עד ${BULK_MAX} משבצות). status: present, late (עם late_minutes), absent, clear. לא נשמר דבר עד שהמשתמש מאשר בכרטיס. מזהי הסדרים מ־get_student_file או מהגדרות המערכת.`,
    input_schema: { type: 'object', properties: { student_ids: { type: 'array', items: { type: 'string' } }, seder_ids: { type: 'array', items: { type: 'string' } }, dates: { type: 'array', items: { type: 'string' } },
      status: { type: 'string', enum: ['present', 'late', 'absent', 'clear'] }, late_minutes: { type: 'integer' } }, required: ['student_ids', 'seder_ids', 'dates', 'status'] },
    run: async input => {
      const status = STATUS_WORD[input.status] ? input.status : null;
      if (!status) throw new Error('רישום לא תקין');
      const ids = [...new Set((input.student_ids ?? []).map(String))].slice(0, 300);
      const dates = [...new Set((input.dates ?? []).map(String))].filter(d => ISO.test(d)).slice(0, 60);
      const base = await cacheFor(db).base();
      const sedarim = [...new Set((input.seder_ids ?? []).map(String))].filter(id => base.config.sedarim.some(x => x.id === id));
      if (!ids.length || !dates.length || !sedarim.length) throw new Error('חסרים תלמידים, סדרים או תאריכים תקינים');
      const names = [];
      for (const id of ids) { const n = await nameOf(id); if (!n) throw new Error(`התלמיד ${id} לא נמצא, או שאין למשתמש הרשאה לראות אותו`); names.push(n); }
      const items = ids.flatMap(studentId => sedarim.flatMap(sederId => dates.map(date => ({ studentId, sederId, date }))));
      if (items.length > BULK_MAX) throw new Error(`יותר מדי משבצות (${items.length}); עד ${BULK_MAX}`);
      const late = status === 'late' && Number.isInteger(input.late_minutes) ? input.late_minutes : null;
      const sederName = id => base.config.sedarim.find(x => x.id === id)?.name ?? id;
      return propose('attendance', { route: 'POST /api/attendance/bulk-set', body: { items, status, lateMinutes: late } },
        { title: `תיקון רישום ל־${items.length} משבצות`, icon: 'check', to: names.length <= 4 ? names.join(', ') : `${names.length} תלמידים`,
          fields: [['רישום', `${STATUS_WORD[status]}${late != null ? ` (${late} דק׳)` : ''}`], ['סדרים', sedarim.map(sederName).join(', ')], ['תאריכים', dates.map(d => hebrewDate(d)).join(', ')]],
          confirm: 'מאשר ומעדכן' });
    },
  });
  if (propose && can(me, 'approvals.create')) tools.push({
    name: 'propose_approval_template', label: () => 'מכין תבנית אישור לאישורך',
    description: 'הצעת שמירה של תבנית אישור חדשה (קיצור בחלונית האישור): name, reasons, start_seder, end_seder, days (משך רגיל), note. לא נשמר דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { name: { type: 'string' }, reasons: { type: 'array', items: { type: 'string', enum: ['home', 'family_event', 'medical', 'shlichus', 'ohel', 'military', 'other'] } },
      start_seder: { type: 'string' }, end_seder: { type: 'string' }, days: { type: 'integer' }, note: { type: 'string' } }, required: ['name'] },
    run: async input => {
      const name = String(input.name ?? '').trim().slice(0, 60);
      if (!name) throw new Error('חסר שם לתבנית');
      const body = { name, reasons: input.reasons ?? [], startSeder: input.start_seder || null, endSeder: input.end_seder || null, days: Number.isInteger(input.days) ? input.days : 1, note: input.note ?? '' };
      return propose('template', { route: 'POST /api/approval-templates/save', body },
        { title: 'תבנית אישור חדשה', icon: 'file', to: 'לך', fields: [['שם', name], ['משך', `${body.days} ${body.days === 1 ? 'יום' : 'ימים'}`]], text: body.note || undefined, confirm: 'מאשר ושומר' });
    },
  });
  return tools;
}
