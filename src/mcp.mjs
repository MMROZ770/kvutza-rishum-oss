// חיבור MCP: מאפשר לחבר את מערכת הרישום ל־Claude, ל־ChatGPT ולכלים אחרים שתומכים בפרוטוקול.
//
// איך זה בנוי:
// - הכתובת היא ‎/mcp (Streamable HTTP, תשובות JSON). אין מצב שנשמר בין בקשות, ולכן הפעלה מחדש של השרת לא מנתקת חיבור.
// - הזדהות לפי OAuth 2.1: התוכנה המתחברת נרשמת (רישום דינמי), המשתמש מאשר את החיבור במסך של המערכת עצמה,
//   והתוכנה מקבלת מפתח גישה לשעה ומפתח רענון. לכלים שתומכים בכותרת Authorization אפשר גם מפתח אישי קבוע.
// - החיבור פועל בשם המשתמש שאישר אותו, עם ההרשאות שלו בלבד: כל פעולה עוברת באותו קוד ובאותן בדיקות כמו המסכים,
//   ונרשמת ביומן. מי שאין לו הרשאה לפעולה לא רואה אותה ברשימת הפעולות.
// - כל פעולה מסומנת כקריאה בלבד או כפעולה שמשנה נתונים (ומה מהן בלתי הפיך), כדי שבהגדרות החיבור ב־Claude וב־ChatGPT
//   אפשר יהיה לקבוע לכל פעולה: תמיד מותר, דורש אישור או חסום.
import { createHash, randomUUID } from 'node:crypto';
import { sha256, newId } from './security.mjs';
import { loadPrincipal, createSession, audit } from './store.mjs';
import { can } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { addDays, hebrewDate, localDate } from './schedule.mjs';
import { columnLabels } from '../public/shared/summary-columns.mjs';
import { eventMcpTools } from './events-tools.mjs';
import { personalMcpTools } from './personal-tools.mjs';
import { studentMcpTools, sameStudentNo } from './student-tools.mjs';
import { extrasMcpTools } from './extras-tools.mjs';
import { portalMcpTools } from './portal-tools.mjs';        // round 12: the parents' portal
import { securityMcpTools } from './security-tools.mjs';
import { RULES } from './throttle.mjs';
import { READONLY_MESSAGE } from './readonly.mjs';
import { dataMcpTools } from './data-tools.mjs';
import { trackingMcpTools } from './tracking-tools.mjs';
import { admissionMcpTools } from './adm-tools.mjs';   // round 12: new-students admission
import { namesMcpTools } from './names-tools.mjs';
import { botMcpTools } from './bot-tools.mjs';
import { studyMcpTools } from './study-tools.mjs';
import { androidMcpTools } from './android-tools.mjs';
import { waCodesMcpTools } from './wa-codes.mjs';   // round 22: "קודי אימות גם בוואטסאפ"
import { playReviewerMcpTools } from './play-reviewer-routes.mjs';   // round 22: the Google Play reviewer account (on / off, state; no password tool)
import { groupMcpTools } from './group-settings.mjs';                 // round 22: registration groups (new, rename, test group)
import { sederRuleMcpTools } from './seder-rules.mjs';               // round 23: the seder time rules, the real times of a range, a seder's season
import { scheduleMcpTools } from './schedule-tools.mjs';             // task 4.13: scheduled messages (list, edit, cancel, send now, duplicate, settings)

const fail = (status, message) => Object.assign(new Error(message), { status });
const PENDING_ACTION = Symbol.for('rishum.ai.pendingAction');   // src/ai.mjs: creates a pending approval card (not an HTTP route)
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05', '2025-11-25'];
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_IDLE_DAYS = 180;
const CODE_TTL_MS = 5 * 60_000;
const MAX_RESULT = 350_000;
// לאן מותר להחזיר את המשתמש אחרי האישור: רק שירותים מוכרים, או תוכנה שרצה על המחשב של המשתמש עצמו
const REDIRECT_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com', 'chatgpt.com', 'openai.com'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const STATUS = { P: 'present', L: 'late', A: 'absent', R: 'approved', '-': 'no_registration', S: 'suspended', C: 'cancelled', p: 'present_not_counted', l: 'late_not_counted', s: 'suspended_but_marked' };

const INSTRUCTIONS = `מערכת הרישום של הישיבה המרכזית תומכי תמימים ליובאוויטש 770 (קבוצה): תלמידים, נוכחות, אישורי היעדרות, מעקב מכשירים חכמים, מייל וסמס.
- כל התאריכים בפורמט YYYY-MM-DD לפי שעון ניו יורק. לצד תאריך לועזי מוצג בדרך כלל גם התאריך העברי.
- לפני פעולה על תלמיד, מצא את המזהה שלו עם students_list (חיפוש לפי שם, כולל קיצורים כמו מ"מ, או לפי המספר המזהה, למשל OY0123).
- אחוז הנוכחות: אחוז אחד. נוכח ואיחור נספרים כנוכחות (חוץ מאיחור ארוך, אם הוגדר כלל כזה). היעדרות באישור אינה נספרת כנוכחות, ואם היא נכללת בחישוב תלוי בהגדרות הנוכחות: שורת החישוב (calcLine) שהכלים מחזירים מתארת את החישוב המדויק. סדר שלא התקיים בו רישום, השהיה וסדר שבוטל לא נכללים בחישוב.
- פעולות שמשנות נתונים או שולחות הודעות (שמות שמסתיימים ב־update, set, create, cancel, send, save, delete, add, approve, dismiss) מבוצעות באמת ונרשמות ביומן על שם המשתמש. בצע אותן רק כשהמשתמש ביקש במפורש, ואמת את הפרטים לפני שליחת הודעה.
- קבלת תלמידים חדשים: הכלים admission_* ו־admissions_*. מצא מועמד עם admissions_list. לפני פעולה בלתי הפיכה (מחיקה, מיזוג, פרסום טופס, סימון Accepted במשרד הגשמי, שליחה לרבים, שינוי הגדרות) הצג למשתמש בדיוק מה ייעשה ולמי, וקבל אישור מפורש.
- המידע כולל פרטים אישיים של תלמידים והורים. השתמש בו רק לצורך הבקשה.`;

const b64url = buf => Buffer.from(buf).toString('base64url');
const isObject = v => v != null && typeof v === 'object' && !Array.isArray(v);

/** כתובת חזרה מותרת: https לשירות מוכר, או http למחשב המקומי (כלי פיתוח) */
export function redirectAllowed(uri, extraHosts = []) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash) return false;
  if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:') return false;
  return [...REDIRECT_HOSTS, ...extraHosts].some(h => u.hostname === h || u.hostname.endsWith(`.${h}`));
}

