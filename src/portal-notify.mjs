// התראות להורים מהאזור האישי: סיכום נוכחות יומי, שבועי או חודשי, בשעה ובאזור הזמן שההורה בחר.
// כבוי לגמרי עד שהאדמין מדליק. ברירת המחדל אז: שבועי, יום ראשון 07:00 שעון ניו יורק, קובץ PDF (A4) במייל, ועותק לתלמיד.
// - יומי: כל הימים שעוד לא נכללו בסיכום קודם, עד היום האחרון שפורסם להורים ושהרישום שלו נסגר (אחרי שבת: חמישי ושישי יחד).
//   שבועי: השבוע של הישיבה, ראשון עד שבת, בשם הפרשה, כמו בכרטיס; בחמישי בלילה ובשישי "השבוע עד כה".
//   כשבאותו שבוע הסתיים חודש עברי, באותו קובץ גם הסיכום של החודש.
//   חודשי: נשלח בראש חודש, על החודש העברי שהסתיים (לפי התאריך אצל ההורה).
// - כשהאדמין צריך לאשר (requireApproval), מה שעבודת הרקע מכינה ביום אחד מחכה יחד ("ממתין לאישור") עד שהוא מאשר במסך.
// - לא נשלח בשבת ובחג, לא בניו יורק ולא במקום של ההורה (לפי העיר של השעון שבחר). מה שהיה אמור לצאת אז מחכה,
//   ויוצא אחרי צאת השבת בשעה סבירה אצל ההורה (07:00 עד 22:30).
// - כל שליחה נרשמת מראש ביומן השליחות (portal_deliveries) כ"ממתינה", ורק אז נשלחת. שליחה שנכשלה מנוסה שוב
//   (אחרי 5, 15 ו־60 דקות ו־6 שעות), ושורה אחת לכל מנוי, תקופה וערוץ מבטיחה שלא נשלח פעמיים. כל דילוג נרשם עם הסיבה.
// - וואטסאפ: בתוך 24 שעות מההודעה האחרונה של ההורה נשלח הקובץ עצמו. מחוץ לחלון: תבנית מאושרת עם הנתון המרכזי (הקובץ במייל).
import { fullFirstName } from './names.mjs';   // round 15: the full first name ("מנחם מענדל", not "מ\"מ") when only the short one is stored
import { portalShut } from './portal-settings.mjs';
import { Location, isAssurBemlacha, HDate, HebrewCalendar, flags } from '@hebcal/core';
import { audit } from './store.mjs';
import { cacheFor } from './cache.mjs';
import { addDays, localDate, slotsBetween, weekdayOf, zonedTime } from './schedule.mjs';
import { restAt } from './tracking-core.mjs';
import { recordFault } from './faults.mjs';
import { intlPhone, formatPhone, validEmail } from './phones.mjs';
import { registrationWindow } from './permissions.mjs';
import * as cardModule from './portal-card.mjs';
import { buildAttendance, hebrewRange, parshaOf } from './portal-card.mjs';
import { attendancePdf } from './portal-pdf.mjs';
import { portalSettings, FREQUENCIES, CHANNELS } from './portal-settings.mjs';
import { hebrewDate, hebrewMonth, hebrewParts, weekdayIndex } from '../public/hebrew.mjs';
import { familyStudents } from './portal-core.mjs';
import { TEST_FREE, isTestStudent } from './test-groups.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MIN = 60_000;
const KIND_WORD = { daily: 'היומי', weekly: 'השבועי', monthly: 'החודשי', custom: '' };
const KIND_TITLE = { daily: 'סיכום נוכחות יומי', weekly: 'סיכום נוכחות שבועי', monthly: 'סיכום נוכחות חודשי', custom: 'סיכום נוכחות' };
const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי'];
const LATE_MS = 26 * 60 * MIN;            // מועד שעבר ביותר מזה (השרת או האזור האישי היו סגורים) יוצא בשעה של ההורה, לא מיד
const GRACE_MS = 30 * MIN;                // יום "הסתיים" חצי שעה אחרי שחלון הרישום של הסדר האחרון שלו נסגר
const LEASE_MS = 10 * MIN;                // שליחה שנלקחה ולא נסגרה (התהליך נפל באמצע) מנוסה שוב אחרי הזמן הזה
const BACKOFF_MIN = [5, 15, 60, 360];     // ניסיונות חוזרים אחרי כישלון: בסך הכל חמישה ניסיונות
const CATCH_UP_DAYS = 6;                  // סיכום יומי משלים לכל היותר שבוע
const NY = 'America/New_York';
const CANCELLED = 'בוטל על ידי האדמין';
const REPLY_TO = 'hanhala@school.example';    // תשובה של הורה לסיכום מגיעה להנהלה, גם כשהסיכום יצא מחשבון אחר
/** למה שליחה דולגה (נרשם ביומן השליחות, ומוצג לאדמין) */
export const SKIP = {
  hidden: 'הנוכחות לא מוצגת', pilot: 'הכתובת אינה ברשימת הפיילוט', unlinked: 'הכתובת אינה משויכת עוד לתלמיד, או שהתלמיד עזב', blocked: 'הכניסה לאזור האישי חסומה לכתובת הזו',
  testGroup: 'קבוצת בדיקה: בלי סיכומים אוטומטיים', suspended: 'התלמיד מושהה', empty: 'לא התקיים רישום בתקופה', nothingNew: 'אין ימים חדשים לסיכום', replaced: 'הוחלף בסיכום חדש יותר', channelOff: 'הערוץ כבוי בהגדרות', off: 'ההתראות כובו', gone: 'ההגדרה נמחקה',
};
/** תבנית הוואטסאפ לסיכום (מחוץ לחלון 24 השעות). נשלחת לאישור של Meta רק כשהאדמין מבקש, במסך "האזור האישי". */
export const SUMMARY_TEMPLATE = { name: 'ezor_ishi_sikum_nochechut_v1', language: 'he', category: 'UTILITY',
  body: 'עדכון מהישיבה: סיכום הנוכחות {{2}} של {{1}} מוכן. נוכחות כללית בתקופה: {{3}}.\nהסיכום המלא נשלח במייל, ואפשר לראות אותו גם באזור האישי של הישיבה.',
  examples: ['ישראל ישראלי', 'השבועי', '87%'] };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * היום האחרון שההורים כבר רואים את הרישום שלו: הרישום של יום מתפרסם בשעה publishHour (שעון ניו יורק) של אותו יום
 * (עד אז המשגיח עוד מאשר). הפונקציה של הכרטיס (src/portal-card.mjs) קובעת; כאן אותו כלל כשהיא עוד לא קיימת.
 */
export function publishedDay(at, publishHour = 23) {
  if (typeof cardModule.lastPublishedDay === 'function') return cardModule.lastPublishedDay(at, publishHour);
  const today = localDate(at, NY);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: NY, hour: '2-digit', hourCycle: 'h23' }).format(at));
  return hour >= publishHour ? today : addDays(today, -1);
}
/** החודש העברי שהסתיים בשבוע של סיכום שבועי (בין סוף הסיכום הקודם לסוף הזה), או null */
export function monthEndedIn(to) {
  for (let d = to; d > addDays(to, -7); d = addDays(d, -1)) {
    const m = hebrewMonth(d);
    if (m.days.at(-1) === d) return { from: m.days[0], to: d };
  }
  return null;
}

export function validTimezone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: String(tz) }); return typeof tz === 'string' && tz.length <= 64 && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz); } catch { return false; }
}
const zoneOf = sub => (validTimezone(sub?.timezone) ? sub.timezone : 'America/New_York');
const localParts = (at, tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map(x => [x.type, x.value]));
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), hour: Number(p.hour), minute: Number(p.minute) };
};

// ===== שבת ויום טוב במקום של ההורה =====
// לפי העיר של השעון שההורה בחר (@hebcal/core מכיר את כל הערים שברשימה של האזור האישי). באזור זמן שיש בו כמה ערים
// (ניו יורק, בוסטון, קליבלנד) שבת היא מהכניסה המוקדמת ועד היציאה המאוחרת שבהן. בישראל יום טוב אחד, בשאר העולם שניים.
const CITY_NAMES = ['Jerusalem', 'Tel Aviv', 'Haifa', 'New York', 'Miami', 'Boston', 'Atlanta', 'Cleveland', 'Pittsburgh', 'Baltimore', 'Washington DC', 'Philadelphia', 'Chicago', 'Houston', 'Dallas', 'Minneapolis',
  'Los Angeles', 'Seattle', 'Las Vegas', 'San Francisco', 'Toronto', 'Montreal', 'Vancouver', 'Sao Paulo', 'Buenos Aires', 'London', 'Paris', 'Marseilles', 'Berlin', 'Moscow', 'Kiev', 'Sydney', 'Melbourne', 'Johannesburg',
  'Detroit', 'Denver', 'Phoenix', 'Mexico City', 'Budapest', 'Bogota', 'Panama City', 'Gibraltar'];
const TZ_ALIAS = { 'Europe/Kyiv': 'Europe/Kiev', 'America/Montreal': 'America/Toronto', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'Asia/Tel_Aviv': 'Asia/Jerusalem' };
let cityMap = null;
function citiesOf(tz) {
  if (!cityMap) {
    cityMap = new Map();
    for (const name of CITY_NAMES) {
      const loc = Location.lookup(name);
      if (!loc) continue;
      const k = loc.getTzid();
      if (!cityMap.has(k)) cityMap.set(k, []);
      cityMap.get(k).push(loc);
    }
  }
  return cityMap.get(TZ_ALIAS[tz] ?? tz) ?? null;
}
const chagCache = new Map();
/** האם התאריך (יום אזרחי) הוא שבת או יום טוב שאסור במלאכה */
function chagDay(iso, israel = false) {
  const key = `${iso}|${israel ? 1 : 0}`;
  let hit = chagCache.get(key);
  if (hit === undefined) {
    hit = weekdayOf(iso) === 6 || (HebrewCalendar.getHolidaysOnDate(new HDate(new Date(`${iso}T12:00:00Z`)), israel) ?? []).some(e => (e.getFlags() & flags.CHAG) !== 0);
    if (chagCache.size > 5000) chagCache.clear();
    chagCache.set(key, hit);
  }
  return hit;
}
const restCache = new Map();
/**
 * האם ברגע הזה שבת או יום טוב במקום של ההורה: משעה לפני השקיעה בערב שבת או חג (בירושלים מדליקים נרות 40 דקות לפני
 * השקיעה) ועד חצי שעה אחרי צאת הכוכבים במוצאיהם.
 * עיר מוכרת: לפי השקיעה וצאת הכוכבים שלה. אזור זמן שאין לו עיר: לפי השעון, מ־15:00 בערב שבת או חג עד 23:00 במוצאיהם.
 * בנוסף, ביום עצמו עד 16:00 תמיד שבת (בקווי רוחב צפוניים בקיץ הספרייה לא מחשבת צאת הכוכבים).
 */
