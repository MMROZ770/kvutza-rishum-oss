// סבב 10 (נתונים): ציונים והיסטוריית השיחות עם ה־AI, בחיבור MCP (Claude, ChatGPT) ובעוזר הפנימי.
// הכל עובר דרך הנתיבים של המסכים (src/grades.mjs, src/events.mjs, src/ai-history.mjs), ולכן אותן הרשאות ואותו יומן.
// כתיבת ציונים: event_grades_set (MCP) ו־propose_event_grades (העוזר) כבר קיימים ב־src/events-tools.mjs; כאן נוספו הקריאה וההגדרות.
import { gradeRoutes } from './grades.mjs';
import { eventRoutes } from './events.mjs';
import { aiHistoryModule, RETENTION_CHOICES } from './ai-history.mjs';
import { can } from './permissions.mjs';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });

/** תמצית הציונים: אילו מבחנים, ולכל תלמיד הציונים שלו (אפשר לסנן לפי מבחן או תלמיד) */
function gradeBrief(summary, { examId, studentId } = {}) {
  const exams = summary.exams.filter(e => !examId || e.id === examId);
  const ids = new Set(exams.map(e => e.id));
  const grades = summary.grades.filter(g => ids.has(g.examId) && (!studentId || g.studentId === studentId));
  return { exams: exams.map(e => ({ id: e.id, title: e.title, date: e.date, hebrewDate: e.hebrewDate, maxGrade: e.maxGrade, graded: e.graded })), grades };
}
const studentExams = r => r.events.filter(e => e.kind === 'exam').map(e => ({ examId: e.id, title: e.title, date: e.date, hebrewDate: e.hebrewDate, grade: e.grade, maxGrade: e.maxGrade,
  note: e.gradeNote ?? undefined, attendance: e.attendance ?? null, hasScan: !!e.documentId, cancelled: e.cancelled || undefined }));
const convBrief = c => ({ id: c.id, date: c.updatedAt, firstQuestion: c.firstQuestion, answers: c.answers, user: c.userName ?? undefined, hidden: c.hidden || undefined, cost: c.cost ?? undefined });

/** כלים לחיבור MCP. אותו מבנה כמו ב־src/mcp.mjs: perm, write, destructive, idempotent */
export function dataMcpTools() {
  return [
    { name: 'grades_summary', title: 'ציונים במבחנים', description: 'הציונים שנרשמו במבחנים, לתלמידים שבהיקף של המשתמש: רשימת המבחנים (תאריך, ציון מרבי, כמה נבדקו) ושורה לכל ציון (studentId, examId, grade). examId / studentId לסינון. לציונים של מבחן אחד עם שמות: event_get.',
      perm: 'students.view_full', input: obj({ examId: str('מזהה מבחן (מ־events_list)'), studentId: str('מזהה תלמיד') }),
      run: async (a, api) => gradeBrief(await api.call('GET /api/grades/summary', a.studentId ? { query: { student: a.studentId } } : {}), a) },   // round 22: one student by id, test group or not
    { name: 'student_grades', title: 'הציונים של תלמיד', description: 'כל המבחנים שתלמיד הוזמן אליהם: הציון (או null), הציון המרבי, ההערה לציון, הנוכחות במבחן והאם יש מבחן סרוק בתיק.',
      perm: 'students.view_full', input: obj({ studentId: str('מזהה התלמיד') }, ['studentId']),
      run: async (a, api) => ({ studentId: a.studentId, exams: studentExams(await api.call('GET /api/events/student', { query: { id: a.studentId } })) }) },
    { name: 'exam_grades_to_parents', title: 'הצגת הציונים של מבחן להורים', description: 'האם הציונים של מבחן מוצגים להורים באזור האישי (ברירת מחדל: כן). כבוי = הציונים נשארים במערכת בלבד, למשל עד שכל המבחנים נבדקו.',
      perm: 'events.manage', write: true, idempotent: true, input: obj({ id: str('מזהה המבחן'), show: { type: 'boolean', description: 'true = להציג להורים' } }, ['id', 'show']),
      run: (a, api) => api.call('POST /api/events/save', { body: { id: a.id, gradesToParents: a.show !== false } }) },
    { name: 'ai_history_list', title: 'היסטוריית השיחות עם עוזר ה־AI', description: 'השיחות הקודמות עם עוזר ה־AI של המערכת: תאריך, השאלה הראשונה ומספר התשובות. כל משתמש רואה את השיחות שלו; מנהל ואדמין (הרשאה ai.history_all) רואים את של כולם ויכולים לסנן לפי userId. העלות מוצגת למי שמנהל הגדרות.',
      perm: 'ai.use', input: obj({ userId: str('מזהה משתמש, או all (רק למי שרואה את כל השיחות)'), q: str('חיפוש בשאלה הראשונה'), before: str('להמשך הרשימה: הערך next מהתשובה הקודמת') }),
      run: async (a, api) => {
        const r = await api.call('GET /api/ai/history', { query: { user: a.userId, q: a.q, before: a.before } });
        return { conversations: r.conversations.map(convBrief), next: r.next, canSeeAll: r.canAll, retentionDays: r.retentionDays, users: r.canAll ? r.users : undefined };
      } },
    { name: 'ai_history_get', title: 'שיחה עם עוזר ה־AI', description: 'קריאת שיחה אחת עם עוזר ה־AI: השאלות והתשובות לפי הסדר (ולמי שמנהל הגדרות גם העלות). שיחה של משתמש אחר: רק למנהל ואדמין.',
      perm: 'ai.use', input: obj({ id: str('מזהה השיחה (מ־ai_history_list)') }, ['id']),
      run: async (a, api) => {
        const r = await api.call('GET /api/ai/history/conversation', { query: { id: a.id } });
        return { id: r.id, user: r.user.name, title: r.title, cost: r.cost, messages: r.messages.map(m => ({ role: m.role, at: m.at, text: m.text.slice(0, 20_000), cost: m.cost })) };
      } },
    { name: 'ai_history_retention_set', title: 'תקופת השמירה של שיחות ה־AI', description: `כמה ימים נשמרות השיחות עם עוזר ה־AI (${RETENTION_CHOICES.filter(Boolean).join(', ')}, או 0 = לשמור תמיד). שיחות ישנות יותר נמחקות לצמיתות מיד. dryRun: true = רק כמה שיחות יימחקו.`,
      perm: 'settings.manage', write: true, destructive: true, idempotent: true,
      input: obj({ retentionDays: { type: 'integer', enum: RETENTION_CHOICES }, dryRun: { type: 'boolean' } }, ['retentionDays']),
      run: (a, api) => api.call('POST /api/ai/history/settings', { body: { retentionDays: a.retentionDays, dryRun: a.dryRun === true } }) },
  ];
}

