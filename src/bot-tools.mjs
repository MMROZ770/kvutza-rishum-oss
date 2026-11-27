// סבב 11 (הבוט): הגדרות הבוט, גישת תלמידים, יומן, הודעות אוטומטיות וסימולציה, בחיבור MCP (Claude, ChatGPT) ובעוזר ה־AI הפנימי.
// הכל עובר דרך הנתיבים של src/bot.mjs, ולכן אותן בדיקות הרשאה (ניהול הגדרות) ואותו יומן כמו במסך "הבוט".
// ב־MCP כלי כתיבה מתבצעים מיד (Claude ו־ChatGPT מבקשים אישור לפי ההגדרה אצלם); בעוזר הפנימי כל שינוי מוצג קודם ככרטיס לאישור.
import { can } from './permissions.mjs';
import { CHANNEL_LABEL } from '../public/bot-shared.mjs';
import { adminAiTools, adminMcpTools } from './staff-tools/admin.mjs';   // round 11 P7: channel switches, phone blocks, permissions, the daily audit
import { selfregAiTools, selfregMcpTools } from './evant-selfreg.mjs';   // round 11 (bot-selfreg): the self-registration review list

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const FILTER = { type: 'object', description: 'עץ הסינון המתקדם: { op: and|or, rules: [{ field, cmp, value, value2, values, period, sederIds }] } (כמו ב־students_filter)' };
const SCHEDULE = { type: 'object', description: 'תזמון: { every: daily|weekly|once, days: [0..6] (0 = ראשון), times: ["HH:MM"], date: "YYYY-MM-DD" (רק ל־once) }. שעון ניו יורק; בשבת וביום טוב לא נשלח (נשלח בצאת השבת).' };
const AUDIENCE = { type: 'object', description: 'קהל: { kind: access (כל מי שיש לו גישה לבוט) | filter (עם filter; includeNoAccess: true = גם בלי גישה לבוט) | staff (עם userIds) }' };
const BODY_HELP = 'נוסח ההודעה. ממלאי מקום: {שם} {שם_מלא} {פתיחה} {נוכחות_שנה} {נוכחות_חודש} {נוכחות_שבוע} {נוכחות_אתמול} {משגיח}';
const brief = log => log.map(l => ({ id: l.id, at: l.at, channel: l.channel, who: l.whoLabel, name: l.name, text: String(l.text ?? '').slice(0, 300), reply: String(l.reply ?? '').slice(0, 400), outcome: l.outcomeLabel, reason: l.reason, cost: l.cost }));

