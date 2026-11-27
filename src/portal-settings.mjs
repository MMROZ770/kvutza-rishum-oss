// ההגדרות של האזור האישי להורים (ההגדרה portal בטבלת settings). האדמין שולט מכאן בכל מה שהאזור האישי עושה:
// האם הוא פתוח, מה מוצג בו, מה מותר לערוך, התראות ואנשי קשר. האזור האישי עצמו רק קורא את ההגדרות.
//
// שני כללים:
// - קריאה (cleanPortalSettings): סלחנית. ערך שמור שאינו תקין מקבל את ברירת המחדל, כדי שהאזור האישי לא ייפול בגלל שורה ישנה.
// - שמירה (savePortalSettings): קפדנית. ערך שאינו תקין או שמחוץ לטווח נדחה עם הסבר (400), והערך הקודם נשאר. שום דבר לא מוחלף בשקט.
import { audit, getSetting } from './store.mjs';
import { intlPhone, validEmail } from './phones.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });

// round 16: four states. The stored value 'closed' keeps its old meaning (staff only), so an older portal app never reads it the other
// way round; the new closed state (nobody enters, the closed text is shown) is 'maintenance'.
export const OPEN_STATES = { maintenance: 'סגור (רק מי שנבחר במפורש)', closed: 'צוות בלבד (לבדיקות)', pilot: 'פיילוט (הצוות ומי שברשימה)', open: 'פתוח לכל ההורים והתלמידים' };
/** no family enters (and, in maintenance, nobody at all) */
export const portalShut = settings => settings.open === 'closed' || settings.open === 'maintenance';
// round 21 (the user's comments on the settings review): late, external notes and what a student sees are no longer switches
// The switch "אישורים" (show.approvals) is gone from the screen, the assistant and the connector (the user, 2026-11-23): an approval
// reaches the portal only as "אישור" in its seder, whatever it holds. Its stored value stays.
// The switch "איחורים" (show.late, fixed off since round 21) is gone the same way (the user, calc-line round): parents and students
// are blind to lates, and no code that serves them reads it. A save that holds either is not refused: the field is ignored (checkedPatch).
export const SECTIONS = { attendance: 'נוכחות', grades: 'ציונים ומבחנים', documents: 'מסמכים', details: 'פרטי התלמיד וההורים', photo: 'תמונת התלמיד', contacts: 'אנשי קשר' };
/** מה עוד כל מתג של "מה מוצג" מכבה (שורה מתחת למתג במסך) */
export const SECTION_HINTS = {
  attendance: 'כבוי: גם הסיכום התקופתי לא נשלח, ולשונית ההתראות נעלמת.',
  grades: 'כבוי: גם המבחנים הסרוקים נעלמים, גם מלשונית המסמכים.',
  documents: 'כבוי: מבחן סרוק עדיין מוצג בלשונית הציונים, אם הציונים דלוקים.',
  details: 'כבוי: גם עריכת הפרטים נסגרת.',
  photo: 'כבוי: התמונה לא מוצגת, ואי אפשר להעלות תמונה.',
  contacts: 'בלי אנשי קשר ברשימה (למטה) הלשונית לא מוצגת בכל מקרה.',
};
export const FREQUENCIES = { off: 'בלי התראות', daily: 'כל יום', weekly: 'פעם בשבוע', monthly: 'פעם בחודש' };
export const CHANNELS = { email: 'מייל', whatsapp: 'וואטסאפ' };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PHOTO_MODES = ['auto', 'review', 'off'];
/** אורך התפקיד של איש קשר: שורה או שתיים גם בטלפון צר */
export const CONTACT_ROLE_MAX = 60;
const PILOT_MAX = 500, CONTACTS_MAX = 80, CLOSED_TEXT_MAX = 300, GROUPS_MAX = 50;
/** כמה שורות במחיקה שממתינה לאישור: some = שם, מייל, או שתי מחיקות בבת אחת · all = כל מחיקה · none = אף מחיקה */
export const CLEARS_WAIT = { some: 'שם, מייל, או שתי מחיקות בבת אחת', all: 'כל מחיקה של טלפון, שם, מייל או כתובת', none: 'שום מחיקה (הכל נשמר מיד)' };
const RATE = [1, 60];                          // מיילים בדקה בסיכומים (Gmail מרשה 60 בדקה ו־2,000 ביום)
const STUDENTS_MAX = 2000;
/** שם של חשבון מייל מחובר בשרת (RISHUM_GOOGLE_<שם>_JSON); ריק = תיבת ההנהלה */
const ACCOUNT = /^[a-z][a-z0-9_]{0,29}$/;

