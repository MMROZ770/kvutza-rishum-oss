// תזכורות, משימות, התראות קבועות ותצוגות שמורות: כלים לעוזר הפנימי (src/ai.mjs) ולחיבור MCP (src/mcp.mjs).
// הכל עובר דרך אותם נתיבים ואותן בדיקות הרשאה כמו המסכים. ב־MCP כלי כתיבה מתבצעים מיד (בלי אישור חובה),
// ובעוזר הפנימי הוספה של תזכורת או משימה מוצגת ככרטיס לאישור, כמו כל פעולה אחרת שלו.
import { remindersModule, whenText, defaultRemindTime } from './reminders.mjs';
import { savedViewRoutes } from './saved-views.mjs';
import { zonedTime, localDate } from './schedule.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const CH = { type: 'array', items: { type: 'string', enum: ['email', 'sms', 'whatsapp'] }, description: 'ערוצים נוספים מלבד המערכת: email, sms, whatsapp (אפשר כמה). ריק = רק במערכת' };
const brief = r => ({ id: r.id, kind: r.kind, title: r.title, note: r.note ?? undefined, due: r.dueAt ? whenText(r.dueAt, r.allDay) : undefined, dueAt: r.dueAt ?? undefined, status: r.status,
  repeat: r.repeat ?? undefined, assignee: r.kind === 'task' ? r.userName ?? undefined : undefined, createdBy: r.createdByName ?? undefined, student: r.studentName ?? undefined, studentId: r.studentId ?? undefined,
  about: r.context?.label ?? r.context?.subject ?? undefined, link: r.link });

/** גוף הבקשה לנתיב השמירה, מתוך פרמטרים של כלי */
function reminderBody(a) {
  const body = { kind: a.kind === 'task' ? 'task' : a.kind === 'reminder' ? 'reminder' : undefined, title: a.title, note: a.note, channels: a.channels, repeat: a.repeat, studentId: a.studentId, assignee: a.assigneeId, status: a.status };
  if (a.dueAt) body.dueAt = a.dueAt;
  else if (a.date && ISO.test(a.date)) { body.dueDate = a.date; body.time = HM.test(a.time ?? '') ? a.time : undefined; body.allDay = body.kind === 'task' && !a.time; }
  if (a.studentId) body.context = { type: 'student', studentId: a.studentId };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  return body;
}

/** כלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs (perm, write, destructive, idempotent) */
export function personalMcpTools() {
  return [
    { name: 'reminders_list', title: 'התזכורות והמשימות שלי', description: 'התזכורות שלי, המשימות שהוטלו עליי והמשימות שהטלתי על אחרים. בלי טווח: כל מה שפתוח. from/to: תאריכים (YYYY-MM-DD) לפי מועד התזכורת.', perm: null,
      input: obj({ from: s('מתאריך', { format: 'date' }), to: s('עד תאריך', { format: 'date' }), includeDone: { type: 'boolean', description: 'גם מה שכבר טופל' } }),
      run: async (a, api) => { const r = await api.call('GET /api/reminders', { query: { from: a.from, to: a.to ?? (a.from ? a.from : undefined), all: a.includeDone ? 1 : undefined } }); return { items: r.items.map(brief) }; } },
    { name: 'staff_list', title: 'אנשי הצוות', description: 'אנשי הצוות שאפשר להטיל עליהם משימה (המזהה משמש ב־assigneeId).', perm: null, input: obj({}),
      run: async (_a, api) => api.call('GET /api/reminders/staff') },
    { name: 'reminder_create', title: 'תזכורת או משימה חדשה', description: 'קביעת תזכורת לעצמי, או משימה (kind: task) לעצמי או לאיש צוות אחר (assigneeId מ־staff_list). מועד: dueAt (ISO עם שעה) או date + time (שעון ניו יורק); משימה יכולה להיות בלי מועד. במועד התזכורת מופיעה במערכת, ואם נבחרו ערוצים: גם במייל, בסמס או בוואטסאפ של מי שהיא שלו. studentId: קישור לתלמיד.', perm: null, write: true,
      input: obj({ kind: s('סוג', { enum: ['reminder', 'task'] }), title: s('על מה'), note: s('הערה'), dueAt: s('מועד מלא (ISO 8601)'), date: s('תאריך', { format: 'date' }), time: s('שעה HH:MM'),
        assigneeId: s('למשימה: מזהה איש הצוות'), studentId: s('מזהה תלמיד'), channels: CH, repeat: s('חזרה', { enum: ['daily', 'weekly', 'monthly'] }) }, ['title']),
      run: (a, api) => api.call('POST /api/reminders', { body: reminderBody(a) }) },
    { name: 'reminder_update', title: 'עדכון תזכורת או משימה', description: 'שינוי של תזכורת או משימה שיצרתי (שולחים רק מה שמשתנה). מי שמשימה הוטלה עליו יכול לשנות רק את המצב (status: open, doing, done).', perm: null, write: true, idempotent: true,
      input: obj({ id: { type: 'integer' }, title: s('על מה'), note: s('הערה'), dueAt: s('מועד מלא (ISO 8601)'), date: s('תאריך', { format: 'date' }), time: s('שעה HH:MM'), status: s('מצב', { enum: ['open', 'doing', 'done'] }),
        assigneeId: s('מזהה איש הצוות'), channels: CH }, ['id']),
      run: async (a, api) => {
        const keys = Object.keys(a).filter(k => k !== 'id');
        if (keys.length === 1 && keys[0] === 'status') return api.call('POST /api/reminders/status', { body: { id: a.id, status: a.status } });
        return api.call('POST /api/reminders', { body: { id: a.id, ...reminderBody(a) } });
      } },
    { name: 'reminder_done', title: 'סימון תזכורת או משימה כבוצעה', description: 'סימון "טופל". בתזכורת חוזרת: רק המועד הנוכחי נסגר, והיא תחזור במועד הבא.', perm: null, write: true, idempotent: true,
      input: obj({ id: s('מזהה') }, ['id']), run: (a, api) => api.call('POST /api/reminders/done', { body: { id: a.id } }) },
    { name: 'reminder_cancel', title: 'ביטול תזכורת או משימה', description: 'ביטול תזכורת או משימה (גם תזכורת חוזרת, לגמרי). רק מי שיצר משימה יכול לבטל אותה.', perm: null, write: true, destructive: true, idempotent: true,
      input: obj({ id: s('מזהה') }, ['id']), run: (a, api) => api.call('POST /api/reminders/cancel', { body: { id: a.id } }) },

    { name: 'alert_rules_list', title: 'ההתראות הקבועות שלי ודוח הבוקר', description: 'ההתראות הקבועות ("הודע לי על תלמידים ש...") ודוח הבוקר האישי, עם התזמון והערוצים.', perm: null, input: obj({}),
      run: (_a, api) => api.call('GET /api/reminders/rules') },
    { name: 'alert_rule_save', title: 'התראה קבועה על תלמידים', description: 'הוספה או עדכון של התראה קבועה לפי הסינון המתקדם, למשל "תלמידים שנוכחותם השבוע מתחת ל־60%". filter: { op: and|or, rules: [{ field, cmp, value, value2, values, period }] } (השדות: group, status, attendance, attended, absences, lates, approved, absentStreak, absentToday, name; period: { kind: year|week|lastweek|month|lastmonth|today|yesterday|days, days }). every: daily (בשעה ובימים שנבחרו) או weekly (נבדק בשבת ב־02:00 ונשלח ביום ראשון בשעה שנבחרה). onlyNew: רק תלמידים שלא הופיעו בפעם הקודמת.', perm: 'students.view_full', write: true,
      input: obj({ id: { type: 'integer' }, title: s('שם ההתראה'), filter: { type: 'object', description: 'הסינון המתקדם' }, every: s('תדירות', { enum: ['daily', 'weekly'] }), time: s('שעה HH:MM'),
        days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: 'ימים בשבוע (0 = ראשון). ברירת מחדל: ראשון עד שישי' }, channels: CH, onlyNew: { type: 'boolean' }, active: { type: 'boolean' } }),
      run: (a, api) => api.call('POST /api/reminders/rules', { body: { id: a.id, kind: 'filter', title: a.title, filter: a.filter, schedule: a.every || a.time || a.days ? { every: a.every, time: a.time, days: a.days } : undefined,
        channels: a.channels, options: a.onlyNew != null ? { onlyNew: a.onlyNew } : undefined, active: a.active } }) },
    { name: 'alert_rule_delete', title: 'מחיקת התראה קבועה', description: 'מחיקה של התראה קבועה או של דוח הבוקר.', perm: null, write: true, destructive: true, idempotent: true,
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('POST /api/reminders/rules/delete', { body: { id: a.id } }) },

    { name: 'saved_views_list', title: 'תצוגות שמורות', description: 'התצוגות השמורות שלי ואלה ששותפו עם כולם (סינון ומיון של מסך, בשם), עם קישור לכל אחת. screen: students, attendance, messages.', perm: null,
      input: obj({ screen: s('מסך') }), run: async (a, api) => { const r = await api.call('GET /api/views', { query: { screen: a.screen } }); return { views: r.views.map(v => ({ id: v.id, screen: v.screen, name: v.name, shared: v.shared, owner: v.owner, filter: v.filterText ?? undefined, url: `${api.origin}${v.link}` })) }; } },
    { name: 'saved_view_students', title: 'התלמידים של תצוגה שמורה', description: 'התלמידים שמתאימים עכשיו לסינון המתקדם של תצוגה שמורה (id מ־saved_views_list).', perm: 'students.view_full',
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('GET /api/views/students', { query: { id: a.id } }) },
    { name: 'saved_view_save', title: 'שמירת תצוגה', description: 'שמירה של תצוגה בשם: סינון מתקדם (filter, באותו מבנה כמו ב־alert_rule_save) ו/או פרמטרים של כתובת המסך (search, למשל "?group=g1&sort=pct"). shared: גלויה לכולם (רק למי שמורשה לקבוע ברירות מחדל).', perm: null, write: true,
      input: obj({ id: { type: 'integer' }, screen: s('מסך', { enum: ['students', 'attendance', 'messages'] }), name: s('שם'), filter: { type: 'object' }, search: s('פרמטרים של הכתובת, מתחיל ב־?'), shared: { type: 'boolean' } }, ['name']),
      run: (a, api) => api.call('POST /api/views', { body: { id: a.id, screen: a.screen ?? 'students', name: a.name, shared: a.shared, ...(a.filter || a.search != null || !a.id ? { state: { search: a.search ?? '', filter: a.filter } } : {}) } }) },
    { name: 'saved_view_delete', title: 'מחיקת תצוגה שמורה', description: 'מחיקה של תצוגה שמורה (שלי, או משותפת למי שמורשה).', perm: null, write: true, destructive: true, idempotent: true,
      input: obj({ id: { type: 'integer' } }, ['id']), run: (a, api) => api.call('POST /api/views/delete', { body: { id: a.id } }) },
  ];
}