export function localRest(at, tz) {
  const ms = new Date(at).getTime();
  const key = `${tz}|${ms}`;
  let hit = restCache.get(key);
  if (hit !== undefined) return hit;
  const when = new Date(ms);
  const day = localDate(when, tz);
  const { hour } = localParts(when, tz);
  const locs = citiesOf(tz);
  if (locs) {
    hit = (chagDay(day, locs[0].getIsrael()) && hour < 16)
      || locs.some(loc => [0, 60 * MIN, -30 * MIN].some(shift => isAssurBemlacha(new Date(ms + shift), loc, false)));
  } else {
    hit = (chagDay(day) && hour < 23) || (hour >= 15 && chagDay(addDays(day, 1)));
  }
  if (restCache.size > 50_000) restCache.clear();
  restCache.set(key, hit);
  return hit;
}
/** האם ברגע הזה לא שולחים להורה: שבת או חג בניו יורק (שם הישיבה), או במקום שלו */
export function restFor(at, tz, rest = restAt, local = localRest) {
  return !!rest(at) || !!local(at, validTimezone(tz) ? tz : 'America/New_York');
}
const polite = (at, tz) => { const { hour, minute } = localParts(at, tz); const m = hour * 60 + minute; return m >= 7 * 60 && m <= 22 * 60 + 30; };
/** הרגע הראשון מ־at והלאה שמותר לשלוח בו להורה: לא בשבת ובחג, ובשעה סבירה אצלו (07:00 עד 22:30) */
export function allowedFrom(at, tz, rest = restAt, local = localRest) {
  const zone = validTimezone(tz) ? tz : 'America/New_York';
  let t = new Date(at);
  for (let k = 0; k < 5 * 96 && (restFor(t, zone, rest, local) || !polite(t, zone)); k++) t = new Date(t.getTime() + 15 * MIN);
  return t;
}
/** המועד הבא לשליחה אחרי after, לפי התדירות, השעה, היום בשבוע ואזור הזמן. null כשאין התראות. */
export function nextRunAt(sub, after = new Date(), rest = restAt, local = localRest) {
  if (!sub || sub.frequency === 'off' || !FREQUENCIES[sub.frequency]) return null;
  const tz = zoneOf(sub);
  const time = TIME.test(sub.send_time ?? '') ? sub.send_time : '20:00';
  let day = localDate(after, tz);
  for (let i = 0; i < 45; i++, day = addDays(day, 1)) {
    if (sub.frequency === 'weekly' && weekdayOf(day) !== Number(sub.weekday ?? 0)) continue;
    if (sub.frequency === 'monthly' && hebrewParts(day).day !== 1) continue;
    const at = zonedTime(day, time, tz);
    if (at <= after) continue;
    // מועד שחל בשבת או בחג מחכה לצאתם, ואז לשעה סבירה אצל ההורה (לא בשתיים בלילה)
    return restFor(at, tz, rest, local) ? allowedFrom(at, tz, rest, local) : at;
  }
  return null;
}

/** הכותרת של תקופה, בתאריך עברי */
export function periodTitle(kind, from, to) {
  const year = hebrewParts(to).yearText;
  if (kind === 'monthly') {
    const m = hebrewMonth(from);
    return m.days[0] === from && m.days.at(-1) === to ? `חודש ${m.title}` : `חודש ${m.title} (עד ${hebrewDate(to, { style: 'short' })})`;
  }
  if (from === to) return kind === 'custom' ? hebrewDate(from) : hebrewDate(from, { weekday: true });
  // שבוע של הישיבה (ראשון עד שבת) נקרא בשם הפרשה, כמו בכרטיס; עד חמישי או שישי הוא "השבוע עד כה".
  // שבעה ימים שאינם שבוע כזה (הורדה של "שבעת הימים האחרונים") נקראים רק בתאריכים.
  if (kind === 'weekly' && weekdayIndex(from) === 0 && to <= addDays(from, 6)) {
    const parsha = parshaOf(addDays(from, 6));
    return `${weekdayIndex(to) < 6 ? 'השבוע עד כה · ' : ''}${parsha ? `פרשת ${parsha} · ` : 'שבוע '}${hebrewRange(from, to)} ${year}`;   // בשבת של חג: "שבוע" ותאריכים, כמו בכרטיס
  }
  return `${hebrewRange(from, to)} ${year}`;                          // תקופה שנבחרה, או סיכום יומי שמשלים כמה ימים
}
/** גודל הדף של סיכום שמורידים: מה שנבחר (לפי השעון שבחרו), אחרת A4 */
/**
 * round 21 (the user): a summary that is mailed is opened by someone whose clock we do not know, so its page follows where the
 * family lives: the United States and Canada Letter, everywhere else (Israel, Europe) A4. Without a country, by the parents'
 * phones (+1 is North America).
 */