export const PORTAL_DEFAULTS = Object.freeze({
  open: 'closed',
  pilot: [],                                   // מיילים (או טלפונים של תלמידים) שנכנסים בזמן הפיילוט
  closedText: '',                              // נוסח שמוצג במסך הכניסה כשהאזור האישי סגור
  url: 'https://parents.school.example',           // הכתובת של האזור האישי (לקישורים בהודעות ול"תצוגה כהורה")
  // late: the removed switch "איחורים" (stored, never read: a late is presence to parents and students). notes: הערות חיצוניות.
  // studentGrades / studentDocuments: מה תלמיד שנכנס בעצמו רואה (בנוסף ל־grades / documents).
  // publishHour: מאיזו שעה (שעון ניו יורק) ההורים רואים את הרישום של אותו יום (עד אז המשגיח עוד מאשר); 0 עד 23.
  show: { attendance: true, approvals: true, grades: true, documents: true, details: true, photo: true, contacts: true, late: false, notes: false, studentGrades: true, studentDocuments: true, publishHour: 23 },
  // sms: כניסת תלמיד בקוד בסמס (כבויה עד שבודקים את הטלפונים ויש מגבלה יומית למספר). staff, staffCode: כניסת אנשי צוות.
  // parentsOffGroups: קבוצות שההורים של התלמידים בהן לא נכנסים (התלמיד עצמו נכנס), כמו "בוגרי קבוצה" באזור האישי הישן.
  // suspended: no longer a choice (task 4.4, R1): a suspended student and his parents never enter; a stored value stays and is not read (REMOVED_LOGIN). parentsAllowedStudents: תלמידים בקבוצה סגורה להורים שההורים שלהם בכל זאת נכנסים.
  // botFallback: מי שבדיקת "אני לא רובוט" לא נטענת אצלו (סינון אינטרנט, למשל נטפרי או רימון) נכנס בלעדיה, עם מגבלות קשוחות יותר.
  // extraContacts: גם הטלפונים והמיילים הנוספים בכרטיס (פלאפון נוסף, טלפון נוסף של ההורים) פותחים כניסה לבעליהם.
  // parentPhones: הורה נכנס בקוד בסמס לטלפון שלו שבכרטיס (כשהכניסה בסמס דלוקה).
  login: { sms: false, staff: true, staffCode: false, parentsOffGroups: [], suspended: false, parentsAllowedStudents: [], botFallback: true, extraContacts: true, parentPhones: true },
  // round 22: all of edit is fixed (FIXED_SETTINGS.edit), and src/portal-profile.mjs does not read it: parents and students only
  // fill in what is missing, at once, and a photo only when there is none. notifyEmail: where an old waiting edit is reported.
  edit: { parents: true, students: true, photo: 'auto', notifyEmail: 'hanhala@school.example', signinWaits: false, allowShared: true, clearsWait: 'some' },
  // round 22: no "requests" (requests for approval from the portal are gone, docs/decisions.md); a stored value is not read, and a save keeps it (KEPT_REMOVED)
  // הסיכומים כבויים לגמרי עד שהאדמין מדליק. ברירת המחדל: שבועי, יום ראשון 07:00 שעון ניו יורק, על השבוע שעבר.
  // ratePerMinute: מיילים בדקה. copyToStudent: עותק לתלמיד במייל. requireApproval: העבודה מכינה את השבוע ומחכה לאישור במסך.
  // onlySignedIn: ברירת המחדל רק לכתובת שכבר נכנסה. senderAccount: מאיזה חשבון יוצאים (ריק = תיבת ההנהלה).
  notifications: { enabled: false, defaultFrequency: 'weekly', defaultTime: '07:00', defaultWeekday: 0, email: true, whatsapp: true, senderAccount: '',
    // paper: a4 / letter (ברירת המחדל של כל סיכום). studentToParents: תלמיד יכול לבחור שהסיכום שלו יישלח גם להורים.
    ratePerMinute: 20, copyToStudent: true, requireApproval: true, onlySignedIn: true, paper: 'a4', studentToParents: true },
  contacts: [],                                // [{ name, role, phone, whatsapp, email, groups, classes }]; groups/classes empty = shown to every family
  contactsMashgiach: false,                    // להציג בראש אנשי הקשר את המשגיחים של הקבוצה של התלמיד
  closedAllow: [],                             // round 21: מי בכל זאת נכנס כשהאזור האישי "סגור" (מיילים או טלפונים, כמו הפיילוט)
});