/** הכלים לחיבור MCP (אותו מבנה כמו ב־src/mcp.mjs) */
export function botMcpTools() {
  return [
    { name: 'bot_status', title: 'מצב הבוט', description: 'תמונת מצב של הבוט בסמס ובוואטסאפ: לכל ערוץ (תלמידים, צוות) אם הוא פעיל ובאוויר, כמה הודעות היום ובשבוע ומה נעשה בהן, עלות, בקשות פתוחות, תור שליחה וגישת תלמידים.',
      perm: 'settings.manage', input: obj({}), run: (_a, api) => api.call('GET /api/bot/overview') },
    { name: 'bot_config_get', title: 'הגדרות הבוט', description: 'כל ההגדרות של שני הערוצים: נושאים מותרים, הנחיות מותאמות, שיטת הגישה, שעות שקט, שבת, מגבלות, מודל ורמת חשיבה (effort: low / medium / high), מספרי בדיקה, עלייה לאוויר, נוסחים קבועים ומשפטי עידוד.',
      perm: 'settings.manage', input: obj({}), run: async (_a, api) => { const r = await api.call('GET /api/bot/config'); return { config: r.config, staffUsers: r.staffUsers, aiReady: r.aiReady, canSend: r.canSend }; } },
    { name: 'bot_config_set', title: 'שינוי הגדרות הבוט', description: 'שינוי חלקי של ההגדרות: רק מה שנשלח ב־patch משתנה, באותו מבנה של bot_config_get (למשל { students: { instructions: "...", topics: { schedule: false } } }). עלייה לאוויר של ערוץ (live: true) דורשת confirmLive: true.',
      perm: 'settings.manage', write: true, idempotent: true, openWorld: true, input: obj({ patch: { type: 'object' }, confirmLive: { type: 'boolean' } }, ['patch']),
      run: (a, api) => api.call('POST /api/bot/config', { body: a }) },
    { name: 'bot_log', title: 'יומן הבוט', description: 'ההודעות האחרונות שהגיעו לבוט ומה נעשה בכל אחת (נענתה, טיוטה, בלי תשובה ולמה, בקשה למשגיח, הצעה עם קוד, תקלה). channel: students / staff / none (מחוץ לבוט).',
      perm: 'settings.manage', input: obj({ channel: str('students / staff / none', { enum: ['students', 'staff', 'none'] }), outcome: str('תוצאה, למשל answered, ignored, outsider, error'), studentId: str('מזהה תלמיד'), limit: { type: 'integer', minimum: 1, maximum: 200 } }),
      run: async (a, api) => brief((await api.call('GET /api/bot/log', { query: { channel: a.channel, outcome: a.outcome, student: a.studentId, limit: a.limit ?? 40 } })).log) },
    { name: 'bot_access_list', title: 'גישת תלמידים לבוט', description: 'מי מהתלמידים יכול לפנות לבוט: שיטת הגישה (רשימה / לפי סינון / כולם), ולכל תלמיד אם יש לו גישה ולמה (נפתח ידנית, מייבוא, מאיבנט, לפי סינון) או חסום. show: allowed / blocked / open / none.',
      perm: 'settings.manage', input: obj({ show: str('allowed / blocked / open / none', { enum: ['allowed', 'blocked', 'open', 'none'] }), q: str('חיפוש בשם') }),
      run: async (a, api) => {
        const r = await api.call('GET /api/bot/access');
        const q = String(a.q ?? '').trim();
        const list = r.students.filter(s => (!a.show || (a.show === 'allowed' ? s.allowed : a.show === 'none' ? !s.allowed && !s.state : s.state === a.show)) && (!q || s.name.includes(q)));
        return { mode: r.mode, counts: r.counts, total: list.length, students: list.slice(0, 300).map(s => ({ id: s.id, name: s.name, group: s.group, allowed: s.allowed, state: s.state, source: s.source, why: s.why, phone: s.phone })) };
      } },
    { name: 'bot_access_set', title: 'פתיחה או חסימה של גישה לבוט', description: 'state: open (פתיחת גישה), blocked (חסימה: הבוט לא עונה לו בכלל), remove (חזרה לברירת המחדל של שיטת הגישה). נרשם ביומן הגישה.',
      perm: 'settings.manage', write: true, idempotent: true, input: obj({ ids: { type: 'array', items: { type: 'string' }, description: 'מזהי תלמידים' }, state: str('open / blocked / remove', { enum: ['open', 'blocked', 'remove'] }), note: str('הערה ליומן') }, ['ids', 'state']),
      run: (a, api) => api.call('POST /api/bot/access', { body: a }) },
    { name: 'bot_access_by_filter', title: 'פתיחת גישה לבוט לפי סינון', description: 'פתיחה (או חסימה) של גישה לכל מי שמתאים עכשיו לסינון המתקדם. חד פעמי: מי שיתאים בעתיד לא נפתח לבד (לזה יש את שיטת הגישה "לפי סינון" בהגדרות).',
      perm: 'settings.manage', write: true, idempotent: true, input: obj({ filter: FILTER, state: str('open / blocked', { enum: ['open', 'blocked'] }) }, ['filter']),
      run: (a, api) => api.call('POST /api/bot/access/filter', { body: a }) },
    { name: 'bot_schedules_list', title: 'הודעות אוטומטיות של הבוט', description: 'ההודעות האוטומטיות: מתי (תזמון), למי (קהל), הנוסח, הריצה הבאה והריצה האחרונה (כמה התאימו וכמה נשלחו).',
      perm: 'settings.manage', input: obj({}), run: (_a, api) => api.call('GET /api/bot/schedules') },
    { name: 'bot_schedule_preview', title: 'תצוגה מקדימה של הודעה אוטומטית', description: 'כמה יקבלו את ההודעה עכשיו ודוגמאות של הנוסח אחרי מילוי. לפי id של הודעה קיימת, או לפי audience, schedule ו־body. לא נשלח דבר.',
      perm: 'settings.manage', input: obj({ id: { type: 'integer' }, audience: AUDIENCE, schedule: SCHEDULE, body: str(BODY_HELP) }),
      run: (a, api) => api.call('POST /api/bot/schedules/preview', { body: a }) },
    { name: 'bot_schedule_save', title: 'שמירת הודעה אוטומטית', description: 'יצירה (בלי id) או עדכון של הודעה אוטומטית. לפני עלייה לאוויר של הערוץ היא נשלחת רק למספרי הבדיקה.',
      perm: 'settings.manage', write: true, openWorld: true, input: obj({ id: { type: 'integer' }, title: str('כותרת'), body: str(BODY_HELP), schedule: SCHEDULE, audience: AUDIENCE, enabled: { type: 'boolean' } }, ['title', 'body', 'schedule', 'audience']),
      run: (a, api) => api.call('POST /api/bot/schedules/save', { body: a }) },
    { name: 'bot_schedule_run', title: 'שליחה עכשיו של הודעה אוטומטית', description: 'שולח עכשיו את ההודעה לכל מי שמתאים (לפני עלייה לאוויר: רק למספרי הבדיקה). שולח סמס אמיתי.',
      perm: 'settings.manage', write: true, openWorld: true, input: obj({ id: { type: 'integer' } }, ['id']),
      run: (a, api) => api.call('POST /api/bot/schedules/run', { body: a }) },
    { name: 'bot_schedule_delete', title: 'מחיקת הודעה אוטומטית', description: 'מוחק הודעה אוטומטית ומבטל את מה שממתין ממנה בתור.',
      perm: 'settings.manage', write: true, destructive: true, idempotent: true, input: obj({ id: { type: 'integer' } }, ['id']),
      run: (a, api) => api.call('POST /api/bot/schedules/delete', { body: a }) },
    { name: 'bot_simulate', title: 'סימולציה של הבוט', description: 'מה הבוט היה עונה להודעה ממספר מסוים (או מתלמיד / איש צוות לפי מזהה): הערוץ, מה נעשה ולמה, והתשובה. לא נשלח ולא נשמר דבר: פעולה של איש צוות מוצגת בלבד, וקוד בן 3 ספרות לא מבוצע. עולה קצת (קריאה למודל).',
      perm: 'settings.manage', input: obj({ text: str('ההודעה'), phone: str('מספר השולח'), studentId: str('או: מזהה תלמיד'), userId: str('או: מזהה איש צוות'), history: { type: 'array', items: { type: 'object' }, description: 'השיחה עד עכשיו: [{ q, a }]' } }, ['text']),
      run: (a, api) => api.call('POST /api/bot/simulate', { body: a }) },
    ...adminMcpTools(),   // round 11 P7
    ...selfregMcpTools(), // round 11 (bot-selfreg)
  ];
}

