// משתמש "קריאה בלבד": רואה, ולא משנה שום נתון שנשמר במערכת, חוץ ממה שהותר לו במפורש.
//
// האכיפה כאן, בשכבה אחת שעוטפת את כל נתיבי הכתיבה (POST) של השרת. המסכים, העוזר הפנימי (הצעות שמאושרות דרך ‎/api/ai/action)
// וחיבורי Claude / ChatGPT (‎/mcp) קוראים לאותם נתיבים, ולכן כולם עוברים כאן. נתיב כתיבה חדש שעוד לא סווג: חסום כברירת מחדל.
//
// מה מותר:
// - הוספת הערה לתיק (notes.add, ברירת מחדל של התפקיד; אפשר לשלול).
// - כל הרשאת כתיבה שהמנהל נתן לו במפורש (למשל students.edit): הנתיבים שלה נפתחים.
// - דברים אישיים שלא משנים נתונים של אחרים: החשבון שלו (סיסמה, מפתחות גישה, חיבורים), העדפות תצוגה, לוח הבקרה שלו,
//   תצוגות שמורות פרטיות, ושיחות עם העוזר.
// - משימות ותזכורות לעצמו בלבד, והתראות קבועות שנשלחות רק אליו (לכתובות ולמספרים שלו).
import { can, isReadOnly } from './permissions.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status, reason: 'read-only' });
export const READONLY_MESSAGE = 'החשבון שלך מוגדר "קריאה בלבד": אין לו הרשאה לשנות נתונים במערכת. אם צריך, מנהל המערכת יכול לתת הרשאה מפורשת.';

/** נתיבים אישיים: לא משנים נתונים של אחרים (או שהנתיב עצמו בודק הרשאה לכל מה שאינו אישי) */
const PERSONAL = new Set([
  'POST /api/login/password', 'POST /api/login/code/request', 'POST /api/login/code/verify', 'POST /api/logout', 'POST /api/password/change',
  'POST /api/passkeys/login/options', 'POST /api/passkeys/login/verify', 'POST /api/passkeys/register/options', 'POST /api/passkeys/register/verify',
  'POST /api/passkeys/rename', 'POST /api/passkeys/remove', 'POST /api/sessions/end', 'POST /api/sessions/end-others',
  'POST /api/marks', 'POST /api/marks/confirm',                          // נבדקים לפי חתימת מכשיר והרשאת רישום, לא לפי החיבור
  'POST /api/prefs', 'POST /api/dashboard/layout',                       // "ברירת מחדל לכולם" דורשת ui.defaults (נבדק בנתיב)
  'POST /api/views', 'POST /api/views/delete',                           // שיתוף תצוגה דורש ui.defaults (נבדק בנתיב)
  'POST /api/ai/chat', 'POST /api/ai/stop', 'POST /api/ai/conversation/delete', 'POST /api/ai/draft',
  'POST /api/ai/action',                                                 // הביצוע עצמו עובר שוב דרך השומר הזה, בנתיב של הפעולה
  'POST /api/filters/match', 'POST /api/messages/preview', 'POST /api/messages/recipients', 'POST /api/events/preview',   // חישוב בלבד
  'POST /api/oauth/approve', 'POST /api/mcp/token', 'POST /api/mcp/revoke',                                            // דורשים ai.connect (נבדק בנתיב)
  'POST /api/reminders/done', 'POST /api/reminders/status', 'POST /api/reminders/cancel', 'POST /api/reminders/seen', 'POST /api/reminders/snooze',
  'POST /api/reminders/rules/delete', 'POST /api/reminders/rules/run',  // רק שלו (נבדק בנתיב)
  'POST /api/mail/remind/done',
  // הודעות מתוזמנות (src/send-queue.mjs): הנתיב בודק שהיא שלו (או אדמין ומנהל), והשליחה עצמה עוברת שוב כאן בנתיב של הערוץ
  'POST /api/scheduled-sends', 'POST /api/scheduled-sends/update', 'POST /api/scheduled-sends/cancel', 'POST /api/scheduled-sends/send-now', 'POST /api/scheduled-sends/duplicate',
  // האזור האישי: "תצוגה כהורה" רק מציגה (הנתיב בודק גישה לתיקים וכניסת צוות), ותצוגה מקדימה של קהל היא חישוב בלבד
  'POST /api/portal/preview-link', 'POST /api/portal/messages/preview',
]);