/**
 * round 21: settings that are no longer choices (the user's comments on the settings review). They keep their place in the
 * settings object, so every reader stays as it is, but they always hold this value: a stored value is not read, and saving
 * another value is refused.
 * - late as presence; external notes always (to the parents and the student; the two kinds of notes stay); a student sees
 *   exams and documents as his parents do;
 * - staff sign in (also with a code), the extra phones and e-mails and the parents' phones open sign-in; no way around the bot
 *   check (it is one a filtered line does not block);
 * - details: only adding what is missing, at once, with nothing waiting (no change, no deletion through the site); round 22: with
 *   no switch either (parents, students, the photo mode), and a photo only when there is none (src/portal-profile.mjs);
 * - the summaries go out from hanhala@school.example; the group's mashgiachs are not put first.
 * Task 4.4 (R1): login.suspended is not here but in REMOVED_LOGIN: a suspended student and his parents have no access at all,
 * whatever is stored, and the stored value stays as it was (src/portal-core.mjs does not read it).
 */
export const FIXED_SETTINGS = Object.freeze({
  show: { late: false, notes: true, studentGrades: true, studentDocuments: true },
  login: { staff: true, staffCode: true, botFallback: false, extraContacts: true, parentPhones: true },
  edit: { parents: true, students: true, photo: 'auto', signinWaits: false, allowShared: true, clearsWait: 'none', notifyEmail: 'hanhala@school.example' },
  notifications: { senderAccount: '' },
  contactsMashgiach: false,
});
const fixedValue = (group, key) => (key == null ? FIXED_SETTINGS[group] : FIXED_SETTINGS[group]?.[key]);
const isFixed = (group, key) => (key == null ? Object.hasOwn(FIXED_SETTINGS, group) && typeof FIXED_SETTINGS[group] !== 'object' : Object.hasOwn(FIXED_SETTINGS[group] ?? {}, key));

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const int = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const email = (v, d) => { const t = String(v ?? '').trim().toLowerCase(); return validEmail(t) ? t : d; };

/**
 * מייל (באותיות קטנות) או טלפון של תלמיד (ספרות), כפי שהם נשמרים ברשימת הפיילוט ובחסימות. null כשלא תקין.
 * round 22: the digits of a foreign number without its + (as the student card and the list of blocks send them, e.g. 447700900123)
 * are read as that number, so it can be blocked and released from the screen; the key is the same digits as before.
 */
export function viewerKey(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  if (!t) return null;
  if (t.includes('@')) return validEmail(t) ? t : null;
  const p = intlPhone(t) ?? (/^[\d\s().-]+$/.test(t) ? intlPhone(`+${t.replace(/\D/g, '')}`) : null);
  if (!p) return null;
  const digits = p.replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

/** הכתובת של האזור האישי: רק https (או המחשב המקומי, לבדיקות). מחזיר את המקור בלבד, או null. */
function siteOrigin(raw) {
  try { const u = new URL(String(raw ?? '')); return u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname) ? u.origin : null; } catch { return null; }
}

/** The show switches that are gone (their stored values stay): not shown to the staff, and ignored in a save */
const REMOVED_SHOW = new Set(['approvals', 'late']);
/**
 * Task 4.4 (R1): the login switch that is gone, "תלמיד מושהה וההורים שלו נכנסים". Its stored value stays as it was and nothing reads
 * it (a suspended student and his parents never enter); it is not shown to the staff or sent to the portal, and a save may not
 * turn it on (refused) and does not write it.
 */
export const REMOVED_LOGIN = new Set(['suspended']);
/** The settings as the screen, the assistant and the connector see them: without the removed switches show.approvals, show.late and login.suspended */
export function staffSettingsView(settings) {
  const show = Object.fromEntries(Object.entries(settings.show ?? {}).filter(([k]) => !REMOVED_SHOW.has(k)));
  const login = Object.fromEntries(Object.entries(settings.login ?? {}).filter(([k]) => !REMOVED_LOGIN.has(k)));
  return { ...settings, show, login };
}

