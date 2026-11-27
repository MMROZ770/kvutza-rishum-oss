// קבלת תלמידים: החיבור למשרד הגשמי (קריאת פרטים ותמונות, וסימון Accepted בלחיצה מפורשת של מנהל), והדיווח לאיגוד תלמידי הקבוצה.
//
// המשרד הגשמי מנהל את הרישום ללינה ולתשלום במערכת משלו (אתר וורדפרס, טופס JotForm, ופורטל Google Apps Script מעל גיליונות Google).
// אין שם "חיבור" שאפשר לשמור, ולכן ניגשים דרך מתאם אחד מתוך כמה, שלכולם אותו ממשק (list, photo, accept, ping):
//   demo      רשומות מומצאות (בהדגמה ובבדיקות)
//   endpoint  כתובת אחת שמדברת בחוזה שב־docs/admissions-office-endpoint.md (ping, list, photo, accept), מוגנת במפתח.
//             מאחורי הכתובת יכול לעמוד אחד משניים, באותו קוד בדיוק: נקודת גישה קטנה שהמתכנת של המשרד מוסיף אצלו (הדרך האמינה ביותר),
//             או "שרת הגשר" שלנו: שירות נפרד שמפעיל את הפורטל של המשרד כמו אדם (לא נבנה כאן; המערכת רק מוכנה אליו).
//             המפתח נשלח בגוף הבקשה בלבד, אף פעם לא בכתובת, ונשמר מוצפן בטבלת secrets.
//   file      קובץ ייצוא מהפורטל שהמנהל מעלה, או גיליון־מראה ששותף עם חשבון Google של המערכת. קריאה בלבד:
//             את Accepted מסמנים בפורטל של המשרד, וכאן רק רושמים שזה נעשה.
// מערכת הרישום עצמה לעולם לא מחזיקה סיסמה או עוגיות של חשבון Google, ולא פונה לפורטל של המשרד: זה התפקיד של מי שעומד מאחורי הכתובת.
//
// שלושה כללים קשיחים:
// 1. רשימת איסור: שדה שהשם שלו נראה כמו מספר סושיאל, דרכון, גרין קארד, כרטיס, תשלום, תעודת זהות או מידע רפואי נזרק לפני שמשהו נשמר,
//    בכל מתאם (cleanOfficeRows היא הדרך היחידה שבה שורות נכנסות למסד). אחריה נשמרים רק שדות מוכרים.
// 2. סימון Accepted במשרד הוא פעולה במערכת של אחרים, ובפועל אינו הפיך: רק בלחיצה מפורשת של מנהל על תלמידים בשמם, עם אישור,
//    נרשם בהיסטוריה וביומן, לא נשלח שוב לבד, ואינו זמין לעוזר ה־AI ולחיבורים (הנתיב דוחה קריאה שלא הגיעה מהדפדפן).
// 3. תמונה נבדקת לפי התוכן שלה (לא לפי מה שהמשרד הצהיר), ונשמרת רק כשמישהו מבקש לראות אותה.
import { deflateSync, crc32 } from 'node:zlib';
import { getSecret, setSecret } from './secrets.mjs';
import { getSetting } from './store.mjs';
import { recordFault } from './faults.mjs';
import { sha256 } from './security.mjs';
import { readXlsx, readCsv, toTable } from './xlsx-read.mjs';
import { importDeps, googleAccess, driveFileId } from './student-import.mjs';
import { fail, needAdm, admCan, admSettings, normEmail, normPhone, normName, phoneTail, applicantOut, logEvent, recompute, admAudit } from './adm-core.mjs';
import { sniffMime, saveFile, readFile, fileResult } from './adm-submissions.mjs';
import { applicantName, TRACKS } from '../public/adm-shared.mjs';
import { admLive } from './adm-live.mjs';

/** החלפה בבדיקות: officeDeps.fetchImpl (הקריאה לנקודת הגישה של המשרד), officeDeps.google ({ readSheet, fetchPhoto }) */
export const officeDeps = { fetchImpl: null, google: null };

const OFFICE_KEY = 'admissions.office';          // { adapter, sheetUrl, year, dateOrder, mapping }
const STATE_KEY = 'admissions.office.state';     // { lastSyncAt, lastOkAt, lastError, failures, alerted, report }
const DEMO_KEY = 'admissions.office.demo';       // "המסד של המשרד" בהדגמה: { rows: [...] }
const UNION_KEY = 'admissions.union';            // { reports: [{ id, at, by, byName, season, count, ids }] }
const SECRET_URL = 'adm_office_url';
const SECRET_KEY = 'adm_office_key';
export const ADAPTERS = ['none', 'demo', 'endpoint', 'file'];
export const ADAPTER_LABELS = { none: 'לא מחובר', demo: 'הדגמה', endpoint: 'כתובת עם מפתח (נקודת גישה של המשרד, או שרת הגשר שלנו)', file: 'קובץ ייצוא או גיליון־מראה (קריאה בלבד)' };
/** מה עומד מאחורי הכתובת של המתאם endpoint. אותו חוזה ואותו קוד; רק הניסוח במסך שונה. */
export const BEHIND_LABELS = { office: 'נקודת גישה של המשרד', bridge: 'שרת הגשר שלנו' };
export const SIGNIN_TEXT = 'נדרשת כניסה מחדש לחשבון Google בשרת הגשר';
const SYNC_EVERY_MS = 6 * 3_600_000;
const TIMEOUT_MS = 20_000;
const PHOTO_MAX = 12_000_000;                    // תמונה מהמשרד: עד 12MB (הטופס שלהם מקבל עד כ־10MB)
const OWN_PHOTO_MAX = 3_000_000;                 // תמונה מהמשרד שהופכת לתמונת התיק
const AI_PHOTO_MAX = 1_500_000;                  // תמונה שנמסרת לעוזר או לחיבור
const SEASON = /^[\w-]{1,12}$/;
const ACCEPTED = ['accepted', 'conditional'];

const text = (v, max = 300) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const putSetting = (q, key, value) => q.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
const stable = v => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));
const isoOf = v => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

