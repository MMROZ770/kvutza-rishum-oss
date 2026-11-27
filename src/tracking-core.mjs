// רשימות מעקב: החלקים שאין בהם מסד נתונים (נבדקים לבד). התזמון, שבת ויום טוב, מצב היום של תלמיד, ונוסח ההודעות.
import { isAssurBemlacha, Location } from '@hebcal/core';
import { zonedTime, localDate, addDays, weekdayOf, hebrewDate } from './schedule.mjs';
import { summaryFromCounts, lateCountsAbsent, DEFAULT_RULES } from './attendance.mjs';
import { cleanSchedule } from '../public/tracking-shared.mjs';

export { cleanSchedule };

/** המועד הבא של התראה אחרי after (שעון ניו יורק, כולל מעבר שעון קיץ / חורף) */
export function nextRun(schedule, after = new Date()) {
  const s = cleanSchedule(schedule);
  let day = localDate(after);
  for (let i = 0; i < 10; i++, day = addDays(day, 1)) {
    if (!s.days.includes(weekdayOf(day))) continue;
    for (const t of s.times) { const at = zonedTime(day, t); if (at > after) return at; }
  }
  return null;
}

// ===== שבת ויום טוב =====
// לפי @hebcal/core לניו יורק (שקיעה עד צאת הכוכבים, יום טוב שני של גלויות). מרווח: חצי שעה לפני כניסת השבת, ועשר דקות אחרי צאתה.
const NEW_YORK = Location.lookup('New York');
const MIN = 60_000;
const assur = t => isAssurBemlacha(t, NEW_YORK, false);
/** האם ברגע הזה לא שולחים (שבת או יום טוב, או סמוך להם) */
export function restAt(t) {
  const ms = new Date(t).getTime();
  return assur(new Date(ms)) || assur(new Date(ms + 30 * MIN)) || assur(new Date(ms - 10 * MIN));
}
/** הרגע הראשון שמותר לשלוח בו, מ־t והלאה */
export function nextAllowed(t) {
  let x = new Date(t).getTime();
  if (!restAt(new Date(x))) return new Date(x);
  for (let i = 0; i < 4 * 48 && restAt(new Date(x)); i++) x += 30 * MIN;          // צעדים של חצי שעה (עד ארבעה ימים)
  for (let i = 0; i < 6 && !restAt(new Date(x - 5 * MIN)); i++) x -= 5 * MIN;      // וחזרה לדיוק של חמש דקות
  return new Date(x);
}

// ===== מצב היום של תלמיד =====
const ATTENDED = new Set(['P', 'L']);
/**
 * מתוך שורת התלמיד בדוח הנוכחות (המטמון): כמה סדרים התקיימו לו, בכמה נכח, חסר, היה באישור, ואיפה איחר.
 * @param {{ cells: string[], minutes: (number|null)[] }} st
 * @param {{ name: string, shortName?: string, date: string }[]} slots
 * @param {number[]} idx אילו סדרים (מקומות בדוח)
 */
export function dayInfo(st, slots, idx, rules = DEFAULT_RULES) {
  const out = { held: 0, attended: 0, absent: 0, approved: 0, missing: [], approvedNames: [], late: [], suspended: false, counts: { present: 0, late: 0, absent: 0, approved: 0 } };
  for (const i of idx) {
    const c = st?.cells?.[i] ?? '';
    const name = slots[i]?.name ?? '';
    if (c === 'S' || c === 's') out.suspended = true;
    if (!['P', 'L', 'A', 'R'].includes(c)) continue;
    out.held++;
    if (ATTENDED.has(c)) out.attended++;
    if (c === 'P') out.counts.present++;
    if (c === 'L') {
      const m = st.minutes?.[i] ?? null, appr = !!st.approved?.[i];
      out.late.push({ name, minutes: m, approved: appr });
      // round 22: a long late with an approval counts as the approvals do
      if (lateCountsAbsent(m, rules)) out.counts[appr ? 'approved' : 'absent']++; else out.counts.late++;
    }
    if (c === 'A') { out.absent++; out.missing.push(name); out.counts.absent++; }
    if (c === 'R') { out.approved++; out.approvedNames.push(name); out.counts.approved++; }
  }
  out.summary = summaryFromCounts(out.counts, rules);
  out.allDayAbsent = out.held > 0 && out.attended === 0 && out.approved === 0;
  return out;
}