/** הגדרות תקינות מתוך מה שנשמר: כל שדה חסר או לא תקין מקבל את ברירת המחדל (קריאה בלבד; השמירה בודקת בעצמה) */
export function cleanPortalSettings(raw) {
  return withFixed(readSettings(raw));
}
/** the fixed settings over what was read */
function withFixed(v) {
  for (const [group, value] of Object.entries(FIXED_SETTINGS)) {
    if (value && typeof value === 'object') v[group] = { ...v[group], ...value };
    else v[group] = value;
  }
  return v;
}
function readSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const d = PORTAL_DEFAULTS;
  const sub = (key, fn) => fn(s[key] && typeof s[key] === 'object' ? s[key] : {}, d[key]);
  return {
    open: Object.hasOwn(OPEN_STATES, s.open) ? s.open : d.open,
    pilot: [...new Set((Array.isArray(s.pilot) ? s.pilot : []).map(viewerKey).filter(Boolean))].slice(0, PILOT_MAX),
    closedAllow: [...new Set((Array.isArray(s.closedAllow) ? s.closedAllow : []).map(viewerKey).filter(Boolean))].slice(0, PILOT_MAX),
    closedText: text(s.closedText, CLOSED_TEXT_MAX),
    url: siteOrigin(s.url ?? d.url) ?? d.url,
    show: sub('show', (v, dv) => Object.fromEntries(Object.keys(dv).map(k => [k, k === 'publishHour' ? (v[k] == null || v[k] === '' ? dv[k] : int(v[k], dv[k], 0, 23)) : bool(v[k], dv[k])]))),
    login: sub('login', (v, dv) => ({ sms: bool(v.sms, dv.sms), staff: bool(v.staff, dv.staff), staffCode: bool(v.staffCode, dv.staffCode),
      parentsOffGroups: [...new Set((Array.isArray(v.parentsOffGroups) ? v.parentsOffGroups : []).filter(g => typeof g === 'string' && g && g.length <= 80))].slice(0, GROUPS_MAX),
      suspended: bool(v.suspended, dv.suspended), botFallback: bool(v.botFallback, dv.botFallback), extraContacts: bool(v.extraContacts, dv.extraContacts), parentPhones: bool(v.parentPhones, dv.parentPhones),
      parentsAllowedStudents: [...new Set((Array.isArray(v.parentsAllowedStudents) ? v.parentsAllowedStudents : []).filter(x => typeof x === 'string' && x && x.length <= 80))].slice(0, STUDENTS_MAX) })),
    edit: sub('edit', (v, dv) => ({ parents: bool(v.parents, dv.parents), students: bool(v.students, dv.students), photo: PHOTO_MODES.includes(v.photo) ? v.photo : dv.photo,
      notifyEmail: email(v.notifyEmail, dv.notifyEmail), signinWaits: bool(v.signinWaits, dv.signinWaits), allowShared: bool(v.allowShared, dv.allowShared),
      clearsWait: Object.hasOwn(CLEARS_WAIT, v.clearsWait) ? v.clearsWait : dv.clearsWait })),
    notifications: sub('notifications', (v, dv) => ({ enabled: bool(v.enabled, dv.enabled), defaultFrequency: Object.hasOwn(FREQUENCIES, v.defaultFrequency) ? v.defaultFrequency : dv.defaultFrequency,
      defaultTime: TIME.test(v.defaultTime ?? '') ? v.defaultTime : dv.defaultTime, defaultWeekday: int(v.defaultWeekday, dv.defaultWeekday, 0, 5),
      email: bool(v.email, dv.email), whatsapp: bool(v.whatsapp, dv.whatsapp),
      senderAccount: typeof v.senderAccount === 'string' && ACCOUNT.test(v.senderAccount) ? v.senderAccount : dv.senderAccount,
      ratePerMinute: int(v.ratePerMinute, dv.ratePerMinute, ...RATE), copyToStudent: bool(v.copyToStudent, dv.copyToStudent), requireApproval: bool(v.requireApproval, dv.requireApproval),
      onlySignedIn: bool(v.onlySignedIn, dv.onlySignedIn), paper: ['a4', 'letter'].includes(v.paper) ? v.paper : dv.paper, studentToParents: bool(v.studentToParents, dv.studentToParents) })),
    contacts: (Array.isArray(s.contacts) ? s.contacts : []).map(c => {
      const o = c && typeof c === 'object' ? c : {};
      const phone = intlPhone(o.phone);
      const mail = String(o.email ?? '').trim().toLowerCase();
      return { name: text(o.name, 80), role: text(o.role, 120), phone: phone ?? null, whatsapp: !!phone && o.whatsapp === true, email: validEmail(mail) ? mail : null,
        groups: (Array.isArray(o.groups) ? o.groups : []).map(x => String(x ?? '').trim()).filter(x => /^[\w-]{1,80}$/.test(x)).slice(0, 50), classes: (Array.isArray(o.classes) ? o.classes : []).map(x => String(x ?? '').trim()).filter(x => /^[\w-]{1,80}$/.test(x)).slice(0, 50) };
    }).filter(c => c.name).slice(0, CONTACTS_MAX),
    contactsMashgiach: bool(s.contactsMashgiach, d.contactsMashgiach),
  };
}

