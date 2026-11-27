// Editing details from the portal. The rules are enforced here, in the registration system, and they are fixed in the code
// (round 22, the user: "רק משלימים פרטים חסרים, מיד, בלי שינוי ובלי מחיקה, בלי מתג בשום מסך"):
// - parents and students only fill in a detail that is missing, and it is saved at once: nothing waits for the staff.
//   A student fills in only his own details (not his parents'); a parent also those of his own family.
//   A staff member in the portal does exactly what a parent does (the student's details and those of his first family), by the
//   same rules; the edit is recorded on his name. He needs students.edit, and an edit block on the file or on his account applies.
// - a detail that already holds a value is not changed here, and nothing is deleted here (LOCKED: write to the hanhala mailbox).
// - a photo only when the student has none; a photo that is there is not replaced through the portal, also not by a parent.
// - no setting changes any of this (the old edit.parents / edit.students / edit.photo / signinWaits / allowShared / clearsWait
//   are fixed in src/portal-settings.mjs and not read here). "details" hidden (show.details off) still closes the editing.
// - every edit is recorded with the previous value (portal_edits), so the staff can restore it with one click.
// - edits that wait for the staff come only from the old portal (addLegacyEdit). An old edit that still waits can be approved or
//   rejected in the tab "עריכות פרטים", by staff who may edit that student (and the staff is mailed about it).
import { fullFirstName } from './names.mjs';   // round 15: the full first name ("מנחם מענדל", not "מ\"מ") when only the short one is stored
import { audit } from './store.mjs';
import { normalizeStudent } from './student-fields.mjs';
import { photoFromDataUrl, savePhoto } from './student-records.mjs';
import { newId } from './security.mjs';
import { normalizeEmail, phoneKey, RELATION_LABEL } from './portal-core.mjs';
import { recordFault } from './faults.mjs';
import { restAt } from './tracking-core.mjs';
import { portalSettings } from './portal-settings.mjs';
import { gematria, gregorianLong, hebrewMonthName, hebrewDateTime } from '../public/hebrew.mjs';
import { sameAsStudentFor, EDITOR_ROLE_TEXT, EDITOR_ROLES } from '../public/contact-checks.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
export const CONTACT_HANHALA = 'hanhala@school.example';
/**
 * התשובה כשמנסים לערוך פרט שאסור לערוך: הנוסח, והכתובת בנפרד כדי שהעמוד יהפוך אותה לקישור mailto.
 * One sentence everywhere (the user, 2026-11-23): a field that holds a value, a deletion, and a photo that is there.
 */
export const LOCKED = Object.freeze({ message: `לעדכון פרטי הקשר נא לפנות במייל ${CONTACT_HANHALA}`, contactEmail: CONTACT_HANHALA });
export const STUDENT_LOCKED = LOCKED.message;
/** מי "ערך" עריכה שהגיעה מהאזור האישי הישן (ייבוא חד פעמי, ראו addLegacyEdit) */
export const LEGACY_VIEWER = 'האזור האישי הישן';
/** the last decision on an edit in the old portal, in words (a cancelled edit is not imported at all; src/portal-legacy.mjs) */
export const LEGACY_DECISION_TEXT = { keep: 'הצוות השאיר אותה באזור האישי הישן (לא נכתבה בדעתא)', approve: 'אושרה ונכתבה בדעתא', pending: 'סומנה כממתינה, ולא נבדקה' };
/** the roles of who made an edit (migration 057): the filter "מי ערך" of the tab "עריכות פרטים" */
export const EDITOR_ROLE_KEYS = EDITOR_ROLES.map(([key]) => key);
const PHOTOS_PER_DAY = 5;
const baseUrl = () => process.env.PUBLIC_URL || 'https://rishum.school.example';

/** השדות שאפשר לערוך באזור האישי: מפתח, עמודה, חלק (student / family), תווית, ולמי מההורים הוא שייך */
export const EDIT_FIELDS = [
  ['phone', 'phone', 'student', 'פלאפון (מספר אמריקאי)'],
  ['phoneAlt', 'phone_alt', 'student', 'פלאפון נוסף'],
  ['email', 'email', 'student', 'מייל התלמיד'],
  ['birthDate', 'birth_date', 'student', 'תאריך לידה לועזי'],
  ['birthHebrew', 'birth_hebrew', 'student', 'תאריך לידה עברי'],
  ['firstNameEn', 'first_name_en', 'student', 'שם פרטי באנגלית'],
  ['lastNameEn', 'last_name_en', 'student', 'שם משפחה באנגלית'],
  ['father', 'father_name', 'family', 'שם האב', 'father'],
  ['fatherPhone', 'father_phone', 'family', 'טלפון האב', 'father'],
  ['fatherEmail', 'father_email', 'family', 'מייל האב', 'father'],
  ['fatherOccupation', 'father_occupation', 'family', 'עיסוק האב', 'father'],
  ['mother', 'mother_name', 'family', 'שם האם', 'mother'],
  ['motherPhone', 'mother_phone', 'family', 'טלפון האם', 'mother'],
  ['motherEmail', 'mother_email', 'family', 'מייל האם', 'mother'],
  ['motherOccupation', 'mother_occupation', 'family', 'עיסוק האם', 'mother'],
  ['parentsPhoneAlt', 'parents_phone_alt', 'family', 'טלפון נוסף של ההורים'],
  ['address', 'address', 'family', 'כתובת'],
  ['city', 'city', 'family', 'עיר'],
  ['country', 'country', 'family', 'מדינה'],
  ['postalCode', 'postal_code', 'family', 'מיקוד'],
].map(([key, column, part, label, owner = null]) => ({ key, column, part, label, owner }));
const FIELD = new Map(EDIT_FIELDS.map(f => [f.key, f]));
export const FLAG_LABEL = {
  'login-email': 'שינוי של כתובת המייל שאיתה נכנסים לאזור האישי',
  'other-email': 'שינוי של כתובת המייל של ההורה השני',
  'login-new': 'כתובת מייל או טלפון חדשים שאיתם אפשר להיכנס לאזור האישי',
  'login-student': 'שינוי של המייל או של הפלאפון שאיתם התלמיד נכנס לאזור האישי',
  taken: 'הכתובת או המספר כבר רשומים לתלמיד אחר',
  'clear-identity': 'מחיקה של שם או של כתובת מייל',
  'clear-detail': 'מחיקה של טלפון, כתובת או פרט אחר',
  'many-clears': 'מחיקה של כמה פרטים בבת אחת',
  'name-change': 'שם שהוחלף בשם אחר, או שנוספה לו מילה שאינה שם',
  'odd-text': 'טקסט שלא נראה כמו פרט אמיתי',
  'odd-birth': 'תאריך לידה שלא מתאים לגיל של תלמיד',
  burst: 'הרבה שינויים בזמן קצר',
  photo: 'החלפה של תמונה קיימת',
  'photo-student': 'תמונה שהתלמיד העלה בעצמו',
  legacy: 'עריכה שנשמרה באזור האישי הישן',
  'legacy-unreviewed': 'לא נבדקה על ידי הצוות באזור האישי הישן',
};