// ===== רשימת האיסור =====
// שם שדה שנראה כמו אחד מאלה לא נשמר ולא נקרא, יהיה המתאם אשר יהיה. עדיף לזרוק שדה תמים מלשמור שדה רגיש.
const DENY_LATIN = /ssn|social|passport|greencard|residentalien|alien|card|payment|paid|last4|lastfour|cvv|cvc|routing|iban|bankacc|creditc|taxid|taxpayer|itin|tuition|balance|fee|license|licence|medical|health|allerg|medicat|diagnos|insurance|idnumber|nationalid|israeliid|teudat/;
const DENY_HEBREW = /סושיאל|סושל|סוציאל|ביטוחלאומי|דרכון|גריןקארד|גרינקארד|כרטיס|אשראי|תשלום|שולם|תעודתזהות|מספרזהות|מסזהות|רפואי|בריאות|אלרגי|תרופ|קופתחולים|חשבוןבנק/;
const DENY_TOKENS = new Set(['ssn', 'ss', 'sin', 'tz', 'ein', 'תז', 'סס']);
const SSN_SHAPED = /^\s*\d{3}[- ]\d{2}[- ]\d{4}\s*$/;
/** האם שם השדה נראה רגיש */
export function isSensitiveField(name) {
  const raw = String(name ?? '').normalize('NFKC').toLowerCase().replace(/["'`׳״’]/g, '');
  const compact = raw.replace(/[^a-z0-9א-ת]+/g, '');
  if (!compact) return false;
  if (DENY_LATIN.test(compact) || DENY_HEBREW.test(compact)) return true;
  return raw.split(/[^a-z0-9א-ת]+/).some(token => DENY_TOKENS.has(token));
}
/**
 * שורה כפי שהגיעה מהמשרד → רק מה שמותר להחזיק. נזרקים: שדה ששמו רגיש, וערך שנראה כמו מספר סושיאל בכל שדה שהוא.
 * @returns {{ clean: Record<string, string|number|boolean>, dropped: string[] }} dropped: שמות השדות שנזרקו (רק כשהיה בהם ערך)
 */
export function sanitizeOfficeRow(raw) {
  const clean = {};
  const dropped = [];
  for (const [name, value] of Object.entries(raw ?? {})) {
    const empty = value == null || value === '' || (typeof value === 'string' && !value.trim());
    if (isSensitiveField(name)) { if (!empty) dropped.push(String(name).slice(0, 60)); continue; }
    if (empty) continue;
    if (typeof value === 'object') continue;                       // מבנה מקונן: לא נקרא בכלל
    if (SSN_SHAPED.test(String(value))) { dropped.push(String(name).slice(0, 60)); continue; }
    clean[name] = value;
  }
  return { clean, dropped };
}

// ===== השדות המוכרים =====
// canonical: [כינויים]. הכינויים כוללים את שמות העמודות בפורטל של המשרד (FirstName, DateofBirth, StudentCell…) ואת השמות שבחוזה.
const FIELD_ALIASES = {
  id: ['id', 'studentid', 'student id', 'מזהה', 'מספר תלמיד'],
  firstName: ['firstnamehe', 'hebrewfirstname', 'firstnamehebrew', 'שם פרטי', 'שם פרטי בעברית'],
  lastName: ['lastnamehe', 'hebrewlastname', 'lastnamehebrew', 'שם משפחה', 'שם משפחה בעברית'],
  hebrewName: ['hebrewname', 'namehebrew', 'fullnamehebrew', 'שם מלא', 'שם בעברית', 'השם המלא'],
  firstNameEn: ['firstname', 'firstnameen', 'first', 'englishfirstname', 'שם פרטי באנגלית'],
  lastNameEn: ['lastname', 'lastnameen', 'last', 'englishlastname', 'שם משפחה באנגלית'],
  fullName: ['fullname', 'name', 'studentname', 'שם באנגלית', 'שם מלא באנגלית'],
  birthDate: ['dateofbirth', 'dob', 'birthdate', 'birthday', 'תאריך לידה', 'תאריך לידה לועזי'],
  birthDateHebrew: ['hebrewdateofbirth', 'hebrewbirthday', 'hebrewbirthdate', 'birthdatehebrew', 'תאריך לידה עברי'],
  phone: ['studentcell', 'cell', 'phone', 'mobile', 'studentphone', 'studentmobile', 'טלפון', 'נייד', 'פלאפון', 'טלפון נייד של התלמיד'],
  email: ['studentemail', 'email', 'מייל', 'אימייל', 'אימייל של התלמיד'],
  homePhone: ['homephone', 'טלפון בבית', 'טלפון של הבית'],
  fatherName: ['fathername', 'father', 'fathersname', 'שם האב'],
  motherName: ['mothername', 'mother', 'mothersname', 'שם האם'],
  fatherPhone: ['fathercell', 'fatherphone', 'fathermobile', 'טלפון האב', 'טלפון נייד של האב'],
  motherPhone: ['mothercell', 'motherphone', 'mothermobile', 'טלפון האם', 'טלפון נייד של האם'],
  fatherEmail: ['fatheremail', 'מייל האב', 'אימייל של האב'],
  motherEmail: ['motheremail', 'מייל האם', 'אימייל של האם'],
  address: ['address', 'fulladdress', 'כתובת'],
  city: ['city', 'עיר'],
  region: ['state', 'province', 'region'],        // בפורטל של המשרד State היא המדינה שבכתובת (ניו יורק, פלורידה), לא הסטטוס
  zip: ['zip', 'zipcode', 'postalcode', 'postcode', 'מיקוד'],
  country: ['country', 'מדינה', 'ארץ'],
  yeshiva: ['previousyeshivah', 'previousyeshiva', 'currentyearyeshivah', 'currentyearyeshiva', 'yeshiva', 'yeshivah', 'ישיבה', 'ישיבה קודמת'],
  citizenship: ['citizenship', 'iscitizen', 'istalmidcitizen', 'אזרחות'],
  department: ['department', 'מחלקה'],
  shiur: ['shiur', 'שיעור'],
  status: ['status', 'statusshort', 'enrollmentstatus', 'סטטוס'],
  statusDate: ['statusdate', 'תאריך סטטוס'],
  statusNote: ['statusnote'],
  dormStatus: ['dormstatus', 'dormstatusshort'],
  registrationProgress: ['registrationprogress'],
  submittedAt: ['datecreated', 'submissiondate', 'timestamp', 'submittedat', 'createdat'],
  photo: ['photo', 'drivephoto', 'photoid', 'תמונה'],
  hasPhoto: ['hasphoto'],
};
const fieldKey = name => String(name ?? '').normalize('NFKC').toLowerCase().replace(/["'`׳״’]/g, '').replace(/[^a-z0-9א-ת]+/g, '');
const ALIAS = new Map(Object.entries(FIELD_ALIASES).flatMap(([canonical, list]) => [[fieldKey(canonical), canonical], ...list.map(a => [fieldKey(a), canonical])]));
/** שם שדה כפי שהגיע → השדה המוכר, או null */
export const officeField = name => ALIAS.get(fieldKey(name)) ?? null;
export const OFFICE_FIELDS = Object.keys(FIELD_ALIASES);
export const OFFICE_FIELD_LABELS = {
  id: 'מזהה במשרד', firstName: 'שם פרטי (עברית)', lastName: 'שם משפחה (עברית)', hebrewName: 'שם מלא בעברית', firstNameEn: 'שם פרטי (אנגלית)', lastNameEn: 'שם משפחה (אנגלית)',
  fullName: 'שם מלא באנגלית', birthDate: 'תאריך לידה', birthDateHebrew: 'תאריך לידה עברי', phone: 'טלפון התלמיד', email: 'מייל התלמיד', homePhone: 'טלפון בבית',
  fatherName: 'שם האב', motherName: 'שם האם', fatherPhone: 'טלפון האב', motherPhone: 'טלפון האם', fatherEmail: 'מייל האב', motherEmail: 'מייל האם',
  address: 'כתובת', city: 'עיר', region: 'מחוז / מדינה בארה״ב', zip: 'מיקוד', country: 'מדינה', yeshiva: 'ישיבה', citizenship: 'אזרחות (כללי)', department: 'מחלקה', shiur: 'שיעור',
  status: 'הסטטוס במשרד', statusDate: 'תאריך הסטטוס', statusNote: 'הערה לסטטוס', dormStatus: 'סטטוס הלינה', registrationProgress: 'התקדמות הרישום', submittedAt: 'מתי נרשם',
  photo: 'תמונה', hasPhoto: 'יש תמונה',
};

// ===== נרמול =====
/** המצב במשרד → מצב מוכר. תשלום שלא הושלם מוצג רק כ"הרישום לא הושלם", בלי לשמור את הנוסח. */
export function officeState(status) {
  const s = String(status ?? '').toLowerCase().replace(/[^a-z]+/g, '');
  if (!s || s.startsWith('appl')) return 'applied';
  if (s.includes('back')) return 'backedout';
  if (s.includes('reject') || s.includes('notaccept') || s.includes('declin')) return 'rejected';
  if (s.includes('wait')) return 'waitlisted';
  if (s.includes('hold')) return 'hold';
  if (s.includes('unpaid')) return 'pending';
  if (s.includes('accept')) return 'accepted';
  return 'unknown';
}
export const OFFICE_STATE_LABELS = { applied: 'נרשם', accepted: 'Accepted', waitlisted: 'בהמתנה', rejected: 'נדחה', hold: 'מוקפא', backedout: 'ביטל', pending: 'הרישום לא הושלם', unknown: 'לא ידוע' };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad2 = n => String(n).padStart(2, '0');
const validYmd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
/** תאריך מהמשרד (12/31/2007, 2007-12-31, Dec 31 2007, מספר סידורי של Excel) → YYYY-MM-DD, או null. order: mdy (ברירת המחדל בארה"ב) או dmy. */
export function officeDate(value, order = 'mdy') {
  const s = String(value ?? '').trim();
  if (!s) return null;
  let y, m, d;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4})/.exec(s))) {
    let a = Number(hit[1]), b = Number(hit[2]);
    if (order === 'dmy' || a > 12) [a, b] = [b, a];
    [y, m, d] = [Number(hit[3]), a, b];
  } else if ((hit = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(s)) && MONTHS.includes(hit[1].toLowerCase())) [y, m, d] = [Number(hit[3]), MONTHS.indexOf(hit[1].toLowerCase()) + 1, Number(hit[2])];
  else if ((hit = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/i.exec(s)) && MONTHS.includes(hit[2].toLowerCase())) [y, m, d] = [Number(hit[3]), MONTHS.indexOf(hit[2].toLowerCase()) + 1, Number(hit[1])];
  else if (/^\d{5}(\.\d+)?$/.test(s) && Number(s) > 20_000 && Number(s) < 60_000) return new Date(Date.UTC(1899, 11, 30) + Math.round(Number(s)) * 86_400_000).toISOString().slice(0, 10);
  else return null;
  return validYmd(y, m, d) && y >= 1930 && y <= 2100 ? `${y}-${pad2(m)}-${pad2(d)}` : null;
}
const HEBREW = /[א-ת]/;
const LATIN = /[a-z]/i;
const truthy = v => v === true || /^(true|yes|y|1|כן)$/i.test(String(v ?? '').trim());
/** מזהה קובץ ב־Drive מתוך הערך של עמודת התמונה (מזהה חשוף או קישור). קישור אחר (למשל של JotForm) אינו נקרא. */
function drivePhotoId(value) {
  const s = String(value ?? '').trim();
  if (/^[\w-]{20,80}$/.test(s)) return s;
  if (/^https:\/\//i.test(s)) return driveFileId(s) ?? (/^https:\/\/lh3\.googleusercontent\.com\/d\/([\w-]{20,80})/i.exec(s)?.[1] ?? null);
  return null;
}

/**
 * שורה נקייה (אחרי רשימת האיסור) → רשומה בצורה אחת. רק שדות מוכרים נכנסים; השאר נספרים ולא נשמרים.
 * @returns {{ record: object | null, unknown: string[], problem: string | null }}
 */
export function normalizeOfficeRow(clean, { dateOrder = 'mdy' } = {}) {
  const got = {};
  const unknown = [];
  for (const [name, value] of Object.entries(clean ?? {})) {
    const key = officeField(name);
    if (!key) { unknown.push(String(name).slice(0, 60)); continue; }
    if (got[key] == null || got[key] === '') got[key] = typeof value === 'string' ? text(value, key === 'address' || key === 'statusNote' ? 300 : 160) : value;
  }
  const str = k => (got[k] == null ? '' : String(got[k]).trim());
  let firstName = str('firstName'), lastName = str('lastName'), firstNameEn = str('firstNameEn'), lastNameEn = str('lastNameEn');
  // שם שנכתב בשדה "הלא נכון": עברית בשדה האנגלי או להפך
  if (firstNameEn && HEBREW.test(firstNameEn) && !firstName) { firstName = firstNameEn; firstNameEn = ''; }
  if (lastNameEn && HEBREW.test(lastNameEn) && !lastName) { lastName = lastNameEn; lastNameEn = ''; }
  if (firstName && !HEBREW.test(firstName) && LATIN.test(firstName) && !firstNameEn) { firstNameEn = firstName; firstName = ''; }
  if (lastName && !HEBREW.test(lastName) && LATIN.test(lastName) && !lastNameEn) { lastNameEn = lastName; lastName = ''; }
  const hebrewName = str('hebrewName');
  if (hebrewName && !firstName) {
    const words = hebrewName.split(/\s+/);
    // שם מלא בשדה אחד: המילה האחרונה היא שם המשפחה (אלא אם שם המשפחה כבר ידוע משדה אחר)
    if (lastName) firstName = hebrewName.endsWith(lastName) ? hebrewName.slice(0, -lastName.length).trim() : hebrewName.startsWith(lastName) ? hebrewName.slice(lastName.length).trim() : hebrewName;
    else if (words.length > 1) { lastName = words.at(-1); firstName = words.slice(0, -1).join(' '); } else firstName = hebrewName;
  }
  const fullName = str('fullName');
  if (fullName && !firstNameEn && !lastNameEn && !HEBREW.test(fullName)) {
    if (fullName.includes(',')) { const [l, f] = fullName.split(','); lastNameEn = l.trim(); firstNameEn = (f ?? '').trim(); }
    else { const words = fullName.split(/\s+/); if (words.length > 1) { lastNameEn = words.at(-1); firstNameEn = words.slice(0, -1).join(' '); } else firstNameEn = fullName; }
  }
  const phoneOf = k => { const raw = str(k); return raw ? normPhone(raw) : null; };
  const mailOf = k => { const v = normEmail(str(k)); return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(v) ? v : null; };
  const state = officeState(got.status);
  const photoRaw = str('photo');
  const record = {
    id: text(got.id, 80),
    firstName, lastName, firstNameEn, lastNameEn,
    birthDate: officeDate(got.birthDate, dateOrder), birthDateHebrew: str('birthDateHebrew'),
    phone: phoneOf('phone'), phoneRaw: str('phone') && !phoneOf('phone') ? str('phone').slice(0, 40) : '', email: mailOf('email'), homePhone: phoneOf('homePhone'),
    fatherName: str('fatherName'), motherName: str('motherName'), fatherPhone: phoneOf('fatherPhone'), motherPhone: phoneOf('motherPhone'), fatherEmail: mailOf('fatherEmail'), motherEmail: mailOf('motherEmail'),
    address: str('address'), city: str('city'), region: str('region'), zip: str('zip').slice(0, 16), country: str('country'), yeshiva: str('yeshiva'),
    citizenship: str('citizenship').slice(0, 40), department: str('department'), shiur: str('shiur'), dormStatus: str('dormStatus'), registrationProgress: str('registrationProgress'),
    state, status: state === 'pending' ? '' : str('status').slice(0, 40), stateDate: officeDate(got.statusDate, dateOrder), statusNote: str('statusNote'),
    submittedAt: officeDate(got.submittedAt, dateOrder),
    hasPhoto: truthy(got.hasPhoto) || !!photoRaw, photoRef: drivePhotoId(photoRaw) ?? '',
  };
  if (!record.firstName && !record.lastName && !record.firstNameEn && !record.lastNameEn) return { record: null, unknown, problem: 'שורה בלי שם' };
  if (!record.id) {
    // קובץ ייצוא בלי עמודת מזהה: המזהה מחושב מהשם ומתאריך הלידה, כדי שהעלאה חוזרת תעדכן את אותה רשומה
    record.id = `x${sha256([normName(record.firstNameEn || record.firstName), normName(record.lastNameEn || record.lastName), record.birthDate ?? ''].join('|')).slice(0, 14)}`;
    record.madeId = true;
  }
  return { record, unknown, problem: null };
}

/**
 * כל מה שמגיע מהמשרד עובר כאן לפני שמשהו נשמר, בכל מתאם: רשימת האיסור, ואחריה רק השדות המוכרים.
 * @param {object[]} rows שורות כפי שהמתאם קיבל אותן
 * @returns {{ records: object[], dropped: number, droppedFields: string[], unknownFields: string[], problems: { row: number, message: string }[] }}
 */
export function cleanOfficeRows(rows, { dateOrder = 'mdy' } = {}) {
  const droppedBy = new Map();
  const unknown = new Set();
  const problems = [];
  const records = [];
  const seen = new Set();
  let dropped = 0;
  for (const [i, raw] of (Array.isArray(rows) ? rows : []).entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push({ row: i + 1, message: 'שורה לא תקינה' }); continue; }
    const s = sanitizeOfficeRow(raw);
    for (const name of s.dropped) { droppedBy.set(name, (droppedBy.get(name) ?? 0) + 1); dropped++; }
    const n = normalizeOfficeRow(s.clean, { dateOrder });
    for (const name of n.unknown) unknown.add(name);
    if (!n.record) { problems.push({ row: i + 1, message: n.problem }); continue; }
    if (seen.has(n.record.id)) { problems.push({ row: i + 1, message: `המזהה ${n.record.id} מופיע פעמיים` }); continue; }
    seen.add(n.record.id);
    records.push(n.record);
  }
  return { records, dropped, droppedFields: [...droppedBy.keys()].slice(0, 40), unknownFields: [...unknown].slice(0, 60), problems: problems.slice(0, 50) };
}