/** נתיבים שנפתחים רק עם הרשאת כתיבה מפורשת. לפי סדר: הקידומת הארוכה ביותר שמתאימה. */
const BY_PERMISSION = [
  ['POST /api/student/note/classify', 'classification.change'],
  ['POST /api/student/note', 'notes.add'],
  ['POST /api/student/', 'students.edit'], ['POST /api/family/', 'students.edit'], ['POST /api/documents/', 'students.edit'],
  ['POST /api/approvals', 'approvals.create'],
  ['POST /api/attendance/set', 'attendance.fix_past'],
  ['POST /api/declaration/settings', 'declaration.manage'], ['POST /api/declaration/waive', 'declaration.manage'], ['POST /api/declaration', 'attendance.mark'],
  ['POST /api/devices/enroll', 'attendance.mark'], ['POST /api/devices/', 'devices.manage'],
  ['POST /api/events/mark', 'attendance.mark'], ['POST /api/events/', 'events.manage'],
  ['POST /api/messages/', 'messages.send'], ['POST /api/message-templates', 'messages.send'], ['POST /api/summons/', 'messages.send'],
  ['POST /api/wa/send', 'messages.send'], ['POST /api/sms/reply', 'messages.send'], ['POST /api/sms/mark', 'messages.send'],
  ['POST /api/mail/', 'mail.send'],
  ['POST /api/users/', 'users.manage'],
  ['POST /api/smart/', 'smart.manage'],
  ['POST /api/group-settings/', 'groups.settings'],
  ['POST /api/dorms/', 'lists.manage'],
  ['POST /api/export/sheets', 'export'], ['POST /api/sheets/', 'export'],
  ['POST /api/settings/', 'settings.manage'], ['POST /api/features', 'settings.manage'], ['POST /api/sync/', 'settings.manage'], ['POST /api/wa/', 'settings.manage'],
  ['POST /api/bot/', 'settings.manage'], ['POST /api/live-sheet/', 'settings.manage'], ['POST /api/integrations/', 'settings.manage'], ['POST /api/evant/', 'settings.manage'],
  ['POST /api/ai/settings', 'settings.manage'], ['POST /api/ai/style', 'settings.manage'], ['POST /api/sms/israel/', 'settings.manage'],
  ['POST /api/scheduled-sends/settings', 'settings.manage'], ['POST /api/scheduled-sends/tick', 'settings.manage'],
  // round 12, admissions: grading opens with the grading permission; everything else only with full management
  ['POST /api/admissions/grade', 'admissions.grade'], ['POST /api/admissions/', 'admissions.manage'],
  ['POST /api/portal/messages/', 'messages.send'], ['POST /api/portal/edits/', 'students.edit'], ['POST /api/portal/', 'settings.manage'],
];

const permissionFor = key => BY_PERMISSION.filter(([prefix]) => key === prefix || key.startsWith(prefix)).sort((a, b) => b[0].length - a[0].length)[0]?.[1] ?? null;

const READONLY_WHO = 'משתמש "קריאה בלבד"';
async function myAddresses(db, me) {
  const u = (await db.query('SELECT email, phone, extra_emails, extra_phones FROM users WHERE id = $1', [me.id])).rows[0] ?? {};
  return new Set([u.email, u.phone, ...(u.extra_emails ?? []), ...(u.extra_phones ?? [])].filter(Boolean).map(x => String(x).toLowerCase()));
}
const digitsOf = v => String(v ?? '').replace(/[^\d+]/g, '');

