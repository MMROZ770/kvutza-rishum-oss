// round 11, P5/P6 of the staff (rabbis') channel: attendance reports and complete lists, rendered by code.
// The numbers come only from the server's attendance cache (src/cache.mjs through attendanceReport), so they are the
// numbers the app shows: the same cells (P L A R - S . C p l s), the same per-group "held" threshold, the same summaries.
// The model never copies or counts names: a list is rendered here and sent as it is, in numbered SMS parts [i/N].
// What stays in code is what must be enforced (numbers, complete lists, parts); how to present them is REPORTS_GUIDE below,
// which is plain text for the model (the default of the staff channel's editable guide).
import { attendanceReport } from './staff.mjs';
import { cacheFor } from './cache.mjs';
import { slotsBetween, addDays, localDate, sederActiveOn, effectiveTimes } from './schedule.mjs';
import { getSetting } from './store.mjs';
import { intlPhone } from './phones.mjs';
import { hebrewDate, weekdayLetter } from '../public/hebrew.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const validIso = d => typeof d === 'string' && ISO.test(d) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
/** compare names without quotes, gershayim and extra spaces: נגלה אחה"צ = נגלה אחה״צ = נגלה אחהצ */
export const norm = s => String(s ?? '').replace(/["״׳'`]/g, '').replace(/\s+/g, ' ').trim();
/** a settings text with {n}, {i}, {list} filled in */
export const fill = (text, vars = {}) => String(text ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
const short = d => hebrewDate(d, { style: 'short' });
/** "יום ג׳ י״ד כסלו" (the old bot added the weekday because models miscount it) */
export const dayLabel = d => `יום ${weekdayLetter(d)} ${short(d)}`;
export const rangeLabel = (from, to) => (from === to ? dayLabel(from) : `${short(from)}–${short(to)}`);
export const pct = (n, d) => (d ? Math.round((100 * n) / d) : null);
export const MAX_DAYS = 400;            // the same limit as GET /api/attendance (and the old bot's ATTENDANCE_MAX_DAYS)
const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'he');

// ===== sedarim =====
/** "כינוי = שם הסדר" lines of the setting staff.reports.sederAliases */
export function parseAliases(text) {
  return String(text ?? '').split(/\r?\n/).map(l => l.split('=')).filter(p => p.length === 2).map(([a, b]) => [norm(a), norm(b)]).filter(([a, b]) => a && b);
}
/**
 * The sedarim a staff member means: id, exact name or short name, an alias from the settings, whole words of a name
 * ("חסידות" = both חסידות sedarim, "אחה"צ" = נגלה אחה"צ), or the start of a word (3+ letters). [] = not known.
 * A single letter never matches by itself ("נגלה א" is an alias, never "נגלה אחה"צ").
 */
export function resolveSedarim(list, text, aliases = '') {
  const t = norm(text);
  if (!t) return [];
  const alias = parseAliases(aliases).find(([a]) => a === t);
  const want = alias ? alias[1] : t;
  const exact = list.filter(s => s.id === String(text) || norm(s.name) === want || (s.short_name && norm(s.short_name) === want));
  if (exact.length) return exact;
  const words = want.split(' ');
  const wordsOf = s => norm(s.name).split(' ');
  const whole = list.filter(s => words.every(w => wordsOf(s).includes(w)));
  if (whole.length) return whole;
  return words.length === 1 && want.length >= 3 ? list.filter(s => wordsOf(s).some(w => w.startsWith(want))) : [];
}
/** the sedarim active on a date, in sort order (seasonal ones only inside their dates and their season: winter / summer time) */
export function activeSedarim(config, date) {
  return config.sedarim.filter(s => !s.is_one_time && sederActiveOn(s, date)).sort((a, b) => a.sort_order - b.sort_order);
}
/**
 * The first / last seder of a date by that date's own times (a full-day approval). The old bot took the first/last active seder
 * of the day type; picking by sort order alone made every weekday end with the seasonal נגלה מוצ"ש.
 * round 23: the date's times come from slotsBetween's walk (effectiveTimes: the weekly table and the time rules), not from the
 * weekly table alone. Vacations are left out here: a full-day approval on a vacation day still spans that weekday's sedarim.
 */
export function daySederIn(config, date, which = 'first') {
  if (!validIso(date)) return null;
  const active = activeSedarim(config, date);
  const byId = new Map(active.map(s => [s.id, s]));
  const onDay = effectiveTimes({ ...config, vacations: [] }, date, date).filter(s => byId.has(s.sederId))
    .sort((a, b) => String(a.startsAt ?? '').localeCompare(String(b.startsAt ?? '')) || a.order - b.order).map(s => byId.get(s.sederId));
  const pool = onDay.length ? onDay : active.length ? active : [...config.sedarim].filter(s => s.is_active && !s.is_one_time).sort((a, b) => a.sort_order - b.sort_order);
  const s = which === 'last' ? pool.at(-1) : pool[0];
  return s ? { id: s.id, name: s.name, sort_order: s.sort_order } : null;
}
export async function daySeder(db, date, which = 'first') {
  return daySederIn((await cacheFor(db).base()).config, date, which);
}

// ===== a student by phone or e-mail (the old bot's reverse lookup) =====
/** whose contact the query is ("התלמיד" / "האב" / "האם" / "ההורים"), or null. A phone needs 7+ digits; an e-mail must be whole. */
export function contactMatch(s, query) {
  const q = String(query ?? '').trim();
  if (!q) return null;
  if (q.includes('@')) {
    const e = q.toLowerCase();
    for (const [v, who] of [[s.email, 'התלמיד'], [s.father_email, 'האב'], [s.mother_email, 'האם']]) if (String(v ?? '').trim().toLowerCase() === e) return who;
    return null;
  }
  const digits = q.replace(/\D/g, '');
  if (digits.length < 7 || /[a-zא-ת]/i.test(q)) return null;
  const key = intlPhone(q);
  const phones = [[s.phone, 'התלמיד'], [s.phone_alt, 'התלמיד'], [s.father_phone, 'האב'], [s.mother_phone, 'האם'], [s.parents_phone_alt, 'ההורים']];
  for (const [v, who] of phones) if (v && key && intlPhone(v) === key) return who;
  for (const [v, who] of phones) if (v && String(v).replace(/\D/g, '').endsWith(digits)) return who;
  return null;
}

// ===== who is in the report =====
/** the students of a report narrowed by group / yeshiva (a part of the name) and by a list of ids */
export function pickStudents(list, { group, yeshiva, ids } = {}) {
  const g = norm(group), y = norm(yeshiva);
  const want = Array.isArray(ids) ? new Set(ids.map(String)) : null;
  return list.filter(s => (!want || want.has(s.id)) && (!g || s.groupId === group || norm(s.group).includes(g)) && (!y || norm(s.yeshiva).includes(y)));
}
/** the header line of who is counted: the group / yeshiva asked for, or the groups of these students */
export function scopeLabel(students, { group, yeshiva } = {}) {
  const groups = [...new Set(students.map(s => s.group).filter(Boolean))];
  const yeshivot = [...new Set(students.map(s => s.yeshiva).filter(Boolean))];
  const parts = [];
  if (group) parts.push(groups.length === 1 ? groups[0] : String(group));
  if (yeshiva) parts.push(yeshivot.length === 1 ? yeshivot[0] : String(yeshiva));
  if (parts.length) return parts.join('; ');
  return groups.length && groups.length <= 2 ? groups.join(', ') : 'כל הקבוצות';
}
/** an error for the model when the group or yeshiva matches nobody (with the names it can use) */
function noMatch(report, { group, yeshiva }) {
  const groups = [...new Set(report.students.map(s => s.group).filter(Boolean))];
  return group ? `לא נמצאה קבוצה בשם "${String(group).slice(0, 40)}". הקבוצות: ${groups.join(', ')}` : `לא נמצאו תלמידים מישיבה בשם "${String(yeshiva).slice(0, 40)}".`;
}

// ===== one day =====
const CAT = { P: 'present', L: 'late', R: 'approved', A: 'absent', '-': 'noReg', p: 'noReg', l: 'noReg' };
const CAME = new Set(['P', 'L', 'p', 'l']);
/**
 * A date as the app shows it: for every seder of the day the students by cell, and where the seder stands now
 * (ended / ongoing / notStarted / cancelled); and the day as a whole (the app's "לא נכח היום באף סדר": no P / L / R / p / l, and an A).
 */
export async function dayFacts(db, me, { date, at = new Date(), group = null, yeshiva = null, ids = null }) {
  const report = await attendanceReport(db, me, { from: date, to: date });
  const base = await cacheFor(db).base();
  const timing = new Map(slotsBetween(base.config, date, date).map(s => [s.sederId, s]));
  const students = pickStudents(report.students, { group, yeshiva, ids });
  if ((group || yeshiva) && !students.length) return { error: noMatch(report, { group, yeshiva }) };
  const slots = report.slots.map((sl, j) => {
    const t = timing.get(sl.sederId);
    const state = t?.allCancelled ? 'cancelled' : t && t.startsAt > at ? 'notStarted' : t && t.endsAt > at ? 'ongoing' : 'ended';
    const by = { present: [], late: [], approved: [], absent: [], noReg: [] };
    for (const s of students) { const k = CAT[s.cells[j]]; if (k) by[k].push(s); }
    for (const list of Object.values(by)) list.sort(byName);
    const notHeld = new Map();
    for (const s of by.noReg) notHeld.set(s.group ?? '—', (notHeld.get(s.group ?? '—') ?? 0) + 1);
    // round 22: how many of the late ones also have an approval (both are shown)
    const lateApproved = students.filter(s => s.cells[j] === 'L' && s.approved?.[j]).length;
    return { j, sederId: sl.sederId, name: sl.name, bucket: sl.bucket, state, by, lateApproved, total: Object.values(by).reduce((n, l) => n + l.length, 0), notHeld: [...notHeld] };
  });
  const day = { presentAny: [], approvedOnly: [], absentAll: [], unrecorded: [] };
  for (const s of students) {
    const cells = slots.map(sl => s.cells[sl.j]).filter(c => c && CAT[c]);
    if (!cells.length) continue;
    if (cells.some(c => CAME.has(c))) day.presentAny.push(s);
    else if (cells.includes('R')) day.approvedOnly.push(s);
    else if (cells.includes('A')) day.absentAll.push(s);
    else day.unrecorded.push(s);
  }
  for (const list of Object.values(day)) list.sort(byName);
  return { date, slots, students, day, final: slots.every(sl => sl.state === 'ended' || sl.state === 'cancelled'), scope: scopeLabel(students, { group, yeshiva }) };
}

const DAY_WORDS = [['present', 'נוכחים'], ['late', 'מאחרים'], ['approved', 'באישור'], ['absent', 'נעדרים'], ['noReg', 'בלי רישום']];
/** the day report as text: a line per seder, and the whole day (when no seder was asked) */
export function renderDay(facts, { sederIds = null, texts }) {
  const lines = [`${dayLabel(facts.date)} — ${facts.scope}`];
  const chosen = facts.slots.filter(sl => !sederIds || sederIds.includes(sl.sederId));
  if (!chosen.length) lines.push('אין סדרים ביום הזה.');
  for (const sl of chosen) {
    if (sl.state === 'notStarted') { lines.push(`${sl.name}: ${texts.notStarted}.`); continue; }
    if (sl.state === 'cancelled') { lines.push(`${sl.name}: ${texts.cancelled}.`); continue; }
    const note = sl.state === 'ongoing' ? ` (${texts.notFinal})` : '';
    if (sl.total && sl.by.noReg.length === sl.total) { lines.push(`${sl.name}${note}: ${texts.noRegistration} (${sl.total}).`); continue; }
    const counts = DAY_WORDS.map(([k, w]) => [w, sl.by[k].length, k]).filter(([, n], i) => n || i === 0 || i === 3).map(([w, n, k]) => `${w} ${n}${k === 'late' && sl.lateApproved ? ` (מהם ${sl.lateApproved} באישור)` : ''}`).join(', ');
    const held = sl.by.noReg.length && sl.notHeld.length ? ` ${texts.noRegistration}: ${sl.notHeld.map(([g, n]) => `${g} (${n})`).join(', ')}.` : '';
    lines.push(`${sl.name}${note}: ${counts} (מתוך ${sl.total}).${held}`);
  }
  if (!sederIds && chosen.length > 1) {
    const d = facts.day;
    const total = d.presentAny.length + d.approvedOnly.length + d.absentAll.length + d.unrecorded.length;
    const parts = [`נכחו לפחות בסדר אחד ${d.presentAny.length}`, d.approvedOnly.length ? `באישור בלבד ${d.approvedOnly.length}` : null, `לא נכחו באף סדר ${d.absentAll.length}`, d.unrecorded.length ? `בלי רישום כל היום ${d.unrecorded.length}` : null].filter(Boolean);
    lines.push(`כל היום${facts.final ? '' : ` (${texts.dayNotFinal})`}: ${parts.join('; ')} (מתוך ${total}).`);
  }
  return lines.join('\n');
}

/** list statuses: by seder, or of the whole day */
export const LIST_STATUS = {
  absent: ['נעדרים', ['absent']], present: ['נוכחים', ['present']], late: ['מאחרים', ['late']], present_or_late: ['נוכחים ומאחרים', ['present', 'late']],
  approved: ['באישור', ['approved']], no_registration: ['בלי רישום', ['noReg']],
  no_presence: ['לא נכחו באף סדר', 'absentAll'], approved_only: ['באישור בלבד, לא נכחו', 'approvedOnly'], present_any: ['נכחו לפחות בסדר אחד', 'presentAny'], unrecorded: ['בלי רישום כל היום', 'unrecorded'],
};
const numbered = list => list.map((s, i) => `${i + 1}. ${s.name}`).join('\n');
/** a complete list of names for a date: one section per seder (or one for the whole day). Every name, never a sample. */
export function renderDayList(facts, { status, sederIds = null, texts }) {
  const [label, what] = LIST_STATUS[status] ?? LIST_STATUS.absent;
  const ids = new Set();
  const sections = [];
  if (typeof what === 'string') {
    const d = facts.day;
    const list = d[what];
    const total = d.presentAny.length + d.approvedOnly.length + d.absentAll.length + d.unrecorded.length;
    for (const s of list) ids.add(s.id);
    sections.push(`${label} — ${dayLabel(facts.date)}${facts.final ? '' : ` (${texts.dayNotFinal})`}\n${facts.scope}\n${list.length} מתוך ${total}\n${list.length ? numbered(list) : texts.emptyList}`);
  } else {
    const chosen = facts.slots.filter(sl => !sederIds || sederIds.includes(sl.sederId));
    for (const sl of chosen) {
      const head = `${sl.name}, ${dayLabel(facts.date)}`;
      if (sl.state === 'notStarted') { sections.push(`${head}\n${texts.notStarted}.`); continue; }
      if (sl.state === 'cancelled') { sections.push(`${head}\n${texts.cancelled}.`); continue; }
      const list = what.flatMap(k => sl.by[k]).sort(byName);
      for (const s of list) ids.add(s.id);
      sections.push(`${label} — ${head}${sl.state === 'ongoing' ? ` (${texts.notFinal})` : ''}\n${facts.scope}\n${list.length} מתוך ${sl.total}\n${list.length ? numbered(list) : texts.emptyList}`);
    }
    if (!chosen.length) sections.push(`${dayLabel(facts.date)}\nאין סדרים ביום הזה.`);
  }
  return { text: sections.join('\n\n'), ids: [...ids], count: ids.size, title: sections[0].split('\n')[0] };
}

// ===== a period =====
/** counts of one summary (the cache's): presence and absences as whole counts, so the percents equal the app's */
function counts(list) {
  let denominator = 0, counted = 0, absent = 0, attended = 0;
  for (const o of list) {
    if (!o?.denominator) continue;
    denominator += o.denominator;
    counted += Math.round(o.actual * o.denominator);
    absent += o.absent ?? 0;
    attended += o.attended ?? 0;
  }
  return { denominator, counted, absent, attended };
}
/** "from–to" checked: dates, order, at most MAX_DAYS; default from the start of the year (setting report_start) to today */
export async function periodOf(db, { from, to, at = new Date() }) {
  const today = localDate(at);
  const end = validIso(to) ? to : today;
  let start = validIso(from) ? from : await getSetting(db, 'report_start', '2026-10-12');
  if (start > end) return { error: 'תאריך ההתחלה אחרי תאריך הסיום' };
  if ((Date.parse(end) - Date.parse(start)) / 86_400_000 + 1 > MAX_DAYS) return { error: `טווח ארוך מדי (עד ${MAX_DAYS} ימים)` };
  if (!validIso(start)) start = end;
  return { from: start, to: end };
}
/**
 * A period: per student (overall, or the chosen seder buckets together), the cohort totals and the totals per seder.
 * bucketIds: summary buckets (נגלה מוצ"ש counts in נגלה אחה"צ, as in the app).
 */
export async function periodFacts(db, me, { from, to, bucketIds = null, group = null, yeshiva = null, ids = null }) {
  const report = await attendanceReport(db, me, { from, to });
  const students = pickStudents(report.students, { group, yeshiva, ids });
  if ((group || yeshiva) && !students.length) return { error: noMatch(report, { group, yeshiva }) };
  const of = s => (bucketIds ? counts(bucketIds.map(b => s.byBucket[b])) : counts([s.overall]));
  const all = students.map(s => ({ id: s.id, name: s.name, group: s.group, ...of(s) })).sort(byName);
  const rows = all.filter(r => r.denominator);
  const total = rows.reduce((t, r) => ({ denominator: t.denominator + r.denominator, counted: t.counted + r.counted, absent: t.absent + r.absent, attended: t.attended + r.attended }), { denominator: 0, counted: 0, absent: 0, attended: 0 });
  const bySeder = report.buckets.filter(b => !bucketIds || bucketIds.includes(b.id)).map(b => ({ id: b.id, name: b.name, ...counts(students.map(s => s.byBucket[b.id])) })).filter(x => x.denominator);
  return { from, to, all, rows, total, bySeder, buckets: report.buckets, scope: scopeLabel(students, { group, yeshiva }), calcLine: report.calcLine };
}
/** the period summary as text (the old bot's staffCohortAttendanceAnswer_, with the per-seder lines) */
export function renderSummary(facts, { seder = '', bySeder = true, perStudent = false }) {
  const t = facts.total;
  const head = `${seder ? `נוכחות ב${seder}` : 'נוכחות בסדרים'} — ${facts.scope}, ${rangeLabel(facts.from, facts.to)}.`;
  if (!t.denominator) return `${head} אין נתוני רישום לתקופה.`;
  const lines = [`${head} נרשמה נוכחות ב־${t.counted} מתוך ${t.denominator} רישומים (${pct(t.counted, t.denominator)}%). ${facts.rows.length} תלמידים.`];
  if (bySeder && facts.bySeder.length > 1) for (const b of facts.bySeder) lines.push(`${b.name}: ${b.counted} מתוך ${b.denominator} (${pct(b.counted, b.denominator)}%).`);
  if (perStudent) for (const r of facts.all) lines.push(r.denominator ? `${r.name}: ${r.counted} מתוך ${r.denominator} (${pct(r.counted, r.denominator)}%).` : `${r.name}: אין נתוני רישום לתקופה.`);
  // the calculation line, as under every report in the app (src/attendance.mjs, calcLine)
  if (facts.calcLine) lines.push(facts.calcLine);
  return lines.join('\n');
}

const COMPARE = { lt: (l, r) => l < r, lte: (l, r) => l <= r, gt: (l, r) => l > r, gte: (l, r) => l >= r, eq: (l, r) => l === r };
const COMPARE_WORD = { lt: 'פחות מ־', lte: 'עד ', gt: 'יותר מ־', gte: 'לפחות ', eq: '' };
/** the threshold list: exact counts are compared (never a rounded percent), sorted from the lowest (the old bot's attendancePercentageList_) */
export function renderThreshold(facts, { comparison, threshold, seder = '', texts }) {
  const num = r => r.counted;
  // "without absences": no absence that is not approved (an approved absence is never one, whatever the switch)
  const rows = facts.rows.filter(r => (comparison === 'no_absences' ? r.absent === 0 : COMPARE[comparison](100 * num(r), threshold * r.denominator)))
    .sort((a, b) => num(a) / a.denominator - num(b) / b.denominator || byName(a, b));
  const head = comparison === 'no_absences' ? `בלי חיסורים — ${rangeLabel(facts.from, facts.to)}`
    : `נוכחות של ${COMPARE_WORD[comparison]}${threshold}% — ${rangeLabel(facts.from, facts.to)}`;
  const header = `${head}${seder ? `\n${seder}` : ''}\n${facts.scope}\n${rows.length} מתוך ${facts.rows.length} תלמידים`;
  const line = (r, i) => {
    const n = num(r), rounded = pct(n, r.denominator);
    // a rounded percent that seems to contradict the request (59.6% "below 60%") is written as the request
    const label = comparison === 'no_absences' || COMPARE[comparison](rounded, threshold) ? `${rounded}%` : `${COMPARE_WORD[comparison]}${threshold}%`;
    return `${i + 1}. ${r.name} — ${n} מתוך ${r.denominator} (${label})`;
  };
  // the calculation line last, as under every report in the app (src/attendance.mjs, calcLine)
  const calc = facts.calcLine ? `\n${facts.calcLine}` : '';
  return { text: `${header}\n${rows.length ? rows.map(line).join('\n') : texts.emptyList}${calc}`, ids: rows.map(r => r.id), count: rows.length, title: head };
}

/**
 * the same students (of the last list) in another frame: a status per student for one seder on one day, or their percents
 * (with the percents, the calculation line last: calcLine, from periodFacts)
 */
export function renderFollowup({ rows, from, to, seder = '', day = null, previous = '', calcLine = '' }) {
  const head = `נוכחות — ${rangeLabel(from, to)}${seder ? `\n${seder}` : ''}\n${rows.length} תלמידים מהרשימה הקודמת${previous ? ` (${previous})` : ''}`;
  if (day) return `${head}\n${rows.map((r, i) => `${i + 1}. ${r.name} — ${r.word}`).join('\n')}`;
  return `${head}\n${rows.map((r, i) => `${i + 1}. ${r.name} — ${r.denominator ? `${r.counted} מתוך ${r.denominator} (${pct(r.counted, r.denominator)}%)` : 'אין נתוני רישום בתקופה'}`).join('\n')}${calcLine ? `\n${calcLine}` : ''}`;
}
export const CELL_WORD = { P: 'נוכח', L: 'איחור', R: 'באישור', A: 'נעדר', '-': 'לא התקיים רישום', p: 'לא התקיים רישום', l: 'לא התקיים רישום', S: 'מושהה', s: 'מושהה', C: 'הסדר בוטל', '.': '—' };

// ===== long answers in numbered parts =====
/**
 * Splits a long answer into SMS parts of at most `max` characters each, marker included ("[2/5] ..."), at line ends
 * (a list never loses a name in the middle), else at a space. null = more than maxParts (refused, never a partial list).
 * firstReserve leaves room in part 1 for the greeting.
 */
export function splitParts(text, { max = 1500, marker = '[{i}/{n}]', maxParts = 32, firstReserve = 0 } = {}) {
  const t = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (t.length + firstReserve <= max) return [t];
  const room = max - fill(marker, { i: maxParts, n: maxParts }).length - 1;
  const chunks = [];
  let cur = '';
  const limit = () => Math.max(40, room - (chunks.length ? 0 : firstReserve));
  const push = () => { const c = cur.replace(/^\n+|\n+$/g, ''); if (c) chunks.push(c); cur = ''; };
  for (let line of t.split('\n')) {
    while (line.length > limit()) {
      push();
      let cut = line.lastIndexOf(' ', limit());
      if (cut < limit() * 0.6) cut = limit();
      chunks.push(line.slice(0, cut));
      line = line.slice(cut).trimStart();
      if (chunks.length > maxParts) return null;
    }
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > limit()) { push(); cur = line; } else cur = next;
    if (chunks.length > maxParts) return null;
  }
  push();
  if (chunks.length > maxParts) return null;
  return chunks.map((c, i) => `${fill(marker, { i: i + 1, n: chunks.length })} ${c}`);
}

// ===== the conversation's memory (bot_log.ctx.memory) =====
/** what this answer leaves for follow-up questions: the students it touched, and the list it rendered (only what is new) */
export function nextMemory({ touched, list }) {
  const students = [...(touched ?? [])].slice(-20);
  if (!students.length && !list) return null;
  return { ...(students.length ? { students } : {}), ...(list ? { list } : {}) };
}

/**
 * The guide for the model: when to use which report and approval tool, and how to present the result. Plain text, no logic.
 * (The default of the staff channel's editable guide; until it is merged there it is added to the system text as its own section.)
 */
export const REPORTS_GUIDE = `- נוכחות של יום (כמה נכחו, איחרו, באישור, נעדרו, בלי רישום): attendance_day. בלי סדר: כל סדרי היום ותמונת היום כולו. הצג את השדה text כפי שהוא, או רק את החלק שנשאל.
- רשימת שמות (מי נעדר, מי איחר, מי באישור, מי לא נכח היום באף סדר): attendance_list. המערכת שולחת את הרשימה המלאה כפי שהיא, בחלקים ממוספרים אם היא ארוכה. אל תעתיק ממנה שמות, אל תקצר ואל תסכם אותה; לכל היותר משפט קצר אחד.
- סיכום תקופה לקבוצה או לכולם (אחוז כללי ולפי סדר): attendance_summary. הצג את השדה text כפי שהוא.
- רשימה לפי אחוז ("מי מתחת ל־60% החודש", "מי מעל 90%", "מי בלי חיסורים"): attendance_threshold_list. "נוכחות נמוכה" או "גבוהה" בלי מספר: בלי threshold (הסף שבהגדרות). יש אחוז אחד בלבד (אין "כולל אישורים").
- שאלת המשך על התלמידים של הרשימה האחרונה ("ומה איתם בחסידות ערב?", "רק אלה מקבוצת פרידמן", "כמה אחוז יש להם השבוע"): last_list. לפעולה על כולם ("תן לכולם אישור", "תשלח להם") קח את המזהים מ־last_list.
- תקופה שלא נאמרה בשאלה על אחוזים: מתחילת השנה. יום שלא נאמר בשאלה על נוכחות של יום: היום. תלמיד לפי מספר טלפון או מייל: find_students עם המספר או הכתובת.
- אישורים קיימים: approvals_of (עם המספר של כל אישור). שינוי, ביטול או החזרה של אישור קיים: propose_approval_update, propose_approval_cancel או propose_approval_restore עם המספרים. "האישורים שנתנו עכשיו": approvals_of עם mine=created (ובלי מספר: ברירת המחדל שבהגדרות), ואז העדכון עם כל המספרים, אף פעם לא רק הראשון.
- אישור חדש לכמה תלמידים באותו טווח: propose_approval אחד. טווחים או סדרים נפרדים: propose_approval עם approvals (קוד אחד לכולם).
- כשהכלי מחזיר שכבר קיים אישור המכסה את הבקשה: כתוב זאת בקצרה, בלי להציע אישור נוסף. אזהרה על אישור חופף כבר מופיעה בפרטים שנשלחים עם הקוד.
- "מה עשינו היום" ושאלות על הפעולות האחרונות בבוט: my_recent_actions ("בדוק מצב" ו"מה ממתין" הן פקודות קבועות ואינן מגיעות אליך).`;

/** the system text of this package: the guide, and the memory of the conversation (data, not rules) */
export async function reportsSystemText({ memory, nameOf, guide = REPORTS_GUIDE }) {
  const out = guide ? [`# דוחות, רשימות ואישורים\n${guide}`] : [];
  const lines = [];
  if (memory?.students?.length) {
    const named = [];
    for (const id of memory.students.slice(-12)) { const n = await nameOf(id).catch(() => null); if (n) named.push(`${n} (${id})`); }
    if (named.length) lines.push(`תלמידים שנזכרו: ${named.join(', ')}`);
  }
  if (memory?.list) lines.push(`הרשימה האחרונה: "${memory.list.title}" (${memory.list.count} תלמידים)`);
  if (lines.length) out.push(`# מהשיחה הקודמת\n${lines.join('\n')}`);
  return out.join('\n\n');
}

export { addDays };