/** מה נשמר בעמודה data: רק שדות שיש בהם ערך */
function recordData(record) {
  const out = {};
  for (const [k, v] of Object.entries(record)) if (v != null && v !== '' && v !== false) out[k] = v;
  return out;
}
/** הפרטים המזהים להתאמה (חלק E): שמות בעברית ובאנגלית, תאריך לידה, טלפונים ומיילים מנורמלים */
function recordIdent(record) {
  const out = {};
  for (const k of ['firstName', 'lastName', 'firstNameEn', 'lastNameEn', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherPhone', 'motherPhone', 'fatherEmail', 'motherEmail', 'city', 'country', 'yeshiva']) {
    if (record[k]) out[k] = record[k];
  }
  out.phones = record.phone ? [record.phone] : [];
  out.emails = record.email ? [record.email] : [];
  return out;
}
const recordPk = (season, officeId) => `of-${season}-${String(officeId)}`;
const withoutLocal = data => { const { _local, ...rest } = data ?? {}; return rest; };
const displayName = d => `${d.lastName ?? ''} ${d.firstName ?? ''}`.trim() || `${d.lastNameEn ?? ''} ${d.firstNameEn ?? ''}`.trim() || '(בלי שם)';
const englishName = d => `${d.firstNameEn ?? ''} ${d.lastNameEn ?? ''}`.trim();

/** שנת הלימודים כפי שהמשרד כותב אותה (20272028) מתוך המחזור שלנו (5788), אלא אם נקבעה אחרת בהגדרות החיבור */
export function officeYear(season, override = '') {
  if (/^\d{8}$/.test(String(override ?? ''))) return String(override);
  const y = Number(season);
  return Number.isInteger(y) && y > 5700 && y < 5900 ? `${y - 3761}${y - 3760}` : String(season ?? '');
}

// ===== תמונת הדגמה: PNG קטן שנוצר כאן (צללית על רקע צבעוני) =====
const PNG_COLORS = [[63, 90, 72], [52, 80, 107], [122, 79, 0], [107, 63, 90], [79, 107, 52], [138, 90, 44]];
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, sum]);
}
export function demoOfficePhoto(seed = 0, size = 120) {
  const n = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const bg = PNG_COLORS[n % PNG_COLORS.length];
  const fg = bg.map(v => Math.round(v + (255 - v) * 0.55));
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    for (let x = 0; x < size; x++) {
      const head = (x - size / 2) ** 2 + (y - size * 0.4) ** 2 <= (size * 0.19) ** 2;
      const body = ((x - size / 2) / (size * 0.36)) ** 2 + ((y - size * 1.05) / (size * 0.42)) ** 2 <= 1;
      const c = head || body ? fg : bg;
      raw[row + 1 + x * 3] = c[0]; raw[row + 2 + x * 3] = c[1]; raw[row + 3 + x * 3] = c[2];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

// ===== שגיאות מהצד של המשרד, בעברית =====
const OFFICE_ERRORS = {
  unauthorized: 'המשרד דחה את המפתח. צריך לבדוק שהמפתח נכון ושלא הוחלף או בוטל.',
  not_found: 'התלמיד לא נמצא ברשימות של המשרד.',
  already_accepted: 'התלמיד כבר מסומן Accepted במשרד.',
  not_allowed: 'המשרד לא מאפשר את הפעולה הזו.',
  bad_request: 'המשרד לא הבין את הבקשה (ייתכן שהגרסאות אינן תואמות).',
  rate_limited: 'המשרד ביקש להאט. נסה שוב בעוד כמה דקות.',
  signin_required: SIGNIN_TEXT,
  internal: 'תקלה בצד של המשרד.',
};
/** uncertain: לא ידוע אם הפעולה בוצעה אצלם (הבקשה יצאה ולא חזרה תשובה ברורה) */
const officeFail = (officeCode, message, extra = {}) => Object.assign(new Error(message), { status: officeCode === 'not_configured' ? 400 : 424, office: true, officeCode, uncertain: false, ...extra });

/** כתובת שמותר לפנות אליה: https בלבד, לא מחשב מקומי ולא כתובת מספרית, בלי שם משתמש וסיסמה */
function safeUrl(value, base = undefined) {
  let u;
  try { u = new URL(String(value ?? '').trim(), base); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[') || !host.includes('.')) return null;
  return u;
}

// ===== המתאמים =====
/**
 * נקודת הגישה של המשרד (החוזה: docs/admissions-office-endpoint.md). בקשת POST אחת לכל פעולה, המפתח בגוף הבקשה.
 * הפניות: 301 / 302 / 303 נקראות ב־GET בלי גוף (כך עונה Google Apps Script), כך שהמפתח לא נשלח שוב ולא מגיע לכתובת. 307 / 308 רק לאותו מתחם.
 */
export function endpointAdapter({ url, key, year = '', fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  const target = safeUrl(url);
  async function send(action, payload = {}, { maxChars = 30_000_000 } = {}) {
    if (!target || !key) throw officeFail('not_configured', 'החיבור למשרד עוד לא הוגדר: חסרים הכתובת או המפתח.');
    const signal = AbortSignal.timeout(timeoutMs);
    const post = { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ key, action, v: 1, ...payload }), redirect: 'manual', signal };
    let res, body;
    try {
      res = await fetchImpl(target.href, post);
      for (let hop = 0; hop < 4 && [301, 302, 303, 307, 308].includes(res.status); hop++) {
        const next = safeUrl(res.headers.get('location'), target);
        if (!next) throw officeFail('bad_redirect', 'הכתובת של המשרד מפנה למקום לא תקין.', { uncertain: true });
        if (res.status === 307 || res.status === 308) {
          if (next.host !== target.host) throw officeFail('bad_redirect', 'הכתובת של המשרד מפנה למתחם אחר. צריך לעדכן את הכתובת בהגדרות החיבור.');
          res = await fetchImpl(next.href, post);
        } else res = await fetchImpl(next.href, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal });
      }
      if (res.status >= 300 && res.status < 400) throw officeFail('bad_redirect', 'הכתובת של המשרד מפנה שוב ושוב.', { uncertain: true });
      if (!res.ok) throw officeFail('http', `המשרד ענה בשגיאה (${res.status}).`, { uncertain: res.status >= 500 });
      body = await res.text();
    } catch (error) {
      if (error.office) throw error;
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw officeFail(timeout ? 'timeout' : 'network', timeout ? `המשרד לא ענה תוך ${Math.round(timeoutMs / 1000)} שניות. נסה שוב בעוד כמה דקות.` : 'לא הצלחנו להגיע לכתובת של המשרד.', { uncertain: true });
    }
    if (body.length > maxChars) throw officeFail('too_big', 'התשובה מהמשרד גדולה מדי.', { uncertain: true });
    let json;
    try { json = JSON.parse(body); } catch { json = null; }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw officeFail('bad_json', 'התשובה מהמשרד אינה בפורמט המוסכם. ייתכן שהכתובת שגויה, או שהגישה לנקודת הגישה נסגרה.', { uncertain: true });
    }
    // שגיאה מהצד השני: { ok: false, error: { code, message } }, או בקיצור { error: "signin_required" }
    if (json.ok !== true || json.error) {
      const code = text((typeof json.error === 'string' ? json.error : json.error?.code) ?? json.code ?? 'internal', 40).toLowerCase();
      throw officeFail(code, OFFICE_ERRORS[code] ?? 'המשרד החזיר שגיאה.', { theirs: text((json.error && typeof json.error === 'object' ? json.error.message : null) ?? json.message, 200) });
    }
    return json;
  }
  return {
    kind: 'endpoint', canAccept: true,
    async ping() { const r = await send('ping'); return { service: text(r.service, 60), version: Number(r.version) || null, time: text(r.time, 40), years: Array.isArray(r.years) ? r.years.slice(0, 12).map(y => text(y, 12)) : [] }; },
    async list(season) {
      const r = await send('list', { year: officeYear(season, year) });
      if (!Array.isArray(r.students)) throw officeFail('bad_json', 'התשובה מהמשרד אינה בפורמט המוסכם (חסרה רשימת התלמידים).');
      return { rows: r.students.slice(0, 5000) };
    },
    async photo(id, { season } = {}) {
      let r;
      try { r = await send('photo', { id: String(id), year: officeYear(season, year), maxWidth: 1000 }); } catch (error) { if (error.officeCode === 'not_found') return null; throw error; }
      const data = String(r.data ?? '');
      if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) return null;
      return { mime: text(r.mime, 60), bytes: Buffer.from(data, 'base64') };
    },
    async accept(id, { note = '', user = '', season } = {}) {
      const r = await send('accept', { id: String(id), year: officeYear(season, year), note, user });
      return { state: officeState(r.status ?? 'Accepted'), answer: { status: text(r.status, 40), statusDate: text(r.statusDate, 40), emailSent: r.emailSent === true ? true : r.emailSent === false ? false : null, message: text(r.message, 200) } };
    },
  };
}

/** רשומות מומצאות (בהדגמה ובבדיקות), כולל שדות שרשימת האיסור זורקת */
const DEMO_ROWS = [
  { StudentID: '4101', FirstName: 'Levi', LastName: 'Abramson', HebrewFirstName: 'לוי', HebrewLastName: 'אברמסון', DateofBirth: '03/14/2008', StudentCell: '929-555-0101', StudentEmail: 'levi.a@example.test', FatherName: 'יוסף', MotherName: 'רבקה', FatherCell: '718-555-0101', FatherEmail: 'abba.a@example.test', City: 'Brooklyn', Country: 'United States', PreviousYeshivah: 'צפת', Status: 'Applied', Photo: 'demo', SSN: 'דוגמה בלבד', PassportImage: 'demo-file', PaymentStatus: 'demo' },
  { StudentID: '4102', FirstName: 'Mendel', LastName: 'Berkovits', HebrewFirstName: 'מנחם מענדל', HebrewLastName: 'ברקוביץ', DateofBirth: '11/02/2007', StudentCell: '058-555-0102', StudentEmail: 'mendel.b@example.test', FatherName: 'דוד', MotherName: 'שרה', FatherCell: '052-555-0102', MotherEmail: 'ima.b@example.test', City: 'Kfar Chabad', Country: 'Israel', PreviousYeshivah: 'כפר חב״ד', Status: 'Accepted', StatusDate: '10/20/2026', Photo: 'demo', PassportImage: 'demo-file' },
  { StudentID: '4103', FirstName: 'Shmuel', LastName: 'Gorelik', HebrewFirstName: 'שמואל', HebrewLastName: 'גורליק', DateofBirth: '07/09/2008', StudentCell: '347-555-0103', FatherName: 'אהרן', MotherName: 'חנה', FatherCell: '347-555-0153', FatherEmail: 'abba.g@example.test', City: 'Montreal', Country: 'Canada', PreviousYeshivah: 'קרית גת', Status: 'Applied', Photo: 'pdf', 'Resident Alien #': 'דוגמה בלבד' },
  { StudentID: '4104', FirstName: 'Yisroel', LastName: 'Deren', HebrewFirstName: 'ישראל', HebrewLastName: 'דערען', DateofBirth: '01/31/2007', StudentEmail: 'yisroel.d@example.test', FatherName: 'משה', MotherName: 'מרים', FatherCell: '054-555-0104', City: 'Jerusalem', Country: 'Israel', PreviousYeshivah: 'תורת אמת', Status: 'Waitlisted', StatusDate: '10/25/2026' },
  { StudentID: '4105', FirstName: 'Dovid', LastName: 'Ehrlich', HebrewFirstName: 'דוד', HebrewLastName: 'ערליך', DateofBirth: '05/22/2008', StudentCell: '929-555-0105', StudentEmail: 'dovid.e@example.test', FatherName: 'חיים', MotherName: 'אסתר', FatherCell: '929-555-0155', City: 'Brooklyn', Country: 'United States', PreviousYeshivah: 'טבריה', Status: 'Applied', Photo: 'bad', Last4Social: '0000' },
  { StudentID: '4106', FirstName: 'Avraham', LastName: 'Fogel', HebrewFirstName: 'אברהם', HebrewLastName: 'פוגל', DateofBirth: '09/05/2007', StudentCell: '052-555-0106', FatherName: 'יעקב', MotherName: 'רחל', FatherCell: '052-555-0156', FatherEmail: 'abba.f@example.test', City: 'Lod', Country: 'Israel', PreviousYeshivah: 'לוד', Status: 'Applied', Photo: 'demo' },
];
function demoAdapter({ db, now }) {
  const load = async () => (await getSetting(db, DEMO_KEY, null))?.rows ?? DEMO_ROWS.map(r => ({ ...r }));
  return {
    kind: 'demo', canAccept: true,
    async ping() { return { service: 'הדגמה', version: 1, time: now().toISOString(), years: [] }; },
    async list() { return { rows: await load() }; },
    async photo(id) {
      const row = (await load()).find(r => String(r.StudentID) === String(id));
      if (!row?.Photo) return null;
      if (row.Photo === 'pdf') return { mime: 'image/jpeg', bytes: Buffer.from('%PDF-1.4\n% demo file that the applicant uploaded instead of a photo\n%%EOF\n') };
      if (row.Photo === 'bad') return { mime: 'image/jpeg', bytes: Buffer.from('<html><body>this is not an image</body></html>') };
      return { mime: 'image/png', bytes: demoOfficePhoto(id) };
    },
    async accept(id, { note = '' } = {}) {
      const rows = await load();
      const row = rows.find(r => String(r.StudentID) === String(id));
      if (!row) throw officeFail('not_found', OFFICE_ERRORS.not_found);
      if (officeState(row.Status) === 'accepted') throw officeFail('already_accepted', OFFICE_ERRORS.already_accepted);
      const d = now();
      row.Status = 'Accepted';
      row.StatusDate = `${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())}/${d.getUTCFullYear()}`;
      if (note) row.StatusNote = note;
      await putSetting(db, DEMO_KEY, { rows });
      return { state: 'accepted', answer: { status: 'Accepted', statusDate: d.toISOString().slice(0, 10), emailSent: true, message: 'הדגמה: לא נשלח שום מייל' } };
    },
  };
}

/** גיליון לדוגמה בהדגמה (במקום Google): שמות העמודות של הפורטל, ושדה אחד שרשימת האיסור זורקת */
function demoOfficeGoogle() {
  return {
    async readSheet(url) {
      if (!/\/spreadsheets\/d\/[\w-]{10,}/.test(String(url ?? ''))) throw Object.assign(new Error('הקישור אינו קישור לגיליון Google (docs.google.com/spreadsheets/...)'), { code: 'BAD_LINK' });
      return { title: 'גיליון־מראה לדוגמה · Kvutze', rows: [
        ['StudentID', 'FirstName', 'LastName', 'HebrewName', 'DateofBirth', 'StudentCell', 'StudentEmail', 'FatherEmail', 'MotherEmail', 'City', 'Country', 'PreviousYeshivah', 'Status', 'Photo', 'SSN', 'YeshivahNotes'],
        ['7201', 'Nosson', 'Hecht', 'נתן העכט', '02/17/2008', '929-555-0171', 'nosson.h@example.test', 'abba.h@example.test', '', 'Brooklyn', 'United States', 'צפת', 'Applied', 'demo-photo-office-7201-000000', 'דוגמה בלבד', 'demo'],
        ['7202', 'Meir', 'Vogel', 'מאיר פוגל', '08/30/2007', '058-555-0172', '', 'abba.v@example.test', 'ima.v@example.test', 'Tzfas', 'Israel', 'צפת', 'Accepted', '', '', ''],
        ['7203', 'Tzvi', 'Zalmanov', 'צבי זלמנוב', '12/11/2007', '347-555-0173', 'tzvi.z@example.test', '', '', 'Montreal', 'Canada', 'קרית גת', 'Applied', '', 'דוגמה בלבד', ''],
      ] };
    },
    async fetchPhoto(link) { return { mime: 'image/png', bytes: demoOfficePhoto(link) }; },
  };
}

/** טבלה (כותרות ושורות) → שורות כאובייקטים, לפי ההתאמה של כל עמודה לשדה. עמודה ששמה רגיש לא נקראת, גם אם מישהו התאים אותה. */
function tableToRows({ headers, rows }, mapping = {}) {
  const columns = headers.map((header, i) => {
    if (isSensitiveField(header)) return { header, i, deny: true };
    const chosen = mapping[header];
    const key = chosen === '' ? null : OFFICE_FIELDS.includes(chosen) ? chosen : officeField(header);
    return { header, i, key };
  });
  const out = rows.map(r => {
    const o = {};
    for (const c of columns) {
      const v = r[c.i];
      if (v == null || v === '') continue;
      if (c.deny) o[c.header] = v;                       // נשאר בשמו המקורי: cleanOfficeRows זורקת אותו וסופרת
      else if (c.key) { if (o[c.key] == null) o[c.key] = v; }
      else if (mapping[c.header] !== '') o[c.header] = v; // עמודה לא מוכרת: נספרת ב"לא נשמרו"
    }
    return o;
  });
  return { rows: out, columns: columns.map(c => ({ header: c.header, field: c.deny ? null : c.key ?? null, sensitive: !!c.deny })) };
}

/**
 * @param {object} ctx כמו בשאר חלקי המודול (src/admissions.mjs)
 */