/**
 * הכלים לעוזר הפנימי (src/ai.mjs). רק למי שמנהל את ההגדרות. קריאה ישירה; כל שינוי כהצעה בכרטיס.
 * @param {{ me: any, propose: Function|null, routes: Record<string, Function>|null }} deps
 */
export function botAiTools({ me, propose, routes }) {
  const admin = [...adminAiTools({ me, propose, routes }), ...selfregAiTools({ me, propose, routes })];   // round 11 P7 (each tool checks its own permission: users.manage for staff_permissions); bot-selfreg
  if (!routes || !can(me, 'settings.manage')) return admin;
  const call = (key, { query = {}, body = {} } = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return routes[key]({ me, url, body });
  };
  const tools = [
    { name: 'bot_overview', label: () => 'בודק את מצב הבוט',
      description: 'מצב הבוט בסמס ובוואטסאפ: לכל ערוץ (תלמידים, צוות) פעיל או לא, באוויר או בבדיקה, מה קרה בהודעות היום ובשבוע, עלות, בקשות פתוחות, גישת תלמידים, וההודעות האחרונות ביומן.',
      input_schema: { type: 'object', properties: { channel: { type: 'string', enum: ['students', 'staff', 'none'] } } },
      run: async input => ({ ...(await call('GET /api/bot/overview')), recent: brief((await call('GET /api/bot/log', { query: { channel: input.channel, limit: 15 } })).log) }) },
    { name: 'bot_simulate', label: () => 'בודק מה הבוט היה עונה',
      description: 'מה הבוט היה עונה להודעה מתלמיד (student_id), מאיש צוות (user_id) או ממספר (phone). לא נשלח דבר. מחזיר את הערוץ, מה נעשה ולמה, והתשובה.',
      input_schema: { type: 'object', properties: { text: { type: 'string' }, student_id: { type: 'string' }, user_id: { type: 'string' }, phone: { type: 'string' } }, required: ['text'] },
      run: async input => { const r = await call('POST /api/bot/simulate', { body: { text: input.text, studentId: input.student_id, userId: input.user_id, phone: input.phone } }); return { channel: r.channelLabel, who: r.whoLabel, student: r.student, outcome: r.outcomeLabel, reason: r.reason, reply: r.reply, wouldSend: r.sent, cost: r.cost }; } },
  ];
  if (!propose) return [...tools, ...admin];
  tools.push({
    name: 'propose_bot_access', label: input => `מכין ${input.state === 'blocked' ? 'חסימה' : input.state === 'remove' ? 'הסרה' : 'פתיחה'} של גישה לבוט לאישורך`,
    description: 'הצעת פתיחה, חסימה או הסרה של גישה לבוט לתלמידים (student_ids מ־find_students). לא נעשה דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { student_ids: { type: 'array', items: { type: 'string' } }, state: { type: 'string', enum: ['open', 'blocked', 'remove'] }, note: { type: 'string' } }, required: ['student_ids', 'state'] },
    run: async input => {
      const ids = [...new Set((Array.isArray(input.student_ids) ? input.student_ids : []).map(String))].slice(0, 500);
      if (!ids.length) throw new Error('צריך לפחות תלמיד אחד');
      const all = (await call('GET /api/bot/access')).students;
      const names = ids.map(id => all.find(s => s.id === id)?.name).filter(Boolean);
      if (!names.length) throw new Error('התלמידים לא נמצאו');
      const word = { open: 'פתיחת גישה לבוט', blocked: 'חסימה בבוט', remove: 'הסרה מרשימת הגישה לבוט' }[input.state] ?? 'גישה לבוט';
      return propose('bot_access', { route: 'POST /api/bot/access', body: { ids, state: input.state, note: input.note ? String(input.note).slice(0, 200) : null } },
        { title: word, icon: 'message', to: names.length > 5 ? `${names.slice(0, 5).join(', ')} ועוד ${names.length - 5}` : names.join(', '), fields: input.note ? [['הערה', String(input.note).slice(0, 200)]] : [], confirm: 'מאשר' });
    },
  }, {
    name: 'propose_bot_schedule', label: () => 'מכין הודעה אוטומטית של הבוט לאישורך',
    description: `הצעת הודעה אוטומטית (חדשה, או עדכון לפי id): schedule = { every: daily|weekly|once, days: [0..6], times: ["HH:MM"], date }, audience = { kind: access|filter|staff, filter, userIds, includeNoAccess }. ${BODY_HELP}. לפני עלייה לאוויר נשלחת רק למספרי הבדיקה.`,
    input_schema: { type: 'object', properties: { id: { type: 'integer' }, title: { type: 'string' }, body: { type: 'string' }, schedule: { type: 'object' }, audience: { type: 'object' } }, required: ['title', 'body', 'schedule', 'audience'] },
    run: async input => {
      const preview = await call('POST /api/bot/schedules/preview', { body: { audience: input.audience, schedule: input.schedule, body: String(input.body) } });
      return propose('bot_schedule', { route: 'POST /api/bot/schedules/save', body: { id: input.id, title: String(input.title).slice(0, 120), body: String(input.body).slice(0, 1500), schedule: input.schedule, audience: input.audience, enabled: true } },
        { title: input.id ? 'עדכון הודעה אוטומטית' : 'הודעה אוטומטית חדשה', icon: 'message', to: `${preview.count} נמענים כעת (${CHANNEL_LABEL[preview.channel]})`,
          fields: [['כותרת', String(input.title).slice(0, 120)], ['מתי', preview.scheduleText]], text: String(input.body).slice(0, 1500), confirm: 'מאשר ושומר' });
    },
  });
  return [...tools, ...admin];
}
