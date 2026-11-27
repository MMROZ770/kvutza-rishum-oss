// ערוץ התלמידים: בלוק הנתונים של תלמיד אחד, מתוך דוח שנה אחד של מטמון הנוכחות (src/cache.mjs).
// כל המספרים מחושבים כאן ולא בידי המודל, באותם כללים של האזור האישי (calc-line round, the user): כל איחור נספר כנוכחות, גם
// איחור ארוך (הכלל attendance_rules.lateAbsentAfter חל רק על הצוות), סדר שאינו נספר בכללי (counts_in_overall) לא נכנס לסיכום הכללי
// (אבל כן לשורה של הסדר שלו), היעדרות באישור לפי approvalMode, וסדר שלא התקיים בו רישום אינו נספר. אחוז אחד, בלי "כולל אישורים".
// התקופות: קבועות (שנה, חודש, שבוע, 30 / 7 ימים, היום), שורה קצרה לכל שבוע ולכל חודש מתחילת השנה,
// ו"התקופה שנשאלה" (src/bot-periods.mjs) עם פירוט מלא, יום אחר יום עד 40 יום.
import { summaryFromCounts, calcLine } from './attendance.mjs';
import { addDays } from './schedule.mjs';
import { hebrewDate, hebrewMonth, hebrewParts } from '../public/hebrew.mjs';
import { parashaOf } from './bot-periods.mjs';
import { cleanBotConfig } from '../public/bot-shared.mjs';

