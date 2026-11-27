// שדות של תלמיד ומשפחה: בדיקה ונרמול של ערך לכל שדה, משותף לטופס "תלמיד חדש", לייבוא, לעוזר ה־AI ולחיבור MCP.
// אותם כללים כמו בעריכה בכרטיס התלמיד (people.mjs): פלאפון אמריקאי, טלפון בינלאומי, מייל, תאריכים ורשימות סגורות.
// בייבוא (lenient) הכללים מקלים: פלאפון שאינו אמריקאי עובר ל"פלאפון נוסף", תאריך נקרא בכמה צורות, וקבוצה או ישיבה נמצאות גם לפי שם.
import { usPhone, intlPhone, validEmail } from './phones.mjs';
import { shortFirstName } from './names.mjs';
import { KVUTZA_YEARS, HEBREW_MONTHS } from './people.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const validDate = d => ISO.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const STATUS = { active: 'active', trial: 'trial', suspended: 'suspended', left: 'left', 'פעיל': 'active', 'ניסיון': 'trial', 'נסיון': 'trial', 'מושהה': 'suspended', 'השהיה': 'suspended', 'עזב': 'left' };

/** השדות שאפשר למלא: מפתח, תווית, חלק (student / family / meta), ומילים שמזהות עמודה בקובץ */
export const FIELDS = [
  ['studentNo', 'מספר מזהה', 'meta', ['מספר מזהה', 'מזהה', 'מספר תלמיד', 'מס תלמיד', 'קוד תלמיד', 'id', 'student id', 'student no', 'student number']],
  ['lastName', 'שם משפחה', 'student', ['שם משפחה', 'משפחה', 'last name', 'surname', 'family name', 'last']],
  // עמודת "שם פרטי" נכנסת לשם המלא: השם לתצוגה מחושב ממנו (מנחם מענדל ← מ"מ), ושם שאין לו קיצור נשאר כמו שהוא
  ['firstNameFull', 'שם פרטי מלא', 'student', ['שם פרטי מלא', 'שם פרטי', 'פרטי', 'שם מלא', 'full first name', 'first name', 'given name', 'first', 'שם']],
  ['firstName', 'שם פרטי לתצוגה', 'student', ['שם פרטי לתצוגה', 'שם לתצוגה', 'קיצור', 'display name', 'שם פרטי', 'first name']],
  ['nickname', 'כינוי מבדיל', 'student', ['כינוי', 'כינוי מבדיל', 'nickname']],
  ['lastNameEn', 'שם משפחה באנגלית', 'student', ['שם משפחה באנגלית', 'משפחה באנגלית', 'last name english', 'english last name', 'last name en']],
  ['firstNameEn', 'שם פרטי באנגלית', 'student', ['שם פרטי באנגלית', 'פרטי באנגלית', 'first name english', 'english first name', 'first name en']],
  ['groupId', 'קבוצת רישום', 'student', ['קבוצה', 'קבוצת רישום', 'שיעור', 'group']],
  ['yeshivaId', 'ישיבת המוצא', 'student', ['ישיבה', 'ישיבת מוצא', 'ישיבת המוצא', 'ישיבה קודמת', 'yeshiva']],
  ['kvutzaYear', 'שנת קבוצה', 'student', ['שנת קבוצה', 'מחזור', 'שנה', 'year', 'kvutza year']],
  ['birthDate', 'תאריך לידה לועזי', 'student', ['תאריך לידה לועזי', 'לידה לועזי', 'תאריך לידה', 'birth date', 'birthday', 'date of birth', 'dob']],
  ['birthHebrew', 'תאריך לידה עברי', 'student', ['תאריך לידה עברי', 'לידה עברי', 'hebrew birth date', 'hebrew birthday']],
  ['phone', 'פלאפון', 'student', ['פלאפון', 'טלפון', 'נייד', 'פלאפון תלמיד', 'טלפון תלמיד', 'phone', 'cell', 'mobile']],
  ['phoneAlt', 'פלאפון נוסף', 'student', ['פלאפון נוסף', 'טלפון נוסף', 'נייד נוסף', 'פלאפון ישראלי', 'other phone', 'phone 2']],
  ['email', 'מייל', 'student', ['מייל', 'אימייל', 'דואל', 'מייל תלמיד', 'email', 'e mail', 'mail']],
  ['dormId', 'פנימייה', 'student', ['פנימייה', 'פנימיה', 'dorm']],
  ['dormRoom', 'חדר', 'student', ['חדר', 'יחידה', 'room']],
  ['enrolledOn', 'תאריך כניסה', 'student', ['תאריך כניסה', 'הצטרפות', 'תאריך הצטרפות', 'enrolled', 'start date']],
  ['status', 'סטטוס', 'meta', ['סטטוס', 'מצב', 'status']],
  ['father', 'שם האב', 'family', ['שם האב', 'אב', 'אבא', 'father', 'father name']],
  ['fatherPhone', 'טלפון האב', 'family', ['טלפון האב', 'פלאפון האב', 'נייד האב', 'father phone']],
  ['fatherEmail', 'מייל האב', 'family', ['מייל האב', 'אימייל האב', 'father email']],
  ['fatherOccupation', 'עיסוק האב', 'family', ['עיסוק האב', 'father occupation']],
  ['mother', 'שם האם', 'family', ['שם האם', 'אם', 'אמא', 'mother', 'mother name']],
  ['motherPhone', 'טלפון האם', 'family', ['טלפון האם', 'פלאפון האם', 'נייד האם', 'mother phone']],
  ['motherEmail', 'מייל האם', 'family', ['מייל האם', 'אימייל האם', 'mother email']],
  ['motherOccupation', 'עיסוק האם', 'family', ['עיסוק האם', 'mother occupation']],
  ['parentsPhoneAlt', 'טלפון נוסף של ההורים', 'family', ['טלפון נוסף של ההורים', 'טלפון הבית', 'טלפון בית', 'home phone']],
  ['address', 'כתובת', 'family', ['כתובת', 'רחוב', 'address']],
  ['city', 'עיר', 'family', ['עיר', 'city']],
  ['country', 'מדינה', 'family', ['מדינה', 'ארץ', 'country']],
  ['postalCode', 'מיקוד', 'family', ['מיקוד', 'zip', 'zip code', 'postal code']],
  ['photo', 'תמונה (קישור ל־Google Drive)', 'meta', ['תמונה', 'קישור לתמונה', 'תמונת פספורט', 'photo', 'picture', 'image', 'photo link']],
];
export const FIELD_KEYS = FIELDS.map(f => f[0]);
export const FIELD_LABEL = Object.fromEntries(FIELDS.map(f => [f[0], f[1]]));

