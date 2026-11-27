// הרשאות בשלוש שכבות: תפקיד (ברירת מחדל) → היקף (קבוצות / כיתות) → חריגים אישיים.
// כל בדיקה נעשית בשרת. הממשק רק מסתיר כפתורים.

export const PERMISSIONS = [
  'users.create', 'users.manage', 'settings.manage',
  'students.view_full', 'students.edit',
  'attendance.mark', 'attendance.fix_past',
  'attendance.sms',                  // רישום נוכחות מרשימת שמות בסמס או בוואטסאפ (ברירת מחדל: משגיחים ומעלה; לרושם רק אם האדמין הוסיף)
  'approvals.create',
  'documents.external', 'documents.internal',
  'grades.manage', 'messages.send', 'correspondence.view',
  'export', 'audit.view',
  'classification.change',   // שינוי סיווג של שדה או הערה (פנימי / חיצוני)
  'devices.manage',
  'mail.view', 'mail.send',          // תיבת המייל של ההנהלה
  'sms.inbox',                       // שיחות סמס נכנסות
  'smart.view', 'smart.manage',      // מעקב מכשירים חכמים
  'ai.use',                          // עוזר הבינה המלאכותית
  'ai.connect',                      // חיבור עוזרי AI חיצוניים (Claude, ChatGPT) לחשבון, בפרוטוקול MCP
  'ai.history_all',                  // צפייה בהיסטוריית השיחות עם עוזר ה־AI של כל המשתמשים (כל אחד רואה תמיד את שלו)
  'lists.manage',                    // רשימות: פנימיות וכדומה
  'ui.defaults',                     // קביעת ברירות מחדל של תצוגה לכל המשתמשים
  'declaration.manage',              // registrar declaration: settings, viewing signatures, marks per registrar
  'events.manage',                   // meetings and exams: create, edit invitees, grades and scanned exams (attendance at them needs only attendance.mark)
  'groups.settings',                 // הגדרות לקבוצות שלו: חובת הצהרה, חלון רישום, מתי איחור, מתי התקיים רישום
  'students.create',                 // הוספת תלמידים (טופס, ייבוא, עוזר)
  'students.delete',                 // מחיקת תלמיד לסל המחזור (שחזור ומחיקה לצמיתות: רק אדמין)
  'notes.add',                       // הוספת הערה לתיק התלמיד (גם בלי עריכת פרטי התלמיד)
  'notes.view_internal',             // צפייה בהערות הפנימיות בתיק
  'notes.view_external',             // צפייה בהערות החיצוניות בתיק
  'tracking.manage',                 // round 10: see and edit every user's tracking lists, and create lists for the mashgichim
  // round 12, new-students admission. By default only admin and manager; a mashgiach gets what the manager gives him (e.g. grading only)
  'admissions.view',                 // קבלת תלמידים: צפייה במועמדים ובתיקים שלהם
  'admissions.manage',               // קבלת תלמידים: הכל (החלטות, שלבים, טפסים, תכתובת, התאמות, המשרד הגשמי, הגדרות)
  'admissions.grade',                // קבלת תלמידים: קביעת דרגה למועמד (רואה את השאלון וההמלצה לצורך הדירוג)
];

const ALL = new Set(PERMISSIONS);
const without = (...p) => new Set(PERMISSIONS.filter(x => !p.includes(x)));

/** ברירות המחדל לכל תפקיד, לפי plan.md סעיף 3.3 */
export const ROLE_DEFAULTS = {
  admin: ALL,
  manager: ALL,                        // ההבדל היחיד מאדמין: לא יכול לערוך או למחוק אדמין; רק האדמין שולל ממנו הרשאות, וכל מה שיש לו הוא רשאי לתת
  // משגיח מוסיף רושמים (users.create), עם הרשאות ברירת המחדל של רושם בלבד: ראה addableRoles ו־canGrant למטה
  mashgiach: without('users.manage', 'settings.manage', 'documents.internal', 'audit.view', 'classification.change', 'devices.manage',
    'lists.manage', 'ui.defaults', 'mail.send', 'ai.history_all', 'tracking.manage', 'admissions.view', 'admissions.manage', 'admissions.grade'),
  // רב כיתה ומשגיח הם תפקיד אחד ("משגיח / רב כיתה", סבב 9). rav_kita נשאר רק לתאימות לאחור, עם אותן הרשאות.
  rav_kita: null,
  registrar: new Set(['attendance.mark']),   // קבוע: אף אחד לא מוסיף לרושם הרשאה (ראה can ו־REGISTRAR_ONLY)
  // קריאה בלבד: רואה, ולא משנה שום נתון שנשמר במערכת. מותר כברירת מחדל: הוספת הערה לתיק וקריאת ההערות (פנימיות וחיצוניות).
  // כל הרשאה אפשר לשלול במפורש (גם את שלוש אלה), וכל הרשאת כתיבה אחרת ניתנת רק במפורש על ידי המנהל. האכיפה: src/readonly.mjs.
  readonly: new Set(['students.view_full', 'notes.add', 'notes.view_internal', 'notes.view_external', 'documents.external', 'correspondence.view', 'ai.use']),
};
ROLE_DEFAULTS.rav_kita = ROLE_DEFAULTS.mashgiach;