export const DAY = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export const REASONS = { home: 'נסיעה הביתה', family_event: 'אירוע משפחתי', medical: 'רפואי', shlichus: 'שליחות', ohel: 'נסיעה לאוהל', military: 'צבא', other: 'אחר' };
// a late is presence here (withoutLate makes it P before the data is built; L is read the same way just in case)
const CELL_WORD = { P: 'נוכח', L: 'נוכח', A: 'לא נרשמה נוכחות', R: 'באישור', '-': 'לא התקיים רישום', C: 'הסדר בוטל', S: 'מושהה', s: 'מושהה', p: 'לא התקיים רישום', l: 'לא התקיים רישום' };
const CODE_N = { P: 1, L: 2, A: 3, R: 4 };
const NONE = new Set(['-', 'p', 'l']);
export const short = iso => hebrewDate(iso, { style: 'short' });
export const weekday = iso => DAY[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const pct = x => (x == null ? '—' : `${Math.round(100 * x)}%`);
const hm = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/**
 * ספירה של קבוצת תאים (אינדקסים בדוח), בכללים של האזור האישי: איחור (גם ארוך) הוא נוכחות.
 * @returns {{ sum: any, none: number, per: { id: string, name: string, short: string, sum: any, none: number }[] }}
 */
export function tally(report, idx, inOverall) {
  const s = report.students[0];
  const rules = report.rules;
  const all = [0, 0, 0, 0, 0];
  let none = 0;
  const per = new Map(report.buckets.map(b => [b.id, { id: b.id, name: b.name, short: b.shortName ?? b.name, c: [0, 0, 0, 0, 0], none: 0 }]));
  for (const j of idx) {
    const code = s.cells[j];
    const sl = report.slots[j];
    const b = per.get(sl.bucket ?? sl.sederId);
    const overall = inOverall(sl.sederId);
    if (NONE.has(code)) { if (overall) none++; if (b) b.none++; continue; }
    const n = CODE_N[code] ?? 0;
    if (!n) continue;
    if (overall) all[n]++;
    if (b) b.c[n]++;
  }
  const sum = c => summaryFromCounts({ present: c[1], late: c[2], absent: c[3], approved: c[4] }, rules);
  return { sum: sum(all), none, per: [...per.values()].map(b => ({ id: b.id, name: b.name, short: b.short, sum: sum(b.c), none: b.none })).filter(b => b.sum.denominator || b.none) };
}

/**
 * The overall of every student of a cache report, as the parents and the students see it (calc-line round): every late is presence,
 * a long late too (the long-late rule is the staff's alone); a seder outside the overall (counts_in_overall) is left out.
 * For the scheduled messages of the students' channel (src/bot-schedule.mjs), so their percentage is the portal's.
 * @param {(sederId: string) => boolean} inOverall
 * @returns {Map<string, { attended: number, denominator: number, actual: number|null }>}
 */
export function familyOverall(report, inOverall) {
  const out = new Map();
  for (const s of report.students) {
    const c = [0, 0, 0, 0, 0];
    report.slots.forEach((sl, j) => { const n = CODE_N[s.cells[j]]; if (n && inOverall(sl.sederId)) c[n]++; });
    out.set(s.id, summaryFromCounts({ present: c[1], late: c[2], absent: c[3], approved: c[4] }, report.rules));
  }
  return out;
}

/**
 * Round 22, and the calc-line round (the user): the students' channel treats a late mark as full presence, as the parents' portal
 * does. The report goes to the model without any late: every late becomes present (a long late too: the rule
 * attendance_rules.lateAbsentAfter is the staff's alone), and every minute is dropped. So the bot's percentage equals the portal's.
 */
export function withoutLate(report) {
  return { ...report, students: report.students.map(s => ({ ...s,
    cells: Array.from(s.cells, c => (c === 'L' ? 'P' : c)),
    minutes: Array.from(s.cells, () => null) })) };
}

/** שורה מלאה: אחוז, נכח ב־X מתוך Y, באישור, לא נרשמה, היעדרות, לא נספרו (אחוז אחד, בלי "כולל אישורים") */
export function fullLine(t) {
  const s = t.sum;
  if (!s.denominator) return `אין סדרים שנספרו${t.none ? ` (${t.none} סדרים שלא התקיים בהם רישום)` : ''}`;
  const parts = [`נוכחות ${pct(s.actual)} (נכח ב־${s.attended} מתוך ${s.denominator} סדרים)`];
  parts.push(`באישור ${s.approved}`, `לא נרשמה נוכחות ${s.absent}`, `היעדרות ${pct(1 - s.actual)}`);
  if (t.none) parts.push(`עוד ${t.none} סדרים שלא התקיים בהם רישום (לא נספרו)`);
  return parts.join('; ');
}
/** סדר אחד, בינוני: "חסידות בוקר: 80% (4 מתוך 5; באישור 1, לא נרשמה 1)" */
const sederLine = b => {
  const s = b.sum;
  if (!s.denominator) return `${b.name}: אין סדרים שנספרו`;
  const extra = [s.approved ? `באישור ${s.approved}` : '', `לא נרשמה ${s.absent}`, b.none ? `לא נספרו ${b.none}` : ''].filter(Boolean);
  return `${b.name}: ${pct(s.actual)} (${s.attended} מתוך ${s.denominator}; ${extra.join(', ')})`;
};
/** שורה קצרה (לכל שבוע ולכל חודש): "85% (17/20), באישור 1, לא נרשמה 2 | ח״ב 4/5 80% · ..." */
export function compactLine(t, { perSeder = true } = {}) {
  const s = t.sum;
  if (!s.denominator) return `אין סדרים שנספרו${t.none ? ` (לא התקיים רישום ב־${t.none})` : ''}`;
  const head = [`${pct(s.actual)} (${s.attended}/${s.denominator})`, s.approved ? `באישור ${s.approved}` : '', s.absent ? `לא נרשמה ${s.absent}` : '',
    t.none ? `לא נספרו ${t.none}` : ''].filter(Boolean).join(', ');
  const per = perSeder ? t.per.filter(b => b.sum.denominator).map(b => `${b.short} ${b.sum.attended}/${b.sum.denominator} ${pct(b.sum.actual)}`) : [];
  return per.length ? `${head} | ${per.join(' · ')}` : head;
}
const block = (title, t) => [`${title}: ${fullLine(t)}.`, t.per.length > 1 || (t.per.length === 1 && t.per[0].sum.denominator !== t.sum.denominator) ? `  לפי סדר: ${t.per.map(b => sederLine(b)).join(' | ')}.` : ''].filter(Boolean).join('\n');

/** "ג׳, ה׳, י״ב מרחשון · ב׳ כסלו" */
export function compactDates(dates) {
  const months = new Map();
  for (const d of [...new Set(dates)].sort()) {
    const p = hebrewParts(d);
    const key = `${p.month}|${p.year}`;
    if (!months.has(key)) months.set(key, { month: p.month, days: [] });
    months.get(key).days.push(p.dayText);
  }
  return [...months.values()].map(m => `${m.days.join(', ')} ${m.month}`).join(' · ');
}
/** רשימה לפי תאריך, עד max תאריכים: שומרת את האחרונים ומציינת כמה מוקדמים יותר הושמטו */
function capped(entries, max, unit = 'סדרים') {
  const keep = entries.slice(-Math.max(1, max));
  const dropped = entries.slice(0, entries.length - keep.length).reduce((n, e) => n + e.count, 0);
  return `${dropped ? `(ועוד ${dropped} ${unit} מוקדמים יותר, ספורים בשורות השבועיות) ` : ''}${keep.map(e => e.text).join(' · ')}`;
}
/** ברירות המחדל של בלוק הנתונים (ההגדרה students.data במסך הבוט, public/bot-shared.mjs) */
export const DATA_DEFAULT = Object.freeze(cleanBotConfig({}).students.data);

/**
 * כל מה שקשור לנוכחות בבלוק הנתונים.
 * opt = ההגדרה students.data: כמה ימים אחורה, כמה שבועות עם פירוט לפי סדר, כמה תאריכים ברשימות, ומה נכלל בכלל.
 * @param {{ report: any, base: any, at: Date, today: string, yearStart: string, topics: any, periods: { from: string, to: string, label: string, fromHistory?: boolean }[], todaySlots: any[], opt?: any }} p
 * @returns {{ lines: string[], overall: { actual: number } | null }}
 */
export function attendanceLines({ report, base, at, today, yearStart, topics, periods = [], todaySlots = [], opt: given = {} }) {
  const opt = { ...DATA_DEFAULT, ...given };
  const s = report?.students?.[0];
  if (!s) return { lines: ['# נוכחות', 'אין נתוני נוכחות לתלמיד.'], overall: null };
  const rules = report.rules;
  const yesterday = addDays(today, -1);
  const overallBy = new Map(base.config.sedarim.map(x => [x.id, x.counts_in_overall !== false]));
  const inOverall = id => overallBy.get(id) !== false;
  const times = new Map(todaySlots.map(x => [x.sederId, x]));
  const ended = id => { const x = times.get(id); return !x || x.endsAt <= at; };
  // a seder of today counts only once it ended (old bot: "sedarim not yet ended are excluded")
  const countable = j => { const sl = report.slots[j]; return sl.date < today || (sl.date === today && ended(sl.sederId)); };
  const between = (from, to) => { const out = []; report.slots.forEach((sl, j) => { if (sl.date >= from && sl.date <= to && countable(j)) out.push(j); }); return out; };
  const t = (from, to) => tally(report, between(from, to), inOverall);
  const lines = [];
  let overall = null;
  const yearT = t(yearStart, yesterday);
  if (yearT.sum.denominator) overall = { actual: yearT.sum.actual };

  // how the percentage is calculated: the parents' calculation line, word for word as in the portal (src/attendance.mjs, calcLine)
  const rulesNote = calcLine(rules, { audience: 'parents' }).line;

  if (topics.attendance) {
    const sunday = addDays(today, -new Date(`${today}T12:00:00Z`).getUTCDay());
    const month = hebrewMonth(today);
    const prevMonth = hebrewMonth(month.prev);
    lines.push('# נוכחות (כל המספרים כבר מחושבים: השתמש בהם כמו שהם)');
    if (rulesNote) lines.push(rulesNote);
    lines.push(`קיצורי הסדרים בשורות הקצרות: ${report.buckets.map(b => `${b.shortName ?? b.name} = ${b.name}`).join(', ')}.`);
    const fixed = [
      [`מתחילת השנה (${short(yearStart)}) עד אתמול`, yearStart, yesterday],
      [`החודש הנוכחי, ${hebrewParts(today).month} (מ־${short(month.days[0])}) עד אתמול`, month.days[0], yesterday],
      [`החודש הקודם, ${hebrewParts(month.prev).month} (${short(prevMonth.days[0])}–${short(prevMonth.days.at(-1))})`, prevMonth.days[0], prevMonth.days.at(-1)],
      [`השבוע הנוכחי (מיום ראשון ${short(sunday)}) עד אתמול`, sunday, yesterday],
      [`השבוע הקודם (${short(addDays(sunday, -7))}–${short(addDays(sunday, -1))})`, addDays(sunday, -7), addDays(sunday, -1)],
      ...[...new Set([opt.rollingLong, opt.rollingShort])].filter(n => n > 0).map(n => [`${n} הימים האחרונים עד אתמול`, addDays(yesterday, -(n - 1)), yesterday]),
    ];
    for (const [title, from, to] of fixed) if (to >= yearStart && from <= to) lines.push(block(title, t(from < yearStart ? yearStart : from, to), rules));
    // today: only sedarim that ended; the rest are listed with their state so far
    const todayIdx = report.slots.map((sl, j) => (sl.date === today ? j : -1)).filter(j => j >= 0);
    const done = todayIdx.filter(j => countable(j));
    lines.push(done.length ? block('היום, רק סדרים שהסתיימו', tally(report, done, inOverall), rules) : 'היום: עוד לא הסתיים אף סדר.');
    const open = todayIdx.filter(j => !countable(j)).map(j => {
      const sl = report.slots[j], x = times.get(sl.sederId), code = s.cells[j];
      const running = x && x.startsAt <= at;
      const state = code === 'P' || code === 'L' ? 'נרשם כנוכח' : code === 'R' ? 'באישור' : running ? 'עדיין לא נרשמה נוכחות (הסדר עוד מתקיים)' : 'טרם התחיל';
      return `${sl.name}${x ? ` (${hm(x.startsAt)}–${hm(x.endsAt)})` : ''}: ${running ? 'מתקיים עכשיו, ' : ''}${state}`;
    });
    if (open.length) lines.push(`סדרים של היום שעוד לא הסתיימו (לא נספרים): ${open.join(' · ')}.`);

    // a short line for every week and every month since the start of the year
    // per seder only for the last 16 weeks, so the block stays a sensible size late in the year (older weeks: totals; asked periods get full detail)
    const sundays = [];
    for (let sun = addDays(yearStart, -new Date(`${yearStart}T12:00:00Z`).getUTCDay()); sun <= yesterday; sun = addDays(sun, 7)) sundays.push(sun);
    const weeks = !opt.weeks ? [] : sundays.map((sun, k) => {
      const sat = addDays(sun, 6);
      const from = sun < yearStart ? yearStart : sun, to = sat > yesterday ? yesterday : sat;
      const name = parashaOf(sat);
      return `- ${name ? `שבוע פרשת ${name}` : 'שבוע'} (${short(sun)}–${short(sat)})${sat > yesterday ? ' עד אתמול' : ''}: ${compactLine(t(from, to), { perSeder: k >= sundays.length - opt.weekDetail })}`;
    });
    if (weeks.length) lines.push('# כל שבוע מתחילת השנה (ראשון עד שבת): לשאלה על שבוע של פרשה', ...weeks);
    const months = [];
    for (let d = yearStart; opt.months && d <= yesterday;) {
      const m = hebrewMonth(d);
      const from = d, to = m.days.at(-1) > yesterday ? yesterday : m.days.at(-1);
      months.push(`- ${hebrewParts(d).month} (${short(m.days[0])}–${short(m.days.at(-1))})${m.days.at(-1) > yesterday ? ' עד אתמול' : ''}: ${compactLine(t(from, to))}`);
      d = m.next;
    }
    if (months.length) lines.push('# כל חודש מתחילת השנה: לשאלה על חודש בשמו או חודש אחר חודש', ...months);

    // best days (old bot: the day(s) with the most sedarim attended, and days with every counted seder attended)
    const days = new Map();
    report.slots.forEach((sl, j) => {
      if (sl.date < yearStart || sl.date >= today || !inOverall(sl.sederId)) return;
      const code = s.cells[j];
      if (!CODE_N[code]) return;
      const d = days.get(sl.date) ?? { counted: 0, present: 0 };
      d.counted++;
      if (code === 'P' || code === 'L') d.present++;
      days.set(sl.date, d);
    });
    const best = Math.max(0, ...[...days.values()].map(d => d.present));
    if (best && opt.bestDays) {
      const top = [...days].filter(([, d]) => d.present === best).map(([date]) => date);
      const full = [...days].filter(([, d]) => d.present === d.counted).map(([date]) => date);
      lines.push('# הימים הטובים ביותר מתחילת השנה (עד אתמול)',
        `הכי הרבה סדרים שנכחת בהם ביום אחד: ${best}, בימים (${top.length}): ${capped(top.map(d => ({ text: short(d), count: 1 })), opt.listDates, 'ימים')}.`,
        `ימים שבהם נכחת בכל הסדרים שנספרו באותו יום (${full.length}): ${full.length ? capped(full.map(d => ({ text: short(d), count: 1 })), opt.listDates, 'ימים') : 'אין'}.`);
    }
  }

  // the period(s) the question names, parsed by code (src/bot-periods.mjs): full detail
  if ((topics.attendance || topics.days) && opt.asked) {
    for (const p of periods) {
      const head = `# התקופה שנשאלה${p.fromHistory ? ' (מהשאלה הקודמת בשיחה)' : ''}: ${p.label} (${p.from} עד ${p.to})`;
      if (p.to < yearStart) { lines.push(head, `לפני תחילת הרישום (${short(yearStart)}): אין נתונים.`); continue; }
      if (p.from > today) { lines.push(head, 'תאריך עתידי: עוד אין רישום. (אישורים קיימים: ברשימת האישורים.)'); continue; }
      const from = p.from < yearStart ? yearStart : p.from, to = p.to > today ? today : p.to;
      const idx = between(from, to);
      lines.push(head);
      if (p.from < yearStart) lines.push(`הנתונים זמינים רק מ־${short(yearStart)}.`);
      lines.push(block('סיכום', tally(report, idx, inOverall), rules));
      const dates = [...new Set(idx.map(j => report.slots[j].date))];
      if (topics.days && dates.length && dates.length <= opt.periodDays) {
        lines.push('יום אחר יום:', ...dates.map(d => dayLine(report, d, idx, rules)));
      } else if (dates.length > opt.periodDays) {
        const ms = [];
        for (let d = from; d <= to;) { const m = hebrewMonth(d); const end = m.days.at(-1) > to ? to : m.days.at(-1); ms.push(`- ${hebrewParts(d).month}: ${compactLine(tally(report, between(d, end), inOverall))}`); d = m.next; }
        lines.push('לפי חודשים:', ...ms);
      }
      const notYet = report.slots.map((sl, j) => (sl.date >= from && sl.date <= to && !countable(j) ? sl.name : null)).filter(Boolean);
      if (notYet.length) lines.push(`(סדרים של היום שעוד לא הסתיימו אינם נספרים: ${notYet.join(', ')}.)`);
    }
  }

  if (topics.days) {
    const from = addDays(today, -(opt.recentDays - 1));
    const recent = opt.recentDays > 0 ? [...new Set(report.slots.filter(sl => sl.date >= from && sl.date >= yearStart).map(sl => sl.date))] : [];
    const allIdx = report.slots.map((_, j) => j);
    if (recent.length) lines.push(`# יום אחר יום (${opt.recentDays} הימים האחרונים)`, ...recent.map(d => dayLine(report, d, allIdx, rules, today, countable)));
    // absences, approved ones included, by date (old bot: absences list with "(באישור)")
    const missed = new Map();
    let absent = 0, approved = 0;
    report.slots.forEach((sl, j) => {
      if (sl.date < yearStart || !countable(j)) return;
      const code = s.cells[j];
      if (code !== 'A' && code !== 'R') return;
      if (code === 'R') approved++; else absent++;
      missed.set(sl.date, [...(missed.get(sl.date) ?? []), `${sl.name}${code === 'R' ? ' (באישור)' : ''}`]);
    });
    if (opt.absences) lines.push(`# סדרים שבהם לא נרשמה נוכחות מתחילת השנה, לפי תאריך: ${absent} בלי אישור, ${approved} באישור`,
      missed.size ? capped([...missed].map(([d, n]) => ({ text: `${short(d)}: ${n.join(', ')}`, count: n.length })), opt.listDates) : 'אין.');
    const unrec = new Map();
    report.slots.forEach((sl, j) => { if (sl.date >= yearStart && countable(j) && NONE.has(s.cells[j])) unrec.set(sl.date, [...(unrec.get(sl.date) ?? []), sl.name]); });
    const unrecCount = [...unrec.values()].flat().length;
    if (opt.unrecorded) lines.push(`# סדרים שלא התקיים בהם רישום מתחילת השנה (לא נספרו): ${unrecCount}`,
      unrec.size ? capped([...unrec].map(([d, n]) => ({ text: `${short(d)}: ${n.join(', ')}`, count: n.length })), opt.listDates) : 'אין.');
  }
  return { lines, overall };
}

/** "- יום ראשון כ״א מרחשון: חסידות בוקר: נוכח, נגלה בוקר: לא נרשמה נוכחות" (a late is "נוכח", with no minutes) */
function dayLine(report, date, idx, rules, today = null, countable = null) {
  const s = report.students[0];
  const cells = [];
  for (const j of idx) {
    const sl = report.slots[j];
    if (sl.date !== date) continue;
    const c = s.cells[j];
    if (!c || c === '.') continue;
    if (today && sl.date === today && countable && !countable(j) && c !== 'P' && c !== 'L' && c !== 'R') { cells.push(`${sl.name}: עוד לא הסתיים`); continue; }
    cells.push(`${sl.name}: ${CELL_WORD[c] ?? c}`);
  }
  return `- יום ${weekday(date)} ${short(date)}: ${cells.length ? cells.join(', ') : 'אין סדרים'}`;
}

/**
 * האישורים של התלמיד: הקרובים והעתידיים (תמיד, עד opt.approvals), והקודמים מתחילת השנה (עד opt.approvals), ורשימת הסדרים באישור מתחילת השנה.
 * Never an approval's note, nor who approved (the user, 2026-11-23: both are internal to the staff): neither is read here,
 * so the model cannot tell them.
 */
export async function approvalLines(db, { studentId, today, yearStart, report, countableBefore = today, opt: given = {} }) {
  const opt = { ...DATA_DEFAULT, ...given };
  const rows = (await db.query(`SELECT a.reason, a.extra_reasons, a.starts_on::text AS s, a.ends_on::text AS e, a.recurrence_weekdays, a.recurrence_until::text AS ru,
      (SELECT name FROM sedarim WHERE id = a.start_seder) AS sn, (SELECT name FROM sedarim WHERE id = a.end_seder) AS en
    FROM approvals a JOIN approval_students x ON x.approval_id = a.id
    WHERE x.student_id = $1 AND a.cancelled_at IS NULL AND COALESCE(a.recurrence_until, a.ends_on) >= $2 ORDER BY a.starts_on, a.id LIMIT 300`, [studentId, yearStart])).rows;
  const end = a => a.ru ?? a.e;
  const upcoming = rows.filter(a => end(a) >= today).slice(0, opt.approvals);
  const past = rows.filter(a => end(a) < today).slice(-opt.approvals);
  const line = a => {
    const reasons = [a.reason, ...(a.extra_reasons ?? [])].filter(Boolean).map(r => REASONS[r] ?? 'אחר');
    return `- ${reasons.join(', ') || 'אישור'}: מ־${short(a.s)} (${a.sn}) עד ${short(a.e)} (${a.en})${a.recurrence_weekdays?.length ? `, אישור חוזר בימים ${a.recurrence_weekdays.map(d => DAY[d]).join(', ')} עד ${short(a.ru ?? a.e)}` : ''}`;
  };
  const lines = ['# אישורים', `עכשיו ובהמשך: ${upcoming.length ? '' : 'אין.'}`, ...upcoming.map(line), `קודמים, מתחילת השנה: ${past.length ? '' : 'אין.'}`, ...past.map(line)];
  if (rows.filter(a => end(a) < today).length > opt.approvals) lines.push(`(ועוד ${rows.filter(a => end(a) < today).length - opt.approvals} אישורים קודמים)`);
  const s = report?.students?.[0];
  if (s && opt.approvalDays) {
    const byDate = new Map();
    report.slots.forEach((sl, j) => { if (sl.date >= yearStart && sl.date < countableBefore && s.cells[j] === 'R') byDate.set(sl.date, [...(byDate.get(sl.date) ?? []), sl.name]); });
    const n = [...byDate.values()].flat().length;
    lines.push(`# סדרים באישור מתחילת השנה עד אתמול: ${n}`, n ? capped([...byDate].map(([d, list]) => ({ text: `${short(d)}: ${list.join(', ')}`, count: list.length })), opt.listDates) : 'אין.');
  }
  return lines;
}