// ===== בדיקת מה שנשלח לשמירה =====
const GROUP_LABEL = { show: 'מה מוצג', login: 'כניסה', edit: 'עריכת פרטים', notifications: 'סיכום נוכחות' };
const listed = items => items.slice(0, 8).map(x => `"${String(x).slice(0, 60)}"`).join(', ') + (items.length > 8 ? ` ועוד ${items.length - 8}` : '');

/** רשימת כתובות (מייל או טלפון של תלמיד) כפי שהן נשמרות. שורה שלא הובנה: 400 עם השורות עצמן. */
function viewerList(raw, name) {
  if (!Array.isArray(raw)) throw fail(400, `${name}: צריך רשימה של כתובות מייל (או טלפונים של תלמידים)`);
  const lines = raw.map(x => String(x ?? '').trim()).filter(Boolean);
  const bad = lines.filter(x => !viewerKey(x));
  if (bad.length) throw fail(400, `${name}: ${bad.length === 1 ? 'השורה הזו אינה' : 'השורות האלה אינן'} כתובת מייל או טלפון תקין: ${listed(bad)}. לא נשמר דבר.`);
  return [...new Set(lines.map(viewerKey))];
}

/**
 * מה שנשלח לשמירה, אחרי בדיקה: אובייקט באותו מבנה כמו ההגדרות, רק עם השדות שנשלחו. כל ערך שאינו תקין: 400.
 * pilotAdd / pilotRemove: הוספה והסרה של כתובות ברשימת הפיילוט, בלי לשלוח (ובלי לדרוס) את כל הרשימה.
 */