const LETTER_COUNTRY = /^(us|usa|u\.?s\.?a?\.?|united states( of america)?|america|canada|ארה["״׳']?ב|ארצות הברית|קנדה|אמריקה)$/i;
export function homePaper(families) {
  const countries = families.map(f => String(f.country ?? '').trim()).filter(Boolean);
  if (countries.length) return countries.some(c => LETTER_COUNTRY.test(c)) ? 'letter' : 'a4';
  const phones = families.flatMap(f => [f.father_phone, f.mother_phone]).filter(Boolean).map(String);
  return phones.length && phones.every(p => p.replace(/[^\d+]/g, '').startsWith('+1')) ? 'letter' : 'a4';
}
const paperOf = (settings, chosen = null) => (['a4', 'letter'].includes(chosen) ? chosen : ['a4', 'letter'].includes(settings?.notifications?.paper) ? settings.notifications.paper : 'a4');
/** התקופה כפי שהיא נכתבת בשם הקובץ, בתאריך עברי */
function periodFile(kind, from, to) {
  if (kind === 'monthly') { const m = hebrewMonth(from); if (m.days[0] === from && m.days.at(-1) === to) return m.title; }
  return from === to ? hebrewDate(from) : `${hebrewRange(from, to)} ${hebrewParts(to).yearText}`;
}
const period = (kind, from, to) => ({ from, to, title: periodTitle(kind, from, to), file: periodFile(kind, from, to) });
/** האם בתקופה נרשמה נוכחות כלשהי (נוכח, איחור, חיסור או אישור) */
const registered = attendance => (attendance?.days ?? []).some(d => d.sessions.some(s => ['present', 'late', 'absent', 'approved'].includes(s.status)));

/**
 * @param {{ db: any, cipher: any, transports?: any, whatsapp?: () => any, now?: () => Date, calendar?: { restAt: Function, localRest?: Function } }} deps
 * calendar: לבדיקות. restAt מחליף את לוח השבתות של ניו יורק, localRest את הבדיקה במקום של ההורה.
 */
export function portalNotify({ db, cipher, transports = {}, whatsapp = () => null, now = () => new Date(), calendar = null }) {
  /** the page of a mailed summary: by where the student's family lives (homePaper) */
  const mailedPaper = async studentId => homePaper((await db.query('SELECT f.country, f.father_phone, f.mother_phone FROM families f JOIN student_families x ON x.family_id = f.id WHERE x.student_id = $1 ORDER BY f.id', [studentId])).rows);
  const rest = calendar?.restAt ?? restAt;
  const local = calendar?.localRest ?? localRest;
  const resting = (at, tz) => restFor(at, tz, rest, local);
  const allowed = (at, tz) => allowedFrom(at, tz, rest, local);
  const nextRun = (sub, after) => nextRunAt(sub, after, rest, local);
  const SYSTEM = { id: 'system-portal', name: 'system', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() };

  /** the hours of every seder of a day (New York), for the daily PDF: { sederId: "07:30–09:00" } */
  const clockOf = d => new Intl.DateTimeFormat('en-GB', { timeZone: NY, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  async function hoursOf(day) {
    const base = await cacheFor(db).base();
    return Object.fromEntries(slotsBetween(base.config, day, day).map(s => [s.sederId, `${clockOf(s.startsAt)}–${clockOf(s.endsAt)}`]));
  }

  // ===== מתי יום "הסתיים" =====
  /** הרגע שבו הרישום של היום נסגר: סוף חלון הרישום של הסדר האחרון, ועוד חצי שעה. יום בלי סדרים מסתיים בחצות (ניו יורק). */
  async function dayFinishedAt(day) {
    const base = await cacheFor(db).base();
    const slots = slotsBetween(base.config, day, day);
    if (!slots.length) return zonedTime(addDays(day, 1), '00:00');
    const setting = base.settings.get('registration_window') ?? { mode: 'after_end', minutes: 10 };
    const rules = base.settings.get('registration_window_rules');
    let last = 0;
    for (const s of slots) {
      let closes = Math.max(s.endsAt.getTime(), registrationWindow(s, setting).closes.getTime());
      // חלון רישום מיוחד לסדר (או לקבוצה): הארוך ביותר קובע
      for (const r of Array.isArray(rules) ? rules : []) {
        if (r && (r.sederId === s.sederId || r.sederId === '*') && Number.isFinite(Number(r.minutes))) closes = Math.max(closes, registrationWindow(s, { mode: r.mode, minutes: Number(r.minutes) }).closes.getTime());
      }
      last = Math.max(last, closes);
    }
    return new Date(last + GRACE_MS);
  }
  /** היום האחרון (ניו יורק) שהרישום של כל הסדרים שלו כבר נסגר */
  async function finishedDay(at = now()) {
    let day = localDate(at);
    for (let i = 0; i < 4; i++, day = addDays(day, -1)) { if (at >= await dayFinishedAt(day)) return day; }
    return day;
  }
  /**
   * היום האחרון שסיכום יכול לכלול: גם פורסם להורים (show.publishHour, כמו בכרטיס) וגם הרישום של כל הסדרים שלו נסגר.
   * כך קובץ לא יכיל סדר שהרישום שלו עוד פתוח, גם כשהאדמין קבע שעת פרסום מוקדמת.
   */
  async function lastDay(at = now()) {
    const settings = await portalSettings(db);
    const published = publishedDay(at, settings.show.publishHour ?? 23);
    const finished = await finishedDay(at);
    return published < finished ? published : finished;
  }
  /** הרגע שבו יום נכנס לסיכומים: הפרסום שלו והסגירה של הרישום שלו, המאוחר מהשניים */
  async function dayReadyAt(day) {
    const settings = await portalSettings(db);
    const hour = settings.show.publishHour ?? 23;
    const publish = zonedTime(day, `${String(hour).padStart(2, '0')}:00`, NY);
    const done = await dayFinishedAt(day);
    return publish > done ? publish : done;
  }
  /** השעה (שעון ניו יורק) שממנה סיכום יומי כבר כולל את אותו היום, ביום רגיל של השבוע הקרוב. לפני כן הוא על אתמול. */
  let readyMemo = { key: null, value: null };
  async function dailyReady() {
    const today = localDate(now());
    const base = await cacheFor(db).base();
    const hour = (await portalSettings(db)).show.publishHour ?? 23;
    // נשמר ליום אחד, ולכל שינוי במערכת הסדרים או בשעת הפרסום (הכרטיס נטען בכל לחיצה על לשונית)
    if (readyMemo.key?.today === today && readyMemo.key.config === base.config && readyMemo.key.settings === base.settings && readyMemo.key.hour === hour) return readyMemo.value;
    const value = await computeDailyReady(today, base);
    readyMemo = { key: { today, config: base.config, settings: base.settings, hour }, value };
    return value;
  }
  async function computeDailyReady(today, base) {
    let best = null;
    for (let i = 0; i < 7; i++) {
      const day = addDays(today, i);
      if (!slotsBetween(base.config, day, day).length) continue;
      const done = await dayReadyAt(day);
      if (localDate(done) !== day) continue;                             // הרישום נסגר אחרי חצות: בשום שעה זה לא "אותו היום"
      const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(done);
      if (!best || t > best) best = t;
    }
    return best;
  }

  const shape = (r, settings) => ({ frequency: r.frequency, sendTime: r.send_time, weekday: r.weekday, timezone: r.timezone, channels: r.channels, whatsappPhone: r.whatsapp_phone ? formatPhone(r.whatsapp_phone) : null,
    paper: r.paper, source: r.source, nextAt: r.frequency === 'off' ? null : r.next_at, lastSentAt: r.last_sent_at ?? null, toParents: r.to_parents === true,
    available: { email: settings.notifications.email, whatsapp: settings.notifications.whatsapp && !!whatsapp?.() } });
  /** האם המבקש הוא התלמיד עצמו (ולא הורה) */
  async function isStudentViewer(studentId, viewer) {
    const r = (await db.query('SELECT email FROM students WHERE id = $1', [studentId])).rows[0];
    return viewer.kind === 'email' && !!r?.email && String(r.email).trim().toLowerCase() === viewer.value;
  }

  /**
   * ההגדרה של מי שמחובר (או ברירת המחדל, כשעוד לא בחר).
   * dailyReady: מאיזו שעה ("23:00", לפי dailyReadyTimezone) סיכום יומי הוא כבר על אותו היום; לפני כן הוא על אתמול.
   * canSendToParents: התלמיד עצמו יכול לבחור שהסיכום שלו יישלח גם להורים (toParents).
   */
  async function get(studentId, viewer, settings) {
    const ready = { dailyReady: await dailyReady().catch(() => null), dailyReadyTimezone: NY,
      canSendToParents: settings.notifications.studentToParents !== false && await isStudentViewer(studentId, viewer) };
    const r = (await db.query('SELECT * FROM portal_subscriptions WHERE student_id = $1 AND viewer = $2', [studentId, viewer.value])).rows[0];
    if (r) return { ...shape(r, settings), ...ready, saved: true };
    const n = settings.notifications;
    return { ...shape({ frequency: 'off', send_time: n.defaultTime, weekday: n.defaultWeekday, timezone: NY, channels: ['email'], whatsapp_phone: null, paper: paperOf(settings), source: 'default', next_at: null, to_parents: false }, settings), ...ready, saved: false };
  }

  /**
   * שמירת ההגדרה של ההורה. body: { frequency, sendTime, weekday, timezone, channels, whatsappPhone, paper, toParents }
   * toParents: רק לתלמיד עצמו (והאדמין מתיר): הסיכום שלו יוצא גם להורים שלו, בעותק.
   */
  async function set(access, viewer, body) {
    const { settings } = access;
    if (!settings.notifications.enabled) throw fail(403, 'ההתראות מהאזור האישי סגורות כרגע');
    if (access.relation === 'staff') throw fail(403, 'התראות נקבעות על ידי ההורים והתלמיד');
    if (viewer.kind !== 'email') throw fail(400, 'כדי לקבל התראות צריך להיכנס לאזור האישי עם כתובת מייל');
    const b = body && typeof body === 'object' ? body : {};
    if (!Object.hasOwn(FREQUENCIES, b.frequency)) throw fail(400, 'צריך לבחור תדירות');
    const sendTime = TIME.test(b.sendTime ?? '') ? b.sendTime : settings.notifications.defaultTime;
    const weekday = Number.isInteger(Number(b.weekday)) && Number(b.weekday) >= 0 && Number(b.weekday) <= 5 ? Number(b.weekday) : settings.notifications.defaultWeekday;
    const timezone = validTimezone(b.timezone) ? b.timezone : NY;
    let channels = [...new Set((Array.isArray(b.channels) ? b.channels : ['email']).filter(c => Object.hasOwn(CHANNELS, c) && settings.notifications[c]))];
    let phone = null;
    if (channels.includes('whatsapp')) {
      phone = intlPhone(b.whatsappPhone);
      if (!phone) throw fail(400, 'כדי לקבל בוואטסאפ צריך מספר טלפון תקין');
    }
    if (b.frequency !== 'off' && !channels.length) channels = ['email'];
    const row = { frequency: b.frequency, send_time: sendTime, weekday, timezone };
    let next = nextRun(row, now());
    // שמירה בדקה שבה הסיכום אמור לצאת לא מדלגת עליו: מועד שהגיע ועוד לא טופל נשאר, ועבודת הרקע תשלח אותו
    const cur = (await db.query('SELECT frequency, next_at, paper, to_parents FROM portal_subscriptions WHERE student_id = $1 AND viewer = $2', [access.id, viewer.value])).rows[0];
    if (cur?.next_at && b.frequency !== 'off' && cur.frequency === b.frequency && new Date(cur.next_at) <= now()) next = cur.next_at;
    // גודל הדף: מה שנבחר, אחרת מה שנשמר קודם, אחרת ברירת המחדל של האדמין (A4)
    const paper = paperOf(settings, ['a4', 'letter'].includes(b.paper) ? b.paper : cur?.paper);
    // שליחה גם להורים: רק התלמיד עצמו בוחר, וכשלא שלח את השדה, מה שנבחר קודם נשאר
    const student = await isStudentViewer(access.id, viewer);
    if (b.toParents === true && (!student || settings.notifications.studentToParents === false)) throw fail(403, 'רק התלמיד עצמו יכול לבחור לשלוח את הסיכום שלו להורים');
    const toParents = student && settings.notifications.studentToParents !== false ? (typeof b.toParents === 'boolean' ? b.toParents : cur?.to_parents === true) : false;
    // הימים שכבר סוכמו (covered_to) נשמרים רק כשהתדירות הייתה ונשארה יומית
    const r = (await db.query(`INSERT INTO portal_subscriptions (student_id, viewer, viewer_kind, frequency, send_time, weekday, timezone, channels, whatsapp_phone, paper, source, next_at, to_parents)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'viewer',$11,$12)
      ON CONFLICT (student_id, viewer) DO UPDATE SET send_time = EXCLUDED.send_time, weekday = EXCLUDED.weekday, timezone = EXCLUDED.timezone, channels = EXCLUDED.channels,
        whatsapp_phone = EXCLUDED.whatsapp_phone, paper = EXCLUDED.paper, source = 'viewer', next_at = EXCLUDED.next_at, to_parents = EXCLUDED.to_parents, updated_at = now(),
        covered_to = CASE WHEN portal_subscriptions.frequency = 'daily' AND EXCLUDED.frequency = 'daily' THEN portal_subscriptions.covered_to ELSE NULL END,
        frequency = EXCLUDED.frequency RETURNING *`,
    [access.id, viewer.value, viewer.kind, b.frequency, sendTime, weekday, timezone, channels, phone, paper, next, toParents])).rows[0];
    await audit(db, { action: 'portal.subscription', entity: 'student', entityId: access.id, after: { frequency: b.frequency, sendTime, weekday, timezone, channels, toParents } });
    return { ...shape(r, settings), saved: true };
  }

  /**
   * המועד שההורה בחר לסיכום שבועי (היום בשבוע והשעה), גם כשהשליחה עצמה חיכתה לצאת שבת או חג או לשרת שחזר:
   * המועד האחרון כזה שאינו אחרי planned. כך התקופה נקבעת לפי היום שנבחר, ולא זזה כשהשליחה מתעכבת.
   */
  function intendedAt(sub, planned) {
    const tz = zoneOf(sub);
    const time = TIME.test(sub.send_time ?? '') ? sub.send_time : '20:00';
    const p = new Date(planned);
    let day = localDate(p, tz);
    for (let i = 0; i < 8; i++, day = addDays(day, -1)) {
      if (weekdayOf(day) !== Number(sub.weekday ?? 0)) continue;
      const at = zonedTime(day, time, tz);
      if (at <= p) return at;
    }
    return p;
  }
  /**
   * השבוע של הישיבה (ראשון עד שבת), כמו בכרטיס, לפי היום האחרון שפורסם ושהסתיים ברגע at:
   * כשזה חמישי או שישי, "השבוע עד כה" (מיום ראשון עד אותו יום); כשזו שבת, השבוע כולו; בשאר הימים, השבוע שהסתיים.
   */
  async function yeshivaWeek(at) {
    const d = await lastDay(at);
    const sunday = addDays(d, -weekdayIndex(d));
    return weekdayIndex(d) >= 4 ? period('weekly', sunday, d) : period('weekly', addDays(sunday, -7), addDays(sunday, -1));
  }

  /**
   * התקופה של דוח: { from, to, title, file }, או null לסיכום יומי של מנוי שאין לו ימים חדשים.
   * sub ו־planned (המועד המתוכנן): לשליחה של מנוי. at: סיכום שבועי של הישיבה לפי הרגע הזה ("שלחו לי עכשיו").
   * בלעדיהם: הורדה מהאזור האישי ("שבעת הימים האחרונים", "החודש העברי", "היום האחרון", "כל התקופה").
   */
  async function periodFor(kind, { from = null, to = null, sub = null, planned = null, at = null } = {}) {
    if (kind === 'weekly' && sub && planned) return yeshivaWeek(intendedAt(sub, planned));
    if (kind === 'weekly' && at) return yeshivaWeek(at);
    const day = await lastDay();
    if (kind === 'custom') {
      // תקופה שנבחרה מסתיימת לכל המאוחר ביום האחרון שפורסם ושהסתיים: יום שעוד נרשם לא נכנס לקובץ
      const end = to > day ? day : to;
      return period('custom', from > end ? end : from, end);
    }
    if (kind === 'daily') {
      if (!sub) return period('daily', day, day);
      // כל מה שעוד לא נכלל בסיכום קודם של המנוי הזה (אחרי שבת: חמישי ושישי), ולכל היותר שבוע
      const earliest = addDays(day, -CATCH_UP_DAYS);
      let start = sub.covered ? addDays(sub.covered, 1) : day;
      if (start < earliest) start = earliest;
      return start > day ? null : period('daily', start, day);
    }
    if (kind === 'monthly') {
      if (sub && planned) {
        // שליחה של מנוי: החודש העברי שהסתיים לפני יום השליחה, לפי התאריך אצל ההורה (בסידני ראש חודש מתחיל לפני ניו יורק)
        const prev = hebrewMonth(hebrewMonth(localDate(new Date(planned), zoneOf(sub))).prev);
        return period('monthly', prev.days[0], prev.days.at(-1));
      }
      // הורדה או בדיקה: בראש חודש (ובשני הימים שאחריו) החודש הקודם; באמצע החודש, החודש הנוכחי עד היום האחרון שהסתיים
      const today = localDate(now());
      const cur = hebrewMonth(today);
      if (hebrewParts(today).day <= 3) { const prev = hebrewMonth(cur.prev); return period('monthly', prev.days[0], prev.days.at(-1)); }
      return period('monthly', cur.days[0], day < cur.days[0] ? cur.days[0] : day);
    }
    return period('weekly', addDays(day, -6), day);
  }

  /**
   * הדוח עצמו: הנתונים והקובץ. kind: daily / weekly / monthly / custom (עם from ו־to). fixed: תקופה שכבר נקבעה (שליחה של מנוי).
   * withMonth: לסיכום שבועי, כשבאותו שבוע הסתיים חודש עברי, אותו קובץ כולל גם את הסיכום של החודש (ברירת המחדל: כן).
   * @returns {Promise<{ pdf: Buffer, filename: string, period: any, attendance: any, month: any, student: any, kind: string, empty: boolean }|null>} null כשהתלמיד לא נמצא
   */
  async function report(studentId, { kind = 'weekly', from = null, to = null, paper = 'a4', fixed = null, withMonth = true } = {}) {
    const settings = await portalSettings(db);
    const rows = await cacheFor(db).students(SYSTEM, { tests: true });   // one student by id (plan and standing keep test groups out of the automatic summaries)
    const s = rows.find(x => x.id === studentId);
    if (!s) return null;
    const p = fixed ? period(kind, fixed.from, fixed.to) : await periodFor(kind, { from, to });
    const part = async (k, q) => {
      // now: סדר של היום שהרישום שלו עוד פתוח אינו נספר (Q5). התקופות כאן נגמרות ביום האחרון שפורסם ושהסתיים, כך שבפועל אין כזה.
      // a late is presence to the parents (calc-line round): no lates and no minutes in the summary, the PDF or the mail
      const attendance = await buildAttendance(db, studentId, { today: localDate(now()), now: now(), from: q.from, to: q.to });
      // no list of approvals (the user, 2026-11-23): a covered seder is marked "approved" in the table, and nothing more
      return { kind: k, period: q, attendance, hours: q.from === q.to ? await hoursOf(q.from) : null };
    };
    const main = await part(kind, p);
    const ended = kind === 'weekly' && withMonth ? monthEndedIn(p.to) : null;
    const month = ended ? await part('monthly', period('monthly', ended.from, ended.to)) : null;
    // the PDF writes the full first name and the family name apart (docs/pdf-design.md section 4), never the display name
    const firstName = s.first_name_full || fullFirstName(s.first_name ?? '');
    const name = `${firstName} ${s.last_name}`.trim();
    // the group as the samples write it, "קבוצה תשפ״ז" (the kvutza year), not the rabbi's group (the user, 2026-11-24)
    // the footer (the user, 2026-11-25): "הופק ב{date} באמצעות האתר {the portal's address}". generatedAt is now(): a summary
    // that is sent (by its schedule, or by hand) is made when it is sent (sendPending, deliver), so it carries the day of sending
    const pdf = await attendancePdf({ student: { name, firstName, lastName: s.last_name ?? '', kvutzaYear: s.kvutza_year ?? null }, parts: month ? [main, month] : [main], paper, generatedAt: now(), portalUrl: settings.url });
    // שם הקובץ בתאריך עברי, בלי תווים שמערכות קבצים לא מקבלות
    const filename = `נוכחות ${name} ${p.file}${month ? ` וחודש ${month.period.file}` : ''}.pdf`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ');
    return { pdf, filename, period: p, attendance: main.attendance, month: month ? { period: month.period, attendance: month.attendance } : null,
      student: { id: s.id, name, group: s.group_name }, kind, empty: !registered(main.attendance) && !(month && registered(month.attendance)) };
  }

  /**
   * המייל. toStudent: הנמען הוא התלמיד עצמו (עותק, או הסיכום שלו), והמייל נפתח ב"לכבוד התלמיד" ובשמו המלא.
   * האחוז הוא האחוז של מערכת הרישום להורים, בלי מספר נוסף לידו, ואחרי הסיכומים שורת החישוב.
   */
  function emailBody(r, settings, { toStudent = false } = {}) {
    const block = (title, a) => {
      const o = a.overall ?? {};
      const pctText = o.percent == null ? 'לא התקיים רישום' : `${o.percent}%`;
      return { title, o, pctText, rows: a.sedarim.map(s => ({ name: s.name, b: a.bySeder[s.id] })) };
    };
    const blocks = [block(r.period.title, r.attendance), ...(r.month ? [block(`${KIND_TITLE.monthly}: ${r.month.period.title}`, r.month.attendance)] : [])];
    // the calculation line, as the card and the PDF say it (src/attendance.mjs, calcLine, through buildAttendance)
    const calc = r.attendance.rules?.calcLine ?? '';
    const url = settings.url;
    const opening = toStudent ? `לכבוד התלמיד ${r.student.name},` : 'שלום,';
    const textBlock = x => `${x.title}\nנוכחות כללית: ${x.pctText}${x.o.of ? ` (${x.o.attended} מתוך ${x.o.of})` : ''}\n${x.rows.map(({ name, b }) => `${name}: ${b?.percent == null ? '—' : `${b.percent}% (${b.attended} מתוך ${b.of})`}`).join('\n')}`;
    const text = `${opening}\n\n${KIND_TITLE[r.kind]} של ${r.student.name}\n\n${blocks.map(textBlock).join('\n\n')}${calc ? `\n\n${calc}` : ''}\n\nהסיכום המלא מצורף כקובץ PDF${r.month ? ' (גם הסיכום של החודש באותו קובץ)' : ''}, ואפשר לראות את כל הפרטים באזור האישי: ${url}\n\nכדי לשנות את התדירות או להפסיק את ההתראות: האזור האישי ← התראות.\n\nהישיבה המרכזית תומכי תמימים ליובאוויטש 770`;
    const tone = c => ({ green: ['#24583a', '#e3efe6'], yellow: ['#7a4f00', '#fbefd5'], red: ['#97302a', '#f7e3e1'], none: ['#566057', '#f3f0e8'] }[c ?? 'none']);
    const htmlBlock = (x, first) => {
      const color = tone(x.o.color);
      return `${first ? '' : `<p style="margin:18px 0 8px;font-size:15px;font-weight:bold;color:#334237">${esc(x.title)}</p>`}
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${color[1]};border-radius:12px"><tr><td style="padding:14px 16px">
<div style="font-size:13px;color:#566057">נוכחות כללית</div><div style="font-size:30px;font-weight:bold;color:${color[0]}">${esc(x.pctText)}</div>${x.o.of ? `<div style="font-size:13px;color:#566057">${x.o.attended} מתוך ${x.o.of} סדרים</div>` : ''}</td></tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-top:12px;font-size:14px">${x.rows.map(({ name, b }) => `<tr><td style="padding:7px 0;border-bottom:1px solid #ece8dd">${esc(name)}</td><td style="padding:7px 0;border-bottom:1px solid #ece8dd;text-align:left;white-space:nowrap" dir="ltr"><strong>${b?.percent == null ? '—' : `${b.percent}%`}</strong>${b?.of ? ` <span style="color:#566057">(${b.attended}/${b.of})</span>` : ''}</td></tr>`).join('')}</table>`;
    };
    const html = `<div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;background:#f5f2ea;padding:18px 10px;color:#29342c">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:560px;margin:0 auto;background:#fffdf8;border:1px solid #e0dacf;border-radius:14px"><tr><td style="padding:20px 22px">
<p style="margin:0 0 4px;font-size:13px;color:#566057">ב״ה</p>
${toStudent ? `<p style="margin:0 0 8px;font-size:15px">${esc(opening)}</p>` : ''}<h1 style="margin:0;font-size:20px;color:#334237">${esc(KIND_TITLE[r.kind])}</h1>
<p style="margin:4px 0 14px;font-size:15px"><strong>${esc(r.student.name)}</strong>${r.student.group ? ` · <span style="color:#566057">${esc(r.student.group)}</span>` : ''}<br><span style="color:#566057">${esc(r.period.title)}</span></p>
${blocks.map((x, i) => htmlBlock(x, i === 0)).join('\n')}
${calc ? `<p style="margin:12px 0 0;font-size:12px;color:#566057">${esc(calc)}</p>\n` : ''}<p style="margin:16px 0 0;font-size:14px">הסיכום המלא מצורף כקובץ PDF${r.month ? ', וגם הסיכום של החודש באותו קובץ' : ''}.</p>
<p style="margin:14px 0 0"><a href="${esc(url)}" style="display:inline-block;background:#334237;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:10px;font-size:15px">לצפייה באזור האישי</a></p>
<p style="margin:18px 0 0;font-size:12px;color:#7a837b">כדי לשנות את התדירות או להפסיק את ההתראות: האזור האישי ← התראות.<br>הישיבה המרכזית תומכי תמימים ליובאוויטש 770</p>
</td></tr></table></div>`;
    return { subject: `${KIND_TITLE[r.kind]}${r.month ? ' וחודשי' : ''} – ${r.student.name}`, text, html };
  }

  // ===== יומן השליחות =====
  const short = detail => (detail ? String(detail).slice(0, 300) : null);
  const record = (sub, channel, kind, p, status, detail = null) => db.query('INSERT INTO portal_deliveries (subscription_id, student_id, viewer, channel, kind, period_from, period_to, status, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [sub.id ?? null, sub.student_id, sub.viewer, channel, kind, p?.from ?? null, p?.to ?? null, status, short(detail)]).catch(() => {});
  /** סגירת שורה שהמתינה: נשלחה, דולגה או נכשלה סופית */
  const settle = (id, status, detail = null) => db.query('UPDATE portal_deliveries SET status = $2, detail = $3, retry_at = NULL, at = now() WHERE id = $1', [id, status, short(detail)]).catch(() => {});
  /**
   * דילוג עם הסיבה. סיבה שנמשכת (חסימה, נוכחות מוסתרת, חופשה) נרשמת פעם אחת: כל עוד השורה האחרונה של המנוי היא אותו דילוג,
   * היא רק מתעדכנת (המועד וסוף התקופה), כדי שהיומן לא יתמלא בשורה זהה בכל יום. pendingId: השורה הממתינה שנסגרת כדילוג.
   */
  async function skipOnce(sub, kind, p, reason, pendingId = null) {
    const last = sub.id == null ? null : (await db.query('SELECT id, status, detail FROM portal_deliveries WHERE subscription_id = $1 AND id <> $2 ORDER BY id DESC LIMIT 1', [sub.id, pendingId ?? 0])).rows[0];
    if (last && last.status === 'skipped' && last.detail === reason) {
      await db.query('UPDATE portal_deliveries SET at = now(), period_to = COALESCE($2::date, period_to) WHERE id = $1', [last.id, p?.to ?? null]).catch(() => {});
      if (pendingId) await db.query("DELETE FROM portal_deliveries WHERE id = $1 AND status = 'pending'", [pendingId]).catch(() => {});
      return;
    }
    if (pendingId) await settle(pendingId, 'skipped', reason);
    else await record(sub, (sub.channels ?? [])[0] ?? 'email', kind, p, 'skipped', reason);
  }

  /** האם התלמיד מושהה היום (המצב האחרון שהתחיל עד היום) */
  async function suspended(studentId) {
    const r = (await db.query('SELECT status FROM student_status_periods WHERE student_id = $1 AND starts_on <= $2 ORDER BY starts_on DESC, id DESC LIMIT 1', [studentId, localDate(now())])).rows[0];
    return r?.status === 'suspended';
  }
  /** למה לא שולחים עכשיו למנוי הזה (סיבה שנמשכת), או null. ההגדרה של ההורה לא משתנה: כשהסיבה חולפת, הסיכומים חוזרים. */
  async function standing(sub, settings) {
    if (!settings.show.attendance) return SKIP.hidden;
    if (settings.open === 'pilot' && !settings.pilot.includes(sub.viewer)) return SKIP.pilot;
    // round 22: a test group's student gets no automatic summary (src/test-groups.mjs); "send me a test now" still works
    if (await isTestStudent(db, sub.student_id)) return SKIP.testGroup;
    // תלמיד מושהה: ההורים נכנסים לאזור האישי, אבל סיכום תקופתי לא נשלח עד שההשהיה מסתיימת (החלטת המנהל, Q2)
    if (await suspended(sub.student_id)) return SKIP.suspended;
    // התלמיד עדיין של ההורה הזה, לפי אותה בדיקה שהאזור האישי עושה בכל כניסה (נבדק שוב בכל שליחה: קובץ של תלמיד לא מגיע למשפחה אחרת)
    const mine = await familyStudents(db, { kind: 'email', value: sub.viewer }, localDate(now()), settings);
    if (!mine.some(s => s.id === sub.student_id)) return SKIP.unlinked;
    const blocked = (await db.query("SELECT 1 FROM portal_blocks WHERE student_id = $1 AND mode = 'access' AND viewer IN ('', $2)", [sub.student_id, sub.viewer])).rows.length;
    return blocked ? SKIP.blocked : null;
  }

  async function sendWhatsApp(sub, r) {
    const client = whatsapp?.();
    const to = intlPhone(sub.whatsapp_phone);
    if (!client || !to) return ['skipped', 'וואטסאפ לא מחובר'];
    if ((await db.query('SELECT 1 FROM wa_optouts WHERE phone = $1', [to])).rows.length) return ['skipped', 'המספר ביקש להפסיק לקבל הודעות בוואטסאפ'];
    const o = r.attendance.overall ?? {};
    const pctText = o.percent == null ? 'לא התקיים רישום' : `${o.percent}%`;
    const caption = `${KIND_TITLE[r.kind]} של ${r.student.name}\n${r.period.title}\nנוכחות כללית: ${pctText}`;
    const last = (await db.query("SELECT max(at) AS at FROM wa_messages WHERE phone = $1 AND direction = 'in'", [to])).rows[0]?.at;
    const open = !!last && now().getTime() - new Date(last).getTime() < 24 * 3_600_000;
    let res, kind = 'document', template = null;
    if (open && client.sendDocument) res = await client.sendDocument(to, r.pdf, { filename: r.filename, caption });
    else {
      const tpl = (await db.query("SELECT name, language FROM wa_templates WHERE name = $1 AND language = $2 AND status = 'APPROVED'", [SUMMARY_TEMPLATE.name, SUMMARY_TEMPLATE.language])).rows[0];
      if (!tpl) return ['skipped', open ? 'שליחת קובץ בוואטסאפ לא זמינה' : 'ההורה לא כתב בוואטסאפ ב־24 השעות האחרונות, ותבנית הסיכום עוד לא אושרה'];
      kind = 'template'; template = tpl.name;
      res = await client.sendTemplate(to, tpl.name, tpl.language, [r.student.name.slice(0, 60), KIND_WORD[r.kind] || 'התקופתי', pctText]);
    }
    await db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, template, status) VALUES ($1,'out',$2,$3,$4,$5,'sent')", [res?.id ?? null, to, kind === 'document' ? 'document' : 'template', cipher.encrypt(caption), template]).catch(() => {});
    return ['sent', kind === 'document' ? 'הקובץ נשלח' : 'נשלחה תבנית (הקובץ במייל)'];
  }

  /** כתובות המשפחה של תלמיד: המייל שלו ומיילי ההורים (תקינים, באותיות קטנות) */
  async function familyEmails(studentId) {
    const s = (await db.query('SELECT email FROM students WHERE id = $1', [studentId])).rows[0];
    const own = String(s?.email ?? '').trim().toLowerCase();
    const parents = (await db.query('SELECT f.father_email, f.mother_email FROM student_families sf JOIN families f ON f.id = sf.family_id WHERE sf.student_id = $1', [studentId])).rows
      .flatMap(f => [f.father_email, f.mother_email]).map(e => String(e ?? '').trim().toLowerCase()).filter(e => validEmail(e));
    return { student: validEmail(own) ? own : null, parents: [...new Set(parents)] };
  }

  /**
   * שליחה בערוץ אחד. מחזיר [sent | skipped, פירוט]; תקלה בשליחה נזרקת.
   * channel: email (למנוי), whatsapp, או student: העותק לתלמיד (to = המייל שלו), שנפתח ב"לכבוד התלמיד" ובשמו המלא.
   * הסיכום של התלמיד עצמו, כשבחר לשלוח גם להורים (to_parents): ההורים בעותק, חוץ מכתובת חסומה.
   */
  async function sendChannel(sub, channel, r, settings, { to = null } = {}) {
    if (channel === 'email' || channel === 'student') {
      const recipient = channel === 'student' ? to : sub.viewer;
      if ((channel === 'email' && sub.viewer_kind !== 'email') || !validEmail(recipient) || !transports.email) return ['skipped', 'אין כתובת מייל או שהמייל לא מחובר'];
      const family = await familyEmails(sub.student_id);
      const toStudent = channel === 'student' || recipient === family.student;
      let cc = [];
      if (channel === 'email' && toStudent && sub.to_parents && settings.notifications.studentToParents !== false) {
        const blocked = new Set((await db.query("SELECT viewer FROM portal_blocks WHERE student_id = $1 AND mode = 'access'", [sub.student_id])).rows.map(b => b.viewer));
        cc = family.parents.filter(e => e !== recipient && !blocked.has(e));
      }
      const m = emailBody(r, settings, { toStudent });
      // מהחשבון שהאדמין בחר לסיכומים (ריק: תיבת ההנהלה), ותשובה מגיעה להנהלה
      await transports.email(recipient, m.subject, m.text, { html: m.html, cc, account: settings.notifications.senderAccount ?? '', replyTo: REPLY_TO,
        attachments: [{ name: r.filename, mime: 'application/pdf', bytes: r.pdf }] });
      return ['sent', cc.length ? `גם להורים (${cc.length})` : null];
    }
    if (channel === 'whatsapp') return sendWhatsApp(sub, r);
    return ['skipped', 'ערוץ לא מוכר'];
  }

  /** שליחה מיידית בכל הערוצים של המנוי ("שלחו לי עכשיו לבדיקה" מהאזור האישי). כל ערוץ נרשם ביומן. */
  async function deliver(sub, { kind = sub.frequency, label = null } = {}) {
    const settings = await portalSettings(db);
    const k = kind === 'test' ? (sub.frequency === 'off' ? 'weekly' : sub.frequency) : kind;
    // בדיקה של סיכום שבועי: השבוע של הישיבה, כפי שהיה נשלח עכשיו
    const fixed = k === 'weekly' ? await periodFor('weekly', { at: now() }) : null;
    const r = await report(sub.student_id, { kind: k, paper: await mailedPaper(sub.student_id), fixed });
    if (!r) return { sent: 0, skipped: 'student' };
    // תקופה שלא נרשם בה דבר: אין מה לשלוח (בדיקה נשלחת בכל מקרה, כדי שההורה יראה איך זה נראה)
    if (r.empty && kind !== 'test') { await record(sub, 'email', label ?? kind, r.period, 'skipped', SKIP.empty); return { sent: 0, skipped: 'empty' }; }
    let sent = 0;
    for (const channel of sub.channels ?? []) {
      if (!settings.notifications[channel]) { await record(sub, channel, label ?? kind, r.period, 'skipped', SKIP.channelOff); continue; }
      try {
        // בדיקה הולכת רק למי שביקש אותה (בלי עותק להורים)
        const [status, detail] = await sendChannel({ ...sub, to_parents: false }, channel, r, settings);
        await record(sub, channel, label ?? kind, r.period, status, detail);
        if (status === 'sent') sent++;
      } catch (error) {
        await record(sub, channel, label ?? kind, r.period, 'failed', error.message);
        await recordFault(db, { kind: 'portal', severity: 'warn', summary: `סיכום נוכחות להורים לא נשלח ב${CHANNELS[channel] ?? channel}.`, details: { channel, error: String(error.message).slice(0, 200) }, studentId: sub.student_id }).catch(() => {});
      }
    }
    return { sent, period: r.period };
  }

  /** "שלחו לי עכשיו לבדיקה" מהאזור האישי: עד 6 שורות ביומן ביום לכל הורה ותלמיד (שלוש בדיקות כשנבחרו שני ערוצים) */
  async function test(access, viewer) {
    if (!access.settings.notifications.enabled) throw fail(403, 'ההתראות מהאזור האישי סגורות כרגע');
    if (!access.settings.show.attendance) throw fail(403, 'הנוכחות אינה מוצגת כרגע באזור האישי, ולכן לא נשלחים סיכומים.');
    if (viewer.kind !== 'email') throw fail(400, 'כדי לקבל התראות צריך להיכנס עם כתובת מייל');
    if (await suspended(access.id)) throw fail(403, 'התלמיד מושהה כרגע, ולכן לא נשלחים סיכומים. הם יחזרו כשההשהיה תסתיים.');
    const sub = (await db.query('SELECT * FROM portal_subscriptions WHERE student_id = $1 AND viewer = $2', [access.id, viewer.value])).rows[0]
      ?? { id: null, student_id: access.id, viewer: viewer.value, viewer_kind: 'email', frequency: 'weekly', channels: ['email'], paper: paperOf(access.settings), whatsapp_phone: null, to_parents: false };
    const today = (await db.query("SELECT count(*)::int AS n FROM portal_deliveries WHERE student_id = $1 AND viewer = $2 AND kind = 'test' AND at > now() - interval '1 day'", [access.id, viewer.value])).rows[0].n;
    if (today >= 6) throw fail(429, 'כבר נשלחו כמה בדיקות היום. אפשר לנסות שוב מחר.');
    if (resting(now(), zoneOf(sub))) throw fail(400, 'לא שולחים בשבת ובחג. אפשר לנסות במוצאי שבת.');
    const out = await deliver(sub, { kind: 'test', label: 'test' });
    if (!out.sent) throw fail(502, 'השליחה לא הצליחה כרגע. נסו שוב בעוד כמה דקות.');
    return { ok: true, sent: out.sent };
  }

  /**
   * ברירת המחדל של האדמין: כשנקבעה תדירות (לא "בלי"), כל הורה שעוד לא בחר בעצמו מקבל במייל לפיה (שבועי, יום ראשון 07:00
   * שעון ניו יורק, אלא אם האדמין שינה), ועם onlySignedIn רק אם כבר נכנס לאזור האישי לפחות פעם אחת.
   * כאן נוצרות ומתעדכנות השורות של מי שלא בחר (source = default). מי שבחר בעצמו (גם "בלי התראות") לא משתנה.
   */
  async function syncDefaults() {
    const settings = await portalSettings(db);
    const n = settings.notifications;
    if (!n.enabled || n.defaultFrequency === 'off' || portalShut(settings)) {
      await db.query("UPDATE portal_subscriptions SET frequency = 'off', next_at = NULL, updated_at = now() WHERE source = 'default' AND frequency <> 'off'");
      return 0;
    }
    // מי שנכנס בהצלחה (כניסה של הורה או תלמיד ביומן הפעילות)
    const onlySignedIn = n.onlySignedIn !== false;
    const signedIn = onlySignedIn ? (await db.query("SELECT DISTINCT viewer FROM portal_activity WHERE action = 'login' AND role IN ('parent', 'student') AND viewer_kind = 'email'")).rows.map(r => r.viewer) : null;
    if (onlySignedIn) await db.query("UPDATE portal_subscriptions SET frequency = 'off', next_at = NULL, updated_at = now() WHERE source = 'default' AND frequency <> 'off' AND NOT (viewer = ANY($1::text[]))", [signedIn]);
    const known = new Set(signedIn ?? []);
    const today = localDate(now());
    const rows = (await db.query(`SELECT s.id, f.father_email, f.mother_email,
        (SELECT p.status FROM student_status_periods p WHERE p.student_id = s.id AND p.starts_on <= $1 ORDER BY p.starts_on DESC, p.id DESC LIMIT 1) AS status
      FROM students s JOIN student_families sf ON sf.student_id = s.id JOIN families f ON f.id = sf.family_id
      WHERE s.deleted_at IS NULL AND s.purged_at IS NULL AND (s.exit_on IS NULL OR s.exit_on > $1) AND ${TEST_FREE}`, [today])).rows;   // round 22: not a test group
    const have = new Map((await db.query('SELECT student_id, viewer, source, frequency, send_time, weekday, timezone FROM portal_subscriptions')).rows.map(r => [`${r.student_id}|${r.viewer}`, r]));
    let made = 0;
    for (const r of rows) {
      if (!['active', 'trial'].includes(r.status ?? 'active')) continue;
      for (const raw of [r.father_email, r.mother_email]) {
        const email = String(raw ?? '').trim().toLowerCase();
        if (!validEmail(email) || (onlySignedIn && !known.has(email))) continue;
        if (settings.open === 'pilot' && !settings.pilot.includes(email)) continue;
        const cur = have.get(`${r.id}|${email}`);
        if (cur && cur.source !== 'default') continue;
        if (cur && cur.frequency === n.defaultFrequency && cur.send_time === n.defaultTime && cur.weekday === n.defaultWeekday && cur.timezone === NY) continue;
        // השעה של ברירת המחדל היא לפי שעון ניו יורק, לכל המשפחות
        const row = { frequency: n.defaultFrequency, send_time: n.defaultTime, weekday: n.defaultWeekday, timezone: NY };
        await db.query(`INSERT INTO portal_subscriptions (student_id, viewer, viewer_kind, frequency, send_time, weekday, timezone, channels, paper, source, next_at)
          VALUES ($1,$2,'email',$3,$4,$5,$6,'{email}',$7,'default',$8)
          ON CONFLICT (student_id, viewer) DO UPDATE SET send_time = EXCLUDED.send_time, weekday = EXCLUDED.weekday, timezone = EXCLUDED.timezone, next_at = EXCLUDED.next_at, updated_at = now(),
            covered_to = CASE WHEN portal_subscriptions.frequency = 'daily' AND EXCLUDED.frequency = 'daily' THEN portal_subscriptions.covered_to ELSE NULL END,
            frequency = EXCLUDED.frequency
          WHERE portal_subscriptions.source = 'default'`, [r.id, email, row.frequency, row.send_time, row.weekday, NY, paperOf(settings), nextRun(row, now())]);
        have.set(`${r.id}|${email}`, { source: 'default', ...row });
        made++;
      }
    }
    return made;
  }

  // ===== עבודת הרקע (פעם בדקה) =====
  /**
   * שלב א: כל מנוי שהגיע זמנו הופך לשורות ביומן (אחת לכל ערוץ, ועותק לתלמיד), והמועד הבא שלו נקבע באותה פעולה במסד.
   * כשהאדמין צריך לאשר (requireApproval), השורות "ממתינות לאישור" (awaiting), אחרת "ממתינות לשליחה" (pending).
   * batch: התאריך בניו יורק שבו הוכנו; כל מה שהוכן באותו יום מחכה ומאושר יחד.
   * שורה אחת לכל מנוי, תקופה וערוץ (אינדקס ייחודי), ועותק אחד לכל תלמיד ותקופה, ולכן גם שני תהליכים לא ישלחו פעמיים.
   * ההגדרה של ההורה לא משתנה כאן לעולם: חסימה, פיילוט או נוכחות מוסתרת רק מדלגים, עם שורה שמסבירה למה.
   */
  async function plan(settings) {
    const at = now();
    const batch = localDate(at, NY);
    const status = settings.notifications.requireApproval === false ? 'pending' : 'awaiting';
    const due = (await db.query("SELECT s.*, s.covered_to::text AS covered FROM portal_subscriptions s WHERE s.frequency <> 'off' AND s.next_at IS NOT NULL AND s.next_at <= $1 ORDER BY s.next_at LIMIT 200", [at])).rows;
    let planned = 0;
    for (const sub of due) {
      const tz = zoneOf(sub);
      const mine = "id = $1 AND date_trunc('milliseconds', next_at) = $3";
      const move = when => db.query(`UPDATE portal_subscriptions SET next_at = $2 WHERE ${mine}`, [sub.id, when, sub.next_at]);
      // עבודת הרקע רצה בתוך שבת או חג (השרת התעכב): הסיכום מחכה לצאתם, ולא נזרק
      if (resting(at, tz)) { await move(allowed(at, tz)); continue; }
      // המועד עבר מזמן (השרת היה למטה, או שהאזור האישי היה סגור): יוצא בשעה שההורה בחר, ביום המותר הבא
      if (at.getTime() - new Date(sub.next_at).getTime() > LATE_MS) { await move(nextRun({ ...sub, frequency: 'daily' }, at)); continue; }
      const reason = await standing(sub, settings);
      const p = reason ? null : await periodFor(sub.frequency, { sub, planned: sub.next_at });
      // חודשי: היום האחרון של החודש עוד לא פורסם או לא הסתיים בניו יורק (אצל ההורה כבר ראש חודש). מחכים לו, כדי שהחודש יהיה שלם.
      if (p && sub.frequency === 'monthly') { const ready = await dayReadyAt(p.to); if (at < ready) { await move(allowed(ready, tz)); continue; } }
      const channels = (sub.channels?.length ? sub.channels : ['email']).filter(c => settings.notifications[c]);
      const send = !reason && p && channels.length;
      // עותק לתלמיד במייל (ברירת המחדל), כשהסיכום הולך להורה, לתלמיד יש מייל, והוא לא מקבל סיכום כזה בעצמו
      const copyTo = send && settings.notifications.copyToStudent !== false ? await studentCopyTo(sub) : null;
      const next = nextRun(sub, at);
      // המועד הבא והשורות נכתבים יחד: תהליך שנופל באמצע לא מאבד סיכום
      const claimed = await db.tx(async q => {
        const ok = (await q.query(`UPDATE portal_subscriptions SET next_at = $2 WHERE ${mine} RETURNING id`, [sub.id, next, sub.next_at])).rows.length;
        if (!ok || !send) return ok;
        // סיכום קודם של המנוי שעוד מחכה (לשליחה או לאישור) מוחלף בחדש (הסיכום היומי החדש כולל גם את הימים שלו)
        await q.query("UPDATE portal_deliveries SET status = 'skipped', detail = $2, retry_at = NULL WHERE subscription_id = $1 AND status IN ('pending', 'awaiting')", [sub.id, SKIP.replaced]);
        const rows = [...channels.map(channel => [sub.viewer, channel]), ...(copyTo ? [[copyTo, 'student']] : [])];
        for (const [viewer, channel] of rows) {
          await q.query(`INSERT INTO portal_deliveries (subscription_id, student_id, viewer, channel, kind, period_from, period_to, status, retry_at, tries, batch)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10) ON CONFLICT DO NOTHING`, [sub.id, sub.student_id, viewer, channel, sub.frequency, p.from, p.to, status, status === 'pending' ? at : null, batch]);
        }
        return ok;
      });
      if (!claimed) continue;                                              // תהליך אחר כבר טיפל במנוי הזה
      if (reason) { if (reason !== SKIP.testGroup) await skipOnce(sub, sub.frequency, null, reason); }   // a test group: nothing in the staff's log either
      else if (!p) await skipOnce(sub, sub.frequency, null, SKIP.nothingNew);
      else if (!channels.length) await skipOnce(sub, sub.frequency, p, SKIP.channelOff);
      else planned++;
    }
    return { due: due.length, planned };
  }
  /** לאן יוצא העותק לתלמיד של סיכום של המנוי הזה, או null: מנוי של הורה, לתלמיד מייל תקין, ואין לו מנוי משלו באותה תדירות */
  async function studentCopyTo(sub) {
    const { student } = await familyEmails(sub.student_id);
    if (!student || student === sub.viewer) return null;
    const own = (await db.query('SELECT 1 FROM portal_subscriptions WHERE student_id = $1 AND viewer = $2 AND frequency = $3', [sub.student_id, student, sub.frequency])).rows.length;
    return own ? null : student;
  }

  let lastStopFault = 0;
  /**
   * שלב ב: שליחת השורות הממתינות, עד ratePerMinute בדקה (הגדרה, ברירת מחדל 20). כל שורה נלקחת לעשר דקות
   * (כך תהליך שנפל באמצע לא מאבד אותה), נשלחת, ונסגרת.
   * כישלון: ניסיון חוזר אחרי 5, 15 ו־60 דקות ו־6 שעות, ואז "נכשלה". שלוש תקלות שליחה ברצף עוצרות את הסבב לדקה הזו
   * (המייל כנראה לא זמין), ונרשמת תקלה אחת, לא אחת לכל הורה.
   */
  async function sendPending(settings) {
    const at = now();
    const rate = Number.isInteger(settings.notifications.ratePerMinute) && settings.notifications.ratePerMinute >= 1 ? Math.min(settings.notifications.ratePerMinute, 60) : 20;
    const rows = (await db.query(`SELECT id, subscription_id, viewer, channel, kind, period_from::text AS period_from, period_to::text AS period_to, retry_at
      FROM portal_deliveries WHERE status = 'pending' AND retry_at <= $1 ORDER BY retry_at, id LIMIT $2`, [at, rate])).rows;
    const reports = new Map();
    const mine = "id = $1 AND status = 'pending' AND date_trunc('milliseconds', retry_at) = $3";
    let sent = 0, failed = 0, retried = 0, streak = 0, lastError = null, failedStudent = null;
    for (const row of rows) {
      if (streak >= 3) break;
      const sub = (await db.query('SELECT * FROM portal_subscriptions WHERE id = $1', [row.subscription_id])).rows[0];
      if (!sub) { await settle(row.id, 'skipped', SKIP.gone); continue; }
      const tz = zoneOf(sub);
      // ניסיון שחל בשבת או בחג מחכה לצאתם
      if (resting(at, tz)) { await db.query(`UPDATE portal_deliveries SET retry_at = $2 WHERE ${mine}`, [row.id, allowed(at, tz), row.retry_at]); continue; }
      const lease = (await db.query(`UPDATE portal_deliveries SET retry_at = $2, tries = tries + 1 WHERE ${mine} RETURNING tries`, [row.id, new Date(at.getTime() + LEASE_MS), row.retry_at])).rows[0];
      if (!lease) continue;                                                // תהליך אחר לקח את השורה
      const p = { from: row.period_from, to: row.period_to };
      const copy = row.channel === 'student';
      let sending = false;
      try {
        // העותק לתלמיד נבדק לפי הגישה של התלמיד עצמו (חסימה, פיילוט, השהיה, תלמיד שעזב)
        const who = copy ? { ...sub, viewer: row.viewer } : sub;
        const reason = sub.frequency === 'off' ? SKIP.off : await standing(who, settings) ?? (copy ? (settings.notifications.copyToStudent === false ? SKIP.channelOff : null) : settings.notifications[row.channel] ? null : SKIP.channelOff);
        if (reason) { if (copy) await settle(row.id, 'skipped', reason); else await skipOnce(sub, row.kind, p, reason, row.id); continue; }
        const key = `${sub.student_id}|${row.kind}|${p.from}|${p.to}|${sub.paper}`;
        if (!reports.has(key)) reports.set(key, await report(sub.student_id, { kind: row.kind, fixed: p, paper: await mailedPaper(sub.student_id) }));
        const r = reports.get(key);
        if (!r) { await skipOnce(sub, row.kind, p, SKIP.unlinked, row.id); continue; }
        if (r.empty) {
          // אין מה לספר על התקופה: לא נשלח קובץ ריק, והימים נחשבים כמסוכמים
          if (copy) { await settle(row.id, 'skipped', SKIP.empty); continue; }
          await skipOnce(sub, row.kind, p, SKIP.empty, row.id);
          if (row.kind === 'daily') await db.query('UPDATE portal_subscriptions SET covered_to = $2::date WHERE id = $1 AND (covered_to IS NULL OR covered_to < $2::date)', [sub.id, p.to]);
          continue;
        }
        sending = true;
        const [status, detail] = await sendChannel(sub, row.channel, r, settings, { to: row.viewer });
        sending = false;
        streak = 0;
        await settle(row.id, status, status === 'sent' && lease.tries > 1 ? `נשלח בניסיון ${lease.tries}${detail ? `. ${detail}` : ''}` : detail);
        if (status === 'sent' && !copy) {
          sent++;
          // "נשלח לאחרונה" והימים שסוכמו נכתבים רק אחרי שליחה שהצליחה
          await db.query(`UPDATE portal_subscriptions SET last_sent_at = $2, last_period = $3,
            covered_to = CASE WHEN $4::text = 'daily' AND (covered_to IS NULL OR covered_to < $5::date) THEN $5::date ELSE covered_to END WHERE id = $1`, [sub.id, at, `${p.from}..${p.to}`, row.kind, p.to]);
        } else if (status === 'sent') sent++;
      } catch (error) {
        if (sending) streak++;
        lastError = String(error?.message ?? error).slice(0, 200);
        if (lease.tries > BACKOFF_MIN.length) {
          failed++; failedStudent = sub.student_id;
          await settle(row.id, 'failed', `נכשל אחרי ${lease.tries} ניסיונות: ${lastError}`);
        } else {
          retried++;
          const wait = BACKOFF_MIN[lease.tries - 1];
          await db.query("UPDATE portal_deliveries SET retry_at = $2, detail = $3 WHERE id = $1 AND status = 'pending'", [row.id, new Date(at.getTime() + wait * MIN),
            short(`ניסיון ${lease.tries} נכשל (${lastError}). ניסיון נוסף בעוד ${wait < 60 ? `${wait} דקות` : wait === 60 ? 'שעה' : `${wait / 60} שעות`}.`)]).catch(() => {});
        }
      }
    }
    const stopped = streak >= 3;
    // תקלה אחת לסבב שנעצר (ולא יותר מאחת בשעה), ותקלה אחת על מה שנכשל סופית: לא שורה לכל הורה
    if (stopped && Math.abs(at.getTime() - lastStopFault) > 60 * MIN) {
      lastStopFault = at.getTime();
      await recordFault(db, { kind: 'portal', severity: 'warn', summary: 'שליחת סיכומי הנוכחות להורים נעצרה: שלוש תקלות שליחה ברצף. הסיכומים ממתינים, והמערכת מנסה שוב לבד.', details: { error: lastError } }).catch(() => {});
    }
    if (failed) {
      await recordFault(db, { kind: 'portal', severity: 'warn', summary: failed === 1 ? 'סיכום נוכחות להורים לא נשלח, גם אחרי ניסיונות חוזרים.' : `${failed} סיכומי נוכחות להורים לא נשלחו, גם אחרי ניסיונות חוזרים.`,
        details: { count: failed, error: lastError }, studentId: failed === 1 ? failedStudent : null }).catch(() => {});
    }
    return { sent, failed, retried, stopped };
  }

  // ===== אישור של האדמין לפני שליחה (requireApproval) =====
  const BATCH_STATUS = rows => (rows.some(r => r.status === 'awaiting') ? 'waiting' : rows.some(r => r.status === 'pending') ? 'sending'
    : rows.length && rows.every(r => r.status === 'skipped' && r.detail === CANCELLED) ? 'cancelled' : 'done');
  /**
   * הקבוצה שממתינה לאישור (הוותיקה ביותר), ואם אין כזו, האחרונה שהוכנה, כדי שהמסך יראה מה קרה בה. null כשאין.
   * id: התאריך בניו יורק שבו הוכנה. items: עד 200 הראשונות.
   */
  async function pendingBatch() {
    const id = (await db.query("SELECT batch FROM portal_deliveries WHERE status = 'awaiting' AND batch IS NOT NULL ORDER BY batch LIMIT 1")).rows[0]?.batch
      ?? (await db.query('SELECT batch FROM portal_deliveries WHERE batch IS NOT NULL ORDER BY batch DESC LIMIT 1')).rows[0]?.batch;
    if (!id) return null;
    const rows = (await db.query(`SELECT d.id, d.student_id, d.viewer, d.channel, d.kind, d.status, d.detail, d.at, d.period_from::text AS f, d.period_to::text AS t,
        s.first_name, s.first_name_full, s.last_name FROM portal_deliveries d LEFT JOIN students s ON s.id = d.student_id WHERE d.batch = $1 ORDER BY d.id`, [id])).rows;
    const from = rows.map(r => r.f).filter(Boolean).sort()[0] ?? null, to = rows.map(r => r.t).filter(Boolean).sort().at(-1) ?? null;
    const kinds = new Set(rows.map(r => `${r.kind}|${r.f}|${r.t}`));
    const text = !from ? '' : kinds.size === 1 ? periodTitle(rows[0].kind, from, to) : `${hebrewRange(from, to)} ${hebrewParts(to).yearText}`;
    return {
      id, period: { from, to, text }, preparedAt: rows.reduce((m, r) => (!m || new Date(r.at) < new Date(m) ? r.at : m), null),
      total: rows.length, emails: rows.filter(r => r.channel === 'email').length, whatsapps: rows.filter(r => r.channel === 'whatsapp').length,
      studentCopies: rows.filter(r => r.channel === 'student').length, withMonthly: rows.some(r => r.kind === 'weekly' && r.t && !!monthEndedIn(r.t)),
      skipped: rows.filter(r => r.status === 'skipped').length, status: BATCH_STATUS(rows),
      items: rows.slice(0, 200).map(r => ({ deliveryId: Number(r.id), studentId: r.student_id, studentName: r.first_name ? `${(r.first_name_full || fullFirstName(r.first_name ?? ''))} ${r.last_name}`.trim() : '',
        viewer: r.viewer, channel: r.channel, kind: r.kind, toStudent: r.channel === 'student', status: r.status })),
    };
  }
  /** האדמין מאשר: כל מה שממתין בקבוצה עובר לשליחה, בקצב שבהגדרות */
  async function approveBatch(me, id) {
    const queued = (await db.query("UPDATE portal_deliveries SET status = 'pending', retry_at = $2, detail = NULL WHERE batch = $1 AND status = 'awaiting' RETURNING id", [String(id ?? ''), now()])).rows.length;
    await audit(db, { userId: me?.id ?? null, action: 'portal.batch_approve', entity: 'portal_batch', entityId: String(id ?? ''), after: { queued } });
    return { ok: true, queued };
  }
  /** האדמין מבטל: הקבוצה לא נשלחת (סיכום יומי ישלים את הימים שלו בפעם הבאה) */
  async function cancelBatch(me, id) {
    const cancelled = (await db.query("UPDATE portal_deliveries SET status = 'skipped', detail = $2, retry_at = NULL, at = now() WHERE batch = $1 AND status = 'awaiting' RETURNING id", [String(id ?? ''), CANCELLED])).rows.length;
    await audit(db, { userId: me?.id ?? null, action: 'portal.batch_cancel', entity: 'portal_batch', entityId: String(id ?? ''), after: { cancelled } });
    return { ok: true, cancelled };
  }
  /** קובץ אחד מהקבוצה, כפי שהוא יישלח, כדי שהאדמין יראה לפני שהוא מאשר. null כשהשורה לא נמצאה. */
  async function batchPdf(deliveryId) {
    const row = (await db.query('SELECT d.*, d.period_from::text AS f, d.period_to::text AS t FROM portal_deliveries d WHERE d.id = $1', [Number(deliveryId) || 0])).rows[0];
    if (!row || !row.f) return null;
    const sub = row.subscription_id ? (await db.query('SELECT paper FROM portal_subscriptions WHERE id = $1', [row.subscription_id])).rows[0] : null;
    const r = await report(row.student_id, { kind: row.kind, fixed: { from: row.f, to: row.t }, paper: await mailedPaper(row.student_id) });
    return r ? { pdf: r.pdf, filename: r.filename } : null;
  }

  let lastDefaults = 0;
  /** עבודת הרקע (פעם בדקה): מנויים שהגיע זמנם נרשמים (ממתינים לשליחה, או לאישור של האדמין), והממתינים לשליחה נשלחים בקצב שבהגדרות */
  async function tick() {
    const settings = await portalSettings(db);
    if (Math.abs(now().getTime() - lastDefaults) > 10 * MIN) { lastDefaults = now().getTime(); await syncDefaults().catch(error => console.error('portal defaults', error.message)); }
    // סגור: שום דבר לא נלקח. כשנפתח מחדש, מה שמועדו עבר יוצא בשעה של ההורה (ראו plan).
    if (!settings.notifications.enabled || portalShut(settings)) return { sent: 0 };
    const planned = await plan(settings);
    const out = await sendPending(settings);
    return { sent: out.sent, due: planned.due, planned: planned.planned, failed: out.failed, retried: out.retried, stopped: out.stopped };
  }

  // ===== הצוות =====
  async function overview() {
    const counts = (await db.query("SELECT frequency, source, count(*)::int AS n FROM portal_subscriptions GROUP BY frequency, source")).rows;
    const recent = (await db.query(`SELECT d.*, d.period_from::text AS pf, d.period_to::text AS pt, s.first_name, s.last_name FROM portal_deliveries d LEFT JOIN students s ON s.id = d.student_id ORDER BY d.at DESC, d.id DESC LIMIT 200`)).rows;
    const tpl = (await db.query('SELECT status, reason FROM wa_templates WHERE name = $1 AND language = $2', [SUMMARY_TEMPLATE.name, SUMMARY_TEMPLATE.language])).rows[0] ?? null;
    return { counts: counts.map(c => ({ frequency: c.frequency, source: c.source, count: c.n })),
      // status: sent / failed / skipped / pending (ממתינה לשליחה או לניסיון חוזר; אז tries ו־retryAt אומרים כמה ניסיונות היו ומתי הבא) / awaiting (ממתינה לאישור)
      // channel: email / whatsapp / student (העותק לתלמיד). batch: התאריך בניו יורק שבו הוכנה.
      deliveries: recent.map(d => ({ id: Number(d.id), at: d.at, studentId: d.student_id, studentName: d.first_name ? `${d.first_name} ${d.last_name}` : '', viewer: d.viewer, channel: d.channel, kind: d.kind, status: d.status, detail: d.detail,
        tries: Number(d.tries ?? 0), retryAt: d.status === 'pending' ? d.retry_at : null, batch: d.batch ?? null,
        period: d.pf ? hebrewRange(d.pf, d.pt ?? d.pf) : null })),
      whatsapp: { connected: !!whatsapp?.(), template: tpl ? { status: tpl.status, reason: tpl.reason } : null, templateName: SUMMARY_TEMPLATE.name, templateBody: SUMMARY_TEMPLATE.body } };
  }

  /** האדמין מבקש לשלוח את תבנית הסיכום לאישור של Meta: נוצרת כטיוטה, ונשלחת בדרך הרגילה של התבניות (src/wa-setup.mjs) */
  async function submitTemplate(me) {
    const t = SUMMARY_TEMPLATE;
    await db.query(`INSERT INTO wa_templates (name, language, category, body, examples, reason, created_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (name, language) DO NOTHING`, [t.name, t.language, t.category, t.body, JSON.stringify(t.examples), 'לא נשלחה: תבנית סיכום הנוכחות של האזור האישי. נשלחת לאישור של Meta לבד כשוואטסאפ מחובר.', me.id, new Date(now().getTime() - 3_600_000)]);
    await audit(db, { userId: me.id, action: 'portal.wa_template', entity: 'wa_template', entityId: t.name });
    return { ok: true };
  }

  let timer = null;
  return { get, set, report, deliver, test, tick, syncDefaults, overview, submitTemplate, periodFor, finishedDay, dayFinishedAt, lastDay,
    pendingBatch, approveBatch, cancelBatch, batchPdf,
    start() { if (!timer) { timer = setInterval(() => tick().catch(error => console.error('portal notify', error.message)), 60_000); timer.unref?.(); } } };
}

export { WEEKDAYS };
