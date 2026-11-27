// תאריכים עבריים בדפדפן, בלי ספרייה חיצונית: לוח השנה העברי של הדפדפן (Intl) + המרה לאותיות.

const LETTERS = [[400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק'], [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'], [40, 'מ'], [30, 'ל'], [20, 'כ'], [10, 'י'],
  [9, 'ט'], [8, 'ח'], [7, 'ז'], [6, 'ו'], [5, 'ה'], [4, 'ד'], [3, 'ג'], [2, 'ב'], [1, 'א']];

/** מספר בגימטריה עם גרש / גרשיים: 7 -> ז׳, 15 -> ט״ו, 787 -> תשפ״ז */
export function gematria(n) {
  let rest = n % 1000;
  let out = '';
  while (rest > 0) {
    if (rest === 15) { out += 'טו'; break; }
    if (rest === 16) { out += 'טז'; break; }
    const [v, l] = LETTERS.find(([v]) => v <= rest);
    out += l;
    rest -= v;
  }
  return out.length === 1 ? `${out}׳` : `${out.slice(0, -1)}״${out.slice(-1)}`;
}

// מעצב אחד לכל האפליקציה, ותוצאות שמורות לכל תאריך: בטבלאות גדולות אותו תאריך מפורק מאות פעמים
const hebrewFormat = new Intl.DateTimeFormat('he-IL-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const partsCache = new Map();

/**
 * שם החודש כפי שהמערכת כותבת אותו (the user, 2026-11-24): "מרחשון", לא "חשון" / "חשוון" / "מרחשוון" (הדפדפן כותב "חשוון").
 * רק לכתיבה: קלט שמשתמש הקליד ("חשון", "חשוון") ממשיך להתקבל בכל מקום שמפענח תאריך.
 */
export const MARCHESHVAN = 'מרחשון';
export const hebrewMonthName = name => (/^(מר)?חשוו?ן$/.test(String(name ?? '').trim()) ? MARCHESHVAN : name);
/** the same in a free text (a date or a holiday from @hebcal/core, a stored birth date): a word "חשון" / "חשוון" / "מרחשוון", with a prefix letter, becomes "מרחשון" */
export const withMarcheshvan = text => String(text ?? '').replace(/(^|[\s(\-–׳״"'])([בלומה]?)(?:מר)?חשוו?ן(?=$|[\s,.;:!?)\-–׳״"'])/g, `$1$2${MARCHESHVAN}`);

/** פירוק תאריך ISO לחלקים עבריים */
export function hebrewParts(iso) {
  const hit = partsCache.get(iso);
  if (hit) return hit;
  const p = Object.fromEntries(hebrewFormat.formatToParts(new Date(iso + 'T12:00:00Z')).map(x => [x.type, x.value]));
  const day = Number(p.day);
  const year = Number(p.year);
  const out = { day, month: hebrewMonthName(p.month), year, dayText: gematria(day), yearText: gematria(year) };
  if (partsCache.size > 6000) partsCache.clear();
  partsCache.set(iso, out);
  return out;
}

/**
 * החודשים של שנה עברית לפי סדר השנה, עם מספר הימים בכל אחד: [{ name, days }].
 * לפי הלוח עצמו: אדר א׳ ואדר ב׳ רק בשנה מעוברת, ומרחשון וכסלו עם 29 או 30 יום לפי השנה.
 */
const yearMonthsCache = new Map();
export function hebrewYearMonths(year) {
  if (yearMonthsCache.has(year)) return yearMonthsCache.get(year);
  const months = [];
  // ראש השנה חל תמיד בין 5 בספטמבר ל־5 באוקטובר: סורקים מ־1 באוגוסט שלפניו עד 1 בנובמבר שאחרי סוף השנה
  const end = Date.UTC(year - 3760, 10, 1, 12);
  for (let t = Date.UTC(year - 3761, 7, 1, 12); t < end; t += 86_400_000) {
    const p = Object.fromEntries(hebrewFormat.formatToParts(new Date(t)).map(x => [x.type, x.value]));
    if (Number(p.year) !== year) continue;
    const last = months.at(-1);
    const name = hebrewMonthName(p.month);
    if (last?.name === name) last.days = Number(p.day); else months.push({ name, days: Number(p.day) });
  }
  yearMonthsCache.set(year, months);
  return months;
}

const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const WEEKDAY_LETTERS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
export const weekdayIndex = iso => new Date(iso + 'T12:00:00Z').getUTCDay();
export const weekdayName = iso => WEEKDAYS[weekdayIndex(iso)];
export const weekdayLetter = iso => WEEKDAY_LETTERS[weekdayIndex(iso)];
export { WEEKDAY_LETTERS };

/**
 * תאריך עברי לתצוגה.
 * long:  "ז׳ בכסלו תשפ״ז"   · short: "ז׳ כסלו"   · withWeekday: "יום שלישי, ז׳ בכסלו תשפ״ז"
 */
export function hebrewDate(iso, { style = 'long', weekday = false } = {}) {
  if (!iso) return '';
  const h = hebrewParts(iso);
  const text = style === 'short' ? `${h.dayText} ${h.month}` : style === 'month' ? `${h.month} ${h.yearText}` : `${h.dayText} ב${h.month} ${h.yearText}`;
  return weekday ? `יום ${weekdayName(iso)}, ${text}` : text;
}

/** תאריך ושעה (רגע) לפי שעון ניו יורק, בתאריך עברי: "ז׳ בכסלו, 14:05" */
export function hebrewDateTime(instant) {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return '';
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
  const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' });
  return `${hebrewDate(iso, { style: 'short' })}, ${time}`;
}

/** round 22: a span of time in words: "פחות מדקה", "דקה", "5 דקות", "שעתיים", "3 ימים" (how long a mark took through the mesh) */
export function durationText(ms) {
  const m = Math.floor(Math.max(0, Number(ms) || 0) / 60_000);
  if (m < 1) return 'פחות מדקה';
  if (m < 60) return m === 1 ? 'דקה' : m === 2 ? 'שתי דקות' : `${m} דקות`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'יום' : d === 2 ? 'יומיים' : `${d} ימים`;
}

/** "נרשם בטאבלט X, הגיע דרך Y אחרי Z": a mark that came through the Bluetooth mesh (the marks log and the student's card) */
export const relayedText = ({ device, via, delayMs }) => `נרשם ב${device ? `"${device}"` : 'מכשיר לא ידוע'}, הגיע דרך "${via}"${delayMs != null ? ` אחרי ${durationText(delayMs)}` : ''}`;

/**
 * round 22: the conflict rules' decision on a mark (attendance_events.outcome_reason, src/marks.mjs) in words, for the marks log.
 * concurrent-kept:staff:present -> "שינוי בו־זמני: נשאר "נוכח" כי צוות גובר על רושם". Any other reason: null (shown as is).
 */
const MARK_STATUS = { present: 'נוכח', late: 'איחור', absent: 'חסר', cleared: 'ריק' };
export function decisionText(reason) {
  const m = /^concurrent-(kept|won):(staff|status):(\w+)$/.exec(String(reason ?? ''));
  if (!m) return null;
  const [, how, rule, other] = m;
  const why = rule === 'staff' ? 'צוות גובר על רושם' : 'נוכח גובר על איחור, ואיחור על חיסור';
  const was = `"${MARK_STATUS[other] ?? other}"`;
  return how === 'kept' ? `שינוי בו־זמני: נשאר ${was} כי ${why}` : `שינוי בו־זמני: הרישום הזה גבר על ${was} כי ${why}`;
}

/** תאריך לועזי עם שם החודש (רק לתאריך לידה): "12 במרץ 2008" */
export function gregorianLong(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T12:00:00Z'));
}

export function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

/** כל הימים בחודש העברי שמכיל את התאריך, וגם היום הראשון בחודש הקודם והבא (לניווט). */
export function hebrewMonth(iso) {
  const key = d => { const h = hebrewParts(d); return `${h.month}|${h.year}`; };
  const target = key(iso);
  let start = iso;
  while (key(addDays(start, -1)) === target) start = addDays(start, -1);
  const days = [];
  for (let d = start; key(d) === target; d = addDays(d, 1)) days.push(d);
  const h = hebrewParts(iso);
  return { title: `${h.month} ${h.yearText}`, days, prev: addDays(start, -1), next: addDays(days.at(-1), 1) };
}

/** ראשון עד שישי של השבוע שמכיל את התאריך */
export function weekRange(iso) {
  const start = addDays(iso, -weekdayIndex(iso));
  return [start, addDays(start, 6)];
}

/** תחילת וסוף החודש העברי של התאריך */
export function monthRange(iso) {
  const m = hebrewMonth(iso);
  return [m.days[0], m.days.at(-1)];
}