function checkedPatch(patch, before) {
  const out = {};
  const flags = (key, value, allowed) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(400, `${GROUP_LABEL[key]}: הערך לא תקין`);
    const o = {};
    for (const [k, v] of Object.entries(value)) {
      if (!Object.hasOwn(PORTAL_DEFAULTS[key], k)) throw fail(400, `${GROUP_LABEL[key]}: הגדרה לא מוכרת (${String(k).slice(0, 40)})`);
      // the removed switches "אישורים" and "איחורים" (calc-line round): whatever value is sent is ignored, and the stored value is not touched
      if (key === 'show' && REMOVED_SHOW.has(k)) continue;
      // task 4.4: "a suspended student and his parents enter" is no longer a choice: turning it on is refused, and the stored value is not touched
      if (key === 'login' && REMOVED_LOGIN.has(k)) {
        if (v !== false) throw fail(400, `${GROUP_LABEL[key]}: ההגדרה "${String(k).slice(0, 40)}" קבועה ואי אפשר לשנות אותה: תלמיד מושהה וההורים שלו לא נכנסים לאזור האישי.`);
        continue;
      }
      if (isFixed(key, k)) {
        if (JSON.stringify(v) !== JSON.stringify(fixedValue(key, k))) throw fail(400, `${GROUP_LABEL[key]}: ההגדרה "${String(k).slice(0, 40)}" קבועה ואי אפשר לשנות אותה.`);
        continue;
      }
      o[k] = allowed(k, v);
    }
    return o;
  };
  const onOff = (label, v) => { if (typeof v !== 'boolean') throw fail(400, `${label}: צריך לבחור דלוק או כבוי`); return v; };
  const address = (label, v) => { const t = String(v ?? '').trim().toLowerCase(); if (!validEmail(t)) throw fail(400, `${label}: צריך כתובת מייל תקינה`); return t; };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'pilotAdd' || key === 'pilotRemove') continue;
    if (key === 'closedAllow') { out.closedAllow = viewerList(value, 'מי נכנס כשהאזור האישי סגור'); continue; }
    if (!Object.hasOwn(PORTAL_DEFAULTS, key)) throw fail(400, `הגדרה לא מוכרת: ${String(key).slice(0, 40)}`);
    if (key === 'open') { if (!Object.hasOwn(OPEN_STATES, value)) throw fail(400, 'מצב לא מוכר'); out.open = value; }
    else if (key === 'pilot') out.pilot = viewerList(value, 'רשימת הפיילוט');
    else if (key === 'closedText') {
      const t = String(value ?? '').replace(/\s+/g, ' ').trim();
      if (t.length > CLOSED_TEXT_MAX) throw fail(400, `הנוסח כשהאזור האישי סגור ארוך מדי (עד ${CLOSED_TEXT_MAX} תווים)`);
      out.closedText = t;
    } else if (key === 'url') {
      const origin = siteOrigin(String(value ?? '').trim());
      if (!origin) throw fail(400, 'הכתובת של האזור האישי צריכה להתחיל ב־https://');
      out.url = origin;
    } else if (key === 'show') out.show = flags('show', value, (k, v) => {
      if (k === 'publishHour') { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; if (!Number.isInteger(n) || n < 0 || n > 23) throw fail(400, 'השעה שבה הרישום של היום מוצג להורים: מספר שלם בין 0 ל־23 (שעון ניו יורק). הערך הקודם נשאר.'); return n; }
      return onOff(SECTIONS[k], v);
    });
    else if (key === 'login') out.login = flags('login', value, (k, v) => {
      if (k === 'parentsOffGroups') {
        if (!Array.isArray(v) || v.some(g => typeof g !== 'string' || !g || g.length > 80)) throw fail(400, 'קבוצות שההורים שלהן לא נכנסים: צריך רשימה של מזהי קבוצות');
        if (v.length > GROUPS_MAX) throw fail(400, `אפשר לבחור עד ${GROUPS_MAX} קבוצות`);
        return [...new Set(v)];
      }
      if (k === 'parentsAllowedStudents') {
        if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x || x.length > 80)) throw fail(400, 'תלמידים שההורים שלהם נכנסים: צריך רשימה של מזהי תלמידים');
        if (v.length > STUDENTS_MAX) throw fail(400, `אפשר עד ${STUDENTS_MAX} תלמידים`);
        return [...new Set(v)];
      }
      return onOff(`כניסה (${k})`, v);
    });
    else if (key === 'edit') out.edit = flags('edit', value, (k, v) => {
      if (k === 'photo') { if (!PHOTO_MODES.includes(v)) throw fail(400, 'תמונת התלמיד: צריך לבחור auto, review או off'); return v; }
      if (k === 'clearsWait') { if (!Object.hasOwn(CLEARS_WAIT, v)) throw fail(400, 'אילו מחיקות ממתינות לאישור: צריך לבחור some, all או none'); return v; }
      if (k === 'notifyEmail') return address('המייל שמקבל הודעה על עריכה שממתינה', v);
      return onOff(`עריכת פרטים (${k})`, v);
    });
    else if (key === 'notifications') out.notifications = flags('notifications', value, (k, v) => {
      if (k === 'defaultFrequency') { if (!Object.hasOwn(FREQUENCIES, v)) throw fail(400, 'ברירת המחדל לסיכום: צריך לבחור off, daily, weekly או monthly'); return v; }
      if (k === 'defaultTime') { if (!TIME.test(String(v ?? ''))) throw fail(400, 'שעת ברירת המחדל: צריך שעה בצורה 08:30 (שעות ודקות, בשתי ספרות). הערך הקודם נשאר.'); return String(v); }
      if (k === 'paper') { if (!['a4', 'letter'].includes(v)) throw fail(400, 'גודל הדף של הסיכום: a4 או letter'); return v; }
      if (k === 'ratePerMinute') {
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
        if (!Number.isInteger(n) || n < RATE[0] || n > RATE[1]) throw fail(400, `מיילים בדקה: מספר שלם בין ${RATE[0]} ל־${RATE[1]} (Gmail מרשה עד 60 בדקה ו־2,000 ביום). הערך הקודם נשאר.`);
        return n;
      }
      if (k === 'senderAccount') {
        const t = String(v ?? '').trim().toLowerCase();
        if (t && !ACCOUNT.test(t)) throw fail(400, 'החשבון ששולח את הסיכומים: שם של חשבון מחובר באותיות לטיניות קטנות (למשל portal), או ריק לתיבת ההנהלה');
        return t;
      }
      if (k === 'defaultWeekday') { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 5 || v === '' || v == null) throw fail(400, 'היום לסיכום שבועי: צריך מספר בין 0 (ראשון) ל־5 (שישי)'); return n; }
      return onOff(`סיכום נוכחות (${k})`, v);
    });
    else if (key === 'contacts') {
      if (!Array.isArray(value)) throw fail(400, 'אנשי הקשר: צריך רשימה');
      if (value.length > CONTACTS_MAX) throw fail(400, `אפשר להגדיר עד ${CONTACTS_MAX} אנשי קשר`);
      out.contacts = value.map((c, i) => {
        const o = c && typeof c === 'object' ? c : {};
        const name = String(o.name ?? '').replace(/\s+/g, ' ').trim();
        const who = name ? `"${name.slice(0, 40)}"` : `איש הקשר ה־${i + 1}`;
        if (!name) throw fail(400, `ל${who} חסר שם`);
        if (name.length > 80) throw fail(400, `השם של ${who} ארוך מדי (עד 80 תווים)`);
        const role = String(o.role ?? '').replace(/\s+/g, ' ').trim();
        if (role.length > CONTACT_ROLE_MAX) throw fail(400, `התפקיד של ${who} ארוך מדי (עד ${CONTACT_ROLE_MAX} תווים). קצרו אותו ושמרו שוב.`);
        const rawPhone = String(o.phone ?? '').trim();
        const phone = rawPhone ? intlPhone(rawPhone) : null;
        if (rawPhone && !phone) throw fail(400, `מספר הטלפון של ${who} לא הובן. לדוגמה: 718-555-0123 או ‎+972-58-123-4567`);
        const rawMail = String(o.email ?? '').trim().toLowerCase();
        if (rawMail && !validEmail(rawMail)) throw fail(400, `כתובת המייל של ${who} לא תקינה`);
        // round 15: who sees this contact. Empty = everyone; otherwise the families of a student in one of these groups or classes
        return { name, role, phone, whatsapp: !!phone && o.whatsapp === true, email: rawMail || null, groups: (Array.isArray(o.groups) ? o.groups : []).map(x => String(x ?? '').trim()).filter(x => /^[\w-]{1,80}$/.test(x)).slice(0, 50), classes: (Array.isArray(o.classes) ? o.classes : []).map(x => String(x ?? '').trim()).filter(x => /^[\w-]{1,80}$/.test(x)).slice(0, 50) };
      });
    } else if (key === 'contactsMashgiach') { if (value !== false) throw fail(400, 'המשגיחים של הקבוצה בראש אנשי הקשר: ההגדרה קבועה מסבב 21 (במקומה "למי מוצג" ליד כל איש קשר).'); }
  }
  // הוספה והסרה ברשימת הפיילוט: על הרשימה שנשלחה עכשיו (אם נשלחה), אחרת על השמורה
  if (patch.pilotAdd !== undefined || patch.pilotRemove !== undefined) {
    const add = patch.pilotAdd === undefined ? [] : viewerList(patch.pilotAdd, 'הוספה לרשימת הפיילוט');
    const remove = new Set(patch.pilotRemove === undefined ? [] : viewerList(patch.pilotRemove, 'הסרה מרשימת הפיילוט'));
    out.pilot = [...new Set([...(out.pilot ?? before.pilot), ...add])].filter(x => !remove.has(x));
  }
  if (out.pilot && out.pilot.length > PILOT_MAX) throw fail(400, `ברשימת הפיילוט אפשר עד ${PILOT_MAX} כתובות`);
  if (out.closedAllow && out.closedAllow.length > PILOT_MAX) throw fail(400, `ברשימה של מי שנכנס כשהאזור האישי סגור אפשר עד ${PILOT_MAX} כתובות`);
  return out;
}