const lateText = late => late.map(l => `${l.minutes != null ? `${l.name} ${l.minutes} דק׳` : l.name}${l.approved ? ' (באישור)' : ''}`).join(', ');
/** "לא נכח היום באף סדר" / "נכח היום בכל הסדרים" / "נכח היום ב־2 מתוך 4 סדרים (חסר: …)" */
export function dayPhrase(info, when = 'היום') {
  if (!info.held) return info.suspended ? 'מושהה' : `לא התקיים לו רישום ${when}`;
  if (info.attended === info.held) return `נכח ${when} בכל הסדרים${info.late.length ? ` (איחר: ${lateText(info.late)})` : ''}`;
  if (info.approved === info.held) return `היה ${when} באישור בכל הסדרים`;
  if (info.allDayAbsent) return `לא נכח ${when} באף סדר`;
  const extra = [info.missing.length ? `חסר: ${info.missing.join(', ')}` : null, info.approved ? `באישור: ${info.approvedNames.join(', ')}` : null, info.late.length ? `איחר: ${lateText(info.late)}` : null].filter(Boolean).join('; ');
  if (!info.attended) return `לא נכח ${when} (${extra})`;
  return `נכח ${when} ב־${info.attended} מתוך ${info.held} סדרים (${extra})`;
}

/** שבוע: "נכח ב־24 מתוך 30 סדרים (80%), יומיים בלי אף סדר, 2 סדרים באישור" */
export function weekPhrase(info, absentDays = 0) {
  if (!info.held) return info.suspended ? 'מושהה' : 'לא התקיים לו רישום בשבוע הזה';
  const pct = info.summary.actual == null ? '' : ` (${Math.round(info.summary.actual * 100)}%)`;
  const parts = [`נכח ב־${info.attended} מתוך ${info.held} סדרים${pct}`];
  if (absentDays) parts.push(absentDays === 1 ? 'יום אחד בלי אף סדר' : absentDays === 2 ? 'יומיים בלי אף סדר' : `${absentDays} ימים בלי אף סדר`);
  if (info.approved) parts.push(`${info.approved} ${info.approved === 1 ? 'סדר' : 'סדרים'} באישור`);
  if (info.late.length) parts.push(`${info.late.length} איחורים`);
  return parts.join(', ');
}

/** "היום" / "אתמול" / "ביום ה׳, ז׳ כסלו", ביחס ליום שבו ההודעה נשלחת */
export function whenWord(day, sendDay) {
  if (day === sendDay) return 'היום';
  if (day === addDays(sendDay, -1)) return 'אתמול';
  return `ביום ${['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'][weekdayOf(day)]}, ${hebrewDate(day).replace(/ תש\S+$/, '')}`;
}

const who = s => `${s.name}${s.yeshiva ? ` (${s.yeshiva})` : ''}`;
const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
/** ציון לסידור "הכי חלשים קודם": לא נכח כלל, אחר כך לפי שיעור הנוכחות */
const weakness = r => (!r.info.held ? 2 : r.info.allDayAbsent ? -1 : r.info.attended / r.info.held);

/**
 * נוסח ההודעה. rows: [{ id, name, yeshiva, info, absentDays }] (כל תלמידי הרשימה שבהיקף של המקבל), matched: Set (בהתראות "רק אם").
 * מחזיר { title, body, ids } או null כשאין מה לשלוח.
 * @param {{ kind: string, list: { title: string }, rows: any[], matched?: Set<string>|null, span?: string, day: string, sendDay: string, min?: number, order?: string, ruleText?: string, alertTitle?: string, force?: boolean }} p
 */