export function admOffice(ctx) {
  const { db, cipher } = ctx;
  const now = () => ctx.now?.() ?? new Date();
  const google = () => officeDeps.google ?? importDeps.google ?? (ctx.demo ? (demoGoogle ??= demoOfficeGoogle()) : (realGoogle ??= googleAccess()));
  let demoGoogle = null;
  let realGoogle = null;
  let running = null;
  let timer = null;

  // ===== הגדרות ומצב החיבור =====
  async function officeSettings() {
    const saved = await getSetting(db, OFFICE_KEY, null);
    const o = saved && typeof saved === 'object' ? saved : {};
    return { adapter: ADAPTERS.includes(o.adapter) ? o.adapter : ctx.demo ? 'demo' : 'none', behind: o.behind === 'bridge' ? 'bridge' : 'office', sheetUrl: typeof o.sheetUrl === 'string' ? o.sheetUrl : '', year: typeof o.year === 'string' ? o.year : '',
      dateOrder: o.dateOrder === 'dmy' ? 'dmy' : 'mdy', mapping: o.mapping && typeof o.mapping === 'object' ? o.mapping : {} };
  }
  const readState = async () => ({ lastSyncAt: null, lastOkAt: null, lastError: null, failures: 0, alerted: false, signin: false, report: null, ...(await getSetting(db, STATE_KEY, {})) });
  const writeState = async patch => { const next = { ...(await readState()), ...patch }; await putSetting(db, STATE_KEY, next); return next; };
  const userNames = async ids => {
    const list = [...new Set(ids.filter(Boolean))];
    if (!list.length) return new Map();
    return new Map((await db.query('SELECT id, display_name FROM users WHERE id = ANY($1)', [list])).rows.map(r => [r.id, r.display_name]));
  };
  const seasonOf = async url => {
    const settings = await admSettings(db);
    const asked = url?.searchParams?.get('season');
    if (asked != null && asked !== '' && !SEASON.test(asked)) throw fail(400, 'מחזור לא תקין');
    return { settings, season: asked || settings.season };
  };

  /** המתאם הפעיל, לפי ההגדרות */
  async function adapterFor(office) {
    if (office.adapter === 'demo') return demoAdapter({ db, now });
    if (office.adapter === 'endpoint') {
      return endpointAdapter({ url: await getSecret(db, cipher, SECRET_URL), key: await getSecret(db, cipher, SECRET_KEY), year: office.year, fetchImpl: officeDeps.fetchImpl ?? fetch });
    }
    if (office.adapter === 'file') {
      const sheet = async () => {
        if (!office.sheetUrl) throw fail(400, 'בחיבור הזה אין סנכרון אוטומטי: מעלים קובץ ייצוא חדש מהפורטל של המשרד, או מגדירים קישור לגיליון־מראה.');
        try { return await google().readSheet(office.sheetUrl); } catch (error) { throw officeFail('sheet', text(error.message, 240) || 'אין גישה לגיליון של המשרד.'); }
      };
      return {
        kind: 'file', canAccept: false,
        async ping() { if (!office.sheetUrl) return { service: 'קובץ ייצוא', manual: true }; const s = await sheet(); return { service: text(s.title, 80), rows: Math.max(0, (s.rows?.length ?? 1) - 1) }; },
        async list() { const s = await sheet(); return { rows: tableToRows(toTable(s.rows ?? []), office.mapping).rows }; },
        async photo(_id, { record } = {}) {
          const ref = record?.data?.photoRef;
          if (!ref) return null;
          try { const p = await google().fetchPhoto(`https://drive.google.com/file/d/${ref}/view`); return p?.bytes ? { mime: p.mime, bytes: Buffer.from(p.bytes) } : null; }
          catch (error) { throw officeFail('photo', text(error.message, 200) || 'אין גישה לתמונה ב־Drive של המשרד.'); }
        },
      };
    }
    return { kind: 'none', canAccept: false,
      async ping() { throw officeFail('not_configured', 'החיבור למשרד עוד לא הוגדר.'); },
      async list() { throw officeFail('not_configured', 'החיבור למשרד עוד לא הוגדר.'); },
      async photo() { return null; } };
  }

  // ===== תקלות בחיבור =====
  /** תזכורת לכל אדמין (פעם אחת לכל תקלה, לא בכל סנכרון) */
  async function alertAdmins(title, body) {
    try {
      const admins = (await db.query("SELECT id FROM users WHERE role = 'admin' AND is_active AND deleted_at IS NULL")).rows;
      for (const a of admins) await ctx.reminders?.notice?.(a.id, { title, body, context: { type: 'link', path: '/admissions/office' } });
      await ctx.reminders?.fireDue?.();
    } catch (e) { console.error('admissions office alert', e.message); }
  }
  async function noteFailure(error, { adapter, by }) {
    const before = await readState();
    // הצד השני מבקש כניסה מחדש לחשבון Google (שרת הגשר): תקלה אחת ותזכורת אחת, ואחריהן לא מנסים שוב ושוב.
    // הסנכרון האוטומטי נעצר עד שבדיקת חיבור או סנכרון מצליחים.
    if (error.officeCode === 'signin_required') {
      if (!before.signin) {
        await recordFault(db, { kind: 'admissions-office', severity: 'error', summary: `החיבור למשרד הגשמי: ${SIGNIN_TEXT}`, details: { adapter, code: 'signin_required' }, userId: by });
        await alertAdmins(SIGNIN_TEXT, 'החיבור של Google בשרת הגשר הסתיים, ולכן הקריאה מהמשרד הגשמי נעצרה.\nאחרי כניסה מחדש בשרת הגשר: "בדיקת חיבור" במסך "המשרד והאיגוד", והסנכרון יחזור לבד.');
      }
      await putSetting(db, STATE_KEY, { ...before, signin: true, lastSyncAt: now().toISOString(), lastError: { at: now().toISOString(), message: SIGNIN_TEXT, code: 'signin_required', theirs: null } });
      return;
    }
    const failures = (before.failures ?? 0) + 1;
    const message = text(error.message, 240) || 'תקלה לא ידועה';
    await recordFault(db, { kind: 'admissions-office', severity: failures >= 2 ? 'error' : 'warn', summary: failures >= 2 ? `החיבור למשרד הגשמי נכשל ${failures} פעמים ברצף: ${message}` : `קריאה מהמשרד הגשמי נכשלה: ${message}`,
      details: { adapter, code: error.officeCode ?? null, theirs: error.theirs ?? null, failures }, userId: by });
    let alerted = before.alerted;
    if (failures >= 2 && !alerted) {
      alerted = true;
      // תזכורת לכל אדמין, פעם אחת עד שהחיבור חוזר
      await alertAdmins('החיבור למשרד הגשמי לא עובד', `הקריאה מהמשרד הגשמי נכשלה פעמיים ברצף.\n${message}\nכדאי לבדוק את הגדרות החיבור במסך "המשרד והאיגוד".`);
    }
    await putSetting(db, STATE_KEY, { ...before, failures, alerted, lastSyncAt: now().toISOString(), lastError: { at: now().toISOString(), message, code: error.officeCode ?? null, theirs: error.theirs ?? null } });
  }

  // ===== סנכרון =====
  /** אחרי שרשומה שויכה למועמד: המסלול נקבע ל"משרד" אם עוד לא נקבע, ו־Accepted שסומן אצלם נרשם גם אצלנו */
  async function afterLinked(applicantId, { userId = null } = {}) {
    const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [applicantId])).rows[0]);
    if (!a || a.mergedInto) return;
    const recs = (await db.query('SELECT id, state, data FROM adm_office_records WHERE applicant_id = $1 AND season = $2', [applicantId, a.season])).rows;
    if (!recs.length) return;
    let touched = false;
    if (!a.track) {
      await db.tx(async q => {
        const r = await q.query("UPDATE adm_applicants SET track = 'office', updated_at = now() WHERE id = $1 AND track IS NULL RETURNING id", [applicantId]);
        if (r.rows.length) { await logEvent(q, applicantId, 'track.set', { track: 'office', auto: true }, { actor: 'system', userId }); touched = true; }
      });
    }
    const accepted = recs.find(r => r.state === 'accepted');
    let mirrored = false;
    if (accepted && !a.officeAcceptedAt) {
      await db.tx(async q => {
        const at = accepted.data?.stateDate ? new Date(`${accepted.data.stateDate}T12:00:00Z`) : now();
        const r = await q.query("UPDATE adm_applicants SET office_accepted_at = $2, office_accepted_by = 'office', updated_at = now() WHERE id = $1 AND office_accepted_at IS NULL RETURNING id", [applicantId, at]);
        if (r.rows.length) { await logEvent(q, applicantId, 'office.accepted', { recordId: accepted.id, via: 'sync' }, { actor: 'office' }); mirrored = true; touched = true; }
      });
    }
    if (touched) await recompute(db, applicantId, { now, userId });
    if (mirrored) await ctx.emit?.('office.accepted', applicantId, { recordId: accepted.id, via: 'sync' });
  }

  /**
   * קריאה מהמשרד ועדכון הרשומות. rows: שורות שכבר נקראו (העלאת קובץ); בלי זה נקראות מהמתאם הפעיל.
   * @returns הדוח: כמה חדשות, כמה השתנו, כמה בלי שינוי, שדות שנזרקו, ומה נכשל
   */
  function sync(options = {}) {
    if (running) throw fail(409, 'סנכרון אחר כבר רץ. נסה שוב בעוד רגע.');
    running = runSync(options).finally(() => { running = null; });
    return running;
  }
  async function runSync({ by = null, rows = null, source = null, dateOrder = null } = {}) {
    const started = Date.now();
    const settings = await admSettings(db);
    const season = settings.season;
    const office = await officeSettings();
    const kind = rows ? 'file' : office.adapter;
    let raw = rows;
    if (!raw) {
      try { raw = (await (await adapterFor(office)).list(season)).rows; }
      catch (error) { if (error.office && error.officeCode !== 'not_configured') await noteFailure(error, { adapter: kind, by }); throw error; }
    }
    const cleaned = cleanOfficeRows(raw, { dateOrder: dateOrder ?? office.dateOrder });
    const existing = new Map((await db.query('SELECT id, data, state, applicant_id FROM adm_office_records WHERE season = $1', [season])).rows.map(r => [r.id, r]));
    const report = { at: now().toISOString(), by, adapter: kind, source, season, total: cleaned.records.length, new: 0, changed: 0, unchanged: 0, gone: 0, linked: 0, unlinked: 0,
      dropped: cleaned.dropped, droppedFields: cleaned.droppedFields, unknownFields: cleaned.unknownFields, madeIds: cleaned.records.filter(r => r.madeId).length, failures: cleaned.problems.map(p => ({ message: `שורה ${p.row}: ${p.message}` })) };
    const toLink = [];
    const seen = new Set();
    for (const record of cleaned.records) {
      const { madeId: _made, ...fields } = record;
      const pk = recordPk(season, record.id);
      seen.add(pk);
      const data = recordData(fields);
      const before = existing.get(pk);
      try {
        if (!before) {
          await db.query('INSERT INTO adm_office_records (id, season, data, ident, state, fetched_at) VALUES ($1,$2,$3,$4,$5,$6)', [pk, season, JSON.stringify(data), JSON.stringify(recordIdent(fields)), record.state, now()]);
          report.new++; toLink.push(pk);
        } else if (stable(withoutLocal(before.data)) !== stable(data) || before.state !== record.state) {
          const next = before.data?._local ? { ...data, _local: before.data._local } : data;
          await db.query('UPDATE adm_office_records SET data = $2, ident = $3, state = $4, fetched_at = $5 WHERE id = $1', [pk, JSON.stringify(next), JSON.stringify(recordIdent(fields)), record.state, now()]);
          report.changed++; toLink.push(pk);
        } else {
          await db.query('UPDATE adm_office_records SET fetched_at = $2 WHERE id = $1', [pk, now()]);
          report.unchanged++;
        }
      } catch (error) { report.failures.push({ id: record.id, message: `הרשומה ${record.id} לא נשמרה` }); console.error('admissions office upsert', error.message); }
    }
    // קריאה מלאה (לא קובץ חלקי): מה שהיה אצלנו ולא הופיע הפעם
    if (!rows) for (const id of existing.keys()) if (!seen.has(id)) report.gone++;

    // שיוך למועמד (חלק E) לרשומות חדשות ולרשומות שהשתנו
    const linkedApplicants = new Set();
    for (const pk of toLink) {
      try {
        await ctx.match?.linkOffice?.(pk);
        const row = (await db.query('SELECT applicant_id FROM adm_office_records WHERE id = $1', [pk])).rows[0];
        if (row?.applicant_id) { linkedApplicants.add(row.applicant_id); await ctx.emit?.('office.record', row.applicant_id, { recordId: pk }); }
      } catch (error) { report.failures.push({ id: pk, message: 'השיוך למועמד נכשל' }); console.error('admissions office link', error.message); }
    }
    // גם רשומות ששויכו בינתיים ביד (במסך ההתאמות): המסלול, ו־Accepted שסומן אצלם
    const pending = (await db.query(`SELECT DISTINCT r.applicant_id FROM adm_office_records r JOIN adm_applicants a ON a.id = r.applicant_id
      WHERE r.season = $1 AND a.merged_into IS NULL AND (a.track IS NULL OR (r.state = 'accepted' AND a.office_accepted_at IS NULL))`, [season])).rows;
    for (const p of pending) { if (!linkedApplicants.has(p.applicant_id)) { try { await afterLinked(p.applicant_id, { userId: by }); } catch (error) { console.error('admissions office reconcile', error.message); } } }
    const totals = (await db.query('SELECT count(*)::int AS n, count(applicant_id)::int AS linked FROM adm_office_records WHERE season = $1', [season])).rows[0];
    report.linked = totals.linked;
    report.unlinked = totals.n - totals.linked;
    report.failures = report.failures.slice(0, 40);
    report.ms = Date.now() - started;
    await writeState({ lastSyncAt: report.at, lastOkAt: report.at, lastError: null, failures: 0, alerted: false, signin: false, report });
    ctx.afterWrite?.();
    return report;
  }

  // ===== תמונות: נקראות מהמשרד רק כשמבקשים לראות, ונשמרות אצלנו =====
  const recordByPk = async id => (await db.query('SELECT * FROM adm_office_records WHERE id = $1', [String(id ?? '')])).rows[0] ?? null;
  const setLocal = (q, id, patch) => q.query(`UPDATE adm_office_records SET data = jsonb_set(data, '{_local}', COALESCE(data->'_local', '{}'::jsonb) || $2::jsonb) WHERE id = $1`, [id, JSON.stringify(patch)]);
  /** @returns {{ file: object } | { none: string }} none: למה אין תמונה, בעברית */
  async function photoOf(record, { me = null } = {}) {
    if (record.photo_file) { const file = await readFile(db, record.photo_file); if (file) return { file }; }
    if (!record.data?.hasPhoto) return { none: 'אין תמונה ברישום שלו במשרד' };
    const local = record.data?._local ?? {};
    // ניסיון שנכשל לא חוזר בכל פתיחה של המסך: רק אחרי שעה, או אחרי שהרשומה התעדכנה
    if (local.photoError && local.photoTriedAt && Date.now() - Date.parse(local.photoTriedAt) < 3_600_000) return { none: local.photoError };
    const office = await officeSettings();
    const adapter = await adapterFor(office);
    let got;
    try { got = await adapter.photo(record.data.id, { season: record.season, record }); }
    catch (error) {
      if (!error.office) throw error;
      if (error.officeCode === 'signin_required') await noteFailure(error, { adapter: office.adapter, by: me?.id ?? null });
      await setLocal(db, record.id, { photoError: text(error.message, 200), photoTriedAt: now().toISOString() });
      return { none: text(error.message, 200) };
    }
    const failWith = async reason => { await setLocal(db, record.id, { photoError: reason, photoTriedAt: now().toISOString() }); return { none: reason }; };
    if (!got?.bytes?.length) return failWith(record.data.photoRef || office.adapter !== 'file' ? 'המשרד לא החזיר תמונה' : 'התמונה שמורה אצל המשרד במקום שאין לנו גישה אליו');
    if (got.bytes.length > PHOTO_MAX) return failWith('התמונה מהמשרד גדולה מדי');
    const mime = sniffMime(got.bytes);                    // הסוג נקבע לפי התוכן, לא לפי מה שהוצהר
    if (!mime) return failWith('הקובץ שהועלה במשרד אינו תמונה (וגם לא PDF), ולכן לא נשמר');
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[mime];
    const saved = await db.tx(async q => {
      const f = await saveFile(q, { kind: 'office', applicantId: record.applicant_id, filename: `office-${String(record.data.id).replace(/[^\w-]+/g, '_')}.${ext}`, mime, bytes: got.bytes, createdBy: me?.id ?? null });
      await q.query(`UPDATE adm_office_records SET photo_file = $2, data = data #- '{_local,photoError}' WHERE id = $1`, [record.id, f.id]);
      return f;
    });
    return { file: await readFile(db, saved.id) };
  }

  // ===== תצוגה =====
  function recordOut(row, { names = new Map(), photoMime = null } = {}) {
    const d = row.data ?? {};
    const local = d._local ?? {};
    return {
      id: row.id, officeId: d.id ?? '', season: row.season, name: displayName(d), nameEn: englishName(d),
      firstName: d.firstName ?? '', lastName: d.lastName ?? '', firstNameEn: d.firstNameEn ?? '', lastNameEn: d.lastNameEn ?? '',
      birthDate: d.birthDate ?? null, birthDateHebrew: d.birthDateHebrew ?? '', phone: d.phone ?? null, phoneRaw: d.phoneRaw ?? '', email: d.email ?? null, homePhone: d.homePhone ?? null,
      fatherName: d.fatherName ?? '', motherName: d.motherName ?? '', fatherPhone: d.fatherPhone ?? null, motherPhone: d.motherPhone ?? null, fatherEmail: d.fatherEmail ?? null, motherEmail: d.motherEmail ?? null,
      address: d.address ?? '', city: d.city ?? '', region: d.region ?? '', zip: d.zip ?? '', country: d.country ?? '', yeshiva: d.yeshiva ?? '', citizenship: d.citizenship ?? '', shiur: d.shiur ?? '',
      dormStatus: d.dormStatus ?? '', registrationProgress: d.registrationProgress ?? '', submittedAt: d.submittedAt ?? null,
      state: row.state ?? 'unknown', stateLabel: OFFICE_STATE_LABELS[row.state] ?? OFFICE_STATE_LABELS.unknown, status: d.status ?? '', stateDate: d.stateDate ?? null, statusNote: d.statusNote ?? '',
      hasPhoto: !!d.hasPhoto, photoFile: row.photo_file ?? null, photoIsImage: photoMime ? photoMime.startsWith('image/') : null, photoError: local.photoError ?? null,
      applicantId: row.applicant_id ?? null, linkState: row.link_state, firstSeenAt: isoOf(row.first_seen_at), fetchedAt: isoOf(row.fetched_at),
      acceptSentAt: isoOf(row.accept_sent_at), acceptSentBy: row.accept_sent_by ?? null, acceptSentByName: names.get(row.accept_sent_by) ?? null,
      accept: local.accept ?? null, manualMark: local.manual ?? null,
    };
  }
  const applicantBrief = a => (a ? { id: a.id, no: a.no, name: applicantName(a), firstName: a.firstName, lastName: a.lastName, yeshiva: a.yeshiva, stage: a.stage, decision: a.decision, grade: a.grade, track: a.track,
    officeAcceptedAt: isoOf(a.officeAcceptedAt), missing: a.missing, phone: a.phone, email: a.email, photoFile: a.photoFile } : null);

  /** כל הרשומות של המחזור, עם המועמד שכל אחת משויכת אליו ועם הסימונים למסך */
  async function loadRecords(season) {
    const rows = (await db.query('SELECT * FROM adm_office_records WHERE season = $1 ORDER BY first_seen_at DESC, id LIMIT 3000', [season])).rows;
    const ids = [...new Set(rows.map(r => r.applicant_id).filter(Boolean))];
    const applicants = new Map(ids.length ? (await db.query('SELECT * FROM adm_applicants WHERE id = ANY($1) AND merged_into IS NULL', [ids])).rows.map(r => [r.id, applicantOut(r)]) : []);
    const mimes = new Map((await db.query("SELECT id, mime FROM adm_files WHERE kind = 'office' AND id = ANY($1)", [rows.map(r => r.photo_file).filter(Boolean)])).rows.map(r => [r.id, r.mime]));
    const names = await userNames(rows.map(r => r.accept_sent_by));
    const lastOk = (await readState()).lastOkAt;
    const list = rows.map(row => {
      const a = applicants.get(row.applicant_id) ?? null;
      const accepted = !!a && ACCEPTED.includes(a.decision);
      const there = row.state === 'accepted';
      return { ...recordOut(row, { names, photoMime: mimes.get(row.photo_file) ?? null }), applicant: applicantBrief(a),
        flags: { unlinked: !a, acceptPending: accepted && !there, ahead: there && !accepted, noQuestionnaire: !!a && a.missing.includes('questionnaire'),
          // כל רשומה שנקראה בסנכרון האחרון קיבלה זמן קריאה שאינו מוקדם מתחילתו: מי שנשאר מאחור לא הופיע בו
          gone: !!lastOk && !!row.fetched_at && new Date(row.fetched_at).getTime() < Date.parse(lastOk) } };
    });
    const notRegistered = (await db.query(`SELECT a.* FROM adm_applicants a WHERE a.season = $1 AND a.merged_into IS NULL AND a.decision IN ('accepted', 'conditional') AND a.track IN ('office', 'both')
      AND NOT EXISTS (SELECT 1 FROM adm_office_records r WHERE r.applicant_id = a.id) ORDER BY a.last_name, a.first_name LIMIT 1000`, [season])).rows.map(r => applicantBrief(applicantOut(r)));
    const count = f => list.filter(r => r.flags[f]).length;
    const pendingHere = count('acceptPending');
    return { rows: list, notRegistered, counts: { records: list.length, linked: list.length - count('unlinked'), unlinked: count('unlinked'), acceptedThere: list.filter(r => r.state === 'accepted').length,
      acceptPending: pendingHere, acceptedWaiting: pendingHere, ahead: count('ahead'), noQuestionnaire: count('noQuestionnaire'), notRegistered: notRegistered.length } };
  }

  const COMPARE = [['firstName', 'שם פרטי', 'name'], ['lastName', 'שם משפחה', 'name'], ['birthDate', 'תאריך לידה', 'date'], ['phone', 'טלפון', 'phone'], ['email', 'מייל', 'email'], ['fatherName', 'שם האב', 'name'], ['motherName', 'שם האם', 'name'],
    ['fatherPhone', 'טלפון האב', 'phone'], ['motherPhone', 'טלפון האם', 'phone'], ['fatherEmail', 'מייל האב', 'email'], ['motherEmail', 'מייל האם', 'email'], ['city', 'עיר', 'text'], ['country', 'מדינה', 'text'], ['yeshiva', 'ישיבה', 'text']];
  /** הפרטים שלנו מול הפרטים במשרד, שדה־שדה */
  function compare(a, rec) {
    return COMPARE.map(([key, label, type]) => {
      const ours = a[key] ?? '';
      const theirs = rec[key] ?? '';
      let state = 'same';
      if (!ours && !theirs) state = 'empty';
      else if (!ours) state = 'only-theirs';
      else if (!theirs) state = 'only-ours';
      else if (type === 'phone') state = phoneTail(ours) === phoneTail(theirs) ? 'same' : 'differs';
      else if (type === 'email') state = normEmail(ours) === normEmail(theirs) ? 'same' : 'differs';
      else if (type === 'date') state = String(ours) === String(theirs) ? 'same' : 'differs';
      else state = normName(ours) === normName(theirs) ? 'same' : (HEBREW.test(ours) !== HEBREW.test(theirs) ? 'other-script' : 'differs');
      return { key, label, type, ours, theirs, state };
    }).filter(f => f.state !== 'empty');
  }

  // ===== סימון Accepted במשרד =====
  /** תלמיד אחד. לא נזרקת שגיאה: התוצאה חוזרת לכל תלמיד בנפרד. */
  async function acceptOne(me, id, { note, office, adapter }) {
    const row = (await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0];
    const a = applicantOut(row);
    if (!a || a.mergedInto) return { id, ok: false, reason: 'not-found', error: 'המועמד לא נמצא' };
    const name = applicantName(a);
    if (!ACCEPTED.includes(a.decision)) return { id, name, ok: false, reason: 'not-accepted-here', error: 'המועמד עוד לא התקבל אצלנו, ולכן אי אפשר לסמן אותו במשרד' };
    const recs = (await db.query('SELECT * FROM adm_office_records WHERE applicant_id = $1 AND season = $2 ORDER BY first_seen_at', [id, a.season])).rows;
    if (!recs.length) return { id, name, ok: false, reason: 'no-record', error: 'לא נמצא רישום שלו במשרד (אולי עוד לא נרשם שם, או שהרשומה עוד לא שויכה אליו)' };
    if (recs.some(r => r.state === 'accepted')) return { id, name, ok: false, reason: 'already', error: 'הוא כבר מסומן Accepted במשרד' };
    if (recs.length > 1) return { id, name, ok: false, reason: 'many-records', error: 'כמה רשומות במשרד משויכות אליו. צריך להשאיר אחת במסך ההתאמות, ואז לסמן.' };
    const rec = recs[0];
    const officeId = rec.data?.id ?? '';
    const local = rec.data?._local ?? {};

    // קובץ ייצוא או גיליון־מראה: אין לנו דרך לסמן אצלם. רושמים רק שהמנהל סימן בפורטל שלהם.
    if (office.adapter === 'file') {
      await db.tx(async q => {
        const at = now();
        await setLocal(q, rec.id, { manual: { at: at.toISOString(), by: me.id, note } });
        await q.query('UPDATE adm_applicants SET office_accepted_at = COALESCE(office_accepted_at, $2), office_accepted_by = COALESCE(office_accepted_by, $3), updated_at = now() WHERE id = $1', [id, at, me.id]);
        await logEvent(q, id, 'office.accepted', { recordId: rec.id, manual: true, note }, { userId: me.id });
        await admAudit(q, me, 'office.accept', id, { name, recordId: rec.id, officeId, manual: true, note, answer: 'סומן אצלם ידנית' });
      });
      await recompute(db, id, { now, userId: me.id });
      await ctx.emit?.('office.accepted', id, { recordId: rec.id, manual: true });
      return { id, name, ok: true, manual: true, state: rec.state };
    }
    if (!adapter.canAccept || typeof adapter.accept !== 'function') return { id, name, ok: false, reason: 'not-supported', error: 'בחיבור הזה אי אפשר לסמן Accepted מכאן' };
    // ניסיון קודם שלא ברור אם בוצע: לא שולחים שוב עד שסנכרון מראה מה המצב אצלם
    if (rec.accept_sent_at && local.accept?.uncertain && new Date(rec.fetched_at).getTime() <= new Date(rec.accept_sent_at).getTime()) {
      return { id, name, ok: false, reason: 'unclear', error: 'הסימון כבר נשלח למשרד ולא חזרה תשובה ברורה. צריך לסנכרן (או לבדוק בפורטל של המשרד) לפני שמנסים שוב, כדי שהמשרד לא ישלח את מייל הקבלה פעמיים.' };
    }
    // נרשם שהבקשה יוצאת לפני שהיא יוצאת: גם אם השרת נופל באמצע, לא יישלח סימון שני "בעיוור"
    const sentAt = now();
    await db.tx(async q => {
      await q.query('UPDATE adm_office_records SET accept_sent_at = $2, accept_sent_by = $3 WHERE id = $1', [rec.id, sentAt, me.id]);
      await setLocal(q, rec.id, { accept: { at: sentAt.toISOString(), by: me.id, ok: null, uncertain: true, answer: 'נשלח, ממתין לתשובה' } });
    });
    let result = null, error = null;
    try { result = await adapter.accept(officeId, { note, user: text(me.name, 80), season: a.season }); } catch (e) { error = e; }
    if (error && !error.office) { console.error('admissions office accept', error.message); error = officeFail('internal', 'תקלה בשליחת הסימון למשרד.', { uncertain: true }); }
    if (error?.officeCode === 'signin_required') await noteFailure(error, { adapter: office.adapter, by: me.id });
    const ok = !error && result?.state === 'accepted';
    const already = error?.officeCode === 'already_accepted';
    const answer = error ? { ok: false, code: error.officeCode, message: text(error.message, 240), theirs: error.theirs ?? null } : { ok, ...result.answer, state: result.state };
    await db.tx(async q => {
      await setLocal(q, rec.id, { accept: { at: sentAt.toISOString(), by: me.id, ok: ok || already, uncertain: !!error?.uncertain, code: error?.officeCode ?? null, answer: error ? answer.message : answer.status || 'Accepted', emailSent: result?.answer?.emailSent ?? null } });
      if (ok || already) {
        await q.query("UPDATE adm_office_records SET state = 'accepted' WHERE id = $1", [rec.id]);
        await q.query('UPDATE adm_applicants SET office_accepted_at = COALESCE(office_accepted_at, $2), office_accepted_by = COALESCE(office_accepted_by, $3), updated_at = now() WHERE id = $1', [id, sentAt, already ? 'office' : me.id]);
        await logEvent(q, id, 'office.accepted', { recordId: rec.id, note, answer, already: already || undefined }, { userId: me.id });
      } else await logEvent(q, id, 'office.accept-failed', { recordId: rec.id, note, answer }, { userId: me.id });
      await admAudit(q, me, ok ? 'office.accept' : 'office.accept-failed', id, { name, recordId: rec.id, officeId, note, answer });
    });
    if (ok || already) {
      await recompute(db, id, { now, userId: me.id });
      await ctx.emit?.('office.accepted', id, { recordId: rec.id });
    }
    if (ok) return { id, name, ok: true, state: 'accepted', emailSent: result.answer?.emailSent ?? null };
    if (already) return { id, name, ok: false, reason: 'already', error: 'הוא כבר מסומן Accepted במשרד (עודכן גם אצלנו)' };
    if (error) await recordFault(db, { kind: 'admissions-office', severity: 'warn', summary: `סימון Accepted במשרד נכשל: ${text(error.message, 200)}`, details: { applicantId: id, recordId: rec.id, code: error.officeCode, theirs: error.theirs ?? null, uncertain: !!error.uncertain }, userId: me.id });
    return { id, name, ok: false, reason: error?.uncertain ? 'unclear' : 'failed', error: error ? text(error.message, 240) + (error.theirs ? ` (הודעת המשרד: ${error.theirs})` : '') : 'המשרד לא אישר את הסימון' };
  }

  // ===== האיגוד =====
  async function unionData(season) {
    const rows = (await db.query(`SELECT * FROM adm_applicants WHERE season = $1 AND merged_into IS NULL AND (
      (decision IN ('accepted', 'conditional') AND track IN ('union', 'both')) OR union_reported_at IS NOT NULL) ORDER BY last_name, first_name LIMIT 3000`, [season])).rows.map(applicantOut);
    const ids = rows.map(a => a.id);
    const last = new Map(ids.length ? (await db.query(`SELECT DISTINCT ON (applicant_id) applicant_id, data FROM adm_events WHERE kind = 'union.reported' AND applicant_id = ANY($1) ORDER BY applicant_id, id DESC`, [ids])).rows.map(r => [r.applicant_id, r.data ?? {}]) : []);
    const names = await userNames(rows.map(a => a.unionReportedBy));
    const out = [];
    const removed = [];
    for (const a of rows) {
      const inList = ACCEPTED.includes(a.decision) && ['union', 'both'].includes(a.track);
      const approved = !!a.approvedAt;
      const snap = last.get(a.id) ?? {};
      const base = { id: a.id, no: a.no, name: applicantName(a), firstName: a.firstName, lastName: a.lastName, yeshiva: a.yeshiva ?? '', city: a.city ?? '', phone: a.phone, email: a.email, fatherPhone: a.fatherPhone,
        decision: a.decision, decidedAt: isoOf(a.decidedAt), track: a.track, approved, approvedAt: isoOf(a.approvedAt), arrivedAt: isoOf(a.arrivedAt), stage: a.stage,
        reportedAt: isoOf(a.unionReportedAt), reportedBy: names.get(a.unionReportedBy) ?? null };
      if (!inList) { removed.push({ ...base, status: 'removed', why: !ACCEPTED.includes(a.decision) ? 'ההחלטה השתנתה' : 'עבר למסלול אחר' }); continue; }
      // מה השתנה מאז שדווח: עוד לא דווח · אושר לשיבוץ מאז · האישור בוטל מאז.
      // דיווח שסומן בלי לרשום אם היה מאושר (סימון מתיק המועמד): משווים את מועד האישור למועד הדיווח.
      const was = typeof snap.approved === 'boolean' ? snap.approved : approved && new Date(a.approvedAt).getTime() <= new Date(a.unionReportedAt ?? 0).getTime();
      const status = !a.unionReportedAt ? 'new' : approved && !was ? 'approved-since' : !approved && was ? 'unapproved-since' : 'reported';
      out.push({ ...base, status });
    }
    const store = await getSetting(db, UNION_KEY, {});
    const reports = (Array.isArray(store?.reports) ? store.reports : []).filter(r => r.season === season).slice(0, 12).map(r => ({ id: r.id, at: r.at, byName: r.byName ?? null, count: r.count ?? r.ids?.length ?? 0 }));
    return { rows: out, removed, reports, counts: { all: out.length, new: out.filter(r => r.status !== 'reported').length, approved: out.filter(r => r.approved).length, reported: out.filter(r => r.reportedAt).length, removed: removed.length } };
  }

  // ===== העלאת קובץ ייצוא או קישור לגיליון־מראה =====
  async function readUpload(body) {
    if (body?.sheetUrl) {
      const url = text(body.sheetUrl, 400);
      if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{10,}/.test(url)) throw fail(400, 'הקישור אינו קישור לגיליון Google (docs.google.com/spreadsheets/...)');
      let sheet;
      try { sheet = await google().readSheet(url); } catch (error) { throw fail(400, text(error.message, 240) || 'אין גישה לגיליון'); }
      return { table: toTable(sheet.rows ?? []), title: text(sheet.title, 120), sheetUrl: url };
    }
    const m = /^data:[^;,]*;base64,([A-Za-z0-9+/=]+)$/.exec(String(body?.dataUrl ?? ''));
    if (!m) throw fail(400, 'לא התקבל קובץ. מעלים קובץ Excel (xlsx) או CSV שיוצא מהפורטל של המשרד, או מדביקים קישור לגיליון־מראה.');
    const bytes = Buffer.from(m[1], 'base64');
    if (!bytes.length) throw fail(400, 'הקובץ ריק');
    if (bytes.length > 12_000_000) throw fail(413, 'הקובץ גדול מדי');
    let raw;
    try { raw = bytes[0] === 0x50 && bytes[1] === 0x4B ? readXlsx(bytes).rows : readCsv(bytes).rows; } catch { throw fail(400, 'לא הצלחנו לקרוא את הקובץ. צריך קובץ Excel (xlsx) או CSV.'); }
    return { table: toTable(raw), title: text(body.filename, 120) || 'קובץ ייצוא', sheetUrl: null };
  }
  const cleanMapping = (mapping, headers) => {
    const out = {};
    for (const h of headers) { const v = mapping?.[h]; if (v === '' || OFFICE_FIELDS.includes(v)) out[h] = v; }
    return out;
  };

  const idList = (value, max) => {
    const list = Array.isArray(value) ? [...new Set(value.map(v => String(v ?? '').trim()).filter(Boolean))] : [];
    if (!list.length) throw fail(400, 'לא נבחרו מועמדים');
    if (list.length > max) throw fail(400, `אפשר לבחור עד ${max} מועמדים בפעם אחת`);
    if (list.some(id => id.length > 60)) throw fail(400, 'מזהה לא תקין');
    return list;
  };

  const routes = {
    // מצב החיבור: איזה מתאם, מתי סונכרן, מה נכשל, והמספרים. המפתח והכתובת לא מוחזרים לעולם, רק "מוגדר".
    'GET /api/admissions/office/status': async ({ me, url }) => {
      needAdm(me, 'manage');
      const { settings, season } = await seasonOf(url);
      const office = await officeSettings();
      const state = await readState();
      const savedUrl = await getSecret(db, cipher, SECRET_URL);
      const hasKey = !!(await getSecret(db, cipher, SECRET_KEY));
      const byName = state.report?.by ? (await userNames([state.report.by])).get(state.report.by) ?? null : null;
      const { counts } = await loadRecords(season);
      const health = office.adapter === 'none' ? 'off' : state.signin ? 'signin' : state.lastError ? (state.failures >= 2 ? 'down' : 'warn') : state.lastOkAt ? 'ok' : 'new';
      return { adapter: office.adapter, adapterLabel: ADAPTER_LABELS[office.adapter], adapters: ADAPTERS.filter(a => a !== 'demo' || ctx.demo).map(key => ({ key, label: ADAPTER_LABELS[key] })),
        behind: office.behind, behindLabel: BEHIND_LABELS[office.behind], behinds: Object.entries(BEHIND_LABELS).map(([key, label]) => ({ key, label })),
        configured: { url: !!savedUrl, urlHost: savedUrl ? safeUrl(savedUrl)?.hostname ?? null : null, key: hasKey }, sheetUrl: office.sheetUrl, year: officeYear(season, office.year), yearSet: !!office.year, dateOrder: office.dateOrder,
        canEditSecret: me.role === 'admin', canAccept: ['demo', 'endpoint'].includes(office.adapter), acceptManual: office.adapter === 'file', auto: office.adapter === 'endpoint' && !ctx.demo, everyHours: SYNC_EVERY_MS / 3_600_000,
        health, signinRequired: !!state.signin, lastSyncAt: state.lastSyncAt, lastOkAt: state.lastOkAt, lastError: state.lastError, failures: state.failures, report: state.report ? { ...state.report, byName } : null,
        counts, season, seasons: settings.seasons, demo: !!ctx.demo };
    },

    // בחירת המתאם וההגדרות שלו. הכתובת והמפתח של נקודת הגישה: רק אדמין, נשמרים מוצפנים, ולא מוחזרים.
    'POST /api/admissions/office/settings': async ({ me, body }) => {
      needAdm(me, 'manage');
      const secret = body?.url !== undefined || body?.key !== undefined;
      if (secret && me.role !== 'admin') throw fail(403, 'רק אדמין יכול להגדיר את הכתובת והמפתח של המשרד');
      const before = await officeSettings();
      const next = { ...before };
      if (body?.adapter !== undefined) {
        if (!ADAPTERS.includes(body.adapter) || (body.adapter === 'demo' && !ctx.demo)) throw fail(400, 'סוג חיבור לא מוכר');
        next.adapter = body.adapter;
      }
      if (body?.sheetUrl !== undefined) {
        const s = text(body.sheetUrl, 400);
        if (s && !/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]{10,}/.test(s)) throw fail(400, 'הקישור אינו קישור לגיליון Google (docs.google.com/spreadsheets/...)');
        next.sheetUrl = s;
      }
      if (body?.year !== undefined) {
        const y = text(body.year, 12);
        if (y && !/^\d{8}$/.test(y)) throw fail(400, 'שנת הלימודים במשרד נכתבת כשמונה ספרות, למשל 20272028');
        next.year = y;
      }
      if (body?.dateOrder !== undefined) next.dateOrder = body.dateOrder === 'dmy' ? 'dmy' : 'mdy';
      if (body?.behind !== undefined) {
        if (!BEHIND_LABELS[body.behind]) throw fail(400, 'צריך לבחור מה עומד מאחורי הכתובת: נקודת גישה של המשרד, או שרת הגשר שלנו');
        next.behind = body.behind;
      }
      let urlChanged = false, keyChanged = false;
      if (body?.url !== undefined) {
        const u = text(body.url, 600);
        if (u) {
          const parsed = safeUrl(u);
          if (!parsed) throw fail(400, 'הכתובת צריכה להתחיל ב־https:// ולהיות כתובת של שרת חיצוני');
          if ([...parsed.searchParams.keys()].some(k => /key|token|secret|pass/i.test(k))) throw fail(400, 'הכתובת מכילה מפתח. את המפתח מזינים בשדה נפרד, והוא נשלח בגוף הבקשה בלבד.');
        }
        await setSecret(db, cipher, SECRET_URL, u || null, me.id);
        urlChanged = true;
      }
      if (body?.key !== undefined) {
        const k = String(body.key ?? '').trim();
        if (k && (k.length < 16 || k.length > 400 || /\s/.test(k))) throw fail(400, 'המפתח צריך להיות רצף אחד של 16 תווים לפחות, בלי רווחים');
        await setSecret(db, cipher, SECRET_KEY, k || null, me.id);
        keyChanged = true;
      }
      await db.tx(async q => {
        await putSetting(q, OFFICE_KEY, next);
        await admAudit(q, me, 'office.settings', OFFICE_KEY, { adapter: next.adapter, behind: next.behind, sheetUrl: next.sheetUrl ? 'מוגדר' : '', year: next.year, dateOrder: next.dateOrder, urlChanged, keyChanged }, { adapter: before.adapter, behind: before.behind, year: before.year });
      });
      // חיבור שהוחלף מתחיל מחדש: תקלות ישנות של החיבור הקודם לא נשארות על המסך
      if (next.adapter !== before.adapter || urlChanged || keyChanged) await writeState({ lastError: null, failures: 0, alerted: false, signin: false });
      return { ok: true, adapter: next.adapter };
    },

    // בדיקת החיבור (ping): לא משנה דבר. תקלה חוזרת כתשובה, לא כשגיאה, כדי שהחלונית תציג אותה.
    'POST /api/admissions/office/test': async ({ me }) => {
      needAdm(me, 'manage');
      const office = await officeSettings();
      try {
        const info = await (await adapterFor(office)).ping();
        // החיבור חזר (למשל אחרי כניסה מחדש בשרת הגשר): הסנכרון האוטומטי ממשיך
        if ((await readState()).signin) await writeState({ signin: false, lastError: null, failures: 0, alerted: false });
        return { ok: true, adapter: office.adapter, info };
      } catch (error) {
        if (!error.office && error.status !== 400) throw error;
        if (error.officeCode === 'signin_required') await noteFailure(error, { adapter: office.adapter, by: me.id });
        return { ok: false, adapter: office.adapter, error: text(error.message, 240), theirs: error.theirs ?? null, signinRequired: error.officeCode === 'signin_required' };
      }
    },

    'POST /api/admissions/office/sync': async ({ me }) => {
      needAdm(me, 'manage');
      const report = await sync({ by: me.id });
      await admAudit(db, me, 'office.sync', OFFICE_KEY, { adapter: report.adapter, total: report.total, new: report.new, changed: report.changed, dropped: report.dropped });
      return { report };
    },

    // קובץ ייצוא או קישור לגיליון־מראה. בלי commit: תצוגה מקדימה והתאמת העמודות, ושום דבר לא נשמר. עם commit: הרשומות נקלטות.
    'POST /api/admissions/office/upload': async ({ me, body }) => {
      needAdm(me, 'manage');
      const { table, title, sheetUrl } = await readUpload(body);
      if (!table.headers.length || !table.rows.length) throw fail(400, 'לא נמצאו שורות בקובץ');
      const office = await officeSettings();
      const mapping = cleanMapping(body.mapping, table.headers);
      const dateOrder = body.dateOrder === 'dmy' ? 'dmy' : body.dateOrder === 'mdy' ? 'mdy' : office.dateOrder;
      const built = tableToRows(table, mapping);
      if (body.commit !== true) {
        const cleaned = cleanOfficeRows(built.rows, { dateOrder });
        return { preview: true, title, total: table.rows.length, readable: cleaned.records.length, columns: built.columns, fields: OFFICE_FIELDS.filter(f => f !== 'hasPhoto').map(key => ({ key, label: OFFICE_FIELD_LABELS[key] })),
          dropped: cleaned.dropped, droppedFields: cleaned.droppedFields, unknownFields: cleaned.unknownFields, problems: cleaned.problems.slice(0, 10), dateOrder,
          noId: !built.columns.some(c => c.field === 'id'),
          sample: cleaned.records.slice(0, 5).map(r => ({ id: r.madeId ? '' : r.id, name: displayName(r), nameEn: englishName(r), birthDate: r.birthDate, phone: r.phone, email: r.email, yeshiva: r.yeshiva, state: OFFICE_STATE_LABELS[r.state] })) };
      }
      const report = await sync({ by: me.id, rows: built.rows, source: title, dateOrder });
      // הקישור וההתאמה נשמרים, כך ש"סנכרן עכשיו" יקרא שוב את אותו גיליון
      await db.tx(async q => {
        await putSetting(q, OFFICE_KEY, { ...office, adapter: body.keepAdapter === true ? office.adapter : 'file', dateOrder, ...(sheetUrl ? { sheetUrl, mapping } : {}) });
        await admAudit(q, me, 'office.upload', OFFICE_KEY, { source: title, sheet: !!sheetUrl, total: report.total, new: report.new, changed: report.changed, dropped: report.dropped, droppedFields: report.droppedFields });
      });
      return { report };
    },

    // כל הרשומות של המחזור, עם השיוך למועמד, המצב אצלם מול המצב אצלנו, ורשימות החריגים
    'GET /api/admissions/office/records': async ({ me, url }) => {
      needAdm(me, 'manage');
      const { season } = await seasonOf(url);
      return { season, ...(await loadRecords(season)) };
    },

    // הרישום של מועמד אחד במשרד, מול הפרטים שאצלנו
    'GET /api/admissions/office/record': async ({ me, url }) => {
      needAdm(me, 'view');
      const id = url.searchParams.get('applicant');
      if (!id) throw fail(400, 'חסר מזהה מועמד');
      const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]);
      if (!a) throw fail(404, 'המועמד לא נמצא');
      const rows = (await db.query('SELECT * FROM adm_office_records WHERE applicant_id = $1 ORDER BY season DESC, first_seen_at', [id])).rows;
      const names = await userNames([...rows.map(r => r.accept_sent_by), a.officeAcceptedBy, a.unionReportedBy]);
      const mimes = new Map((await db.query("SELECT id, mime FROM adm_files WHERE kind = 'office' AND id = ANY($1)", [rows.map(r => r.photo_file).filter(Boolean)])).rows.map(r => [r.id, r.mime]));
      const office = await officeSettings();
      const state = await readState();
      const records = rows.map(r => { const out = recordOut(r, { names, photoMime: mimes.get(r.photo_file) ?? null }); return { ...out, fields: compare(a, out) }; });
      const manage = admCan(me, 'manage');
      return {
        applicant: { id: a.id, name: applicantName(a), decision: a.decision, track: a.track, season: a.season, hasPhoto: !!a.photoFile,
          officeAcceptedAt: isoOf(a.officeAcceptedAt), officeAcceptedBy: a.officeAcceptedBy === 'office' ? 'המשרד' : names.get(a.officeAcceptedBy) ?? null,
          unionReportedAt: isoOf(a.unionReportedAt), unionReportedBy: names.get(a.unionReportedBy) ?? null, approved: !!a.approvedAt },
        records, adapter: office.adapter, lastOkAt: state.lastOkAt,
        can: { manage, accept: manage && ['demo', 'endpoint', 'file'].includes(office.adapter) && ACCEPTED.includes(a.decision) && records.length === 1 && records[0].state !== 'accepted', manual: office.adapter === 'file' },
      };
    },

    // התמונה מהמשרד. נקראת משם בפעם הראשונה שמבקשים אותה, נבדקת לפי התוכן, ונשמרת אצלנו.
    'GET /api/admissions/office/photo': async ({ me, url }) => {
      needAdm(me, 'view');
      const id = url.searchParams.get('id');
      if (!id) throw fail(400, 'חסר מזהה רשומה');
      const record = await recordByPk(id);
      if (!record) throw fail(404, 'הרשומה לא נמצאה');
      const got = await photoOf(record, { me });
      if (!got.file) throw fail(404, got.none);
      return fileResult(got.file, { download: url.searchParams.get('download') === '1' });
    },

    // אותה תמונה כנתון (לעוזר ולחיבורים, שאינם מקבלים קובץ). רק תמונה אמיתית, ועד גודל סביר.
    'GET /api/admissions/office/photo-data': async ({ me, url, ip }) => {
      needAdm(me, 'manage');
      const id = url.searchParams.get('id') ?? '';
      const applicant = url.searchParams.get('applicant') ?? '';
      if (!id && !applicant) throw fail(400, 'חסר מזהה רשומה או מזהה מועמד');
      const record = id ? await recordByPk(id) : (await db.query('SELECT * FROM adm_office_records WHERE applicant_id = $1 ORDER BY season DESC, first_seen_at LIMIT 1', [applicant])).rows[0];
      if (!record) throw fail(404, id ? 'הרשומה לא נמצאה' : 'לא נמצא רישום שלו במשרד');
      const got = await photoOf(record, { me });
      if (!got.file) throw fail(404, got.none);
      await admAudit(db, me, 'office.photo', record.id, { applicantId: record.applicant_id, via: ip === 'mcp' ? 'mcp' : 'ai' });
      const base = { recordId: record.id, applicantId: record.applicant_id, name: displayName(record.data ?? {}), mime: got.file.mime, size: got.file.size };
      if (!got.file.mime.startsWith('image/')) return { ...base, image: false, note: 'במשרד הועלה קובץ PDF במקום תמונה' };
      if (got.file.size > AI_PHOTO_MAX) return { ...base, image: false, note: 'התמונה גדולה מדי להעברה כאן. אפשר לראות אותה בתיק המועמד במערכת.' };
      return { ...base, image: true, base64: got.file.bytes.toString('base64') };
    },

    // התמונה מהמשרד הופכת לתמונת התיק (כשאין לו תמונה, או כשמבקשים להחליף)
    'POST /api/admissions/office/use-photo': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = text(body?.applicant, 60);
      if (!id) throw fail(400, 'חסר מזהה מועמד');
      const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]);
      if (!a) throw fail(404, 'המועמד לא נמצא');
      if (a.photoFile && body.replace !== true) throw fail(409, 'כבר יש תמונה בתיק');
      const record = (await db.query('SELECT * FROM adm_office_records WHERE applicant_id = $1 AND ($2 = \'\' OR id = $2) ORDER BY season DESC, first_seen_at LIMIT 1', [id, text(body.record, 120)])).rows[0];
      if (!record) throw fail(404, 'לא נמצא רישום שלו במשרד');
      const got = await photoOf(record, { me });
      if (!got.file) throw fail(404, got.none);
      if (!got.file.mime.startsWith('image/')) throw fail(400, 'במשרד הועלה קובץ שאינו תמונה');
      if (got.file.size > OWN_PHOTO_MAX) throw fail(413, 'התמונה מהמשרד גדולה מדי לתמונת התיק');
      const saved = await db.tx(async q => {
        const f = await saveFile(q, { kind: 'photo', applicantId: id, filename: got.file.filename, mime: got.file.mime, bytes: got.file.bytes, createdBy: me.id });
        await q.query('UPDATE adm_applicants SET photo_file = $2, updated_at = now() WHERE id = $1', [id, f.id]);
        await logEvent(q, id, 'photo.from-office', { fileId: f.id, recordId: record.id }, { userId: me.id });
        return f;
      });
      await recompute(db, id, { now, userId: me.id });
      return { ok: true, photoFile: saved.id };
    },

    // סימון Accepted במשרד. רק בלחיצה מפורשת של מנהל במסך: הנתיב דוחה קריאה שלא הגיעה מהדפדפן (עוזר ה־AI, חיבור MCP).
    'POST /api/admissions/office/accept': async ({ me, body, res, ip, via }) => {
      needAdm(me, 'manage');
      // Two callers only: a click on the screen (a real HTTP response), or the execution of an AI approval card that a user with admissions.manage
      // approved by clicking "מאשר" in the system (POST /api/ai/action passes AI_APPROVED as via; a symbol cannot come from a request body,
      // and an MCP call never passes it). A request from Claude/ChatGPT only opens such a card (src/adm-tools.mjs, office_accept).
      const fromScreen = !!res && typeof res.setHeader === 'function' && ip !== 'mcp';
      const approvedCard = via === Symbol.for('rishum.ai.approvedCard') && ip !== 'mcp';
      if (!fromScreen && !approvedCard) throw fail(403, 'סימון Accepted במשרד הגשמי נעשה רק באישור מפורש של מנהל: בלחיצה במסך "המשרד והאיגוד", או בלחיצה על "מאשר" בכרטיס האישור שבמערכת.');
      if (body?.confirm !== true) throw fail(400, 'הסימון במשרד אינו הפיך מכאן, ולכן צריך לאשר אותו במפורש');
      const ids = idList(body.ids, 50);
      const note = text(body.note, 300);
      const office = await officeSettings();
      if (office.adapter === 'none') throw fail(400, 'החיבור למשרד עוד לא הוגדר');
      const adapter = await adapterFor(office);
      const results = [];
      for (const id of ids) results.push(await acceptOne(me, id, { note, office, adapter }));
      ctx.afterWrite?.();
      return { results, done: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, manual: office.adapter === 'file' };
    },

    // מסלול הלינה והתשלום של מועמד (משרד / איגוד / שניהם / סידור עצמי). משמש את כרטיס המועמד ואת עוזר ה־AI.
    'POST /api/admissions/office/track': async ({ me, body }) => {
      needAdm(me, 'manage');
      const id = text(body?.id, 60);
      if (!id) throw fail(400, 'חסר מזהה מועמד');
      const track = body?.track ?? null;
      if (track !== null && !TRACKS.some(tr => tr.key === track)) throw fail(400, 'מסלול לא מוכר');
      const a = applicantOut((await db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0]);
      if (!a || a.mergedInto) throw fail(404, 'המועמד לא נמצא');
      const from = a.track ?? null;
      if (from !== track) {
        await db.tx(async q => {
          await q.query('UPDATE adm_applicants SET track = $2, updated_at = now() WHERE id = $1', [id, track]);
          await logEvent(q, id, 'track.set', { track, from }, { userId: me.id });
        });
        await recompute(db, id, { now, userId: me.id });
        ctx.afterWrite?.();
      }
      return { ok: true, track };
    },

    // איגוד תלמידי הקבוצה: מי התקבל במסלול האיגוד, ומה השתנה מאז הדיווח האחרון
    'GET /api/admissions/union/list': async ({ me, url }) => {
      needAdm(me, 'manage');
      const { season } = await seasonOf(url);
      const filter = url.searchParams.get('filter') ?? 'new';
      if (!['new', 'all', 'approved'].includes(filter)) throw fail(400, 'סינון לא מוכר');
      const data = await unionData(season);
      const rows = filter === 'new' ? data.rows.filter(r => r.status !== 'reported') : filter === 'approved' ? data.rows.filter(r => r.approved) : data.rows;
      return { season, filter, rows, removed: data.removed, counts: data.counts, reports: data.reports, lastReport: data.reports[0] ?? null };
    },

    // "דווח לאיגוד": חותמת לכל מועמד שברשימה, והדיווח נשמר (מי, מתי, על מי). מי שירד מהרשימה: החותמת שלו מוסרת.
    'POST /api/admissions/union/report': async ({ me, body }) => {
      needAdm(me, 'manage');
      const ids = idList(body?.ids, 500);
      const undo = body.undo === true;
      const reportId = `ur-${Date.now().toString(36)}`;
      const at = now();
      const done = [];
      const results = [];
      for (const id of ids) {
        const out = await db.tx(async q => {
          const a = applicantOut((await q.query('SELECT * FROM adm_applicants WHERE id = $1 FOR UPDATE', [id])).rows[0]);
          if (!a || a.mergedInto) return { id, ok: false, error: 'המועמד לא נמצא' };
          const inList = ACCEPTED.includes(a.decision) && ['union', 'both'].includes(a.track);
          if (undo || !inList) {
            if (!a.unionReportedAt) return { id, ok: false, error: inList ? 'לא סומן שדווח' : 'המועמד אינו במסלול האיגוד' };
            await q.query('UPDATE adm_applicants SET union_reported_at = NULL, union_reported_by = NULL, updated_at = now() WHERE id = $1', [id]);
            await logEvent(q, id, 'union.reported', { value: false, removed: !inList || undefined }, { userId: me.id });
            return { id, ok: true, cleared: true };
          }
          await q.query('UPDATE adm_applicants SET union_reported_at = $2, union_reported_by = $3, updated_at = now() WHERE id = $1', [id, at, me.id]);
          await logEvent(q, id, 'union.reported', { reportId, approved: !!a.approvedAt }, { userId: me.id });
          return { id, ok: true, approved: !!a.approvedAt, season: a.season };
        });
        results.push(out);
        if (out.ok) { await recompute(db, id, { now, userId: me.id }); if (!out.cleared) done.push(out); await ctx.emit?.('union.reported', id, { reportId, value: !out.cleared }); }
      }
      if (done.length) {
        await db.tx(async q => {
          const store = (await q.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [UNION_KEY])).rows[0]?.value ?? {};
          const reports = [{ id: reportId, at: at.toISOString(), by: me.id, byName: me.name ?? null, season: done[0].season, count: done.length, ids: done.map(d => d.id) }, ...(Array.isArray(store.reports) ? store.reports : [])].slice(0, 20);
          await putSetting(q, UNION_KEY, { ...store, reports });
          await admAudit(q, me, 'union.report', reportId, { count: done.length, ids: done.map(d => d.id).slice(0, 200) });
        });
      }
      return { results, reported: done.length, cleared: results.filter(r => r.cleared).length, failed: results.filter(r => !r.ok).length, reportId: done.length ? reportId : null };
    },
  };
  // "רשימה חיה" לאיגוד ולמשרד: קישור מוגן לקריאה בלבד במקום לשלוח רשימות (src/adm-live.mjs)
  Object.assign(routes, admLive(ctx).routes);

  return {
    routes,
    sync,
    /** אירועים מהמודול: רשומה מהמשרד שויכה למועמד (גם ביד, במסך ההתאמות) */
    async onEvent(kind, applicantId, data) {
      if (kind === 'office.record' && applicantId) await afterLinked(applicantId);
    },
    /** סנכרון כל 6 שעות, רק בשרת האמיתי ורק כשהחיבור הוא נקודת הגישה של המשרד. תקלה נרשמת ואינה עוצרת את השרת. */
    start() {
      if (ctx.demo || timer) return;
      const tick = async () => {
        try {
          const office = await officeSettings();
          if (office.adapter !== 'endpoint') return;
          const state = await readState();
          if (state.signin) {
            // ממתינים לכניסה מחדש בשרת הגשר: רק בדיקה קלה, בלי תקלה ובלי תזכורת נוספת. כשהיא מצליחה, הסנכרון חוזר.
            try { await (await adapterFor(office)).ping(); } catch { return; }
            await writeState({ signin: false, lastError: null, failures: 0, alerted: false });
          } else if (state.lastSyncAt && Date.now() - Date.parse(state.lastSyncAt) < SYNC_EVERY_MS - 600_000) return;
          await sync({ by: null });
        } catch (error) { if (!error.office && error.status !== 409) console.error('admissions office sync', error.message); }
      };
      setTimeout(tick, 180_000).unref?.();
      timer = setInterval(tick, SYNC_EVERY_MS);
      timer.unref?.();
    },
  };
}