/** "בוגרי קבוצה" באזור האישי הישן (live.mjs, alumniGroup): התלמיד נכנס, ההורים שלו לא. כאן מזהה הקבוצה הוא המזהה מדעתא. */
const OLD_ALUMNI_GROUP = 'baf8e66c-3bb4-4821-b475-e8895d00feb8';
/** הקבוצות שההורים שלהן לא נכנסו לאזור האישי הישן: לפי המזהה שלו, ואם אין קבוצה כזו, לפי השם "בוגרי…" */
export async function alumniGroups(db) {
  const byId = (await db.query('SELECT id, name FROM registration_groups WHERE id = $1 OR daata_id = $1', [OLD_ALUMNI_GROUP])).rows;
  const rows = byId.length ? byId : (await db.query("SELECT id, name FROM registration_groups WHERE name LIKE 'בוגרי%'")).rows;
  return rows.map(g => ({ id: g.id, name: g.name }));
}
/**
 * ההגדרות מתוך מה שנשמר, עם ברירת מחדל אחת שתלויה במסד: כל עוד האדמין לא שמר את המתגים של "הורים לפי קבוצה",
 * הקבוצה "בוגרי קבוצה" סגורה להורים (רק התלמיד עצמו נכנס), כמו באזור האישי הישן.
 */