/** כתובות היעד של תזכורת או התראה: רק המייל והטלפונים של המשתמש עצמו */
async function onlyMyTargets(db, me, targets, who = READONLY_WHO) {
  if (!targets || typeof targets !== 'object') return;
  const mine = await myAddresses(db, me);
  const mineDigits = new Set([...mine].map(digitsOf).filter(d => d.length > 6).map(d => d.replace(/^\+/, '')));
  for (const list of Object.values(targets)) {
    for (const raw of (Array.isArray(list) ? list : String(list ?? '').split(/[,;\s]+/)).map(x => String(x).trim()).filter(Boolean)) {
      const v = raw.toLowerCase();
      const d = digitsOf(raw).replace(/^\+/, '');
      if (!(mine.has(v) || (d.length > 6 && [...mineDigits].some(m => m.endsWith(d.slice(-9)) || d.endsWith(m.slice(-9)))))) {
        throw fail(403, `${who} יכול לשלוח תזכורות והתראות רק לעצמו (למייל ולטלפון שלו).`);
      }
    }
  }
}

/** בדיקות של נתיבים אישיים שיכולים לפנות גם לאחרים */
const SELF_ONLY = {
  'POST /api/reminders': async (db, me, body, who = READONLY_WHO) => {
    if (body.assignee && body.assignee !== me.id) throw fail(403, `${who} יכול ליצור משימות רק לעצמו.`);
    if (body.id != null && Number.isInteger(Number(body.id))) {
      const r = (await db.query('SELECT user_id FROM reminders WHERE id = $1', [Number(body.id)])).rows[0];
      if (r && r.user_id !== me.id) throw fail(403, `${who} יכול לשנות רק משימות ותזכורות שלו.`);
    }
    await onlyMyTargets(db, me, body.targets, who);
  },
  'POST /api/reminders/rules': async (db, me, body, who = READONLY_WHO) => { await onlyMyTargets(db, me, body.targets, who); },
  'POST /api/mail/remind': async (db, me, body, who = READONLY_WHO) => { await onlyMyTargets(db, me, body.targets, who); },   // תזכורת על מייל: לעצמו (הנתיב דורש mail.view)
};

/**
 * רושם (כל מי שלא רואה פרטי תלמידים): הכלים האישיים רק לעצמו. בלי זה רושם יכול היה להטיל משימות על אנשי צוות,
 * ולשלוח "תזכורת" מהמערכת לכל כתובת מייל או מספר טלפון.
 */
export const selfOnlyUser = me => !!me && !isReadOnly(me) && !can(me, 'students.view_full');
export async function checkSelfOnly(db, me, key, body = {}) {
  if (!selfOnlyUser(me) || !SELF_ONLY[key]) return;
  return SELF_ONLY[key](db, me, body ?? {}, 'רושם');
}

/** האם מותר למשתמש לקריאה בלבד להפעיל את הנתיב. זורק שגיאה 403 עם הסבר בעברית אם לא. */
export async function checkReadOnly(db, me, key, body = {}) {
  if (!isReadOnly(me) || !key.startsWith('POST ')) return;
  if (SELF_ONLY[key]) return SELF_ONLY[key](db, me, body ?? {});
  if (PERSONAL.has(key)) return;
  const perm = permissionFor(key);
  if (perm && can(me, perm)) return;
  throw fail(403, READONLY_MESSAGE);
}

/** עוטף את כל נתיבי הכתיבה במקום (גם נתיבים שנוספו על ידי מודולים אחרים), כך שכל מי שקורא ל־routes[key] עובר בבדיקה */
export function guardReadOnly(routes, db) {
  for (const key of Object.keys(routes)) {
    if (!key.startsWith('POST ') || routes[key].__readonlyGuard) continue;
    const inner = routes[key];
    const wrapped = async ctx => { await checkReadOnly(db, ctx?.me, key, ctx?.body); await checkSelfOnly(db, ctx?.me, key, ctx?.body); return inner(ctx); };
    wrapped.__readonlyGuard = true;
    routes[key] = wrapped;
  }
  return routes;
}
