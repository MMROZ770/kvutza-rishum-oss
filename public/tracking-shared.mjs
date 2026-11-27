// רשימות מעקב: מבנה משותף לשרת ולדפדפן (סוגי ההתראות, התזמון, העמודות של הגיליונות).
// התזמון בשעון ניו יורק. בשבת וביום טוב לא נשלח דבר (השרת בודק), ומה שהגיע זמנו נשלח מיד אחרי.

export const ALERT_KINDS = [
  ['summary', 'סיכום הנוכחות של כולם', 'הודעה אחת עם הנוכחות של כל תלמיד ברשימה'],
  ['absent_day', 'מי שלא נכח יום שלם', 'רק אם מישהו לא נכח באף סדר, בלי אישור'],
  ['improved', 'מי שנכח ביותר מ־X סדרים', 'רק אם מישהו נכח ביום ביותר מ־X סדרים (שיפור)'],
  ['filter', 'כלל מהסינון המתקדם', 'רק אם מישהו מתאים לכלל שתבחר (וגם / או, טווחים, תקופות)'],
];
export const KIND_LABEL = Object.fromEntries(ALERT_KINDS.map(([k, label]) => [k, label]));
export const KINDS = new Set(ALERT_KINDS.map(k => k[0]));

/** על איזו תקופה ההודעה: היום (יום ההתראה), אתמול, או השבוע האחרון (7 ימים עד יום ההתראה) */
export const SPANS = [['day', 'היום'], ['yesterday', 'אתמול'], ['week', 'השבוע האחרון']];
export const SPAN_LABEL = Object.fromEntries(SPANS);
/** ההתראות שהן "רק אם": תמיד על יום אחד */
export const DAY_ONLY = new Set(['absent_day', 'improved']);

export const CHANNEL_LABEL = { email: 'מייל', sms: 'סמס', whatsapp: 'וואטסאפ' };
export const CHANNELS = ['email', 'sms', 'whatsapp'];
export const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const DAY_LETTER = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
export const WORK_DAYS = [0, 1, 2, 3, 4, 5];
export const COLORS = ['#3f6f52', '#8a5a2c', '#34506b', '#7a3f5a', '#5b6b2f', '#6b4fa0', '#a0452f', '#2f6b6b'];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * ניקוי תזמון: { every: daily | weekly, days: [0..6], times: ['HH:MM', ...] }.
 * daily: בימים שנבחרו (ברירת מחדל ראשון עד שישי), בשעה אחת או בכמה שעות. weekly: יום אחד ושעה אחת.
 */
export function cleanSchedule(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const every = s.every === 'weekly' ? 'weekly' : 'daily';
  const times = [...new Set((Array.isArray(s.times) ? s.times : [s.time]).map(t => String(t ?? '').trim()).filter(t => HM.test(t)))].sort().slice(0, 6);
  if (!times.length) times.push(every === 'weekly' ? '09:00' : '21:45');
  let days = [...new Set((Array.isArray(s.days) ? s.days : every === 'weekly' ? [0] : WORK_DAYS).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  if (!days.length) days = every === 'weekly' ? [0] : [...WORK_DAYS];
  return every === 'weekly' ? { every, days: [days[0]], times: [times[0]] } : { every, days, times };
}

/** "כל יום (א׳–ו׳) ב־21:45" · "ב־א׳ ג׳ ה׳ ב־08:00 וב־21:45" · "פעם בשבוע: יום ראשון ב־09:00" */
export function scheduleText(raw) {
  const s = cleanSchedule(raw);
  const at = s.times.map(t => `ב־${t}`).join(' ו');
  if (s.every === 'weekly') return `פעם בשבוע: יום ${DAYS[s.days[0]]} ${at}`;
  const all = s.days.length === 7;
  const work = s.days.join() === WORK_DAYS.join();
  const days = all ? 'כל יום' : work ? 'כל יום (א׳–ו׳)' : s.days.map(d => DAY_LETTER[d]).join(' ');
  return `${days} ${at}`;
}

/** תיאור קצר של התראה, לרשימה ולחיבורים */
export function alertText(a, describeFilter = null) {
  const o = a.options ?? {};
  const what = a.kind === 'improved' ? `מי שנכח ביותר מ־${o.min ?? 3} סדרים`
    : a.kind === 'filter' ? (a.title || (describeFilter && o.filter ? describeFilter(o.filter) : 'כלל מהסינון'))
      : KIND_LABEL[a.kind] ?? a.kind;
  const span = DAY_ONLY.has(a.kind) || a.kind === 'filter' ? (o.span === 'yesterday' ? ' (אתמול)' : '') : o.span && o.span !== 'day' ? ` (${SPAN_LABEL[o.span]})` : '';
  return `${what}${span}`;
}

// ===== גיליונות =====
/** העמודות שאפשר לבחור בלשונית הסיכום. default: בגיליון הקבוע ובגיליון דינמי חדש */
export const SHEET_COLUMNS = [
  ['yeshiva', 'ישיבה', true], ['group', 'קבוצה', true], ['today', 'היום', true], ['week', 'השבוע', true], ['lastweek', 'שבוע שעבר', true],
  ['month', 'החודש', false], ['days30', '30 יום', true], ['year', 'מתחילת השנה', true], ['streak', 'חיסורים ברצף', true], ['absentDays', 'ימים בלי אף סדר (14 יום)', true],
  ['sedarim', 'לפי סדר (מתחילת השנה)', false], ['since', 'מאז תאריך', false], ['sinceSedarim', 'לפי סדר מאז תאריך', false],
  ['note', 'למה במעקב', true], ['lists', 'ברשימות נוספות', false], ['phone', 'טלפון', false],
];
/** round 21: the columns that count from settings.since ("since 12 Kislev") */
export const SINCE_COLUMNS = new Set(['since', 'sinceSedarim']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DEFAULT_COLUMNS = SHEET_COLUMNS.filter(c => c[2]).map(c => c[0]);
export const COLUMN_KEYS = new Set(SHEET_COLUMNS.map(c => c[0]));

/** ניקוי הגדרות של גיליון: התלמידים (כולם, רשימה נבחרת, או כלל סינון על תלמידי הרשימה), העמודות, ימים בלשונית היומית, מיון,
 * ותאריך ההתחלה של העמודות "מאז תאריך" (since) */
export function cleanSheetSettings(raw, kind = 'dynamic', normalizeFilter = f => f) {
  const s = raw && typeof raw === 'object' ? raw : {};
  if (kind === 'fixed') return { columns: [...DEFAULT_COLUMNS], days: 14, sort: 'name', students: null, filter: null, since: null };
  const columns = (Array.isArray(s.columns) ? s.columns : DEFAULT_COLUMNS).map(String).filter(k => COLUMN_KEYS.has(k));
  const days = Math.min(60, Math.max(0, Math.round(Number(s.days ?? 14)) || 0));
  const students = Array.isArray(s.students) ? [...new Set(s.students.map(String))].slice(0, 2000) : null;
  const filter = s.filter ? normalizeFilter(s.filter) : null;
  const since = typeof s.since === 'string' && DAY_RE.test(s.since) ? s.since : null;
  // a "since" column without a date has nothing to count from: it is dropped
  const kept = [...new Set(columns)].filter(k => since || !SINCE_COLUMNS.has(k));
  return { columns: kept, days, sort: ['name', 'worst', 'group'].includes(s.sort) ? s.sort : 'name', students: students?.length ? students : null, filter: filter ?? null, since };
}