const TEXT_KEYS = new Set(['father', 'mother', 'fatherOccupation', 'motherOccupation', 'address', 'city', 'country', 'firstNameEn', 'lastNameEn']);
/** שמות: שם שהוחלף באחר, או שנוספה לו מילה שאינה שם, ממתין לאישור (גם השמות של התלמיד באנגלית) */
const NAME_KEYS = new Set(['father', 'mother', 'firstNameEn', 'lastNameEn']);
/** פרטים של הורה שחוזרים בכרטיסים של כל הבנים שלו: שינוי בכרטיס אחד מוחל על כולם */
const SHARED_KEYS = new Set(['fatherEmail', 'fatherPhone', 'motherEmail', 'motherPhone']);
/** כתובות שנכנסים איתן לאזור האישי (ההתראות של ההורה רשומות על הכתובת) */
const LOGIN_EMAIL_KEYS = ['fatherEmail', 'motherEmail', 'email'];
/** מייל של הורה שכבר קיים ומשתנה: ממתין תמיד (הכתובת הישנה מאבדת את הגישה), כמו מסבב 1 */
const PARENT_EMAIL_KEYS = ['fatherEmail', 'motherEmail'];
/** round 22: nothing waits for the staff. The portal app still reads edit.waits, so it gets this, always empty. */
const noWaits = () => ({ fields: [], changes: [], clears: [], clearsAtOnce: null, photo: false });
const PHOTO_LOCKED = () => ({ field: 'photo', label: 'תמונה', reason: LOCKED.message, contactEmail: LOCKED.contactEmail });
/** מחיקה של שם או של מייל (בהגדרה some ממתינה גם כשהיא לבד) */
const identityClear = def => NAME_KEYS.has(def.key) || def.column.endsWith('email');
/** שמות השדות באזור האישי הישן שאינם זהים לכאן */
const LEGACY_KEYS = { studentEmail: 'email', usPhone: 'phone' };
const day = v => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const plain = v => (v == null || v === '' ? null : v instanceof Date ? day(v) : String(v));
const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k]]));
/** האם שני ערכים של אותו שדה הם אותו ערך (טלפון: אותן ספרות; מייל: בלי הבדל בין אותיות גדולות לקטנות) */
function sameValue(def, a, b) {
  const x = plain(a), y = plain(b);
  if (x === y) return true;
  if (x == null || y == null) return false;
  if (/phone/i.test(def.column)) return phoneKey(x) === phoneKey(y);
  if (/email/i.test(def.column)) return normalizeEmail(x) === normalizeEmail(y);
  return false;
}