/**
 * הכלים לעוזר הפנימי (src/ai.mjs). קריאה בלבד: ציונים והיסטוריית השיחות.
 * @param {{ db: any, cipher: any, me: any }} deps
 */
export function dataAiTools({ db, cipher, me }) {
  const routes = { ...gradeRoutes({ db }), ...eventRoutes({ db }), ...aiHistoryModule({ db, cipher }).routes };
  const call = (key, query = {}) => {
    const url = new URL('http://local/');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return routes[key]({ me, url, body: {} });
  };
  const tools = [];
  if (can(me, 'students.view_full')) tools.push({
    name: 'get_grades', label: () => 'בודק את הציונים',
    description: 'ציונים במבחנים. עם student_id: כל המבחנים של התלמיד (ציון, ציון מרבי, הערה, נוכחות, האם יש סריקה). בלי: רשימת המבחנים שנבדקו ושורה לכל ציון (אפשר exam_id לסינון). לממוצע: כל ציון לפי הציון המרבי של המבחן שלו.',
    input_schema: { type: 'object', properties: { student_id: { type: 'string' }, exam_id: { type: 'string' } } },
    run: async input => (input.student_id
      ? { studentId: String(input.student_id), exams: studentExams(await call('GET /api/events/student', { id: String(input.student_id) })) }
      : gradeBrief(await call('GET /api/grades/summary'), { examId: input.exam_id ? String(input.exam_id) : null })),
  });
  if (can(me, 'ai.use')) tools.push({
    name: 'ai_history', label: () => 'קורא את השיחות הקודמות',
    description: 'השיחות הקודמות עם העוזר (שלך; מנהל ואדמין: של כולם, user_id לסינון). עם conversation_id: השיחה המלאה. שימושי כשהמשתמש שואל "מה שאלתי אתמול" או רוצה להמשיך נושא משיחה קודמת.',
    input_schema: { type: 'object', properties: { conversation_id: { type: 'string' }, user_id: { type: 'string' }, q: { type: 'string', description: 'חיפוש בשאלה הראשונה' } } },
    run: async input => {
      if (input.conversation_id) {
        const r = await call('GET /api/ai/history/conversation', { id: String(input.conversation_id) });
        return { id: r.id, user: r.user.name, title: r.title, messages: r.messages.map(m => ({ role: m.role, at: m.at, text: String(m.text).slice(0, 6000) })) };
      }
      const r = await call('GET /api/ai/history', { user: input.user_id, q: input.q });
      return { conversations: r.conversations.slice(0, 30).map(convBrief) };
    },
  });
  return tools;
}