/** קודי שגיאה לשורה, עם הסבר קצר לתצוגה */
export const ERROR_TEXT = {
  MISSING_NAME: 'חסר שם משפחה או שם פרטי',
  BAD_PHONE: 'מספר טלפון לא תקין',
  BAD_EMAIL: 'כתובת מייל לא תקינה',
  BAD_DATE: 'תאריך לא תקין',
  BAD_HEBREW_DATE: 'תאריך עברי לא תקין',
  UNKNOWN_GROUP: 'קבוצת הרישום לא נמצאה ברשימה',
  UNKNOWN_YESHIVA: 'הישיבה לא נמצאה ברשימה',
  UNKNOWN_DORM: 'הפנימייה לא נמצאה ברשימה',
  BAD_YEAR: 'שנת קבוצה לא מוכרת',
  BAD_STATUS: 'סטטוס לא מוכר (פעיל, ניסיון, מושהה, עזב)',
  OUT_OF_SCOPE: 'אין לך הרשאה לתלמיד הזה או לקבוצה הזו',
  MISSING_ID: 'חסר מספר מזהה (במצב עדכון בלבד)',
  NOT_FOUND: 'אין תלמיד עם המספר המזהה הזה',
  DUPLICATE_IN_FILE: 'אותו מספר מזהה מופיע בקובץ יותר מפעם אחת',
  NO_PERMISSION: 'אין לך הרשאה לפעולה הזו',
  SERVER: 'תקלה בשמירה',
  PHOTO_BAD_LINK: 'הקישור לתמונה אינו קישור לקובץ ב־Google Drive',
  PHOTO_NO_ACCESS: 'אין גישה לתמונה ב־Drive. משתפים אותה ב"כל מי שיש לו את הקישור" ומנסים שוב',
  PHOTO_NOT_IMAGE: 'הקובץ בקישור אינו תמונה',
  PHOTO_TOO_BIG: 'התמונה גדולה מדי',
  PHOTO_FAILED: 'הורדת התמונה נכשלה',
};