// ===== נתוני הדגמה =====
const EN_FIRST = { 'מנחם מענדל': 'Menachem Mendel', 'יוסף יצחק': 'Yosef Yitzchak', 'שניאור זלמן': 'Schneur Zalman', 'לוי יצחק': 'Levi Yitzchak', 'שמואל': 'Shmuel', 'ישראל': 'Yisroel', 'דוד': 'Dovid', 'משה': 'Moshe', 'אברהם': 'Avraham',
  'חיים': 'Chaim', 'יעקב': 'Yaakov', 'אהרן': 'Aharon', 'דובער': 'Dovber', 'שלום': 'Sholom', 'בנימין': 'Binyomin', 'נחום': 'Nochum', 'מרדכי': 'Mordechai', 'אליהו': 'Eliyahu', 'פינחס': 'Pinchas', 'יהודה': 'Yehuda', 'נתן': 'Nosson', 'מאיר': 'Meir', 'צבי': 'Tzvi' };
const EN_LAST = { 'אלטמן': 'Altman', 'בלוי': 'Blau', 'גורביץ': 'Gurevitch', 'דייטש': 'Deitsch', 'הלפרין': 'Halperin', 'וולף': 'Wolf', 'זילברשטיין': 'Silberstein', 'חדד': 'Hadad', 'טייכמן': 'Teichman', 'יעקובוביץ': 'Yakubovitch', 'כץ': 'Katz',
  'לנדא': 'Landau', 'מרגליות': 'Margolies', 'נחשון': 'Nachshon', 'סגל': 'Segal', 'עמר': 'Amar', 'פלדמן': 'Feldman', 'צוקרמן': 'Zuckerman', 'קרליבך': 'Carlebach', 'רבינוביץ': 'Rabinowitz', 'שטרן': 'Stern', 'תורג׳מן': 'Turgeman' };