/**
 * אילו תפקידים כל תפקיד רשאי להוסיף ולנהל, כברירת מחדל. לכל משתמש אפשר לקבוע אחרת (users.add_roles).
 * משגיח: רושמים בלבד. מנהל: הכל חוץ מאדמין. אדמין: הכל.
 */
export const ADD_ROLE_DEFAULTS = {
  admin: ['admin', 'manager', 'mashgiach', 'registrar', 'readonly'], manager: ['manager', 'mashgiach', 'registrar', 'readonly'],
  mashgiach: ['registrar'], rav_kita: ['registrar'], registrar: [], readonly: [],
};
/** האם כל הרשאות ברירת המחדל של התפקיד נמצאות אצל מי ש־has מתאר */
export const roleFits = (role, has) => [...(ROLE_DEFAULTS[role] ?? [])].every(p => has(p));
/** התפקידים שהמשתמש רשאי להוסיף ולנהל (רק למי שיש לו "הוספת משתמשים" או "ניהול משתמשים"). אדמין מוסיף רק אדמין. */
export function addableRoles(principal) {
  if (!principal || !(can(principal, 'users.create') || can(principal, 'users.manage'))) return [];
  // round 15: a mashgiach opens registrars only, whatever was set for him; a registrar opens nobody
  const fixed = ['mashgiach', 'rav_kita'].includes(principal.role) ? ['registrar'] : principal.role === 'registrar' ? [] : null;
  const list = fixed ?? (Array.isArray(principal.addRoles) ? principal.addRoles : ADD_ROLE_DEFAULTS[principal.role] ?? []);
  // מי שרק מוסיף משתמשים (בלי "ניהול משתמשים") לא מוסיף תפקיד שיש בו הרשאה שאין לו בעצמו: גם תפקיד הוא הרשאות
  const fits = r => can(principal, 'users.manage') || roleFits(r, p => can(principal, p));
  return [...new Set(list)].filter(r => ROLE_DEFAULTS[r] && r !== 'rav_kita' && (r !== 'admin' || principal.role === 'admin') && fits(r));
}
/**
 * האם המשתמש מוסמך לתת (או לשלול) את ההרשאה למשתמש אחר. אף אחד לא נותן הרשאה שאין לו בעצמו.
 * ברירת המחדל: אדמין הכל; מנהל כל הרשאה שיש לו; כל השאר כלום, אלא אם הוסמכו במפורש (users.grant_permissions).
 */
export function canGrant(principal, permission) {
  if (!principal) return false;
  if (principal.role === 'admin') return true;
  if (!can(principal, permission)) return false;
  // round 15: a manager may give every permission he holds (only the admin takes permissions away from a manager)
  if (principal.role === 'manager') return true;
  return Array.isArray(principal.grantPermissions) ? principal.grantPermissions.includes(permission) : false;
}

/**
 * תפקידים שברירת המחדל שלהם היא גישה רק לקבוצות או לכיתות שהוגדרו להם.
 * לכל משתמש, בכל תפקיד, אפשר לקבוע אחרת (users.scope_all): למשל משגיח שרואה רק קבוצה אחת.
 */
// round 22 (test report, finding 4): a new mashgiach opens limited to his groups (closed by default, open only when chosen).
// Users saved before keep what they had: migration 051 wrote their scope_all explicitly.
export const SCOPED_ROLES = new Set(['rav_kita', 'mashgiach', 'registrar']);

/**
 * @typedef {object} Principal
 * @property {string} id
 * @property {keyof ROLE_DEFAULTS} role
 * @property {Map<string, boolean>} [overrides]           permission -> granted
 * @property {{ groups: Set<string>, classes: Set<string> }} [scopes]
 * @property {Map<string, boolean>} [studentOverrides]    studentId -> allowed
 */

/** הרשאה שנובעת מהרשאה רחבה יותר, כל עוד לא נשללה במפורש: מי שעורך פרטי תלמיד רשאי גם להוסיף הערה */
const IMPLIED = { 'notes.add': 'students.edit' };