export const fieldError = (code, field, detail) => ({ code, field, reason: `${ERROR_TEXT[code] ?? code}${field ? ` (${FIELD_LABEL[field] ?? field}${detail ? `: ${String(detail).slice(0, 40)}` : ''})` : ''}` });

const norm = v => String(v ?? '').toLowerCase().replace(/["״׳'`’‘”“.,()\-_/\\:]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * ניחוש השדה לכל כותרת. כל שדה לכל היותר פעם אחת:
 * קודם כותרת שזהה לשם השדה עצמו ("שם פרטי מלא"), אחר כך התאמה מלאה למילה מוכרת (השדה הפנוי הראשון שמתאים לה),
 * ואם אין, המילה המוכרת הארוכה ביותר שמופיעה בכותרת.
 */
export function guessMapping(headers) {
  const used = new Set();
  const out = {};
  const exact = new Map();
  for (const [key, , , words] of FIELDS) for (const w of words) { const n = norm(w); if (!exact.has(n)) exact.set(n, []); if (!exact.get(n).includes(key)) exact.get(n).push(key); }
  const list = headers.map((h, i) => ({ i, h: norm(h) }));
  for (const { i, h } of list) {
    const key = FIELDS.find(f => norm(f[1]) === h)?.[0];
    if (key && !used.has(key)) { out[i] = key; used.add(key); }
  }
  for (const { i, h } of list) {
    if (out[i]) continue;
    const key = (exact.get(h) ?? []).find(k => !used.has(k));
    if (key) { out[i] = key; used.add(key); }
  }
  for (const { i, h } of list) {
    if (out[i] || !h) continue;
    let best = null;
    for (const [key, , , words] of FIELDS) {
      if (used.has(key)) continue;
      for (const w of words) { const n = norm(w); if (n.length >= 3 && (` ${h} `).includes(` ${n} `) && (!best || n.length > best.len)) best = { key, len: n.length }; }
    }
    if (best) { out[i] = best.key; used.add(best.key); }
  }
  return out;
}

// ===== תאריכים =====
const pad = n => String(n).padStart(2, '0');
/** תאריך לועזי מכמה צורות: 2006-08-09, 9/8/2006 (לפי סדר יום/חודש או חודש/יום), מספר סידורי של Excel */
export function parseDate(raw, order = 'dmy') {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(t);
  if (m) { const v = `${m[1]}-${pad(m[2])}-${pad(m[3])}`; return validDate(v) ? v : undefined; }
  m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(t);
  if (m) {
    let [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y < 100) y += y < 50 ? 2000 : 1900;
    let [d, mo] = order === 'mdy' ? [b, a] : [a, b];
    if (mo > 12 && d <= 12) [d, mo] = [mo, d];            // ברור מהמספרים איזה הוא החודש
    const v = `${y}-${pad(mo)}-${pad(d)}`;
    return validDate(v) ? v : undefined;
  }
  if (/^\d{5}(\.\d+)?$/.test(t)) {                          // מספר סידורי של Excel (ימים מ־1899-12-30)
    const n = Math.floor(Number(t));
    if (n > 20000 && n < 80000) return new Date(Date.UTC(1899, 11, 30) + n * 86_400_000).toISOString().slice(0, 10);
  }
  return undefined;
}

const GEM = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50, ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400 };
const gem = s => { let n = 0; for (const ch of String(s).replace(/["״׳'`]/g, '')) { if (!GEM[ch]) return NaN; n += GEM[ch]; } return n; };
const MONTH_ALIASES = { חשון: 'חשוון', מרחשון: 'חשוון', מרחשוון: 'חשוון', סיון: 'סיוון', 'אדר א': 'אדר א׳', 'אדר ראשון': 'אדר א׳', 'אדר ב': 'אדר ב׳', 'אדר שני': 'אדר ב׳' };
/** תאריך לידה עברי: "23|כסלו|5766", "כ״ג כסלו תשס״ו" או "כג בכסלו ה'תשסו". מחזיר "יום|חודש|שנה". */
export function parseHebrewBirth(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  let day, month, year;
  if (t.includes('|')) [day, month, year] = t.split('|').map(x => x.trim());
  else {
    const words = t.replace(/[,]/g, ' ').split(/\s+/).filter(Boolean);
    if (words.length < 3) return undefined;
    day = words[0]; year = words.at(-1);
    month = words.slice(1, -1).join(' ').replace(/^ב(?=\S)/, '').replace(/["״׳'`]/g, '');
    if (!HEBREW_MONTHS.includes(month) && /^ב/.test(words[1]) && HEBREW_MONTHS.includes(words[1].slice(1))) month = words[1].slice(1);
  }
  month = MONTH_ALIASES[String(month).replace(/["״׳'`]/g, '').trim()] ?? HEBREW_MONTHS.find(m => m.replace(/[׳]/g, '') === String(month).replace(/["״׳'`]/g, '').trim()) ?? month;
  const d = /^\d+$/.test(day) ? Number(day) : gem(day);
  let y = /^\d+$/.test(year) ? Number(year) : gem(String(year).replace(/^ה(?=["״׳'`]?ת)/, ''));
  if (y > 0 && y < 1000) y += 5000;
  if (!Number.isInteger(d) || d < 1 || d > 30 || !HEBREW_MONTHS.includes(month) || !Number.isInteger(y) || y < 5600 || y > 5900) return undefined;
  return `${d}|${month}|${y}`;
}

const kvutzaYear = v => { const t = String(v ?? '').trim().replace(/["”“]|''/g, '״').replace(/^(\S{2,3})(\S)$/, (all, a, b) => (all.includes('״') ? all : `${a}״${b}`)); return KVUTZA_YEARS.includes(t) ? t : undefined; };

/** רשימות לבחירה (קבוצות, ישיבות, פנימיות), לחיפוש לפי מזהה או לפי שם */
export async function loadLookups(db) {
  const [groups, yeshivot, dorms] = await Promise.all([
    db.query('SELECT id, name FROM registration_groups ORDER BY sort_order'),
    db.query('SELECT id, name FROM yeshivot ORDER BY sort_order, name'),
    db.query('SELECT id, name, is_active FROM dorms ORDER BY sort_order, name'),
  ]);
  const finder = rows => {
    const byId = new Map(rows.map(r => [String(r.id), r]));
    return value => {
      const t = String(value ?? '').trim();
      if (!t) return null;
      if (byId.has(t)) return byId.get(t);
      const n = norm(t);
      const exact = rows.filter(r => norm(r.name) === n);
      if (exact.length === 1) return exact[0];
      const part = rows.filter(r => (` ${norm(r.name)} `).includes(` ${n} `) || n.includes(norm(r.name)));
      return part.length === 1 ? part[0] : undefined;
    };
  };
  return { group: finder(groups.rows), yeshiva: finder(yeshivot.rows), dorm: finder(dorms.rows) };
}

/**
 * בדיקה ונרמול של תלמיד אחד. input: { lastName, firstName, ..., family: {...} } או שדות המשפחה באותה רמה.
 * מחזיר { student: {עמודה: ערך}, family: {עמודה: ערך}, status, studentNo, photo, errors: [{ code, field, reason }] }.
 * שדה שלא נשלח (או ריק) לא מופיע בתוצאה, כך שעדכון לא מוחק ערך קיים.
 */
export function normalizeStudent(input, look, { lenient = false, dateOrder = 'dmy', requireNames = true } = {}) {
  const src = { ...(input ?? {}), ...(input?.family && typeof input.family === 'object' ? input.family : {}) };
  const errors = [];
  const student = {};
  const family = {};
  const text = (v, max) => { const t = v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, max); return t || null; };
  const has = k => src[k] != null && String(src[k]).trim() !== '';

  for (const [k, col, max] of [['lastName', 'last_name', 120], ['firstName', 'first_name', 120], ['firstNameFull', 'first_name_full', 120], ['nickname', 'nickname', 60],
    ['firstNameEn', 'first_name_en', 120], ['lastNameEn', 'last_name_en', 120], ['dormRoom', 'dorm_room', 40]]) if (has(k)) student[col] = text(src[k], max);
  // שם לתצוגה מתוך השם המלא (מנחם מענדל ← מ"מ), כשרק השם המלא נשלח
  if (student.first_name_full && !student.first_name) student.first_name = shortFirstName(student.first_name_full);
  if (student.first_name_full && student.first_name_full === student.first_name) delete student.first_name_full;
  if (requireNames && (!student.last_name || !student.first_name)) errors.push(fieldError('MISSING_NAME', !student.last_name ? 'lastName' : 'firstName'));

  if (has('phone')) {
    const us = usPhone(src.phone);
    if (us) student.phone = us;
    else if (lenient && intlPhone(src.phone) && !has('phoneAlt')) student.phone_alt = intlPhone(src.phone);
    else errors.push(fieldError('BAD_PHONE', 'phone', src.phone));
  }
  if (has('phoneAlt')) { const p = intlPhone(src.phoneAlt); if (p) student.phone_alt = p; else errors.push(fieldError('BAD_PHONE', 'phoneAlt', src.phoneAlt)); }
  if (has('email')) { const e = String(src.email).trim().toLowerCase(); if (validEmail(e)) student.email = e; else errors.push(fieldError('BAD_EMAIL', 'email', src.email)); }
  for (const [k, col] of [['birthDate', 'birth_date'], ['enrolledOn', 'enrolled_on']]) {
    if (!has(k)) continue;
    const d = lenient ? parseDate(src[k], dateOrder) : (validDate(String(src[k]).trim()) ? String(src[k]).trim() : undefined);
    if (d) student[col] = d; else errors.push(fieldError('BAD_DATE', k, src[k]));
  }
  if (has('birthHebrew')) { const h = parseHebrewBirth(src.birthHebrew); if (h) student.birth_hebrew = h; else errors.push(fieldError('BAD_HEBREW_DATE', 'birthHebrew', src.birthHebrew)); }
  if (has('kvutzaYear')) { const y = kvutzaYear(src.kvutzaYear); if (y) student.kvutza_year = y; else errors.push(fieldError('BAD_YEAR', 'kvutzaYear', src.kvutzaYear)); }
  for (const [k, col, find, code] of [['groupId', 'group_id', look.group, 'UNKNOWN_GROUP'], ['yeshivaId', 'yeshiva_id', look.yeshiva, 'UNKNOWN_YESHIVA'], ['dormId', 'dorm_id', look.dorm, 'UNKNOWN_DORM']]) {
    if (!has(k)) continue;
    const hit = find(src[k]);                                 // לפי מזהה, או לפי שם (מלא או חלק ייחודי ממנו)
    if (hit) student[col] = hit.id; else errors.push(fieldError(code, k, src[k]));
  }

  for (const [k, col, max] of [['father', 'father_name', 160], ['mother', 'mother_name', 160], ['fatherOccupation', 'father_occupation', 160], ['motherOccupation', 'mother_occupation', 160],
    ['address', 'address', 160], ['city', 'city', 160], ['country', 'country', 160], ['postalCode', 'postal_code', 16]]) if (has(k)) family[col] = text(src[k], max);
  for (const [k, col] of [['fatherPhone', 'father_phone'], ['motherPhone', 'mother_phone'], ['parentsPhoneAlt', 'parents_phone_alt']]) {
    if (!has(k)) continue;
    const p = intlPhone(src[k]);
    if (p) family[col] = p; else errors.push(fieldError('BAD_PHONE', k, src[k]));
  }
  for (const [k, col] of [['fatherEmail', 'father_email'], ['motherEmail', 'mother_email']]) {
    if (!has(k)) continue;
    const e = String(src[k]).trim().toLowerCase();
    if (validEmail(e)) family[col] = e; else errors.push(fieldError('BAD_EMAIL', k, src[k]));
  }
  if (family.father_name) student.father_name = family.father_name;      // לצורך (ב"ר ...) בכפילויות, כמו בעריכה בכרטיס

  let status = null;
  if (has('status')) { status = STATUS[String(src.status).trim().toLowerCase()] ?? null; if (!status) errors.push(fieldError('BAD_STATUS', 'status', src.status)); }
  const studentNo = has('studentNo') ? String(src.studentNo).replace(/[\s.\-_]/g, '').toUpperCase() : null;
  const photo = has('photo') ? String(src.photo).trim() : null;
  return { student, family, status, studentNo, photo, errors };
}