async function stored(db) {
  const raw = await getSetting(db, 'portal', {});
  const value = cleanPortalSettings(raw);
  if (!Array.isArray(raw?.login?.parentsOffGroups)) value.login.parentsOffGroups = (await alumniGroups(db)).map(g => g.id);
  return value;
}

/**
 * Round 22: the settings of the removed requests for approval (requests, notifications.requestUpdates). No code reads them, the
 * screen and the tools do not show them, and a save of one is refused; but a save of anything else keeps them as they were
 * stored (the code goes, the data stays; as with show.approvals and show.late).
 */
const KEPT_REMOVED = [['requests'], ['notifications', 'requestUpdates']];
/** next, with the value of each path that raw (what was stored) holds */
function keepStored(next, raw, paths) {
  const out = structuredClone(next);
  for (const path of paths) {
    let from = raw;
    for (const k of path) from = from && typeof from === 'object' && !Array.isArray(from) ? from[k] : undefined;
    if (from === undefined) continue;
    let to = out;
    for (const k of path.slice(0, -1)) { if (!to[k] || typeof to[k] !== 'object' || Array.isArray(to[k])) to[k] = {}; to = to[k]; }
    to[path.at(-1)] = from;
  }
  return out;
}

const cached = new WeakMap();
/** ההגדרות הנוכחיות. נשמרות לשתי שניות, כדי שכרטיס שטוען כמה דברים לא יקרא אותן שוב ושוב. */
export async function portalSettings(db) {
  const hit = cached.get(db);
  if (hit && !db.memory && Date.now() - hit.at < 2000) return hit.value;
  const value = await stored(db);
  cached.set(db, { at: Date.now(), value });
  return value;
}

/**
 * שמירה (רק מה שנשלח משתנה). ערך לא תקין או מחוץ לטווח נדחה (400) ושום דבר לא נשמר. מחזיר את ההגדרות אחרי השמירה.
 * pilotAdd / pilotRemove מוסיפים ומסירים כתובות ברשימת הפיילוט בלי לדרוס אותה.
 */
export async function savePortalSettings(db, me, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail(400, 'הגדרות לא תקינות');
  const before = await stored(db);
  const checked = checkedPatch(patch, before);
  if (checked.login?.parentsAllowedStudents?.length) {
    const ids = checked.login.parentsAllowedStudents;
    const known = new Set((await db.query('SELECT id FROM students WHERE id = ANY($1::text[]) AND deleted_at IS NULL', [ids])).rows.map(r => r.id));
    const unknown = ids.filter(x => !known.has(x));
    if (unknown.length) throw fail(400, `תלמיד לא נמצא: ${unknown.slice(0, 5).join(', ')}. לא נשמר דבר.`);
  }
  if (checked.login?.parentsOffGroups?.length) {
    const known = new Set((await db.query('SELECT id FROM registration_groups WHERE id = ANY($1::text[])', [checked.login.parentsOffGroups])).rows.map(r => r.id));
    const unknown = checked.login.parentsOffGroups.filter(g => !known.has(g));
    if (unknown.length) throw fail(400, `קבוצה לא מוכרת: ${unknown.slice(0, 5).join(', ')}. לא נשמר דבר.`);
  }
  const merged = { ...before };
  for (const [k, v] of Object.entries(checked)) merged[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...before[k], ...v } : v;
  const next = cleanPortalSettings(merged);
  // round 22: what was stored of the removed requests is written back as it was (KEPT_REMOVED); the answer does not carry it
  const written = keepStored(next, await getSetting(db, 'portal', {}), KEPT_REMOVED);
  await db.tx(async q => {
    await q.query("INSERT INTO settings (key, value) VALUES ('portal', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(written)]);
    const changed = Object.keys(next).filter(k => JSON.stringify(next[k]) !== JSON.stringify(before[k]));
    // רשימת הפיילוט ואנשי הקשר לא נכתבים ליומן במלואם (מיילים וטלפונים): רק כמה יש
    const brief = v => ({ ...Object.fromEntries(changed.map(k => [k, k === 'pilot' || k === 'contacts' || k === 'closedAllow' ? v[k].length : v[k]])) });
    await audit(q, { userId: me.id, action: 'portal.settings', entity: 'settings', entityId: 'portal', before: brief(before), after: brief(next) });
  });
  cached.delete(db);
  return next;
}