const usDate = iso => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '');

/**
 * נתוני הדגמה של המשרד והאיגוד, על בסיס המועמדים שנזרעו (src/adm-seed.mjs קורא לזה). בטוח לקריאה חוזרת.
 * רוב המועמדים שמסלולם המשרד מקבלים רשומה במשרד: חלק עם כתיב או טלפון מעט שונים, חלק כבר Accepted אצלם, לכמה יש תמונה.
 * נוספות רשומות בלי מועמד (נרשמו במשרד ולא מילאו שאלון), ודיווח קודם לאיגוד.
 */
export async function seedDemo(db, _cipher, { applicants = null, season = null, now = new Date() } = {}) {
  if ((await db.query('SELECT count(*)::int AS n FROM adm_office_records')).rows[0].n) return;
  const settings = await admSettings(db);
  const s = season ?? settings.season;
  const ids = (applicants ?? []).map(a => (typeof a === 'string' ? a : a?.id)).filter(Boolean);
  const list = (await db.query(ids.length ? 'SELECT * FROM adm_applicants WHERE id = ANY($1) AND merged_into IS NULL ORDER BY no' : 'SELECT * FROM adm_applicants WHERE season = $1 AND merged_into IS NULL ORDER BY no', [ids.length ? ids : s])).rows.map(applicantOut)
    .filter(a => a.season === s);
  const start = now.getTime();
  const rows = [];
  const links = new Map();           // מזהה במשרד → { applicantId, linkState }
  let n = 0;
  const rowFor = (a, { status = 'Applied', tweak = 0 } = {}) => {
    const officeId = String(6001 + n++);
    const phone = a.phone && tweak === 1 ? a.phone.slice(0, -1) + String((Number(a.phone.slice(-1)) + 3) % 10) : a.phone;
    const enFirst = EN_FIRST[a.firstName] ?? '';
    const row = {
      StudentID: officeId, FirstName: tweak === 2 && enFirst.includes(' ') ? enFirst.split(' ')[0] : enFirst, LastName: EN_LAST[a.lastName] ?? '',
      HebrewFirstName: tweak === 2 ? String(a.firstName ?? '').split(' ')[0] : a.firstName, HebrewLastName: a.lastName, DateofBirth: usDate(a.birthDate),
      StudentCell: phone ?? '', StudentEmail: tweak === 3 && a.email ? a.email.replace('@example.test', '@exampel.test') : a.email ?? '',
      FatherName: a.fatherName ?? '', MotherName: a.motherName ?? '', FatherCell: a.fatherPhone ?? '', MotherCell: a.motherPhone ?? '', FatherEmail: a.fatherEmail ?? '', MotherEmail: a.motherEmail ?? '',
      City: a.city ?? '', Country: a.country ?? '', PreviousYeshivah: a.yeshiva ?? '', Status: status, StatusDate: status === 'Accepted' ? usDate(new Date(start - (3 + (n % 6)) * 86_400_000).toISOString().slice(0, 10)) : '',
      Photo: n % 3 === 0 ? 'demo' : n % 11 === 5 ? 'pdf' : '', SSN: n % 4 === 0 ? 'דוגמה בלבד' : '', PassportImage: 'demo-file', PaymentStatus: 'demo',
    };
    return row;
  };
  const withOffice = list.filter(a => ['office', 'both'].includes(a.track));
  const undecided = list.filter(a => !a.decision && !a.track && a.missing && !a.missing.includes('questionnaire'));
  // מועמדים במסלול המשרד: רובם נרשמו שם. מי שסומן אצלנו "סומן במשרד" מופיע שם כ־Accepted.
  for (const [i, a] of withOffice.entries()) {
    if (ACCEPTED.includes(a.decision) && !a.officeAcceptedAt && i % 6 === 5) continue;      // התקבל ועוד לא נרשם במשרד
    const row = rowFor(a, { status: a.officeAcceptedAt ? 'Accepted' : 'Applied', tweak: [0, 0, 1, 0, 2, 0, 3][i % 7] });
    rows.push(row); links.set(row.StudentID, { applicantId: a.id, linkState: i % 5 === 3 ? 'confirmed' : 'auto' });
  }
  // מועמדים שעוד לא הוחלט עליהם וכבר נרשמו במשרד. אחד מהם כבר מסומן שם Accepted (מוצג כאזהרה).
  for (const [i, a] of undecided.slice(0, 9).entries()) {
    const row = rowFor(a, { status: i === 1 ? 'Accepted' : i === 4 ? 'Waitlisted' : 'Applied', tweak: i === 2 ? 1 : 0 });
    rows.push(row);
    if (i === 5) links.set(row.StudentID, { applicantId: null, linkState: 'pending', suggest: a.id });     // ממתין לאישור במסך ההתאמות
    else if (i === 7) links.set(row.StudentID, { applicantId: null, linkState: 'unmatched' });
    else links.set(row.StudentID, { applicantId: a.id, linkState: 'auto' });
  }
  // נרשמו במשרד, ואצלנו אין להם תיק
  for (const extra of DEMO_ROWS.slice(0, 4)) { const row = { ...extra, StudentID: String(6001 + n++) }; rows.push(row); links.set(row.StudentID, { applicantId: null, linkState: 'unmatched' }); }

  const cleaned = cleanOfficeRows(rows);
  const seenAt = i => new Date(start - (2 + (i % 9)) * 86_400_000 - (i % 5) * 3_600_000);
  const fetched = new Date(start - 2 * 3_600_000);
  const touched = new Set();
  for (const [i, record] of cleaned.records.entries()) {
    const link = links.get(record.id) ?? { applicantId: null, linkState: 'unmatched' };
    const pk = recordPk(s, record.id);
    await db.query('INSERT INTO adm_office_records (id, season, data, ident, state, applicant_id, link_state, first_seen_at, fetched_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [pk, s, JSON.stringify(recordData(record)), JSON.stringify(recordIdent(record)), record.state, link.applicantId, link.linkState, seenAt(i), fetched]);
    if (link.applicantId) touched.add(link.applicantId);
    if (link.suggest) {
      await db.query(`INSERT INTO adm_suggestions (kind, source_id, applicant_id, score, reasons) VALUES ('office', $1, $2, 0.74, $3) ON CONFLICT DO NOTHING`, [pk, link.suggest,
        JSON.stringify([{ field: 'birthDate', kind: 'equal', a: record.birthDate, b: record.birthDate, weight: 0.35 }, { field: 'lastName', kind: 'equal', a: record.lastName, b: record.lastName, weight: 0.2 }, { field: 'phone', kind: 'close', a: record.phone ?? '', b: '', weight: 0.1 }])]);
    }
  }
  // מי שנרשם במשרד ועוד אין לו מסלול: המסלול הוא המשרד (כמו בסנכרון אמיתי)
  if (touched.size) await db.query("UPDATE adm_applicants SET track = 'office' WHERE id = ANY($1) AND track IS NULL", [[...touched]]);
  // "המסד של המשרד" בהדגמה: מה שנקלט, ועוד שתי רשומות שנרשמו שם מאז (הסנכרון הבא ימצא אותן), ושינוי אחד
  const store = rows.map(r => ({ ...r }));
  for (const extra of DEMO_ROWS.slice(4)) store.push({ ...extra, StudentID: String(6001 + n++) });
  const moved = store.find(r => r.Status === 'Applied' && r.City);
  if (moved) moved.City = `${moved.City} (כתובת חדשה)`;
  await putSetting(db, DEMO_KEY, { rows: store });
  const by = (await db.query("SELECT id, display_name FROM users WHERE id IN ('u-manager', 'u-admin') ORDER BY id DESC LIMIT 1")).rows[0] ?? null;
  await putSetting(db, STATE_KEY, { lastSyncAt: fetched.toISOString(), lastOkAt: fetched.toISOString(), lastError: null, failures: 0, alerted: false,
    report: { at: fetched.toISOString(), by: by?.id ?? null, adapter: 'demo', source: null, season: s, total: cleaned.records.length, new: cleaned.records.length, changed: 0, unchanged: 0, gone: 0,
      linked: [...links.values()].filter(l => l.applicantId).length, unlinked: [...links.values()].filter(l => !l.applicantId).length, dropped: cleaned.dropped, droppedFields: cleaned.droppedFields, unknownFields: cleaned.unknownFields, madeIds: 0, failures: [], ms: 840 } });
  // דיווח קודם לאיגוד: מי שכבר סומן "דווח" נכנס לדיווח אחד שנשמר, לפני שלושה ימים
  const reported = list.filter(a => a.unionReportedAt);
  if (reported.length) {
    const at = new Date(start - 3 * 86_400_000).toISOString();
    await putSetting(db, UNION_KEY, { reports: [{ id: 'ur-demo', at, by: by?.id ?? null, byName: by?.display_name ?? null, season: s, count: reported.length, ids: reported.map(a => a.id) }] });
  }
}