/** כלים לעוזר הפנימי (toolset ב־src/ai.mjs) */
export function personalAiTools({ db, me, propose, nameOf }) {
  const rem = remindersModule({ db });
  const views = savedViewRoutes({ db });
  const tools = [{
    name: 'my_reminders_tasks', label: () => 'בודק את התזכורות והמשימות',
    description: 'התזכורות של המשתמש, המשימות שהוטלו עליו והמשימות שהוא הטיל על אחרים (פתוחות; עם include_done גם מה שטופל). from/to: YYYY-MM-DD.',
    input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, include_done: { type: 'boolean' } } },
    run: async input => {
      const from = ISO.test(input.from ?? '') ? zonedTime(input.from, '00:00') : null;
      const toDay = ISO.test(input.to ?? '') ? input.to : input.from;
      const to = from && ISO.test(toDay ?? '') ? new Date(zonedTime(toDay, '00:00').getTime() + 86_400_000) : null;
      const items = await rem.itemsFor(me, { from, to, open: input.include_done !== true });
      return { items: items.slice(0, 120).map(brief) };
    },
  }, {
    name: 'saved_views', label: () => 'בודק את התצוגות השמורות',
    description: 'התצוגות השמורות של המשתמש ואלה ששותפו עם כולם. עם view_id: התלמידים שמתאימים עכשיו לסינון המתקדם של התצוגה.',
    input_schema: { type: 'object', properties: { view_id: { type: 'integer' }, screen: { type: 'string' } } },
    run: async input => {
      if (input.view_id) return views.routes['GET /api/views/students']({ me, url: new URL(`http://local/api/views/students?id=${Number(input.view_id)}`) });
      return { views: (await views.listFor(me, input.screen || null)).map(v => ({ id: v.id, screen: v.screen, name: v.name, shared: v.shared, filter: v.filterText ?? undefined, link: v.link })) };
    },
  }];
  if (propose) tools.push({
    name: 'propose_reminder', label: input => (input.kind === 'task' ? 'מכין משימה לאישורך' : 'מכין תזכורת לאישורך'),
    description: 'הצעת תזכורת למשתמש עצמו, או משימה (kind: task) לו או לאיש צוות אחר (assignee: שם או מזהה). לא נשמר דבר עד שהמשתמש מאשר בכרטיס. date: YYYY-MM-DD, time: HH:MM (שעון ניו יורק; תזכורת חייבת מועד, משימה לא). channels: email / sms / whatsapp בנוסף להודעה במערכת. student_id: קישור לתלמיד.',
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['reminder', 'task'] }, title: { type: 'string' }, note: { type: 'string' }, date: { type: 'string' }, time: { type: 'string' },
      student_id: { type: 'string' }, assignee: { type: 'string' }, channels: { type: 'array', items: { type: 'string', enum: ['email', 'sms', 'whatsapp'] } }, repeat: { type: 'string', enum: ['daily', 'weekly', 'monthly'] } }, required: ['title'] },
    run: async input => {
      const kind = input.kind === 'task' ? 'task' : 'reminder';
      const title = String(input.title ?? '').trim().slice(0, 200);
      if (!title) throw new Error('חסר על מה התזכורת');
      const date = ISO.test(input.date ?? '') ? input.date : null;
      const time = HM.test(input.time ?? '') ? input.time : null;
      if (kind === 'reminder' && !date) throw new Error('לתזכורת צריך תאריך (YYYY-MM-DD) ושעה');
      if (date && date < localDate()) throw new Error('התאריך כבר עבר');
      let assignee = null;
      if (kind === 'task' && input.assignee) {
        const staff = await rem.staffList();
        const q = String(input.assignee).trim();
        const hit = staff.find(u => u.id === q) ?? staff.find(u => u.display_name === q) ?? staff.find(u => u.display_name.includes(q));
        if (!hit) throw new Error(`איש צוות לא נמצא: ${q}. אנשי הצוות: ${staff.map(u => u.display_name).join(', ')}`);
        assignee = hit.id === me.id ? null : hit;
      }
      const studentName = input.student_id ? await nameOf(String(input.student_id)) : null;
      if (input.student_id && !studentName) throw new Error('התלמיד לא נמצא, או שאין למשתמש הרשאה לראות אותו');
      const channels = (Array.isArray(input.channels) ? input.channels : []).filter(c => ['email', 'sms', 'whatsapp'].includes(c));
      const body = { kind, text: title, note: input.note ? String(input.note).slice(0, 1000) : undefined, channels, repeat: input.repeat, assignee: assignee?.id,
        ...(date ? { dueDate: date, time: time ?? undefined, allDay: !time } : {}), ...(input.student_id ? { studentId: String(input.student_id), context: { type: 'student', studentId: String(input.student_id) } } : {}) };
      // יום בלי שעה: יוצא בשעת ברירת המחדל של המשתמש (08:00 שעון ניו יורק, או מה שבחר)
      const sendAt = time ?? await defaultRemindTime(db, me.id);
      const when = date ? (time ? whenText(zonedTime(date, time)) : `${whenText(zonedTime(date, sendAt), true)} (בלי שעה: יישלח ב־${sendAt.replace(/^0/, '')})`) : 'בלי מועד (לא יישלח במייל או בוואטסאפ)';
      const LABEL = { email: 'מייל', sms: 'סמס', whatsapp: 'וואטסאפ' };
      return propose('reminder', { route: 'POST /api/reminders', body },
        { title: kind === 'task' ? 'משימה חדשה' : 'תזכורת חדשה', icon: 'bell', to: assignee ? assignee.display_name : 'לעצמך',
          fields: [['מתי', when], ['איך', ['במערכת', ...channels.map(c => LABEL[c])].join(', ')], ...(studentName ? [['תלמיד', studentName]] : []), ...(input.repeat ? [['חוזר', { daily: 'כל יום', weekly: 'כל שבוע', monthly: 'כל חודש' }[input.repeat]]] : [])],
          text: title, editable: true, confirm: 'מאשר וקובע' });
    },
  });
  return tools;
}