// ===== הפעולות =====
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const date = description => ({ type: 'string', description: `${description} (YYYY-MM-DD)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] != null && o[k] !== '').map(k => [k, o[k]]));
const pct = o => (o?.denominator ? Math.round((o.attended / o.denominator) * 100) : null);
const nameHit = (name, q) => { const clean = s => String(s ?? '').replace(/["״'׳־\-.,]/g, '').replace(/\s+/g, ' ').trim().toLowerCase(); const n = clean(name); return clean(q).split(' ').every(w => n.includes(w)); };

/**
 * כל פעולה: name, title, description, perm (ההרשאה שנדרשת כדי לראות אותה), input (JSON Schema), run(args, api),
 * ואם היא משנה נתונים: write: true, ולפי הצורך destructive / openWorld (שולחת משהו אל מחוץ למערכת).
 */
function buildTools({ db, now }) {
  const today = () => localDate(now());
  const range = (a, days = 29) => {
    const to = a.to ?? today();
    const from = a.from ?? addDays(to, -days);
    if (!ISO.test(from) || !ISO.test(to) || from > to) throw fail(400, 'טווח תאריכים לא תקין');
    return { from, to };
  };
  const studentBrief = s => ({ ...pick(s, ['id', 'studentNo', 'name', 'group', 'groupId', 'yeshiva', 'kvutzaYear', 'statusLabel', 'phone', 'email', 'father', 'fatherPhone', 'mother', 'motherPhone', 'city', 'dormName', 'dormRoom']),
    ...(s.att ? { attendancePercent: pct(s.att.overall), absentStreak: s.att.streak } : {}) });
  const findStudents = async (api, a) => {
    // round 22: a test group's students only when the group is picked (groupId), as in the screen's filter
    const { students } = await api.call('GET /api/students', { query: { att: 1, ...(a.groupId ? { tests: String(a.groupId) } : {}) } });
    return students.filter(s => (!a.query || nameHit(`${s.name} ${s.firstNameEn ?? ''} ${s.lastNameEn ?? ''}`, a.query) || sameStudentNo(s.studentNo, a.query)) && (!a.groupId || s.groupId === a.groupId)
      && (a.status ? s.status === a.status : s.status !== 'left'));
  };
  const days = (report, s, from) => {
    const out = new Map();
    report.slots.forEach((sl, i) => {
      const code = s.cells[i];
      if (!code || code === '.' || (from && sl.date < from)) return;
      if (!out.has(sl.date)) out.set(sl.date, { date: sl.date, hebrew: hebrewDate(sl.date), sedarim: [] });
      out.get(sl.date).sedarim.push({ sederId: sl.sederId, name: sl.name, status: STATUS[code] ?? code, ...(s.minutes?.[i] != null ? { lateMinutes: s.minutes[i] } : {}) });
    });
    return [...out.values()];
  };

  return [
    // ----- קריאה -----
    { name: 'whoami', title: 'מי מחובר', description: 'המשתמש שהחיבור פועל בשמו, התפקיד וההרשאות שלו, והתאריך של היום (לועזי ועברי).', perm: null, input: obj({}),
      run: async (_a, api) => ({ user: api.me.name, role: api.me.role, permissions: (await api.call('GET /api/me')).permissions, today: today(), hebrewToday: hebrewDate(today()),
        ...(api.me.role === 'readonly' ? { readOnly: true, note: 'המשתמש בהרשאת "קריאה בלבד": אפשר לקרוא, להוסיף הערה לתיק, וליצור תזכורות, משימות ותצוגות לעצמו בלבד. פעולות כתיבה אחרות ייחסמו.' } : {}) }) },
    { name: 'lookups_get', title: 'רשימות המערכת', description: 'קבוצות הרישום, ישיבות המוצא, הפנימיות והסדרים (עם המזהים שלהם). נדרש לפני סינון לפי קבוצה או תיקון נוכחות בסדר מסוים.', perm: 'students.view_full', input: obj({}),
      run: (_a, api) => api.call('GET /api/lookups') },
    { name: 'students_list', title: 'חיפוש תלמידים', description: 'רשימת תלמידים עם פרטי קשר ואחוז נוכחות מתחילת השנה. חיפוש לפי שם (גם חלקי, גם באנגלית), סינון לפי קבוצה או סטטוס. בלי סינון: כל התלמידים שלא עזבו.', perm: 'students.view_full',
      input: obj({ query: str('שם או חלק ממנו'), groupId: str('מזהה קבוצה (מ־lookups_get). קבוצת בדיקה מוצגת רק כשבוחרים אותה כאן'), status: str('סטטוס', { enum: ['active', 'trial', 'suspended', 'left'] }), limit: { type: 'integer', minimum: 1, maximum: 1000, description: 'כמה להחזיר (ברירת מחדל 200)' } }),
      run: async (a, api) => { const list = await findStudents(api, a); return { total: list.length, students: list.slice(0, a.limit ?? 200).map(studentBrief) }; } },
    { name: 'student_get', title: 'תיק תלמיד', description: 'כל הפרטים של תלמיד אחד: פרטים אישיים ומשפחה, סיכום נוכחות (כללי ולפי סדר), אישורים, הערות והיסטוריית סטטוס. whatsapp: לכל מספר של התלמיד ושל ההורים, האם הוא "בוואטסאפ" (הודעת וואטסאפ אליו נמסרה) ומתי נבדק.', perm: 'students.view_full',
      input: obj({ id: str('מזהה התלמיד') }, ['id']),
      run: async (a, api) => {
        const r = await api.call('GET /api/student', { query: { id: a.id } });
        // each column by its main seder, from the report's columns, never from the slots (public/shared/summary-columns.mjs)
        const names = columnLabels(r.buckets);
        const att = r.attendance;
        return { student: r.student, statusHistory: r.statusHistory, notes: r.notes, approvals: r.approvals, whatsapp: r.whatsapp ?? null,
          attendance: att ? { percent: pct(att.overall), attended: att.overall.attended, of: att.overall.denominator, calcLine: r.calcLine,
            bySeder: Object.entries(att.byBucket ?? {}).map(([k, v]) => ({ seder: names.get(k)?.name ?? k, percent: pct(v), attended: v.attended, of: v.denominator })) } : null };
      } },
    { name: 'student_attendance_days', title: 'נוכחות יומית של תלמיד', description: 'הנוכחות של תלמיד אחד יום אחר יום: לכל סדר סטטוס (present, late, absent, approved, no_registration, suspended) ודקות איחור. ברירת מחדל: 30 הימים האחרונים.', perm: 'students.view_full',
      input: obj({ id: str('מזהה התלמיד'), from: date('מתאריך'), to: date('עד תאריך') }, ['id']),
      run: async (a, api) => {
        const { from, to } = range(a);
        const report = await cacheFor(db).report(api.me, { from, to, studentIds: [String(a.id)] });
        const s = report.students[0];
        if (!s) throw fail(404, 'התלמיד לא נמצא');
        return { id: s.id, name: s.name, from, to, percent: pct(s.overall), calcLine: report.calcLine, days: days(report, s, from).reverse() };
      } },
    { name: 'attendance_report', title: 'דוח נוכחות', description: 'סיכום נוכחות לכל התלמידים בטווח תאריכים: אחוז כללי, אחוז לפי סדר ורצף חיסורים נוכחי. אפשר לסנן לפי קבוצה או להציג רק את מי שמתחת לאחוז מסוים. ברירת מחדל: 30 הימים האחרונים.', perm: 'students.view_full',
      input: obj({ from: date('מתאריך'), to: date('עד תאריך'), ranges: { type: 'array', description: 'במקום from/to: כמה טווחים יחד, למשל [{from, to}, {from, to}]', items: obj({ from: date('מתאריך'), to: date('עד תאריך') }, ['from', 'to']) }, groupId: str('מזהה קבוצה'), maxPercent: { type: 'number', description: 'רק תלמידים שהאחוז הכללי שלהם עד הערך הזה' }, limit: { type: 'integer', minimum: 1, maximum: 1000 } }),
      run: async (a, api) => {
        if (!can(api.me, 'students.view_full')) throw fail(403, 'אין הרשאה');
        const { from, to } = range(a);
        if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) throw fail(400, 'טווח ארוך מדי');
        const report = Array.isArray(a.ranges) && a.ranges.length
          ? (await api.call('GET /api/attendance', { query: { ranges: a.ranges.map(r => `${r.from}:${r.to}`).join(','), ...(a.groupId ? { tests: String(a.groupId) } : {}) } }))
          : await cacheFor(db).report(api.me, { from, to, tests: a.groupId ? new Set([String(a.groupId)]) : null });   // round 22: a test group picked by groupId, as on the screen
        if (typeof report.students[0]?.cells === 'string') for (const st of report.students) st.cells = [...st.cells].map(c => (c === ' ' ? '' : c));
        const streak = cells => { let n = 0; for (let i = cells.length - 1; i >= 0; i--) { const c = cells[i]; if (c === 'A') n++; else if (c === 'P' || c === 'L' || c === 'R') break; } return n; };
        let rows = report.students.filter(s => !a.groupId || s.groupId === a.groupId).map(s => ({ id: s.id, name: s.name, groupId: s.groupId, percent: pct(s.overall), attended: s.overall.attended, of: s.overall.denominator,
          bySeder: Object.fromEntries(report.buckets.map(b => [b.name, pct(s.byBucket[b.id])])), absentStreak: streak(s.cells) }));
        if (a.maxPercent != null) rows = rows.filter(r => r.percent != null && r.percent <= a.maxPercent);
        rows.sort((x, y) => (x.percent ?? 101) - (y.percent ?? 101));
        return { from, to, calcLine: report.calcLine, total: rows.length, students: rows.slice(0, a.limit ?? 300) };
      } },
    { name: 'approvals_list', title: 'אישורי היעדרות', description: 'אישורי היעדרות. אפשר לבקש את האישורים שחלים ביום מסוים (day), או את כל האישורים שמסתיימים מתאריך מסוים. ברירת מחדל: האישורים של היום.', perm: 'students.view_full',
      input: obj({ day: date('רק אישורים שחלים ביום הזה'), from: date('אישורים שמסתיימים מהתאריך הזה והלאה'), groupId: str('מזהה קבוצה'), includeCancelled: { type: 'boolean' } }),
      run: async (a, api) => {
        const day = a.day ?? (a.from ? null : today());
        const r = await api.call('GET /api/approvals', { query: { from: a.from ?? addDays(day ?? today(), -60) } });
        const weekday = d => new Date(`${d}T12:00:00Z`).getUTCDay();
        const covers = (x, d) => (x.recurrence?.length ? d >= x.startsOn && d <= (x.recurrenceUntil ?? x.endsOn) && x.recurrence.includes(weekday(d)) : x.startsOn <= d && x.endsOn >= d);
        const list = r.approvals.filter(x => (a.includeCancelled || !x.cancelled) && (!day || covers(x, day)) && (!a.groupId || x.students.some(s => s.groupId === a.groupId)));
        return { day, total: list.length, approvals: list.slice(0, 400) };
      } },
    { name: 'dashboard_get', title: 'לוח הבקרה', description: 'תמונת מצב של היום: הסדר הנוכחי, כמה נרשמו, חיסורים חריגים ומה דורש טיפול.', perm: 'students.view_full', input: obj({}),
      run: (_a, api) => api.call('GET /api/dashboard') },
    { name: 'smart_devices_list', title: 'מעקב מכשירים חכמים', description: 'מצב המעקב אחר מכשירים חכמים לכל התלמידים: שלב הטיפול (ask = צריך לבקש אישור הורים, approval = מחכים לאישור, refused, filter = מחכה לחסימה, done, suspect = חשד למכשיר לא מוצהר, ok, unknown), הצהרה, אישור הורים, חסימה ודירוגים. whatsapp: { on, at } = המספר של התלמיד "בוואטסאפ" (הודעת וואטסאפ נמסרה, חזק יותר מהבדיקות) ומתי נבדק; on=false = Meta אמרה שהמספר לא בוואטסאפ.', perm: 'smart.view',
      input: obj({ stage: str('סינון לפי שלב', { enum: ['ask', 'approval', 'refused', 'filter', 'done', 'suspect', 'unknown', 'ok'] }), minScore: { type: 'integer', minimum: 0, maximum: 100, description: 'רק מי שהדירוג המשוקלל שלו לפחות הערך הזה' } }),
      run: async (a, api) => { const r = await api.call('GET /api/smart'); const list = r.students.filter(s => (!a.stage || s.stage === a.stage) && (a.minScore == null || (s.scoreWeighted ?? 0) >= a.minScore)); return { total: list.length, students: list }; } },
    { name: 'smart_device_get', title: 'מעקב מכשיר של תלמיד', description: 'כרטיס המעקב המלא של תלמיד אחד: הצהרה, אישור הורים, חסימה, בדיקות טכניות, דירוגים והסברים.', perm: 'smart.view', input: obj({ studentId: str('מזהה התלמיד') }, ['studentId']),
      run: (a, api) => api.call('GET /api/smart/student', { query: { id: a.studentId } }) },
    { name: 'mail_threads', title: 'חיפוש במייל', description: 'שרשורי מייל בתיבות ההנהלה. account: hanhala או hanhalakvutza. label: INBOX, UNREAD, SENT או ALL. query: חיפוש בתחביר של Gmail. studentId: כל ההתכתבות עם תלמיד והוריו.', perm: 'mail.view',
      input: obj({ account: str('התיבה', { enum: ['hanhala', 'hanhalakvutza'] }), label: str('תיקייה', { enum: ['INBOX', 'UNREAD', 'SENT', 'ALL'] }), query: str('חיפוש'), studentId: str('מזהה תלמיד') }),
      run: (a, api) => api.call('GET /api/mail/threads', { query: { account: a.account ?? 'hanhala', label: a.label, q: a.query, student: a.studentId } }) },
    { name: 'mail_thread_get', title: 'קריאת שרשור מייל', description: 'כל ההודעות בשרשור מייל אחד (טקסט בלבד, בלי קבצים מצורפים). קריאה כאן לא מסמנת את השרשור כנקרא.', perm: 'mail.view',
      input: obj({ account: str('התיבה', { enum: ['hanhala', 'hanhalakvutza'] }), threadId: str('מזהה השרשור') }, ['threadId']),
      run: async (a, api) => {
        const r = await api.call('GET /api/mail/thread', { query: { account: a.account ?? 'hanhala', id: a.threadId } });
        await audit(db, { userId: api.me.id, action: 'mail.read', entity: 'mail_thread', entityId: r.id, after: { account: r.account, via: 'mcp' } });
        return { ...r, messages: r.messages.map(m => ({ ...pick(m, ['id', 'at', 'from', 'to', 'cc', 'subject', 'unread', 'sent']), text: String(m.text ?? '').slice(0, 20_000), attachments: (m.attachments ?? []).map(x => pick(x, ['name', 'mime', 'size'])) })) };
      } },
    { name: 'sms_inbox', title: 'שיחות סמס נכנסות', description: 'ההודעה האחרונה מכל איש קשר בשיחות הסמס, עם שיוך לתלמיד כשהמספר מוכר.', perm: 'sms.inbox', input: obj({ query: str('חיפוש') }),
      run: (a, api) => api.call('GET /api/sms/inbox', { query: { q: a.query } }) },
    { name: 'sms_conversation_get', title: 'שיחת סמס', description: 'כל ההודעות (נכנסות ויוצאות) בשיחה עם איש קשר אחד. userId מגיע מ־sms_inbox.', perm: 'sms.inbox', input: obj({ userId: { type: 'integer', description: 'מזהה איש הקשר' } }, ['userId']),
      run: (a, api) => api.call('GET /api/sms/conversation', { query: { user: a.userId } }) },
    { name: 'filters_lookups', title: 'רשימות לסינון מתקדם', description: 'הקבוצות, הישיבות, הסדרים (עמודות הסיכום), הסטטוסים ושלבי המכשיר החכם שאפשר לסנן לפיהם ב־students_filter.', perm: 'students.view_full', input: obj({}),
      run: (_a, api) => api.call('GET /api/filters/lookups') },
    { name: 'students_filter', title: 'סינון מתקדם של תלמידים', description: "התלמידים שמתאימים לסינון מורכב עם וגם / או, טווחים (בין) ותקופות דינמיות או כמה טווחי תאריכים. עץ סינון: { op: and | or, rules: [כלל או קבוצה] }. כלל: { field, cmp, value, value2, values, period, sederIds }. field: group, yeshiva, status (values: רשימה), attendance (אחוז), attended / absences / lates / approved (מספרים בתקופה), absentStreak, absentToday (bool), smartWeighted / smartTechnical / smartDeclared (0–100), smartStage, hasPhone, hasParentsPhone, hasEmail, parentSameContact (bool: מייל או טלפון של הורה זהים לשל התלמיד), onWhatsapp (bool: המספר של התלמיד בוואטסאפ), name (text). cmp למספרים: between, notBetween, lte, lt, gte, gt, eq, neq; לרשימות: in, notIn. period: { kind: year | week | lastweek | month | lastmonth | today | yesterday | days (עם days) | ranges (עם ranges: [{from, to}]) }. sederIds: מזהי סדרים מ־lookups (filters_lookups). מחזיר מזהים ושמות.", perm: 'students.view_full',
      input: obj({ filter: { type: 'object', description: 'עץ הסינון' }, limit: { type: 'integer', minimum: 1, maximum: 1000 } }, ['filter']),
      run: async (a, api) => {
        const r = await api.call('POST /api/filters/match', { body: { filter: a.filter } });
        if (!r.ids) return { total: 0, students: [] };
        const { students } = await api.call('GET /api/students', { query: { att: 1 } });
        const ids = new Set(r.ids);
        const list = students.filter(s => ids.has(s.id));
        return { total: list.length, students: list.slice(0, a.limit ?? 300).map(studentBrief) };
      } },
    { name: 'group_settings_get', title: 'הגדרות הקבוצות שלי', description: 'הגדרות לכל קבוצת רישום שהמשתמש מנהל: חובת הצהרה, סף ההצהרה, מתי איחור, מתי סדר נחשב שהתקיים, וחלון הרישום לכל סדר, ולכל קבוצה isTest (קבוצת בדיקה: התלמידים שלה לא נכנסים לרשימות, לסיכומים ולהודעות האוטומטיות) ומספר התלמידים. משגיח רואה רק את הקבוצות שלו.', perm: 'students.view_full', input: obj({}),
      run: (_a, api) => api.call('GET /api/group-settings') },
    { name: 'registrars_stats', title: 'ספירת רישומים ושכר הרושמים', description: 'לכל רושם (לפי השם שבחר בהצהרה) בטווח תאריכים: כמה סדרים ורישומים נספרו, מה לא נספר כי אין חתימה ואין אישור בדיעבד, השכר לפי התעריף, והערות שכתב בהצהרות. שורה אחת לכל רושם, סדר ויום (מכל המכשירים). סדר וקבוצה נספרים פעם אחת: credited = הסדר נספר לרושם הזה, creditTo = למי נספר כשלא לו. רישומים של צוות (לא רושמים) מוצגים בנפרד. total.unsignedSedarim = סדרים וקבוצות שממתינים לאישור בדיעבד. טווח עד 100 יום.', perm: 'declaration.manage',
      input: obj({ from: str('מתאריך (YYYY-MM-DD)'), to: str('עד תאריך (YYYY-MM-DD)') }, ['from', 'to']),
      run: (a, api) => api.call('GET /api/registrars/stats', { query: { from: a.from, to: a.to } }) },
    { name: 'registrar_pay_set', title: 'תעריף לשכר הרושמים', description: 'קובע את התעריף: סכום (rate) לכל סדר שנספר (unit: seder) או לכל רישום (unit: mark), במטבע $ או ₪. 0 = בלי חישוב שכר.', perm: 'declaration.manage', write: true, idempotent: true,
      input: obj({ rate: { type: 'number', minimum: 0, maximum: 1000 }, unit: { type: 'string', enum: ['seder', 'mark'] }, currency: { type: 'string', enum: ['$', '₪'] } }, ['rate']),
      run: (a, api) => api.call('POST /api/registrars/pay', { body: a }) },
    { name: 'signatures_list', title: 'חתימות הרושמים', description: 'הצהרות "סיימתי לרשום" (עם ההערה של הרושם; valid: false = חתימה שלא נספרת), אישורים בדיעבד, ו־missing: סדרים וקבוצות שממתינים לאישור בדיעבד (שורה אחת לכל סדר וקבוצה), ליום אחד (date) או לטווח (from + to, עד שלוש שנים).', perm: 'declaration.manage',
      input: obj({ date: str('יום אחד (YYYY-MM-DD)'), from: str('מתאריך'), to: str('עד תאריך') }),
      run: (a, api) => api.call('GET /api/declarations', { query: a.from ? { from: a.from, to: a.to } : { date: a.date } }) },
    { name: 'wa_inbox', title: 'שיחות וואטסאפ', description: 'ההודעה האחרונה מכל איש קשר בוואטסאפ של הישיבה (נכנסות ויוצאות), עם שיוך לתלמיד כשהמספר מוכר.', perm: 'sms.inbox', input: obj({ query: str('חיפוש') }),
      run: (a, api) => api.call('GET /api/wa/inbox', { query: { q: a.query } }) },
    { name: 'wa_conversation_get', title: 'שיחת וואטסאפ', description: 'כל ההודעות (נכנסות ויוצאות) בשיחת וואטסאפ עם מספר אחד, ואם חלון 24 השעות פתוח (אפשר טקסט חופשי) או שצריך תבנית.', perm: 'sms.inbox', input: obj({ phone: str('המספר, עם קידומת מדינה') }, ['phone']),
      run: (a, api) => api.call('GET /api/wa/conversation', { query: { phone: a.phone } }) },
    { name: 'wa_templates_list', title: 'תבניות וואטסאפ', description: 'כל תבניות הוואטסאפ: מאושרות, ממתינות לאישור, נדחו וטיוטות, עם הנוסח ומספר המשתנים.', perm: 'messages.send', input: obj({}),
      run: (_a, api) => api.call('GET /api/wa/templates/manage') },
    { name: 'messages_sent_list', title: 'הודעות שנשלחו', description: 'הודעות (סמס ומייל) שנשלחו מהמערכת לרבים, עם מספר הנמענים ומצב השליחה.', perm: 'messages.send', input: obj({}),
      run: (_a, api) => api.call('GET /api/messages') },
    { name: 'users_list', title: 'משתמשי המערכת', description: 'אנשי הצוות שיש להם חשבון במערכת: תפקיד, היקף גישה, הרשאות וכניסה אחרונה.', perm: 'users.manage', input: obj({}),
      run: (_a, api) => api.call('GET /api/users') },
    { name: 'settings_get', title: 'הגדרות המערכת', description: 'הסדרים (עם active_season: all / winter / summer), הטבלה השבועית של שעות הסדרים לפי יום (schedules: הבסיס, לפני כללי זמני הסדרים; הזמנים בפועל של תאריך: seder_times, והכללים: seder_rules_list), sederDays (באילו ימים בשבוע כל סדר מתקיים), חלון הרישום, איחור אוטומטי, סף "התקיים רישום", וכללי חישוב האחוזים (attendanceRules, ו־calcLines: שורת החישוב להורים בכל מצב של המתג).', perm: 'students.view_full', input: obj({}),
      run: (_a, api) => api.call('GET /api/settings') },
    { name: 'sync_status', title: 'מצב הסנכרון מדעתא', description: 'מתי רץ הסנכרון האחרון מדעתא, מה השתנה בו, והאם הוא פעיל.', perm: 'audit.view', input: obj({}),
      run: (_a, api) => api.call('GET /api/sync/status') },
    { name: 'logs_list', title: 'יומנים ותקלות', description: 'יומן הפעולות (audit), כניסות (logins), תקלות (faults), הודעות (messages) או רישומי נוכחות (marks). אפשר לסנן לפי טקסט וטווח תאריכים.', perm: 'audit.view',
      input: obj({ type: str('איזה יומן', { enum: ['audit', 'logins', 'faults', 'messages', 'marks'] }), q: str('חיפוש'), from: date('מתאריך'), to: date('עד תאריך'), page: { type: 'integer', minimum: 0 } }),
      run: (a, api) => api.call('GET /api/logs', { query: a }) },
    // תאימות ל־ChatGPT (חיפוש ומחקר): search מחזיר רשימת תוצאות, fetch מחזיר מסמך מלא
    { name: 'search', title: 'חיפוש (תלמידים)', description: 'חיפוש תלמידים לפי שם. מחזיר רשימת תוצאות עם מזהה לכל אחת, לשימוש ב־fetch.', perm: 'students.view_full', input: obj({ query: str('שם או חלק ממנו') }, ['query']),
      run: async (a, api) => ({ results: (await findStudents(api, { query: a.query })).slice(0, 25).map(s => ({ id: `student:${s.id}`, title: `${s.name}${s.group ? ` · ${s.group}` : ''}`, url: `${api.origin}/student/${encodeURIComponent(s.id)}` })) }) },
    { name: 'fetch', title: 'קריאת תיק תלמיד', description: 'התיק המלא של תלמיד לפי מזהה שהתקבל מ־search (student:ID).', perm: 'students.view_full', input: obj({ id: str('המזהה מתוצאות החיפוש') }, ['id']),
      run: async (a, api) => {
        const id = String(a.id).replace(/^student:/, '');
        const r = await api.call('GET /api/student', { query: { id } });
        return { id: `student:${id}`, title: r.student.name ?? `${r.student.lastName} ${r.student.firstName}`, url: `${api.origin}/student/${encodeURIComponent(id)}`,
          text: JSON.stringify({ student: r.student, attendancePercent: pct(r.attendance?.overall), approvals: r.approvals, notes: r.notes, statusHistory: r.statusHistory }) };
      } },

    // ----- פעולות שמשנות נתונים -----
    { name: 'student_update', title: 'עדכון פרטי תלמיד', description: 'עדכון פרטים של תלמיד. שולחים רק את השדות שמשתנים. phone: מספר אמריקאי. birthHebrew: "יום|חודש|שנה" (למשל "23|כסלו|5766") או "כ״ג כסלו תשס״ו", וכל כתיב של מרחשון מתקבל. groupId, yeshivaId, dormId: מזהים מ־lookups_get.', perm: 'students.edit', write: true, idempotent: true,
      input: obj({ id: str('מזהה התלמיד'), changes: obj({ lastName: str('שם משפחה'), firstName: str('שם פרטי'), nickname: str('כינוי מבדיל'), firstNameEn: str('שם פרטי באנגלית'), lastNameEn: str('שם משפחה באנגלית'), phone: str('פלאפון אמריקאי'), phoneAlt: str('פלאפון נוסף, עם קידומת מדינה'),
        email: str('מייל'), birthDate: date('תאריך לידה לועזי'), birthHebrew: str('תאריך לידה עברי'), kvutzaYear: str('שנת קבוצה, למשל תשפ״ז'), dormId: str('מזהה פנימייה'), dormRoom: str('חדר'), groupId: str('מזהה קבוצת רישום'), yeshivaId: str('מזהה ישיבת מוצא') }) }, ['id', 'changes']),
      run: (a, api) => api.call('POST /api/student/save', { body: { id: a.id, changes: a.changes } }) },
    { name: 'family_update', title: 'עדכון פרטי הורים', description: 'עדכון פרטי ההורים והכתובת של תלמיד. שולחים רק את השדות שמשתנים. מספר שאינו אמריקאי צריך קידומת מדינה.', perm: 'students.edit', write: true, idempotent: true,
      input: obj({ studentId: str('מזהה התלמיד'), changes: obj({ father: str('שם האב'), mother: str('שם האם'), fatherPhone: str('טלפון האב'), motherPhone: str('טלפון האם'), parentsPhoneAlt: str('טלפון נוסף'), fatherEmail: str('מייל האב'), motherEmail: str('מייל האם'),
        fatherOccupation: str('עיסוק האב'), motherOccupation: str('עיסוק האם'), address: str('כתובת'), city: str('עיר'), country: str('מדינה'), postalCode: str('מיקוד') }) }, ['studentId', 'changes']),
      run: (a, api) => api.call('POST /api/family/save', { body: { studentId: a.studentId, changes: a.changes } }) },
    { name: 'student_note_add', title: 'הוספת הערה לתלמיד', description: 'הוספת הערה לתיק התלמיד. internal = לצוות בלבד (נשמרת מוצפנת, ברירת המחדל). external = תוצג להורים באזור האישי.', perm: 'notes.add', write: true,
      input: obj({ id: str('מזהה התלמיד'), text: str('ההערה'), visibility: str('סיווג', { enum: ['internal', 'external'] }) }, ['id', 'text']),
      run: (a, api) => api.call('POST /api/student/note', { body: { id: a.id, text: a.text, visibility: a.visibility ?? 'internal' } }) },
    { name: 'student_status_set', title: 'שינוי סטטוס תלמיד', description: 'שינוי הסטטוס של תלמיד (active, trial, suspended, left) החל מתאריך. השהיה חוסמת את הגישה לאזור האישי, והרישום מתקופת ההשהיה לא נספר באחוזים.', perm: 'students.edit', write: true, destructive: true,
      input: obj({ id: str('מזהה התלמיד'), status: str('הסטטוס החדש', { enum: ['active', 'trial', 'suspended', 'left'] }), startsOn: date('החל מתאריך'), reason: str('סיבה') }, ['id', 'status', 'startsOn']),
      run: (a, api) => api.call('POST /api/student/status', { body: a }) },
    { name: 'attendance_fix_default', title: 'הסדר לתיקון רישום', description: 'הסדר שחלון "תיקון רישום" נפתח בו: הסדר שמתקיים עכשיו, ואם אין כזה, הסדר האחרון שהסתיים, גם מאתמול. לפי שעון ניו יורק והסדרים של אותו יום בשבוע; סדר שבוטל באותו יום לא נחשב. עם studentId: גם סדר שבוטל לקבוצה של התלמיד לא נחשב. running: האם הסדר מתקיים עכשיו.', perm: 'attendance.fix_past',
      input: obj({ studentId: str('מזהה התלמיד (לא חובה)') }),
      run: (a, api) => api.call('GET /api/attendance/fix-default', { query: a.studentId ? { studentId: a.studentId } : {} }) },
    // the seder and the date stay required: an MCP client shows the user only the arguments it sends, so the seder must be one of them
    { name: 'attendance_set', title: 'תיקון רישום נוכחות', description: 'קביעה או תיקון של רישום נוכחות לתלמיד בסדר מסוים ביום מסוים. status: present, late (עם lateMinutes), absent, או clear למחיקת הרישום. sederId מ־lookups_get. לסדר שמתקיים עכשיו (או האחרון שהסתיים): קודם attendance_fix_default, ואז את הסדר והתאריך שלו במפורש.', perm: 'attendance.fix_past', write: true, idempotent: true, destructive: true,
      missingHint: 'את הסדר שמתקיים עכשיו (או האחרון שהסתיים) והתאריך שלו אפשר לקבל מ־attendance_fix_default, ולשלוח אותם כאן במפורש.',
      input: obj({ studentId: str('מזהה התלמיד'), sederId: str('מזהה הסדר'), date: date('התאריך'), status: str('הרישום', { enum: ['present', 'late', 'absent', 'clear'] }), lateMinutes: { type: 'integer', minimum: 0, maximum: 600 } }, ['studentId', 'sederId', 'date', 'status']),
      run: (a, api) => api.call('POST /api/attendance/set', { body: a }) },
    { name: 'approval_create', title: 'יצירת אישור היעדרות', description: 'אישור היעדרות לתלמיד אחד או יותר, מסדר מסוים בתאריך ההתחלה עד סדר מסוים (כולל) בתאריך הסיום. reason: home, family_event, medical, shlichus, ohel, military, other. לאישור חוזר: recurrenceWeekdays (0 = ראשון) ו־recurrenceUntil.', perm: 'approvals.create', write: true,
      input: obj({ studentIds: { type: 'array', items: { type: 'string' }, minItems: 1 }, reason: str('סיבה', { enum: ['home', 'family_event', 'medical', 'shlichus', 'ohel', 'military', 'other'] }), startsOn: date('מתאריך'), startSeder: str('מזהה הסדר הראשון'),
        endsOn: date('עד תאריך'), endSeder: str('מזהה הסדר האחרון (כולל)'), recurrenceWeekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } }, recurrenceUntil: date('חוזר עד'), noteParents: str('הערה לצוות בלבד (לא מוצגת להורים ולתלמידים, לא באזור האישי ולא בבוט)'), noteInternal: str('הערה פנימית לצוות, נשמרת מוצפנת') },
      ['studentIds', 'reason', 'startsOn', 'startSeder', 'endsOn', 'endSeder']),
      run: (a, api) => api.call('POST /api/approvals', { body: a }) },
    { name: 'approval_cancel', title: 'ביטול אישור', description: 'ביטול אישור היעדרות. החיסורים שהוא כיסה ייספרו שוב באחוזים.', perm: 'approvals.create', write: true, destructive: true, idempotent: true, input: obj({ id: str('מזהה האישור') }, ['id']),
      run: (a, api) => api.call('POST /api/approvals/cancel', { body: { id: a.id } }) },
    { name: 'smart_device_update', title: 'עדכון מעקב מכשיר', description: 'עדכון כרטיס המעקב אחר מכשיר חכם של תלמיד. שולחים רק את השדות שמשתנים. hasSmart: unknown, no, simple, smart. parentApproval: none, requested, received, refused.', perm: 'smart.manage', write: true, idempotent: true,
      input: obj({ studentId: str('מזהה התלמיד'), changes: { type: 'object', description: 'השדות לעדכון: hasSmart, parentApproval, parentApprovalOn, parentApprovalRef, filterInstalled, filterKind, filterOn, company, model, nextAction, followUpOn, assignee, hanhalaNote, scoreDeclared, scoreTechnical, scoreWeighted, explainDeclared, explainTechnical, explainWeighted' } }, ['studentId', 'changes']),
      run: (a, api) => api.call('POST /api/smart/save', { body: { studentId: a.studentId, changes: a.changes } }) },
    { name: 'messages_send', title: 'שליחת הודעה לתלמידים או להורים', description: 'שליחת סמס או מייל לתלמידים שנבחרו ו/או להוריהם, עכשיו או בתזמון (send_at). אפשר לשלב בגוף ההודעה {שם פרטי} ו־{שם משפחה}. למייל נדרש subject. סמס להורים נשלח רק אם הופעל בהגדרות.', perm: 'messages.send', write: true, openWorld: true,
      input: obj({ body: str('תוכן ההודעה'), subject: str('נושא (למייל)'), studentIds: { type: 'array', items: { type: 'string' }, minItems: 1 }, smsStudent: { type: 'boolean' }, smsParents: { type: 'boolean' }, emailStudent: { type: 'boolean' }, waStudent: { type: 'boolean', description: 'וואטסאפ לתלמיד (בתבנית מאושרת: whatsapp)' }, waParents: { type: 'boolean', description: 'וואטסאפ להורים' }, whatsapp: { type: 'object', description: '{ template, language, params }' }, addresses: { type: 'object', description: 'כתובות ידניות: { studentId: { smsParents: [...], emailStudent: [...] } }' }, emailParents: { type: 'boolean' },
        idempotencyKey: str('מזהה ייחודי (UUID) לשליחה הזו. אותה קריאה עם אותו מזהה לא תישלח פעמיים'), send_at: { type: 'string', description: 'רק לתזמון: תאריך ושעה בשעון ניו יורק, YYYY-MM-DDTHH:mm (לפחות דקה קדימה). ריק = עכשיו. ההודעה נבדקת במלואה עכשיו, נשמרת ויוצאת לבד במועד (גם בשבת); הנמענים, הכתובות והשדות האישיים נלקחים ברגע התזמון. רשימה, עריכה וביטול: scheduled_list, scheduled_update, scheduled_cancel', pattern: '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' } }, ['body', 'studentIds']),
      run: (a, api) => {
        const channels = pick(a, ['smsStudent', 'smsParents', 'emailStudent', 'emailParents', 'waStudent', 'waParents']);
        if (!Object.values(channels).some(Boolean)) throw fail(400, 'צריך לבחור לפחות ערוץ אחד: smsStudent, smsParents, emailStudent, emailParents, waStudent או waParents');
        return api.call('POST /api/messages/send', { body: { body: a.body, subject: a.subject, choices: Object.fromEntries(a.studentIds.map(id => [id, channels])), idempotencyKey: a.idempotencyKey ?? randomUUID(), ...(a.whatsapp ? { whatsapp: a.whatsapp } : {}), ...(a.addresses ? { addresses: a.addresses } : {}), ...(a.send_at ? { sendAt: a.send_at } : {}) } });
      } },
    { name: 'sms_reply', title: 'שליחת סמס למספר אחד', description: 'שליחת סמס למספר טלפון אחד (מענה בשיחה), עכשיו או בתזמון (send_at).', perm: 'messages.send', write: true, openWorld: true,
      input: obj({ phone: str('מספר הטלפון'), text: str('תוכן ההודעה'), idempotencyKey: str('מזהה ייחודי (UUID) לשליחה הזו'), send_at: { type: 'string', description: 'רק לתזמון: תאריך ושעה בשעון ניו יורק, YYYY-MM-DDTHH:mm (לפחות דקה קדימה). ריק = עכשיו. ההודעה נבדקת במלואה עכשיו, נשמרת ויוצאת לבד במועד (גם בשבת); הנמענים, הכתובות והשדות האישיים נלקחים ברגע התזמון. רשימה, עריכה וביטול: scheduled_list, scheduled_update, scheduled_cancel', pattern: '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' } }, ['phone', 'text']),
      run: (a, api) => api.call('POST /api/sms/reply', { body: { phone: a.phone, text: a.text, idempotencyKey: a.idempotencyKey ?? randomUUID(), ...(a.send_at ? { sendAt: a.send_at } : {}) } }) },
    { name: 'mail_send', title: 'שליחת מייל', description: 'שליחת מייל מתיבת ההנהלה, עכשיו או בתזמון (send_at). text: טקסט רגיל. html (לא חובה): גוף מעוצב, כמו בחלון הכתיבה במסך המייל: מודגש, נטוי, קו תחתון, רשימות, קישורים (http, https, mailto) וגודל גופן. השרת מנקה כל תג ומאפיין אחר, יוצר מה־HTML גם חלק טקסט רגיל, והמייל יוצא מימין לשמאל. צריך text או html. למענה בתוך שרשור קיים מוסיפים threadId.', perm: 'mail.send', write: true, openWorld: true,
      input: obj({ account: str('התיבה השולחת', { enum: ['hanhala', 'hanhalakvutza'] }), to: { type: 'array', items: { type: 'string' }, minItems: 1 }, cc: { type: 'array', items: { type: 'string' } }, subject: str('נושא'), text: str('תוכן ההודעה, טקסט רגיל'),
        html: str('תוכן מעוצב (HTML). מותר רק b, strong, i, em, u, ul, ol, li, p, div, br, a עם href ו־<font size="2|4|5">; כל השאר מוסר. כשיש html, חלק הטקסט נוצר ממנו.'), threadId: str('מזהה שרשור, למענה'),
        studentId: str('התלמיד שהמייל קשור אליו'), idempotencyKey: str('מזהה ייחודי (UUID) לשליחה הזו'), send_at: { type: 'string', description: 'רק לתזמון: תאריך ושעה בשעון ניו יורק, YYYY-MM-DDTHH:mm (לפחות דקה קדימה). ריק = עכשיו. ההודעה נבדקת במלואה עכשיו, נשמרת ויוצאת לבד במועד (גם בשבת); הנמענים, הכתובות והשדות האישיים נלקחים ברגע התזמון. רשימה, עריכה וביטול: scheduled_list, scheduled_update, scheduled_cancel', pattern: '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' } }, ['to', 'subject']),
      run: (a, api) => { const { send_at: at, ...rest } = a; return api.call('POST /api/mail/send', { body: { ...rest, account: a.account ?? 'hanhala', idempotencyKey: a.idempotencyKey ?? randomUUID(), ...(at ? { sendAt: at } : {}) } }); } },
    { name: 'mail_mark_read', title: 'סימון מייל כנקרא', description: 'סימון שרשור מייל כנקרא (או כלא נקרא, עם unread: true), במערכת וב־Gmail.', perm: 'mail.view', write: true, idempotent: true,
      input: obj({ account: str('התיבה', { enum: ['hanhala', 'hanhalakvutza'] }), threadId: str('מזהה השרשור'), unread: { type: 'boolean' } }, ['threadId']),
      run: (a, api) => api.call('POST /api/mail/read', { body: { account: a.account ?? 'hanhala', threadId: a.threadId, unread: a.unread === true } }) },
    { name: 'user_save', title: 'הוספה או עדכון של משתמש', description: 'הוספת איש צוות למערכת או עדכון משתמש קיים (עם id). בעדכון, שדה שלא נשלח נשאר כמו שהוא (תפקיד, שם, מיילים, טלפונים, scopeAll, scopes, overrides, isActive). משגיח חדש מוגבל לקבוצות שב־scopes, אלא אם נשלח scopeAll: true. role: manager, mashgiach (משגיח / רב כיתה), registrar, readonly (קריאה בלבד: רואה ולא משנה נתונים; מותר לו כברירת מחדל להוסיף הערה לתיק ולקרוא הערות, וכל הרשאה אפשר לשלול או לתת במפורש ב־overrides). displayName / username: גם לשינוי שם של משתמש קיים (נרשם ביומן עם השם הקודם). username: שם משתמש לכניסה בסיסמה בלי מייל. scopes: הקבוצות שלו (משגיח קובע להן הגדרות); scopeAll: false מגביל את הגישה רק לקבוצות ולכיתות שנבחרו.', perm: 'users.manage', write: true, destructive: true,
      input: obj({ id: str('מזהה משתמש קיים (לעדכון)'), displayName: str('שם'), role: str('תפקיד', { enum: ['admin', 'manager', 'mashgiach', 'registrar', 'readonly'] }), username: str('שם משתמש (עברית או אנגלית)'), password: str('סיסמה (לפחות 8 תווים)'), emails: { type: 'array', items: { type: 'string' } }, phones: { type: 'array', items: { type: 'string' } }, isActive: { type: 'boolean' },
        scopeAll: { type: 'boolean' }, scopes: { type: 'array', items: obj({ kind: str('סוג', { enum: ['group', 'class'] }), id: str('מזהה') }, ['kind', 'id']) }, overrides: { type: 'object', description: 'חריגים מהתפקיד: שם הרשאה -> true / false' },
        addRoles: { type: ['array', 'null'], items: { type: 'string', enum: ['manager', 'mashgiach', 'registrar', 'readonly'] }, description: 'אילו תפקידים המשתמש רשאי להוסיף ולנהל (צריך שתהיה לו ההרשאה users.create). null = לפי התפקיד: משגיח מוסיף רושמים בלבד, מנהל הכל חוץ מאדמין.' },
        grantPermissions: { type: ['array', 'null'], items: { type: 'string' }, description: 'אילו הרשאות המשתמש מוסמך לתת למשתמשים שהוא מוסיף. רק הרשאות שיש לו בעצמו. null = לפי התפקיד: מנהל כל מה שיש לו, אחרים כלום.' } }, []),
      run: (a, api) => api.call('POST /api/users/save', { body: a }) },
    { name: 'user_delete', title: 'מחיקת משתמש', description: 'מחיקת משתמש מהמערכת. הוא לא יוכל להיכנס יותר. הפעולות שעשה נשארות ביומן.', perm: 'users.manage', write: true, destructive: true, idempotent: true, input: obj({ id: str('מזהה המשתמש') }, ['id']),
      run: (a, api) => api.call('POST /api/users/delete', { body: { id: a.id } }) },
    { name: 'settings_save', title: 'שינוי הגדרות המערכת', description: 'שינוי הגדרות: registrationWindow { mode: after_end | from_start, minutes }, lateAfterMinutes (‎-1 = אף פעם), defaultThreshold { kind: count | percent, value }, parentSmsEnabled, attendanceRules { approvalMode, lateAbsentAfter } (כללי חישוב האחוזים, אותה הגדרה לצוות ולהורים: approvalMode excluded = המתג "היעדרות באישור אינה נספרת כנוכחות" כבוי, והיא אינה נכללת בחישוב כלל; separate = דלוק, והיא נכללת בחישוב ואינה נספרת כנוכחות. ערך אחר נדחה. lateAbsentAfter: איחור של יותר מכך דקות אינו נספר כנוכחות, רק אצל הצוות; null = כל איחור נוכחות; בלי ערך: נשאר כמו שהוא). קרא קודם את settings_get.', perm: 'settings.manage', write: true, destructive: true, idempotent: true,
      input: obj({ registrationWindow: obj({ mode: str('מתי הרישום נסגר', { enum: ['after_end', 'from_start'] }), minutes: { type: 'integer', minimum: 0, maximum: 600 } }), lateAfterMinutes: { type: 'integer', minimum: -1, maximum: 600 },
        defaultThreshold: obj({ kind: str('סוג הסף', { enum: ['count', 'percent'] }), value: { type: 'number' } }), parentSmsEnabled: { type: 'boolean' },
        attendanceRules: obj({ approvalMode: str('היעדרות באישור', { enum: ['excluded', 'separate'] }), lateAbsentAfter: { type: ['integer', 'null'], minimum: 0, maximum: 600 } }, ['approvalMode']) }),
      run: async (a, api) => {
        const body = pick(a, ['registrationWindow', 'lateAfterMinutes', 'defaultThreshold', 'parentSmsEnabled', 'attendanceRules']);
        // the route saves both rules together: a long-late rule that was not sent stays as it is
        if (isObject(body.attendanceRules) && !Object.hasOwn(body.attendanceRules, 'lateAbsentAfter')) {
          body.attendanceRules = { ...body.attendanceRules, lateAbsentAfter: (await api.call('GET /api/settings')).attendanceRules?.lateAbsentAfter ?? null };
        }
        return api.call('POST /api/settings/save', { body });
      } },
    { name: 'group_settings_save', title: 'שינוי הגדרות של קבוצת רישום', description: 'הגדרות לקבוצה אחת (משגיח: רק לקבוצות שלו). declarationRequired: true / false / null (כמו הכללי), declarationThreshold, lateAfterMinutes (‎-1 = אף פעם, null = לפי הסדר), held: { kind: count | percent, value } או null, windowRules: [{ sederId ("*" לכל הסדרים), mode: after_end | from_start, minutes }], lateRules: [{ sederId, minutes }] מתי איחור לכל סדר בנפרד בקבוצה (‎-1 = אף פעם; סדר שלא נשלח = כמו הקבוצה; שליחת רשימה מחליפה את כל הכללים של הקבוצה). שדה שלא נשלח לא משתנה.', perm: 'students.view_full', write: true, idempotent: true,
      input: obj({ groupId: str('מזהה הקבוצה'), declarationRequired: { type: ['boolean', 'null'] }, declarationThreshold: { type: ['integer', 'null'] }, lateAfterMinutes: { type: ['integer', 'null'] }, held: { type: ['object', 'null'] }, windowRules: { type: 'array', items: { type: 'object' } }, lateRules: { type: 'array', items: obj({ sederId: str('מזהה הסדר'), minutes: { type: 'integer', minimum: -1, maximum: 600 } }, ['sederId', 'minutes']) } }, ['groupId']),
      run: (a, api) => api.call('POST /api/group-settings/save', { body: a }) },
    { name: 'wa_send', title: 'שליחת וואטסאפ למספר אחד', description: 'שליחת הודעת וואטסאפ למספר אחד: טקסט חופשי רק בתוך 24 שעות מההודעה האחרונה של הנמען, אחרת תבנית מאושרת (template + params). עכשיו או בתזמון (send_at): טקסט חופשי מתוזמן רק אם החלון יהיה פתוח במועד (אחרת שגיאה E_WA_WINDOW: תבנית, או סמס).', perm: 'messages.send', write: true, openWorld: true,
      input: obj({ phone: str('המספר, עם קידומת מדינה'), text: str('הנוסח (בתוך 24 שעות)'), template: str('שם תבנית מאושרת'), params: { type: 'array', items: { type: 'string' } }, idempotencyKey: str('מזהה ייחודי (UUID) לשליחה הזו'), send_at: { type: 'string', description: 'רק לתזמון: תאריך ושעה בשעון ניו יורק, YYYY-MM-DDTHH:mm (לפחות דקה קדימה). ריק = עכשיו. ההודעה נבדקת במלואה עכשיו, נשמרת ויוצאת לבד במועד (גם בשבת); הנמענים, הכתובות והשדות האישיים נלקחים ברגע התזמון. רשימה, עריכה וביטול: scheduled_list, scheduled_update, scheduled_cancel', pattern: '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' } }, ['phone']),
      run: (a, api) => { const { send_at: at, ...rest } = a; return api.call('POST /api/wa/send', { body: { ...rest, idempotencyKey: a.idempotencyKey ?? randomUUID(), ...(at ? { sendAt: at } : {}) } }); } },
    { name: 'wa_template_save', title: 'תבנית וואטסאפ חדשה', description: 'שמירת תבנית וואטסאפ ושליחתה לאישור של Meta (draftOnly: true = טיוטה בלבד). עריכה של תבנית שכבר נשלחה נשמרת כתבנית חדשה עם מספר גרסה. משתנים: {{1}}, {{2}}…, ולכל משתנה דוגמה ב־examples.', perm: 'messages.send', write: true,
      input: obj({ id: { type: 'integer', description: 'תבנית קיימת (לעריכה)' }, name: str('שם באנגלית: אותיות קטנות, ספרות וקו תחתון'), language: str('שפה, למשל he'), category: str('סוג', { enum: ['UTILITY', 'MARKETING'] }), body: str('הנוסח'), examples: { type: 'array', items: { type: 'string' } }, draftOnly: { type: 'boolean' } }, ['name', 'body']),
      run: (a, api) => api.call('POST /api/wa/templates/save', { body: { language: 'he', category: 'UTILITY', ...a } }) },
    { name: 'seder_add', title: 'הוספת סדר', description: 'הוספת סדר חדש: שם, קיצור, אחרי איזה סדר, באילו ימים ושעות (weekday 0 = ראשון), ועם איזה סדר הוא נספר בסיכומים (countsAs: "own" לעמודה משלו, או מזהה סדר). קרא קודם את settings_get.', perm: 'settings.manage', write: true,
      input: obj({ name: str('שם הסדר'), short_name: str('קיצור'), after: str('מזהה הסדר שאחריו'), countsAs: str('own או מזהה סדר'), countsInOverall: { type: 'boolean' },
        active_season: str('מתי הסדר פעיל: all (תמיד, ברירת מחדל), winter (רק בשעון חורף) או summer (רק בשעון קיץ), לפי שעון ניו יורק', { enum: ['all', 'winter', 'summer'] }),
        schedule: { type: 'array', items: obj({ weekday: { type: 'integer', minimum: 0, maximum: 6 }, starts_at: str('HH:MM'), ends_at: str('HH:MM') }, ['weekday', 'starts_at', 'ends_at']) } }, ['name', 'schedule']),
      run: (a, api) => api.call('POST /api/settings/save', { body: { newSeder: a } }) },
    { name: 'sync_run', title: 'הרצת סנכרון מדעתא', description: 'התחלת סנכרון מיידי מדעתא (קריאה בלבד מדעתא). הריצה נמשכת עד דקה ברקע; המצב ב־sync_status.', perm: 'settings.manage', write: true, idempotent: true, input: obj({}),
      run: (_a, api) => api.call('POST /api/sync/run', { body: {} }) },
    // ----- אסיפות ומבחנים (src/events-tools.mjs) -----
    ...eventMcpTools(),
    ...personalMcpTools(),      // reminders, tasks, alert rules, saved views
    // ----- תלמידים: הוספה, עדכון ומחיקה (לסל המחזור) של כמה יחד, וייבוא מגיליון (student-tools.mjs) -----
    ...studentMcpTools(),
    ...extrasMcpTools(),        // round 10: free-text filter, approval templates and drafts, bulk marks, note delete
    ...securityMcpTools(),      // sessions, sign out everywhere, passkeys, rename (src/security-tools.mjs)
    ...dataMcpTools(),          // round 10: grades, AI conversation history
    ...trackingMcpTools(),      // tracking lists, their alerts and Google sheets
    ...admissionMcpTools({ db }),   // round 12: admissions, every action of the screens (db: the admin's "sensitive answers to AI" switch, sensitive answer files)
    ...namesMcpTools({ db }),   // round 10: chavrutas, attendance from a list of names, name matching
    ...botMcpTools(),   // round 11: the SMS bot (status, settings, access, log, automatic messages, simulation)
    ...studyMcpTools(),         // round 11: study material per seder
    ...portalMcpTools(),   // round 12: the parents' portal (settings, messages, edits, blocks, log, notifications, view as parent)
    ...androidMcpTools(),       // tablets: app version, kiosk release, app rollout (android-tools.mjs)
    ...playReviewerMcpTools(),  // round 22: the Google Play reviewer account, the admin only (play-reviewer-routes.mjs)
    ...groupMcpTools(),         // round 22: registration groups: new, rename, test group (settings.manage; group-settings.mjs)
    ...waCodesMcpTools(),       // round 22: the switch "קודי אימות גם בוואטסאפ", read and set (settings.manage; wa-codes.mjs)
    ...sederRuleMcpTools(),     // round 23: the seder time rules (read; save, delete, order, a seder's season: settings.manage; seder-rules.mjs)
    ...scheduleMcpTools(),      // task 4.13: scheduled messages: list, one, edit, cancel, send now, duplicate, settings (schedule-tools.mjs)
  ];
}

/**
 * @param {{ db: import('./db.mjs').Db, routes: Record<string, Function>, now?: () => Date, afterWrite?: () => void, demo?: boolean }} options
 */
export function createMcp({ db, routes, now = () => new Date(), afterWrite = () => {}, demo = false, throttle = null, guard = null }) {
  const TOOLS = buildTools({ db, now });
  const hits = new Map();
  const allow = (key, max, windowMs = 60_000) => {
    const t = Date.now();
    const list = (hits.get(key) ?? []).filter(x => t - x < windowMs);
    if (list.length >= max) { hits.set(key, list); return false; }
    list.push(t); hits.set(key, list);
    if (hits.size > 5000) hits.clear();
    return true;
  };
  const originOf = req => `${demo || /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host ?? '') ? 'http' : 'https'}://${req.headers.host}`;
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Expose-Headers': 'www-authenticate, mcp-session-id' };
  const send = (res, status, payload, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...headers });
    res.end(payload == null ? '' : JSON.stringify(payload));
  };
  async function readBody(req, limit = 1_000_000) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw fail(413, 'request too large'); chunks.push(chunk); }
    return Buffer.concat(chunks).toString('utf8');
  }
  // perm: one permission, or a list of which any one is enough (e.g. admissions: view or manage). "role:admin": the admin only (round 22)
  const allows = (me, p) => (p.startsWith('role:') ? me?.role === p.slice(5) && !me?.reviewer : can(me, p));
  const allowedTool = (tool, me) => !tool.perm || (Array.isArray(tool.perm) ? tool.perm.some(p => allows(me, p)) : allows(me, tool.perm));
  const describe = t => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.input,
    annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: !!t.destructive, idempotentHint: t.write ? !!t.idempotent : true, openWorldHint: !!t.openWorld } });

  /** המשתמש של מפתח הגישה, או null */
  async function principalOf(req) {
    const token = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
    if (!token) return null;
    const row = (await db.query('SELECT * FROM mcp_tokens WHERE access_hash = $1 AND revoked_at IS NULL', [sha256(token)])).rows[0];
    if (!row || (row.access_expires_at && new Date(row.access_expires_at).getTime() < now().getTime())) return null;
    const principal = await loadPrincipal(db, row.user_id);
    if (!principal || principal.mustChangePassword || !can(principal, 'ai.connect')) return null;
    if (!row.last_used_at || now().getTime() - new Date(row.last_used_at).getTime() > 60_000) db.query('UPDATE mcp_tokens SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => {});
    return { ...principal, session: { id: row.session_id, user_id: row.user_id }, mcp: { tokenId: row.id, clientName: row.client_name } };
  }

  async function rpc(msg, me, origin) {
    if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    const { id, method, params } = msg;
    const isNotification = id === undefined;
    const reply = result => (isNotification ? null : { jsonrpc: '2.0', id, result });
    const error = (code, message) => (isNotification ? null : { jsonrpc: '2.0', id, error: { code, message } });
    if (method === 'initialize') {
      return reply({ protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'kvutza-rishum', title: 'מערכת הרישום של הישיבה', version: '1.0.0' }, instructions: INSTRUCTIONS });
    }
    if (method === 'ping') return reply({});
    if (method.startsWith('notifications/')) return null;
    if (method === 'tools/list') return reply({ tools: TOOLS.filter(t => allowedTool(t, me)).map(describe) });
    if (method === 'resources/list') return reply({ resources: [] });
    if (method === 'resources/templates/list') return reply({ resourceTemplates: [] });
    if (method === 'prompts/list') return reply({ prompts: [] });
    if (method === 'tools/call') {
      const tool = TOOLS.find(t => t.name === params?.name);
      // משתמש "קריאה בלבד" שמבקש פעולת כתיבה: הסבר ברור בעברית, ולא "כלי לא מוכר"
      if (tool?.write && me.role === 'readonly' && !allowedTool(tool, me)) return reply({ content: [{ type: 'text', text: READONLY_MESSAGE }], isError: true });
      if (!tool || !allowedTool(tool, me)) return error(-32602, `Unknown tool: ${String(params?.name).slice(0, 80)}`);
      const args = isObject(params?.arguments) ? params.arguments : {};
      const missing = (tool.input.required ?? []).filter(k => args[k] == null || args[k] === '');
      const api = {
        me, origin,
        // raw: true = a tool that turns a file answer ({ raw, type }) into image content itself (admissions scans, photos)
        async call(key, { query = {}, body = {}, raw = false } = {}) {
          const route = routes[key];
          if (!route) throw fail(500, `missing route ${key}`);
          const [httpMethod, path] = key.split(' ');
          const url = new URL(`http://local${path}`);
          for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
          const result = await route({ me, url, body, req: { method: httpMethod, headers: {} }, res: null, ip: 'mcp' });
          if ((result?.raw && !raw) || result?.handled) throw fail(400, 'הפעולה הזו לא זמינה בחיבור');
          return result;
        },
        // a pending approval card inside the system (the assistant's ai_actions), for an action that must not run from here (the office's Accept):
        // only the user's own click on "מאשר" in the system runs it (src/ai.mjs, PENDING_ACTION)
        async pending(kind, exec, card) {
          const create = routes[PENDING_ACTION];
          if (!create) throw fail(503, 'כרטיסי אישור אינם זמינים כרגע');
          return create({ me, kind, exec, card, client: me.mcp?.clientName ?? null });
        },
      };
      let out, failed = null;
      try {
        if (missing.length) throw fail(400, `חסרים שדות חובה: ${missing.join(', ')}${tool.missingHint ? `. ${tool.missingHint}` : ''}`);
        out = await tool.run(args, api);
      } catch (e) {
        failed = e.status && e.status < 500 ? String(e.message) : 'תקלה זמנית במערכת הרישום. נסה שוב בעוד רגע.';
        if (!e.status || e.status >= 500) console.error('mcp tool failed', tool.name, e.message);
      }
      if (tool.write) afterWrite();
      audit(db, { userId: me.id, action: 'mcp.call', entity: 'mcp', entityId: tool.name, after: { client: me.mcp.clientName, write: !!tool.write, failed: failed ?? undefined } }).catch(() => {});
      if (failed) return reply({ content: [{ type: 'text', text: failed }], isError: true });
      // a tool that returns its own MCP content blocks (images, an embedded PDF): sent as they are, with the rest of the answer as structuredContent
      if (Array.isArray(out?.mcpContent)) {
        const { mcpContent, ...rest } = out;
        return reply({ content: mcpContent, ...(Object.keys(rest).length ? { structuredContent: rest } : {}), isError: false });
      }
      const text = JSON.stringify(out ?? {});
      if (text.length > MAX_RESULT) return reply({ content: [{ type: 'text', text: `${text.slice(0, MAX_RESULT)}\n…(התשובה נחתכה כי היא ארוכה מדי. צמצם את הבקשה עם סינון או limit.)` }], isError: false });
      return reply({ content: [{ type: 'text', text }], ...(isObject(out) ? { structuredContent: out } : {}), isError: false });
    }
    return error(-32601, `Method not found: ${method.slice(0, 60)}`);
  }

  async function issue({ userId, clientId, clientName, codeHash = null }) {
    const access = `rsa_${newId(32)}`;
    const refresh = `rsr_${newId(32)}`;
    const session = await createSession(db, userId);
    const id = newId(9);
    await db.query(`INSERT INTO mcp_tokens (id, kind, user_id, session_id, client_id, client_name, access_hash, access_expires_at, refresh_hash, code_hash)
      VALUES ($1,'oauth',$2,$3,$4,$5,$6,$7,$8,$9)`, [id, userId, session.id, clientId, clientName, sha256(access), new Date(now().getTime() + ACCESS_TTL_MS), sha256(refresh), codeHash]);
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: 'rishum' };
  }

  /** כתובת שמנסה הרבה מפתחות או קודים שגויים נעצרת לזמן שגדל (src/throttle.mjs), והחסימה נרשמת ביומן הכניסות */
  async function slowedDown(res, key, ip) {
    const c = throttle?.check(key);
    if (!c || c.ok) return false;
    const err = await guard?.blocked({ kind: 'mcp-token', key, ip, retryAfter: c.retryAfter });
    send(res, 429, { error: 'slow_down', error_description: `too many failed attempts; retry in ${c.retryAfter}s`, ...(err?.code ? { code: err.code } : {}) }, { 'Retry-After': String(c.retryAfter) });
    return true;
  }

  async function token(req, res) {
    const ip = (req.headers['x-forwarded-for']?.split(',').pop() ?? req.socket?.remoteAddress ?? '').trim();
    if (!allow(`token:${ip}`, 60)) return send(res, 429, { error: 'slow_down' });
    if (await slowedDown(res, `tokenip:${ip}`, ip)) return;
    const raw = await readBody(req, 20_000);
    let p;
    if (String(req.headers['content-type'] ?? '').includes('json')) { try { p = JSON.parse(raw || '{}'); } catch { p = {}; } } else p = Object.fromEntries(new URLSearchParams(raw));
    const bad = (description, error = 'invalid_grant') => { throttle?.fail(`tokenip:${ip}`, RULES.token); return send(res, 400, { error, error_description: description }); };
    if (p.grant_type === 'authorization_code') {
      const hash = sha256(String(p.code ?? ''));
      const row = (await db.query('SELECT * FROM oauth_codes WHERE code_hash = $1', [hash])).rows[0];
      if (!row || new Date(row.expires_at).getTime() < now().getTime()) return bad('code expired or unknown');
      if (row.client_id !== String(p.client_id ?? '') || row.redirect_uri !== String(p.redirect_uri ?? '')) return bad('client or redirect mismatch');
      if (b64url(createHash('sha256').update(String(p.code_verifier ?? '')).digest()) !== row.challenge) return bad('PKCE verification failed');
      const used = await db.query('UPDATE oauth_codes SET used_at = $2 WHERE code_hash = $1 AND used_at IS NULL RETURNING user_id', [hash, now()]);
      if (!used.rows.length) {
        // קוד שכבר נוצל: מבטלים את החיבור שנוצר ממנו (ייתכן שהקוד נחשף)
        await db.query('UPDATE mcp_tokens SET revoked_at = now() WHERE code_hash = $1 AND revoked_at IS NULL', [hash]);
        return bad('code already used');
      }
      const client = (await db.query('SELECT name FROM oauth_clients WHERE id = $1', [row.client_id])).rows[0];
      const tokens = await issue({ userId: row.user_id, clientId: row.client_id, clientName: client?.name ?? 'לא ידוע', codeHash: hash });
      await audit(db, { userId: row.user_id, action: 'mcp.connect', entity: 'mcp', entityId: row.client_id, after: { client: client?.name } });
      return send(res, 200, tokens);
    }
    if (p.grant_type === 'refresh_token') {
      const hash = sha256(String(p.refresh_token ?? ''));
      // גם מפתח הרענון הקודם מתקבל למשך שתי דקות אחרי החלפה: תשובה שאבדה בדרך לא מנתקת את החיבור
      const row = (await db.query(`SELECT * FROM mcp_tokens WHERE revoked_at IS NULL AND kind = 'oauth' AND (refresh_hash = $1 OR (prev_refresh_hash = $1 AND rotated_at > $2))`, [hash, new Date(now().getTime() - 120_000)])).rows[0];
      if (!row) return bad('refresh token expired or revoked');
      const idleSince = new Date(row.rotated_at ?? row.created_at).getTime();
      if (now().getTime() - idleSince > REFRESH_IDLE_DAYS * 86_400_000) { await db.query('UPDATE mcp_tokens SET revoked_at = now() WHERE id = $1', [row.id]); return bad('refresh token expired'); }
      if (p.client_id && row.client_id && String(p.client_id) !== row.client_id) return bad('client mismatch');
      const principal = await loadPrincipal(db, row.user_id);
      if (!principal || !can(principal, 'ai.connect')) { await db.query('UPDATE mcp_tokens SET revoked_at = now() WHERE id = $1', [row.id]); return bad('user no longer allowed'); }
      const access = `rsa_${newId(32)}`;
      const refresh = `rsr_${newId(32)}`;
      await db.query('UPDATE mcp_tokens SET access_hash = $2, access_expires_at = $3, refresh_hash = $4, prev_refresh_hash = $5, rotated_at = $6 WHERE id = $1',
        [row.id, sha256(access), new Date(now().getTime() + ACCESS_TTL_MS), sha256(refresh), row.refresh_hash === hash ? hash : row.prev_refresh_hash, now()]);
      return send(res, 200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: 'rishum' });
    }
    return bad('unsupported grant type', 'unsupported_grant_type');
  }

  async function register(req, res) {
    const ip = (req.headers['x-forwarded-for']?.split(',').pop() ?? req.socket?.remoteAddress ?? '').trim();
    if (!allow(`reg:${ip}`, 20, 3_600_000)) return send(res, 429, { error: 'slow_down' });
    let p;
    try { p = JSON.parse(await readBody(req, 20_000) || '{}'); } catch { return send(res, 400, { error: 'invalid_client_metadata' }); }
    const uris = Array.isArray(p.redirect_uris) ? p.redirect_uris.map(String).slice(0, 10) : [];
    if (!uris.length || !uris.every(u => redirectAllowed(u))) return send(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https URLs of a supported service, or http://localhost' });
    const id = `mcp-${newId(12)}`;
    const name = String(p.client_name ?? 'תוכנה חיצונית').replace(/[\r\n<>]/g, ' ').trim().slice(0, 80) || 'תוכנה חיצונית';
    await db.query('INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1,$2,$3)', [id, name, uris]);
    // רישומים שלא הובילו לחיבור נמחקים אחרי חודש
    db.query(`DELETE FROM oauth_clients c WHERE created_at < now() - interval '30 days' AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.client_id = c.id) AND NOT EXISTS (SELECT 1 FROM oauth_codes o WHERE o.client_id = c.id)`).catch(() => {});
    return send(res, 201, { client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_id_issued_at: Math.floor(now().getTime() / 1000) });
  }

  /** בקשות שאינן חלק מהאתר עצמו: ‎/mcp, נקודות ה־OAuth ומסמכי הגילוי. מחזיר true אם הבקשה טופלה. */
  async function handle(req, res, url) {
    const p = url.pathname;
    const isMeta = p.startsWith('/.well-known/oauth-') || p === '/.well-known/openid-configuration';
    if (!(p === '/mcp' || p === '/oauth/token' || p === '/oauth/register' || isMeta)) return false;
    const origin = originOf(req);
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...CORS, 'Access-Control-Max-Age': '86400' }); res.end(); return true; }
      if (isMeta && req.method === 'GET') {
        if (p.startsWith('/.well-known/oauth-protected-resource')) send(res, 200, { resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ['header'], scopes_supported: ['rishum'], resource_name: 'מערכת הרישום' }, { 'Cache-Control': 'public, max-age=3600' });
        else send(res, 200, { issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`, registration_endpoint: `${origin}/oauth/register`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['rishum'] }, { 'Cache-Control': 'public, max-age=3600' });
        return true;
      }
      if (p === '/oauth/token' && req.method === 'POST') { await token(req, res); return true; }
      if (p === '/oauth/register' && req.method === 'POST') { await register(req, res); return true; }
      if (p === '/mcp') {
        if (req.method !== 'POST') { send(res, 405, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed. Use POST.' } }, { Allow: 'POST, OPTIONS' }); return true; }
        const ip = (req.headers['x-forwarded-for']?.split(',').pop() ?? req.socket?.remoteAddress ?? '').trim();
        if (await slowedDown(res, `mcpip:${ip}`, ip)) return true;
        const me = await principalOf(req);
        if (!me) {
          // מפתח שגוי (לא בקשה ראשונה בלי מפתח, שהיא חלק רגיל מהחיבור): נספר, וכתובת שמנחשת מפתחות נעצרת
          if (req.headers.authorization) throttle?.fail(`mcpip:${ip}`, RULES.token);
          send(res, 401, { error: 'invalid_token', error_description: 'Authorization required' }, { 'WWW-Authenticate': `Bearer realm="rishum", resource_metadata="${origin}/.well-known/oauth-protected-resource"` }); return true;
        }
        if (!allow(`mcp:${me.mcp.tokenId}`, 180)) { send(res, 429, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests. Try again in a minute.' } }, { 'Retry-After': '30' }); return true; }
        let msg;
        try { msg = JSON.parse(await readBody(req)); } catch { send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return true; }
        if (Array.isArray(msg)) {
          const out = (await Promise.all(msg.slice(0, 20).map(m => rpc(m, me, origin)))).filter(Boolean);
          if (out.length) send(res, 200, out); else { res.writeHead(202, CORS); res.end(); }
          return true;
        }
        const out = await rpc(msg, me, origin);
        if (out) send(res, 200, out); else { res.writeHead(202, CORS); res.end(); }
        return true;
      }
      send(res, 404, { error: 'not_found' });
    } catch (error) {
      if ((error.status ?? 500) >= 500) console.error('mcp', error);
      if (!res.headersSent) send(res, error.status ?? 500, { error: 'server_error', error_description: (error.status ?? 500) < 500 ? error.message : 'temporary failure' });
    }
    return true;
  }

  const need = me => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, 'ai.connect')) throw fail(403, 'אין לך הרשאה לחבר עוזרי AI חיצוניים לחשבון'); };
  const clientFor = async (clientId, redirectUri) => {
    const c = (await db.query('SELECT id, name, redirect_uris FROM oauth_clients WHERE id = $1', [String(clientId ?? '')])).rows[0];
    if (!c) throw fail(400, 'התוכנה שביקשה להתחבר לא מוכרת למערכת. נסה להתחיל את החיבור מחדש.');
    if (!c.redirect_uris.includes(String(redirectUri ?? '')) || !redirectAllowed(redirectUri)) throw fail(400, 'כתובת החזרה של הבקשה לא תואמת לתוכנה שנרשמה.');
    return c;
  };

  // נתיבים של האתר עצמו (עם עוגיית הכניסה): מסך האישור וניהול החיבורים
  const apiRoutes = {
    'GET /api/oauth/request': async ({ me, url }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const c = await clientFor(url.searchParams.get('client_id'), url.searchParams.get('redirect_uri'));
      const user = TOOLS.filter(t => allowedTool(t, me));
      return { clientName: c.name, redirectHost: new URL(url.searchParams.get('redirect_uri')).host, allowed: can(me, 'ai.connect'), user: me.name,
        read: user.filter(t => !t.write).map(t => t.title), write: user.filter(t => t.write).map(t => t.title) };
    },
    'POST /api/oauth/approve': async ({ me, body }) => {
      need(me);
      const c = await clientFor(body.client_id, body.redirect_uri);
      if (body.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(String(body.code_challenge ?? ''))) throw fail(400, 'בקשת החיבור לא תקינה (חסר אימות PKCE).');
      const code = newId(32);
      await db.query('INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, resource, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [sha256(code), c.id, me.id, String(body.redirect_uri), String(body.code_challenge), body.resource ? String(body.resource).slice(0, 300) : null, new Date(now().getTime() + CODE_TTL_MS)]);
      await db.query('UPDATE oauth_clients SET last_used_at = now() WHERE id = $1', [c.id]);
      // swept by the same clock that set expires_at (the server's), not the database's: when the two differ, the code just made must not count as old
      db.query('DELETE FROM oauth_codes WHERE expires_at < $1', [new Date(now().getTime() - 86_400_000)]).catch(() => {});
      const back = new URL(String(body.redirect_uri));
      back.searchParams.set('code', code);
      if (body.state != null) back.searchParams.set('state', String(body.state));
      return { redirect: back.toString() };
    },
    'GET /api/mcp/connections': async ({ me, req }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const all = can(me, 'users.manage');
      const rows = (await db.query(`SELECT t.id, t.kind, t.client_name, t.created_at, t.last_used_at, t.user_id, u.display_name FROM mcp_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.revoked_at IS NULL AND ($1 OR t.user_id = $2) ORDER BY t.created_at DESC`, [all, me.id])).rows;
      return { allowed: can(me, 'ai.connect'), url: `${originOf(req)}/mcp`,
        connections: rows.map(r => ({ id: r.id, kind: r.kind, client: r.client_name, user: r.display_name, mine: r.user_id === me.id, createdAt: r.created_at, lastUsedAt: r.last_used_at })) };
    },
    'POST /api/mcp/revoke': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const row = (await db.query('SELECT id, user_id, session_id, client_name FROM mcp_tokens WHERE id = $1 AND revoked_at IS NULL', [String(body.id ?? '')])).rows[0];
      if (!row || (row.user_id !== me.id && !can(me, 'users.manage'))) throw fail(404, 'החיבור לא נמצא');
      await db.query('UPDATE mcp_tokens SET revoked_at = now() WHERE id = $1', [row.id]);
      await db.query('UPDATE sessions SET ended_at = now() WHERE id = $1 AND ended_at IS NULL', [row.session_id]);
      await audit(db, { userId: me.id, action: 'mcp.revoke', entity: 'mcp', entityId: row.id, after: { client: row.client_name, user: row.user_id } });
      return { ok: true };
    },
    // מפתח אישי קבוע, לכלים שמזדהים בכותרת Authorization (למשל Claude Code). מוצג פעם אחת בלבד.
    'POST /api/mcp/token': async ({ me, body }) => {
      need(me);
      const name = String(body.name ?? '').replace(/[\r\n<>]/g, ' ').trim().slice(0, 60);
      if (!name) throw fail(400, 'צריך לתת שם לחיבור');
      const token = `rsm_${newId(32)}`;
      const session = await createSession(db, me.id);
      const id = newId(9);
      await db.query(`INSERT INTO mcp_tokens (id, kind, user_id, session_id, client_name, access_hash) VALUES ($1,'personal',$2,$3,$4,$5)`, [id, me.id, session.id, name, sha256(token)]);
      // חיבור אישי לא פג מעצמו, ולכן גם החיבור הפנימי שלו לא
      await db.query("UPDATE sessions SET expires_at = now() + interval '10 years' WHERE id = $1", [session.id]);
      await audit(db, { userId: me.id, action: 'mcp.token', entity: 'mcp', entityId: id, after: { name } });
      return { id, token };
    },
  };

  return { handle, routes: apiRoutes, tools: TOOLS };
}