/** טקסט שאסור לשמור בכלל (קישור, קוד, תווים חריגים). משמש גם את ההערה למשגיח בבקשת אישור. */
export const forbiddenText = v => /[<>{}\\]|https?:|www\.|\.(com|net|org|il)\b/i.test(v);
/** טקסט שנראה חשוד (ולא נדחה): בלי אותיות, אות אחת, או תו שחוזר הרבה */
const oddText = v => !/\p{L}/u.test(v) || [...v.replace(/\s/g, '')].length < 2 || /(.)\1{4,}/u.test(v);
const nameWords = s => String(s ?? '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 1);
function editDistance(x, y) {
  const m = Array.from({ length: x.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= y.length; j++) m[0][j] = j;
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
  return m[x.length][y.length];
}
/** עד כמה שני שמות דומים (0..1): מילים משותפות, או מרחק עריכה קטן */
export function similarity(a, b) {
  const norm = s => String(s ?? '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const wx = new Set(x.split(' ')), wy = new Set(y.split(' '));
  if ([...wx].some(w => w.length > 1 && wy.has(w))) return 0.8;
  return 1 - editDistance(x, y) / Math.max(x.length, y.length);
}
/** תארים שמותר להוסיף לשם */
const TITLES = new Set(['הרב', 'רבי', 'הרה', 'מרת', 'גברת', 'גב', 'הרבנית', 'שיחי', 'שליט', 'תחי', 'rabbi', 'rav', 'reb', 'mr', 'mrs', 'ms', 'dr', 'rebbetzin']);
/** שמות נפוצים, נוסף על השמות שכבר רשומים במערכת (כדי ששם שני שנוסף לא ימתין לאישור בלי סיבה) */
const COMMON_NAMES = new Set(('אברהם יצחק יעקב משה אהרן דוד שלמה יוסף בנימין שמואל ישראל מנחם מענדל מענדי שניאור זלמן לוי דובער בער שלום חיים מאיר נחום מרדכי אליהו אלי ' +
  'פנחס יהודה יהושע צבי הירש אריה לייב זאב וולף ברוך שמעון ראובן נפתלי אשר גד דן יששכר זבולון אפרים מנשה עזרא נחמיה יחזקאל ישעיהו ירמיהו דניאל מיכאל גבריאל רפאל עקיבא הלל ' +
  'שרה רבקה רחל לאה חנה מרים אסתר דבורה חיה מושקא מושקה שטערנא שטערנה שיינא שיינדל פריידא פריידה נחמה דינה ברכה רבקי יהודית מלכה ציפורה צפורה חוה תמר רות נעמי אביגיל בתיה גיטל גיטה גולדה פייגא פייגי ריבה רייזל זלדה שושנה אלישבע טובה מינדל הדסה ' +
  'avraham abraham yitzchak yitzchok isaac yaakov jacob moshe aharon aaron david dovid shlomo yosef joseph binyamin shmuel yisroel yisrael menachem mendel mendy shneur zalman levi dovber ber sholom shalom chaim meir nachum mordechai eliyahu pinchas yehuda yehoshua tzvi hirsh aryeh leib zev baruch boruch shimon reuven ' +
  'sara sarah rivka rochel rachel leah chana chanah miriam esther devorah chaya mushka shterna sheina nechama dina bracha malka tzipora chava tamar ruth naomi batya gittel golda feiga raizel shoshana elisheva tova hadassah').split(/\s+/));
/**
 * האם שינוי של שם נראה חשוד: השם הוחלף באחר, או שנוספה לו מילה שאינה שם מוכר (ולא תואר).
 * known: המילים של כל השמות שכבר רשומים במערכת.
 */
function suspiciousName(from, to, known) {
  if (similarity(from, to) < 0.45) return true;
  const old = nameWords(from);
  const near = w => old.some(o => o === w || (Math.min(o.length, w.length) > 2 && editDistance(o, w) <= 1));
  return nameWords(to).some(w => !near(w) && !TITLES.has(w) && !COMMON_NAMES.has(w) && !known.has(w));
}

const sized = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
/** רוחב וגובה של תמונה מתוך הכותרת של הקובץ (JPEG, PNG, WebP), בלי לפענח אותה. null כשאין כותרת תקינה: הקובץ אינו תמונה. */
export function imageSize(mime, bytes) {
  const b = Buffer.from(bytes ?? []);
  try {
    if (mime === 'image/png') {
      if (b.length < 24 || !b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || b.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
      return sized(b.readUInt32BE(16), b.readUInt32BE(20));
    }
    if (mime === 'image/jpeg') {
      if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
      let i = 2;
      while (i + 9 <= b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1];
        if (marker === 0xff) { i += 1; continue; }                                              // בתי מילוי
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }   // סימנים בלי אורך
        if (marker === 0xd9 || marker === 0xda) return null;                                    // סוף התמונה או תחילת הנתונים, לפני שנמצאו מידות
        const length = b.readUInt16BE(i + 2);
        if (length < 2) return null;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sized(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
        i += 2 + length;
      }
      return null;
    }
    if (mime === 'image/webp') {
      if (b.length < 30 || b.subarray(0, 4).toString('latin1') !== 'RIFF' || b.subarray(8, 12).toString('latin1') !== 'WEBP') return null;
      const kind = b.subarray(12, 16).toString('latin1');
      if (kind === 'VP8X') return sized(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
      if (kind === 'VP8L') { if (b[20] !== 0x2f) return null; const v = b.readUInt32LE(21); return sized(1 + (v & 0x3fff), 1 + ((v >>> 14) & 0x3fff)); }
      if (kind === 'VP8 ') { if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null; return sized(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff); }
    }
  } catch { /* קובץ קטוע */ }
  return null;
}

/**
 * What the viewer may fill in: the keys of the details that are missing, and whether a photo may be uploaded. For the portal.
 * mode is always 'add' (or 'none'); waits is always empty (round 22: nothing waits, and no setting makes anything wait).
 * The save does not trust this list: it checks every field again (check, save).
 */
export function editableFor(access, settings, profile) {
  const none = { fields: [], photo: false, mode: 'none', waits: noWaits() };
  // כשהפרטים לא מוצגים באזור האישי אין גם עריכה (הנתיב עצמו מסרב), ולכן לא נשלחת רשימת שדות.
  // canEdit: an edit block (src/portal-core.mjs); for a staff member also his permission to edit students.
  if (!access.canEdit || settings.show?.details === false) return none;
  const cur = profile?.student ?? {};
  // round 22: a photo only when there is none (also for a parent); never when the admin hid the photo in the portal
  const photo = settings.show?.photo !== false && cur.photoVersion == null;
  if (access.relation === 'student') {
    // תלמיד: רק פרט שלו שעדיין חסר (הוא לא משנה ולא מוחק)
    const empty = { phone: !cur.phone, phoneAlt: !cur.phoneAlt, email: !cur.email, birthDate: !cur.birthDate, birthHebrew: !cur.birthHebrewSet, firstNameEn: !cur.firstNameEn, lastNameEn: !cur.lastNameEn };
    const fields = EDIT_FIELDS.filter(f => f.part === 'student' && empty[f.key]).map(f => f.key);
    return { fields, photo, mode: 'add', waits: noWaits() };
  }
  // round 21 (the user: "רק הוספת פרטים מותרת"): a parent too only fills in what is missing (the student's fields and those of his
  // own family, the first one, as the dialog edits it); nothing waits for the staff, and nothing is changed or deleted here.
  // round 22 (the user): a staff member gets exactly what a parent gets (the student's first family)
  const fam = profile?.families?.[0] ?? {};
  const missing = f => (f.part === 'student' ? (f.key === 'birthHebrew' ? !cur.birthHebrewSet : cur[f.key] == null || cur[f.key] === '') : fam[f.key] == null || fam[f.key] === '');
  const fields = EDIT_FIELDS.filter(missing).map(f => f.key);
  return { fields, photo, mode: 'add', waits: noWaits() };
}

/** ערך של שדה כפי שהוא נכתב במייל לצוות */
function shown(key, v) {
  if (v == null) return null;
  if (key === 'birthHebrew') { const [d, m, y] = String(v).split('|'); return Number(d) && m && Number(y) ? `${gematria(Number(d))} ב${hebrewMonthName(m)} ${gematria(Number(y))}` : String(v); }
  if (key === 'birthDate') return gregorianLong(String(v).slice(0, 10)) || String(v);
  return String(v);
}

/**
 * מייל לצוות על כל עריכה שממתינה לאישור ושעוד לא נשלח עליה מייל (לכתובת שהאדמין קבע; ברירת המחדל: ההנהלה).
 * נקרא מיד אחרי שמירה של עריכה שממתינה, וגם מעבודת הרקע של הבקשות (פעם בדקה), כדי שעריכה שנעשתה בשבת תדווח במוצאי שבת.
 * בשבת ובחג לא נשלח דבר. מחזיר כמה מיילים נשלחו.
 */
export async function announceWaitingEdits({ db, transports = {}, settings = null, now = () => new Date(), resting = restAt }) {
  if (!transports.email || resting(now())) return 0;
  const waiting = (await db.query(`SELECT e.id FROM portal_edits e WHERE e.status = 'pending' AND e.announced_at IS NULL AND e.created_at > now() - interval '3 days' ORDER BY e.id LIMIT 20`)).rows;
  if (!waiting.length) return 0;
  const to = (settings ?? await portalSettings(db)).edit?.notifyEmail || CONTACT_HANHALA;
  let sent = 0;
  for (const w of waiting) {
    // תופסים את השורה לפני השליחה, כדי ששני תהליכים לא ישלחו פעמיים; אם השליחה נכשלת היא חוזרת לתור
    const e = (await db.query(`UPDATE portal_edits SET announced_at = now() WHERE id = $1 AND announced_at IS NULL AND status = 'pending' RETURNING *`, [w.id])).rows[0];
    if (!e) continue;
    const s = (await db.query('SELECT first_name, first_name_full, last_name FROM students WHERE id = $1', [e.student_id])).rows[0];
    const name = s ? `${(s.first_name_full || fullFirstName(s.first_name ?? ''))} ${s.last_name}` : '';
    const lines = Object.entries(e.changes ?? {}).map(([k, c]) => `${FIELD.get(k)?.label ?? k}: ${shown(k, c.from) ?? '(ריק)'} ← ${shown(k, c.to) ?? '(נמחק)'}`);
    if (e.photo) lines.push('תמונה חדשה של התלמיד');
    const who = e.viewer_kind === 'legacy' ? LEGACY_VIEWER : `${RELATION_LABEL[e.relation] ?? 'מי שמחובר לאזור האישי'} (${e.viewer})`;
    const text = `שלום,\n\nעריכת פרטים מהאזור האישי ממתינה לאישור. שום דבר לא השתנה בכרטיס עד שמאשרים אותה.\n\nתלמיד: ${name}\nמי ערך: ${who}\nלמה היא ממתינה: ${(e.flags ?? []).map(x => FLAG_LABEL[x] ?? x).join(' · ') || 'בדיקה של הצוות'}\n\n${lines.join('\n')}\n\nלאישור או לדחייה: ${baseUrl()}/portal/edits\n\nמערכת הרישום`;
    try { await transports.email(to, `עריכת פרטים ממתינה לאישור: ${name}`.trim(), text); sent++; }
    catch (error) {
      await db.query('UPDATE portal_edits SET announced_at = NULL WHERE id = $1', [e.id]).catch(() => {});
      console.error('portal edit notice', error.message);
      break;                                                                // המייל לא עובד כרגע: ננסה שוב בדקה הבאה
    }
  }
  return sent;
}

export function portalProfile({ db, transports = {}, now = () => new Date(), calendar = null }) {
  const DUMMY_LOOK = { group: () => null, yeshiva: () => null, dorm: () => null };
  const resting = t => (calendar?.restAt ?? restAt)(t);
  const announce = () => announceWaitingEdits({ db, transports, now, resting }).catch(error => { console.error('portal edit notice', error.message); return 0; });

  async function current(studentId, familyId) {
    const s = (await db.query('SELECT * FROM students WHERE id = $1 AND deleted_at IS NULL', [studentId])).rows[0];
    if (!s) throw fail(404, 'התלמיד לא נמצא');
    const fid = familyId ?? (await db.query('SELECT family_id FROM student_families WHERE student_id = $1 ORDER BY family_id LIMIT 1', [studentId])).rows[0]?.family_id ?? null;
    const f = fid ? (await db.query('SELECT * FROM families WHERE id = $1', [fid])).rows[0] ?? null : null;
    return { s, f, familyId: fid };
  }

  /** המילים של כל השמות שכבר רשומים במערכת (תלמידים והורים), לבדיקה של מילה שנוספה לשם */
  async function knownNames() {
    const set = new Set();
    const add = v => { for (const w of nameWords(v)) set.add(w); };
    for (const r of (await db.query('SELECT first_name, first_name_full, last_name, father_name, first_name_en, last_name_en FROM students WHERE deleted_at IS NULL')).rows) for (const v of Object.values(r)) add(v);
    for (const r of (await db.query('SELECT father_name, mother_name FROM families')).rows) for (const v of Object.values(r)) add(v);
    return set;
  }

  /**
   * בדיקה של עריכה, בלי לשמור: מה יתווסף, ומה נדחה ולמה. רק פרט חסר מתווסף; שינוי של פרט קיים ומחיקה נדחים (LOCKED).
   * @returns {Promise<{ changes: Record<string, { from: null, to: any, also?: string[] }>, rejected: { field: string, label: string, reason: string, contactEmail?: string }[], familyId: string|null }>}
   * also (בפרט של הורה): המשפחות של הבנים האחרים של אותו הורה שבהן הפרט עדיין חסר, והוא יתווסף גם בהן.
   */
  async function check(access, viewer, input) {
    const { s, f, familyId } = await current(access.id, access.relation === 'parent' ? access.familyId : null);
    const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const rejected = [];
    const reject = (key, reason) => rejected.push({ field: key, label: FIELD.get(key)?.label ?? key, reason });
    // פרט שאסור לו לערוך: הנוסח, והכתובת בנפרד (העמוד מציג אותה כקישור)
    const locked = key => rejected.push({ field: key, label: FIELD.get(key)?.label ?? key, reason: LOCKED.message, contactEmail: LOCKED.contactEmail });
    const student = access.relation === 'student';
    // round 22 (the user): a staff member fills in as a parent does (canEdit: his permission and the edit blocks)
    if (!access.canEdit) throw fail(403, 'אפשרות העריכה חסומה לחשבון הזה');
    // round 22: no setting closes the editing any more (edit.parents / edit.students are fixed); show.details off still does (the route)

    // רק שדות מוכרים, רק טקסט, ורק מה שבאמת שונה ממה ששמור
    const wanted = {};
    const clears = [];
    for (const [key, value] of Object.entries(raw)) {
      const def = FIELD.get(key);
      if (!def) continue;
      if (student && def.part !== 'student') { locked(key); continue; }
      if (value != null && typeof value !== 'string') { reject(key, 'הערך לא תקין'); continue; }
      const cur = plain(def.part === 'student' ? s[def.column] : f?.[def.column]);
      const text = value == null ? '' : value.replace(/\s+/g, ' ').trim();
      // round 21: no deleting through the site (the field stays as it is, and the page never offers it)
      if (text === '') { if (cur != null) locked(key); continue; }
      if (text.length > 200) { reject(key, 'הטקסט ארוך מדי'); continue; }
      // round 21: only adding: a field that already holds a value is not changed here (the same value again is no change)
      if (cur != null) { if (!sameValue(def, cur, text)) locked(key); continue; }
      if (TEXT_KEYS.has(key) && forbiddenText(text)) { reject(key, 'אי אפשר לשמור קישור או סימנים מיוחדים בשדה הזה'); continue; }
      if (key === 'postalCode' && !/^[\p{L}\p{N}][\p{L}\p{N} -]{1,15}$/u.test(text)) { reject(key, 'המיקוד לא תקין'); continue; }
      // what is added is saved at once (round 21: also a parent's), so a text that does not look like a name is not saved at all
      if (TEXT_KEYS.has(key) && oddText(text)) { reject(key, 'הטקסט לא נראה כמו שם. נא לבדוק ולנסות שוב.'); continue; }
      wanted[key] = text;
    }
    // בדיקת התקינות עצמה: אותם כללים כמו בכרטיס התלמיד במערכת הרישום
    const norm = normalizeStudent(wanted, DUMMY_LOOK, { requireNames: false });
    for (const e of norm.errors) reject(e.field, e.reason.replace(/\s*\(.*\)$/, ''));
    const bad = new Set(rejected.map(r => r.field));
    const changes = {};
    for (const key of Object.keys(wanted)) {
      if (bad.has(key)) continue;
      const def = FIELD.get(key);
      const to = plain(def.part === 'student' ? norm.student[def.column] : norm.family[def.column]);
      if (to == null) continue;
      const from = plain(def.part === 'student' ? s[def.column] : f?.[def.column]);
      if (from === to || (from != null && /phone/i.test(def.column) && phoneKey(from) === phoneKey(to))) continue;
      // תאריך לידה שלא מתאים לגיל של תלמיד לא נשמר, לא אצל תלמיד ולא אצל הורה
      if (key === 'birthDate') {
        const age = (now().getTime() - new Date(`${to}T12:00:00Z`).getTime()) / (365.25 * 86_400_000);
        if (age < 14 || age > 40) { reject(key, 'תאריך הלידה לא מתאים לגיל של תלמיד. נא לבדוק את השנה.'); continue; }
      }
      changes[key] = { from, to };
      // round 21: a parent of several students who adds his phone or e-mail in one card: it is added in his other families too,
      // where it is still empty (as a change of these details used to reach the other cards)
      // (only a parent: a staff member's own address is not the father's or the mother's of this student)
      if (access.relation === 'parent' && SHARED_KEYS.has(key) && viewer.kind === 'email') {
        const others = (await db.query(`SELECT id FROM families WHERE id <> $1 AND (lower(father_email) = $2 OR lower(mother_email) = $2) AND (${def.column} IS NULL OR ${def.column} = '')`, [familyId ?? '', viewer.value])).rows.map(r => r.id);
        if (others.length) changes[key].also = others;
      }
      // round 22: what is added never waits. An e-mail or phone to sign in with opens access at once, also one that another
      // student has (two friends on one phone); the edit is recorded and can be restored.
    }
    return { changes, rejected, familyId };
  }

  /** כתיבה של שינויים למסד (בתוך עסקה). values: { מפתח: ערך או null } */
  async function write(q, studentId, familyId, values, by) {
    const sCols = {}, fCols = {};
    for (const [key, v] of Object.entries(values)) { const def = FIELD.get(key); if (def) (def.part === 'student' ? sCols : fCols)[def.column] = v; }
    if (Object.keys(sCols).length) {
      const cols = Object.keys(sCols);
      const before = (await q.query(`SELECT ${cols.join(', ')} FROM students WHERE id = $1`, [studentId])).rows[0] ?? {};
      await q.query(`UPDATE students SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [studentId, ...cols.map(c => sCols[c])]);
      await audit(q, { userId: by, action: 'student.update', entity: 'student', entityId: studentId, before: Object.fromEntries(cols.map(c => [c, plain(before[c])])), after: sCols });
    }
    if (Object.keys(fCols).length) {
      let fid = familyId;
      if (!fid) {
        fid = `f-${newId(8)}`;
        await q.query('INSERT INTO families (id) VALUES ($1)', [fid]);
        await q.query('INSERT INTO student_families (student_id, family_id) VALUES ($1,$2)', [studentId, fid]);
      }
      const cols = Object.keys(fCols);
      const before = (await q.query(`SELECT ${cols.join(', ')} FROM families WHERE id = $1`, [fid])).rows[0] ?? {};
      await q.query(`UPDATE families SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [fid, ...cols.map(c => fCols[c])]);
      // כמו בעריכה בכרטיס: שם האב נשמר גם אצל התלמיד (לצורך "ב"ר" בכפילויות), וגם נמחק משם כשהוא נמחק
      if ('father_name' in fCols) await q.query('UPDATE students SET father_name = $2 WHERE id = $1', [studentId, fCols.father_name]);
      await audit(q, { userId: by, action: 'family.update', entity: 'student', entityId: studentId, before: Object.fromEntries(cols.map(c => [c, plain(before[c])])), after: { ...fCols, familyId: fid } });
      return fid;
    }
    return familyId;
  }

  /**
   * אותו שינוי בכרטיסים של הבנים האחרים של אותו הורה (changes[k].also): בכל משפחה שבה עדיין הערך הישן.
   * back = true: שחזור (מהערך החדש חזרה לישן). אחרי הקריאה, also מכיל רק את המשפחות שבאמת עודכנו.
   * asked: הערך שההורה ראה כשביקש (כשהוא שונה ממה שנרשם בעריכה אחרי אישור בכוח).
   */
  async function writeAlso(q, changes, by, { back = false, asked = null } = {}) {
    for (const [k, c] of Object.entries(changes)) {
      const def = FIELD.get(k);
      if (!def || def.part !== 'family' || !Array.isArray(c.also) || !c.also.length || c.to == null) continue;
      const expect = back ? c.to : asked?.[k] ?? c.from;
      const value = back ? c.from : c.to;
      const done = [];
      for (const fid of c.also) {
        const row = (await q.query(`SELECT ${def.column} AS v FROM families WHERE id = $1 FOR UPDATE`, [fid])).rows[0];
        if (!row || !sameValue(def, row.v, expect)) continue;
        await q.query(`UPDATE families SET ${def.column} = $2 WHERE id = $1`, [fid, value]);
        for (const st of (await q.query('SELECT student_id FROM student_families WHERE family_id = $1', [fid])).rows) {
          await audit(q, { userId: by, action: 'family.update', entity: 'student', entityId: st.student_id, before: { [def.column]: plain(row.v) }, after: { [def.column]: value, familyId: fid } });
        }
        done.push(fid);
      }
      if (!back) c.also = done;
    }
  }

  /**
   * כתובת כניסה שהוחלפה: ההתראות של ההורה (רשומות על הכתובת הישנה) עוברות לכתובת החדשה, עם אותן הגדרות.
   * back = true: שחזור. כולל את הבנים האחרים שהשינוי הוחל עליהם.
   */
  async function moveSubscriptions(q, studentId, changes, { back = false } = {}) {
    for (const k of LOGIN_EMAIL_KEYS) {
      const c = changes[k];
      if (!c || c.from == null || c.to == null) continue;
      const [oldAddress, newAddress] = back ? [normalizeEmail(c.to), normalizeEmail(c.from)] : [normalizeEmail(c.from), normalizeEmail(c.to)];
      if (!oldAddress || !newAddress || oldAddress === newAddress) continue;
      const students = [studentId];
      if (Array.isArray(c.also) && c.also.length) for (const r of (await q.query('SELECT student_id FROM student_families WHERE family_id = ANY($1::text[])', [c.also])).rows) students.push(r.student_id);
      await q.query(`UPDATE portal_subscriptions SET viewer = $2, updated_at = now() WHERE viewer = $1 AND student_id = ANY($3::text[])
        AND NOT EXISTS (SELECT 1 FROM portal_subscriptions x WHERE x.student_id = portal_subscriptions.student_id AND x.viewer = $2)`, [oldAddress, newAddress, [...new Set(students)]]);
    }
  }

  /** הודעה במייל כשכתובת כניסה נוספה או הוחלפה: לכתובות של ההורים (הישנות והחדשות), כדי ששינוי שלא הם עשו יתגלה מיד */
  async function notifyEmailChange(studentId, changes, who) {
    if (!transports.email) return;
    const touched = Object.entries(changes).filter(([k]) => FIELD.get(k)?.column.endsWith('email'));
    if (!touched.length) return;
    const row = (await db.query(`SELECT s.first_name, s.last_name, s.email, f.father_email, f.mother_email FROM students s
      LEFT JOIN student_families sf ON sf.student_id = s.id LEFT JOIN families f ON f.id = sf.family_id WHERE s.id = $1`, [studentId])).rows;
    const to = new Set();
    for (const r of row) for (const e of [r.father_email, r.mother_email]) if (normalizeEmail(e)) to.add(normalizeEmail(e));
    for (const [, c] of touched) for (const e of [c.from, c.to]) if (normalizeEmail(e)) to.add(normalizeEmail(e));
    const name = row[0] ? `${row[0].first_name} ${row[0].last_name}` : '';
    const lines = touched.map(([k, c]) => `${FIELD.get(k).label}: ${c.from ?? '(ריק)'} ← ${c.to ?? '(נמחק)'}`);
    const text = `שלום,\n\nבאזור האישי של ${name} עודכנה כתובת מייל על ידי ${who}:\n${lines.join('\n')}\n\nכתובת מייל של ההורים או של התלמיד מאפשרת כניסה לאזור האישי. אם השינוי לא נעשה על ידכם, נא לפנות להנהלת הישיבה: ${CONTACT_HANHALA}\n\nהישיבה המרכזית תומכי תמימים ליובאוויטש 770`;
    for (const e of to) await transports.email(e, 'עדכון כתובת מייל באזור האישי', text).catch(error => recordFault(db, { kind: 'portal', severity: 'warn', summary: 'הודעה על שינוי כתובת מייל באזור האישי לא נשלחה.', details: { error: String(error.message).slice(0, 200) }, studentId }).catch(() => {}));
  }

  // actorRoles: who made it, by the card (migration 057); legacy: an edit from the old portal, who made it there, when and the decision
  const insertEdit = async (q, { studentId, familyId, viewer, viewerKind, relation, changes = {}, status, flags = [], photo = null, prev = null, announced = false, actorRoles = ['unknown'], legacy = null }) =>
    (await q.query(`INSERT INTO portal_edits (student_id, family_id, viewer, viewer_kind, relation, changes, status, flags, photo_mime, photo, photo_thumb, prev_photo_mime, prev_photo, prev_photo_thumb, announced_at, actor_roles, legacy)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`, [studentId, familyId, viewer, viewerKind, relation, JSON.stringify(changes), status, flags,
      photo?.mime ?? null, photo?.bytes ?? null, photo?.thumb ?? null, prev?.mime ?? null, prev ? Buffer.from(prev.bytes) : null, prev?.thumb ? Buffer.from(prev.thumb) : null, announced ? new Date() : null,
      actorRoles.filter(r => EDITOR_ROLE_KEYS.includes(r)).length ? [...new Set(actorRoles.filter(r => EDITOR_ROLE_KEYS.includes(r)))] : ['unknown'], legacy ? JSON.stringify(legacy) : null])).rows[0].id;

  /** תמונה קטנה לרשימות, כשהאזור האישי שלח אותה לצד התמונה (עד 400 נקודות בכל צד). לא תקינה: בלי תמונה קטנה. */
  function thumbOf(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl) return null;
    try {
      const t = photoFromDataUrl(dataUrl, 120_000);
      const size = imageSize(t.mime, t.bytes);
      return size && Math.max(size.width, size.height) <= 400 ? t.bytes : null;
    } catch { return null; }
  }

  let lastCleanup = 0;
  /** תמונות של עריכות שנדחו או ששוחזרו לא נשמרות יותר מ־30 יום (העריכה עצמה נשארת ביומן) */
  async function cleanup() {
    lastCleanup = Date.now();
    const r = await db.query(`UPDATE portal_edits SET photo = NULL, photo_thumb = NULL, prev_photo = NULL, prev_photo_thumb = NULL
      WHERE status IN ('rejected', 'reverted') AND COALESCE(decided_at, created_at) < now() - interval '30 days' AND (photo IS NOT NULL OR prev_photo IS NOT NULL) RETURNING id`);
    return { cleared: r.rows.length };
  }

  /**
   * שמירה של עריכה מהאזור האישי. body: { changes, photo (dataURL), thumb (dataURL של תמונה קטנה, לא חובה) }.
   * round 22 (fixed, no switch): only what is missing is added, and it is saved at once; nothing waits for the staff.
   * A field that already holds a value, a deletion, and a photo when the student has one already (also from a parent) are refused
   * (rejected, with LOCKED). Every edit is recorded with the previous value (portal_edits, status applied), so it can be restored.
   * @returns {Promise<{ status: 'applied'|'none', applied: string[], pending: [], rejected: any[], flags: [], editId: number|null, photo: 'applied'|null }>}
   * pending and flags stay in the answer, always empty, for the portal app that reads them.
   */
  async function save(access, viewer, body) {
    const { settings } = access;
    const { changes, rejected, familyId } = await check(access, viewer, body?.changes);
    let photo = null;
    if (body?.photo) {
      // a photo the admin hid in the portal cannot be uploaded from it either
      if (settings.show?.photo === false) rejected.push({ field: 'photo', label: 'תמונה', reason: 'החלפת תמונה באזור האישי סגורה כרגע' });
      // round 22: a photo that is there is not replaced through the portal, also not by a parent
      else if ((await db.query('SELECT 1 FROM student_photos WHERE student_id = $1', [access.id])).rows.length) rejected.push(PHOTO_LOCKED());
      else {
        const today = (await db.query("SELECT count(*)::int AS n FROM portal_edits WHERE viewer = $1 AND photo_mime IS NOT NULL AND created_at > now() - interval '24 hours'", [viewer.value])).rows[0].n;
        if (today >= PHOTOS_PER_DAY) rejected.push({ field: 'photo', label: 'תמונה', reason: `אפשר להעלות עד ${PHOTOS_PER_DAY} תמונות ביום. אפשר לנסות שוב מחר.` });
        else {
          photo = photoFromDataUrl(body.photo, 1_200_000);
          // הקובץ חייב להיות תמונה אמיתית: הכותרת שלו נקראת, ובלי רוחב וגובה הוא נדחה
          const size = imageSize(photo.mime, photo.bytes);
          if (!size) throw fail(400, 'קובץ התמונה לא תקין');
          if (Math.max(size.width, size.height) > 4000) throw fail(400, 'התמונה גדולה מדי. אפשר להעלות תמונה של עד 4,000 נקודות בכל צד.');
          photo.thumb = thumbOf(body.thumb);
        }
      }
    }
    if (!Object.keys(changes).length && !photo) return { status: 'none', applied: [], pending: [], rejected, flags: [], editId: null, photo: null };
    // the audit log: a parent or a student as "portal:parent" / "portal:student"; a staff member by his own user id, so the
    // activity log shows him by name (portal_edits keeps his address as well)
    const by = access.relation === 'staff' && access.staff?.id ? access.staff.id : `portal:${access.relation}`;
    const done = await db.tx(async q => {
      // checked again inside the transaction, with the student's row locked: a field filled in meanwhile (another save from the
      // portal, or the staff) is not changed, and a photo saved meanwhile is not replaced
      const s = (await q.query('SELECT * FROM students WHERE id = $1 FOR UPDATE', [access.id])).rows[0] ?? {};
      const f = familyId ? (await q.query('SELECT * FROM families WHERE id = $1 FOR UPDATE', [familyId])).rows[0] ?? {} : {};
      const keys = [];
      for (const k of Object.keys(changes)) {
        const def = FIELD.get(k);
        const cur = plain(def.part === 'student' ? s[def.column] : f[def.column]);
        if (cur == null) keys.push(k);
        else if (!sameValue(def, cur, changes[k].to)) rejected.push({ field: k, label: def.label, reason: LOCKED.message, contactEmail: LOCKED.contactEmail });
      }
      let withPhoto = !!photo;
      if (photo && (await q.query('SELECT 1 FROM student_photos WHERE student_id = $1', [access.id])).rows.length) { withPhoto = false; rejected.push(PHOTO_LOCKED()); }
      if (!keys.length && !withPhoto) return null;
      const part = pick(changes, keys);
      let fid = familyId;
      if (keys.length) {
        fid = await write(q, access.id, familyId, Object.fromEntries(keys.map(k => [k, changes[k].to])), by);
        await writeAlso(q, part, by);
        await moveSubscriptions(q, access.id, part);
      }
      if (withPhoto) {
        await savePhoto(q, access.id, photo, by);
        await audit(q, { userId: by, action: 'student.photo', entity: 'student', entityId: access.id });
      }
      // who made it (migration 057): a parent as father or mother when known (not by the parents' extra phone), the student, a staff member
      const role = access.relation === 'parent' ? access.parent ?? 'parent' : access.relation;
      const id = await insertEdit(q, { studentId: access.id, familyId: fid, viewer: viewer.value, viewerKind: viewer.kind, relation: access.relation, changes: part, status: 'applied', photo: withPhoto ? photo : null, actorRoles: [role] });
      return { id: Number(id), keys, photo: withPhoto };
    });
    if (done?.keys.length) notifyEmailChange(access.id, pick(changes, done.keys), RELATION_LABEL[access.parent ?? access.relation] ?? 'מי שמחובר לאזור האישי').catch(() => {});
    if (Date.now() - lastCleanup > 6 * 3_600_000) cleanup().catch(() => {});
    return { status: done ? 'applied' : 'none', applied: done?.keys ?? [], pending: [], rejected, flags: [], editId: done?.id ?? null, photo: done?.photo ? 'applied' : null };
  }

  /**
   * עריכה שנשמרה באזור האישי הישן (ייבוא חד פעמי, src/portal-legacy.mjs): נכנסת כעריכה שממתינה לאישור, כך שהצוות רואה
   * את הערך שבכרטיס ואת הערך מהאזור האישי הישן, מאשר כל אחת, ו"שחזור" עובד. לא נשלח עליה מייל (הייבוא יוצר הרבה בבת אחת).
   * changes: { שדה: ערך } בשמות של כאן או של האזור האישי הישן (studentEmail, usPhone). reviewed: האם הצוות אישר אותה שם.
   * roles: who made it there, by the card; legacy: { changeId, actor, actorKind, at, decision, decidedBy, decidedAt } (migration 057).
   * @returns {Promise<{ editId: number|null, fields: string[], rejected: { field: string, reason: string }[] }>} editId = null כשאין מה לשנות.
   */
  async function addLegacyEdit({ studentId, changes: input, reviewed = false, roles = ['unknown'], legacy = null }) {
    const { s, f, familyId } = await current(String(studentId ?? ''), null);
    const wanted = {};
    const rejected = [];
    for (const [rawKey, value] of Object.entries(input && typeof input === 'object' ? input : {})) {
      const key = LEGACY_KEYS[rawKey] ?? rawKey;
      if (!FIELD.has(key) || typeof value !== 'string') continue;
      const text = value.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (text.length > 200 || (TEXT_KEYS.has(key) && forbiddenText(text))) { rejected.push({ field: key, reason: 'הטקסט לא תקין' }); continue; }
      wanted[key] = text;
    }
    const norm = normalizeStudent(wanted, DUMMY_LOOK, { requireNames: false });
    for (const e of norm.errors) rejected.push({ field: e.field, reason: e.reason.replace(/\s*\(.*\)$/, '') });
    const bad = new Set(rejected.map(r => r.field));
    const changes = {};
    for (const key of Object.keys(wanted)) {
      if (bad.has(key)) continue;
      const def = FIELD.get(key);
      const to = plain(def.part === 'student' ? norm.student[def.column] : norm.family[def.column]);
      const from = plain(def.part === 'student' ? s[def.column] : f?.[def.column]);
      if (to == null || sameValue(def, from, to)) continue;
      changes[key] = { from, to };
    }
    const waiting = (await db.query("SELECT changes FROM portal_edits WHERE student_id = $1 AND viewer_kind = 'legacy' AND status = 'pending'", [s.id])).rows;
    for (const k of Object.keys(changes)) if (waiting.some(r => r.changes?.[k] && plain(r.changes[k].to) === changes[k].to)) delete changes[k];
    if (!Object.keys(changes).length) return { editId: null, fields: [], rejected };
    const id = await db.tx(q => insertEdit(q, { studentId: s.id, familyId, viewer: LEGACY_VIEWER, viewerKind: 'legacy', relation: 'legacy', changes, status: 'pending',
      flags: reviewed ? ['legacy'] : ['legacy', 'legacy-unreviewed'], announced: true, actorRoles: roles, legacy }));
    return { editId: Number(id), fields: Object.keys(changes), rejected };
  }

  // ===== הצוות: רשימה, אישור, דחייה ושחזור =====
  /**
   * studentIds: מזהי התלמידים שבהיקף של המשתמש (null = כולם), מסונן במסד לפני ההגבלה. beforeId: להמשך הרשימה ("עוד").
   * הסדר: מהחדשה לישנה. בעריכה שממתינה, כל פרט מקבל גם current (הערך שבכרטיס עכשיו) ו־stale (הכרטיס השתנה מאז שההורה ביקש).
   * task 4.7: who: only the edits of who made them (EDITOR_ROLE_KEYS). Every edit has roles / whoText (who made it, by the card),
   * and an edit from the old portal has legacy (who made it there, when, and the last decision there). contacts: false hides the
   * addresses (the viewer, and who made or decided an edit in the old portal), for whoever may not see contact details.
   * task 6.10: a change that makes a parent's e-mail or phone the student's own (or the other way) has sameAsStudent (staff only).
   */
  async function list({ status = null, studentId = null, studentIds = null, beforeId = null, limit = 100, who = null, contacts = true } = {}) {
    // edits saved without roles (only by hand, in a test): by who signed in, as migration 057 filled in the old ones
    const roles = `CASE WHEN cardinality(e.actor_roles) > 0 THEN e.actor_roles WHEN e.relation IN ('student', 'staff') THEN ARRAY[e.relation]
      WHEN e.relation = 'parent' AND e.viewer_kind <> 'legacy' THEN ARRAY['parent'] ELSE ARRAY['unknown'] END`;
    const rows = (await db.query(`SELECT e.id, e.student_id, e.family_id, e.viewer, e.viewer_kind, e.relation, e.changes, e.status, e.flags, e.photo IS NOT NULL AS has_photo, e.prev_photo IS NOT NULL AS has_prev,
        e.created_at, e.decided_by, e.decided_at, e.decision_note, ${roles} AS roles, e.legacy, s.first_name, s.last_name, u.display_name AS decided_name
      FROM portal_edits e LEFT JOIN students s ON s.id = e.student_id LEFT JOIN users u ON u.id = e.decided_by
      WHERE ($1::text IS NULL OR e.status = $1) AND ($2::text IS NULL OR e.student_id = $2) AND ($4::text[] IS NULL OR e.student_id = ANY($4::text[])) AND ($5::bigint IS NULL OR e.id < $5::bigint)
        AND ($6::text IS NULL OR $6 = ANY(${roles}))
      ORDER BY e.id DESC LIMIT $3`, [status, studentId, Math.max(1, Math.min(Number(limit) || 100, 500)), Array.isArray(studentIds) ? studentIds.map(String) : null, Number(beforeId) || null,
      EDITOR_ROLE_KEYS.includes(who) ? who : null])).rows;
    // מה כתוב בכרטיס עכשיו: לעריכות שממתינות, ולכל עריכה של מייל או טלפון (זהה לפרט של התלמיד)
    const contactKey = k => /email|phone/i.test(FIELD.get(k)?.column ?? '');
    const need = rows.filter(r => Object.keys(r.changes ?? {}).some(k => r.status === 'pending' || contactKey(k)));
    const ids = [...new Set(need.map(r => r.student_id))];
    const students = new Map(ids.length ? (await db.query('SELECT * FROM students WHERE id = ANY($1::text[])', [ids])).rows.map(x => [x.id, x]) : []);
    const families = new Map(need.some(r => r.family_id) ? (await db.query('SELECT * FROM families WHERE id = ANY($1::text[])', [[...new Set(need.map(r => r.family_id).filter(Boolean))]])).rows.map(x => [x.id, x]) : []);
    const firstFamily = new Map(ids.length ? (await db.query('SELECT DISTINCT ON (sf.student_id) sf.student_id, f.* FROM student_families sf JOIN families f ON f.id = sf.family_id WHERE sf.student_id = ANY($1::text[]) ORDER BY sf.student_id, f.id', [ids])).rows.map(x => [x.student_id, x]) : []);
    const inCard = (r, k) => { const def = FIELD.get(k); return def ? plain(def.part === 'student' ? students.get(r.student_id)?.[def.column] : families.get(r.family_id)?.[def.column]) : null; };
    const sameAs = (r, k, value) => {
      if (!contactKey(k)) return null;
      const s = students.get(r.student_id), f = families.get(r.family_id) ?? firstFamily.get(r.student_id);
      return sameAsStudentFor(k, value, { email: s?.email, phone: s?.phone, phoneAlt: s?.phone_alt },
        { fatherEmail: f?.father_email, motherEmail: f?.mother_email, fatherPhone: f?.father_phone, motherPhone: f?.mother_phone, parentsPhoneAlt: f?.parents_phone_alt });
    };
    /** who made an edit in the old portal, when, and the decision there (the stored details, with the words and the dates in Hebrew) */
    const legacyOf = l => {
      if (!l || typeof l !== 'object') return null;
      const one = x => ({ changeId: x.changeId ?? null, actor: contacts ? x.actor ?? null : null, actorKind: x.actorKind ?? null, at: x.at ?? null, atText: x.at ? hebrewDateTime(x.at) : null,
        decision: x.decision ?? null, decisionText: x.decision ? LEGACY_DECISION_TEXT[x.decision] ?? x.decision : null, decidedBy: contacts ? x.decidedBy ?? null : null,
        decidedAt: x.decidedAt ?? null, decidedAtText: x.decidedAt ? hebrewDateTime(x.decidedAt) : null, ...(x.role ? { role: x.role, roleText: EDITOR_ROLE_TEXT[x.role] ?? x.role } : {}) });
      return { ...one(l), ...(l.fields && typeof l.fields === 'object' ? { fields: Object.fromEntries(Object.entries(l.fields).map(([k, x]) => [k, one(x ?? {})])) } : {}) };
    };
    return rows.map(r => {
      const legacy = r.viewer_kind === 'legacy' ? legacyOf(r.legacy) : null;
      return { id: Number(r.id), studentId: r.student_id, studentName: r.first_name ? `${r.first_name} ${r.last_name}` : '',
        // the address of who made it: only for whoever may see contact details (an edit from the old portal has the old portal's name)
        viewer: contacts || r.viewer_kind === 'legacy' ? r.viewer : null, viewerKind: r.viewer_kind, relation: r.relation,
        relationLabel: r.viewer_kind === 'legacy' ? LEGACY_VIEWER : RELATION_LABEL[r.relation] ?? r.relation, roles: r.roles, whoText: r.roles.map(x => EDITOR_ROLE_TEXT[x] ?? x).join(' / '), legacy,
        status: r.status, flags: r.flags, flagText: r.flags.map(x => FLAG_LABEL[x] ?? x),
        changes: Object.entries(r.changes ?? {}).map(([k, c]) => {
          const same = sameAs(r, k, c.to);
          const row = { field: k, label: FIELD.get(k)?.label ?? k, from: c.from, to: c.to, also: Array.isArray(c.also) ? c.also.length : 0, ...(same ? { sameAsStudent: same } : {}) };
          if (r.status !== 'pending' || !FIELD.has(k)) return row;
          const current = inCard(r, k);
          return { ...row, current, stale: !sameValue(FIELD.get(k), current, c.from) && !sameValue(FIELD.get(k), current, c.to) };
        }), hasPhoto: r.has_photo, hasPrevPhoto: r.has_prev,
        createdAt: r.created_at, decidedBy: r.decided_name ?? r.decided_by, decidedAt: r.decided_at, note: r.decision_note };
    });
  }

  /**
   * אישור של עריכה שממתינה: נכתבת למסד עכשיו, בשם איש הצוות.
   * אם פרט בכרטיס השתנה מאז שההורה ביקש (הערך שבכרטיס אינו הערך הקודם שנרשם בעריכה), האישור נעצר עם 409 ורשימת conflicts
   * ([{ field, label, from, current, to }]); עם force = true הוא נכתב בכל זאת, והעריכה שומרת את הערך שהיה בכרטיס באמת,
   * כך ש"שחזור" מחזיר אותו (ולא ערך ישן יותר).
   */
  async function approve(me, id, { force = false } = {}) {
    const out = await db.tx(async q => {
      const e = (await q.query('SELECT * FROM portal_edits WHERE id = $1 FOR UPDATE', [Number(id)])).rows[0];
      if (!e) throw fail(404, 'העריכה לא נמצאה');
      if (e.status !== 'pending') throw fail(409, 'העריכה כבר טופלה');
      const s = (await q.query('SELECT * FROM students WHERE id = $1 FOR UPDATE', [e.student_id])).rows[0];
      const f = e.family_id ? (await q.query('SELECT * FROM families WHERE id = $1 FOR UPDATE', [e.family_id])).rows[0] : null;
      const changes = {};
      const conflicts = [];
      for (const [k, c] of Object.entries(e.changes ?? {})) {
        const def = FIELD.get(k);
        if (!def) continue;
        changes[k] = { ...c };
        const cur = plain(def.part === 'student' ? s?.[def.column] : f?.[def.column]);
        if (sameValue(def, cur, c.from)) continue;
        if (sameValue(def, cur, c.to)) { changes[k].from = cur; continue; }        // כבר כתוב בכרטיס: אין מה לדרוס, ואין מה לשחזר
        conflicts.push({ field: k, label: def.label, from: plain(c.from), current: cur, to: plain(c.to) });
      }
      if (conflicts.length && !force) throw fail(409, 'הפרט שונה בכרטיס מאז. לאשר בכל זאת?', { conflicts });
      const asked = Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.from]));
      for (const x of conflicts) changes[x.field].from = x.current;
      const values = Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.to]));
      let fid = e.family_id;
      let prev = null;
      if (Object.keys(values).length) {
        fid = await write(q, e.student_id, e.family_id, values, me.id);
        await writeAlso(q, changes, me.id, { asked });
        await moveSubscriptions(q, e.student_id, changes);
      }
      if (e.photo) {
        prev = (await q.query('SELECT mime, bytes, thumb FROM student_photos WHERE student_id = $1', [e.student_id])).rows[0] ?? null;
        await savePhoto(q, e.student_id, { mime: e.photo_mime, bytes: Buffer.from(e.photo), thumb: e.photo_thumb ? Buffer.from(e.photo_thumb) : null }, me.id);
        await audit(q, { userId: me.id, action: 'student.photo', entity: 'student', entityId: e.student_id, after: { from: 'portal' } });
      }
      await q.query("UPDATE portal_edits SET status = 'applied', decided_by = $2, decided_at = now(), prev_photo_mime = $3, prev_photo = $4, prev_photo_thumb = $5, changes = $6, family_id = $7 WHERE id = $1",
        [e.id, me.id, prev?.mime ?? null, prev ? Buffer.from(prev.bytes) : null, prev?.thumb ? Buffer.from(prev.thumb) : null, JSON.stringify(changes), fid]);
      await audit(q, { userId: me.id, action: 'portal.edit_approve', entity: 'student', entityId: e.student_id, after: { edit: Number(e.id), fields: Object.keys(values), photo: !!e.photo, ...(conflicts.length ? { overwrote: conflicts.map(x => x.field) } : {}) } });
      return { e, changes };
    });
    notifyEmailChange(out.e.student_id, out.changes, out.e.viewer_kind === 'legacy' ? LEGACY_VIEWER : RELATION_LABEL[out.e.relation] ?? 'ההורים').catch(() => {});
    return { ok: true };
  }

  async function rejectEdit(me, id, note) {
    const r = await db.query("UPDATE portal_edits SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1 AND status = 'pending' RETURNING student_id", [Number(id), me.id, String(note ?? '').trim().slice(0, 300) || null]);
    if (!r.rows.length) throw fail(409, 'העריכה כבר טופלה או שלא נמצאה');
    await audit(db, { userId: me.id, action: 'portal.edit_reject', entity: 'student', entityId: r.rows[0].student_id, after: { edit: Number(id) } });
    return { ok: true };
  }

  /**
   * שחזור של עריכה שהוחלה: כל שדה חוזר לערך הקודם, אם לא שונה מאז (שדה ששונה שוב נשאר כמו שהוא).
   * גם התמונה: היא חוזרת לקודמת רק אם התמונה שבכרטיס היא עדיין זו של העריכה (תמונה חדשה יותר נשארת).
   */
  async function revert(me, id) {
    return db.tx(async q => {
      const e = (await q.query('SELECT * FROM portal_edits WHERE id = $1 FOR UPDATE', [Number(id)])).rows[0];
      if (!e) throw fail(404, 'העריכה לא נמצאה');
      if (e.status !== 'applied') throw fail(409, 'אפשר לשחזר רק עריכה שהוחלה');
      const s = (await q.query('SELECT * FROM students WHERE id = $1', [e.student_id])).rows[0];
      const f = e.family_id ? (await q.query('SELECT * FROM families WHERE id = $1', [e.family_id])).rows[0] : null;
      const back = {}, skipped = [];
      for (const [k, c] of Object.entries(e.changes ?? {})) {
        const def = FIELD.get(k);
        if (!def) continue;
        const cur = plain(def.part === 'student' ? s?.[def.column] : f?.[def.column]);
        if (sameValue(def, cur, c.to)) back[k] = c.from; else skipped.push(def.label);
      }
      if (Object.keys(back).length) {
        await write(q, e.student_id, e.family_id, back, me.id);
        const undone = pick(e.changes, Object.keys(back));
        await writeAlso(q, undone, me.id, { back: true });
        await moveSubscriptions(q, e.student_id, undone, { back: true });
      }
      let photo = false;
      if (e.photo) {
        const cur = (await q.query('SELECT bytes FROM student_photos WHERE student_id = $1', [e.student_id])).rows[0] ?? null;
        if (cur && Buffer.from(cur.bytes).equals(Buffer.from(e.photo))) {
          if (e.prev_photo) await savePhoto(q, e.student_id, { mime: e.prev_photo_mime, bytes: Buffer.from(e.prev_photo), thumb: e.prev_photo_thumb ? Buffer.from(e.prev_photo_thumb) : null }, me.id);
          else await q.query('DELETE FROM student_photos WHERE student_id = $1', [e.student_id]);
          photo = true;
        } else skipped.push('תמונה');
      }
      await q.query("UPDATE portal_edits SET status = 'reverted', decided_by = $2, decided_at = now() WHERE id = $1", [e.id, me.id]);
      await audit(q, { userId: me.id, action: 'portal.edit_revert', entity: 'student', entityId: e.student_id, after: { edit: Number(e.id), fields: Object.keys(back), skipped, photo } });
      return { ok: true, restored: Object.keys(back).map(k => FIELD.get(k).label), skipped, photo };
    });
  }

  /** התמונה של עריכה (החדשה, או זו שהוחלפה), לתצוגה אצל הצוות */
  async function photoOf(id, which = 'new') {
    const e = (await db.query('SELECT photo_mime, photo, prev_photo_mime, prev_photo FROM portal_edits WHERE id = $1', [Number(id)])).rows[0];
    const bytes = which === 'prev' ? e?.prev_photo : e?.photo;
    if (!bytes) throw fail(404, 'אין תמונה');
    return { raw: Buffer.from(bytes), type: which === 'prev' ? e.prev_photo_mime : e.photo_mime };
  }

  /** עריכות של המבקש שעדיין ממתינות (לתצוגה בכרטיס: "ממתין לאישור") */
  async function pendingFor(studentId, viewer) {
    const rows = (await db.query("SELECT id, changes, flags, photo IS NOT NULL AS has_photo, created_at FROM portal_edits WHERE student_id = $1 AND viewer = $2 AND status = 'pending' ORDER BY created_at DESC LIMIT 20", [studentId, viewer.value])).rows;
    return rows.map(r => ({ id: Number(r.id), fields: Object.entries(r.changes ?? {}).map(([k, c]) => ({ field: k, label: FIELD.get(k)?.label ?? k, to: c.to })), photo: r.has_photo, createdAt: r.created_at }));
  }

  return { check, save, list, approve, reject: rejectEdit, revert, photoOf, pendingFor, addLegacyEdit, announce, cleanup };
}