export function composeMessage({ kind, list, rows, matched = null, span = 'day', day, sendDay, min = 3, order = 'name', ruleText = '', alertTitle = '', force = false }) {
  const n = rows.length;
  const name = `"${list.title}"`;
  const when = span === 'week' ? 'בשבוע האחרון' : whenWord(day, sendDay);
  const sorted = [...rows].sort((a, b) => (order === 'worst' ? weakness(a) - weakness(b) : 0) || String(a.name).localeCompare(String(b.name), 'he'));
  if (kind === 'summary') {
    if (!n) return force ? { title: `מעקב ${name}: אין תלמידים ברשימה`, body: `ברשימת המעקב ${name} אין כרגע תלמידים שאתה רשאי לראות.`, ids: [] } : null;
    const held = rows.some(r => r.info.held);
    if (!held && !force) return null;                                // יום בלי רישום (שבת, חופשה): אין מה לסכם
    const lines = sorted.map(r => `${who(r)} ${span === 'week' ? weekPhrase(r.info, r.absentDays) : dayPhrase(r.info, when)}`);
    const head = n === 1 ? `להלן נתוני הנוכחות ${when} של התלמיד שבמעקב ${name}:` : `להלן נתוני הנוכחות ${when} של ${n} התלמידים שבמעקב ${name}:`;
    return { title: `מעקב ${name}: נתוני הנוכחות ${when}`, body: `${head}\n${lines.join(';\n')}.`, ids: rows.map(r => r.id) };
  }
  const hits = sorted.filter(r => matched?.has(r.id));
  if (!hits.length) {
    if (!force) return null;
    const none = kind === 'absent_day' ? `כל התלמידים שבמעקב ${name} נכחו ${when} לפחות בסדר אחד, או שהיה להם אישור.`
      : kind === 'improved' ? `אף אחד מהתלמידים שבמעקב ${name} לא נכח ${when} ביותר מ־${plural(min, 'סדר אחד', 'סדרים')}.`
        : `אף אחד מהתלמידים שבמעקב ${name} לא מתאים כרגע לכלל${ruleText ? ` "${ruleText}"` : ''}.`;
    return { title: `מעקב ${name}: אין מה לדווח`, body: none, ids: [] };
  }
  const k = hits.length;
  const of = `${k} מתוך ${n} שבמעקב ${name}`;
  if (kind === 'absent_day') {
    return { title: `מעקב ${name}: ${k === 1 ? 'תלמיד אחד לא נכח' : `${k} לא נכחו`} ${when} באף סדר`,
      body: `לא נכחו ${when} באף סדר, בלי אישור (${of}):\n${hits.map(who).join('\n')}`, ids: hits.map(r => r.id) };
  }
  if (kind === 'improved') {
    return { title: `מעקב ${name}: ${k === 1 ? 'תלמיד אחד נכח' : `${k} נכחו`} ${when} ביותר מ־${plural(min, 'סדר', 'סדרים')}`,
      body: `נכחו ${when} ביותר מ־${plural(min, 'סדר אחד', 'סדרים')} (${of}):\n${hits.map(r => `${who(r)}: ${r.info.attended} סדרים${r.info.held ? ` מתוך ${r.info.held}` : ''}`).join('\n')}`, ids: hits.map(r => r.id) };
  }
  const label = alertTitle || ruleText || 'כלל מהסינון';
  return { title: `מעקב ${name}: ${label}: ${k}`,
    body: `${alertTitle && ruleText ? `${ruleText}\n` : ''}מתאימים לכלל${alertTitle ? ` "${alertTitle}"` : ruleText ? ` "${ruleText}"` : ''} (${of}):\n${hits.map(r => `${who(r)}: ${span === 'week' ? weekPhrase(r.info, r.absentDays) : dayPhrase(r.info, when)}`).join('\n')}`, ids: hits.map(r => r.id) };
}

/** הכלל מהסינון המשותף שמתאים לסוג ההתראה (absent_day, improved), או הכלל שנבחר (filter) */
export function filterFor(kind, options = {}) {
  if (kind === 'absent_day') return { op: 'and', rules: [{ field: 'absentToday', value: true }] };
  if (kind === 'improved') return { op: 'and', rules: [{ field: 'attended', cmp: 'gt', value: Number(options.min ?? 3), period: { kind: 'today' } }] };
  if (kind === 'filter') return options.filter ?? null;
  return null;
}

/** הימים של התקופה: [מתאריך, עד תאריך] */
export function spanRange(span, day) {
  if (span === 'week') return [addDays(day, -6), day];
  return [day, day];
}
/** יום הנתונים של ריצה: היום של מועד ההתראה, או יום לפניו */
export const dataDay = (span, at) => (span === 'yesterday' ? addDays(localDate(at), -1) : localDate(at));