/** what a read-only user was explicitly allowed to change (for the AI assistant's instructions), in words */
const READONLY_GRANT_WORDS = { 'messages.send': 'שליחת הודעות', 'mail.send': 'שליחת מייל', 'approvals.create': 'אישורים', 'attendance.mark': 'רישום נוכחות', 'attendance.fix_past': 'תיקון רישום', 'students.edit': 'עריכת פרטי תלמידים', 'events.manage': 'אסיפות ואירועים', 'grades.manage': 'ציונים' };
export function readonlyGrants(principal) {
  if (principal?.role !== 'readonly') return [];
  return Object.entries(READONLY_GRANT_WORDS).filter(([perm]) => can(principal, perm)).map(([, word]) => word);
}

/**
 * Round 15, the user's rule: a registrar marks attendance during the seder and nothing else, and nobody (not even the admin) can
 * give him more. He signs in with a registrar code of 4-6 digits, which is easy to guess, so his account must stay this small.
 */
export const REGISTRAR_ONLY = Object.freeze(['attendance.mark']);
/**
 * Round 22, the Google Play reviewer account (src/play-reviewer.mjs): it reads its test group and nothing else, whatever role,
 * exceptions or scope were saved for it. No AI, no MCP, no notes, no messages, no management, no change of any data.
 */
export const REVIEWER_ONLY = Object.freeze(['students.view_full']);

export function can(principal, permission) {
  if (!principal) return false;
  if (principal.reviewer) return REVIEWER_ONLY.includes(permission);
  if (principal.role === 'registrar') return REGISTRAR_ONLY.includes(permission);
  const o = principal.overrides?.get(permission);
  if (o !== undefined) return o;
  if (ROLE_DEFAULTS[principal.role]?.has(permission)) return true;
  return IMPLIED[permission] ? can(principal, IMPLIED[permission]) : false;
}

/** משתמש "קריאה בלבד" */
export const isReadOnly = principal => principal?.role === 'readonly';

/**
 * האם המשתמש רשאי לגשת לתלמיד מסוים.
 * @param {Principal} principal
 * @param {{ id: string, groupId: string|null, classIds?: string[] }} student
 */
export function canAccessStudent(principal, student) {
  if (!principal) return false;
  // round 22: the reviewer account sees only the students of its test group (no personal exception, no class, no "all students")
  if (principal.reviewer) return !!student.groupId && !!principal.scopes?.groups?.has(student.groupId);
  const so = principal.studentOverrides?.get(student.id);
  if (so !== undefined) return so;
  if (principal.scopeAll ?? !SCOPED_ROLES.has(principal.role)) return true;
  const scopes = principal.scopes ?? { groups: new Set(), classes: new Set() };
  return (student.classIds ?? []).some(c => scopes.classes.has(c)) || (!!student.groupId && scopes.groups.has(student.groupId));
}

/**
 * חלון הרישום של סדר: מתחילת הסדר עד X דקות אחרי סופו, או עד X דקות מתחילתו.
 * @param {{ startsAt: Date, endsAt: Date }} slotTimes
 * @param {{ mode: 'after_end'|'from_start', minutes: number }} windowSetting
 */
export function registrationWindow(slotTimes, windowSetting = { mode: 'after_end', minutes: 10 }) {
  const closes = windowSetting.mode === 'from_start'
    ? new Date(slotTimes.startsAt.getTime() + windowSetting.minutes * 60_000)
    : new Date(slotTimes.endsAt.getTime() + windowSetting.minutes * 60_000);
  return { opens: slotTimes.startsAt, closes };
}

/**
 * חלון הרישום שחל על סדר וקבוצה מסוימים. rules: [{ sederId: '*'|id, groupId: '*'|id, mode, minutes }].
 * הכלל המדויק ביותר קובע: סדר+קבוצה, אחר כך סדר (כל הקבוצות), אחר כך קבוצה (כל הסדרים), ואחרון ההגדרה הכללית.
 */
export function windowFor(rules, fallback, sederId, groupId) {
  const list = Array.isArray(rules) ? rules : [];
  const hit = list.find(r => r.sederId === sederId && r.groupId === groupId) ?? list.find(r => r.sederId === sederId && r.groupId === '*')
    ?? list.find(r => r.sederId === '*' && r.groupId === groupId);
  return hit ? { mode: hit.mode, minutes: hit.minutes } : (fallback ?? { mode: 'after_end', minutes: 10 });
}

/** האם מותר לרשום בזמן נתון: רושם רק בחלון; מי שיש לו תיקון סדרים קודמים, תמיד. */
export function canMarkAt(principal, at, window) {
  if (!can(principal, 'attendance.mark')) return false;
  if (can(principal, 'attendance.fix_past')) return true;
  return at >= window.opens && at <= window.closes;
}
