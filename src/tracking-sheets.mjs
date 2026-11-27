// רשימות מעקב: גיליונות Google. לכל רשימה גיליון קבוע אחד (כל התלמידים, העמודות הרגילות), וכמה גיליונות דינמיים שרוצים,
// כל אחד עם הגדרות משלו: רק חלק מהתלמידים (בחירה ביד, או כלל מהסינון המתקדם על תלמידי הרשימה), אילו עמודות, כמה ימים בלשונית היומית.
// שתי לשוניות: "סיכום" (שורה לכל תלמיד) ו"יומי" (הימים האחרונים, סדר־סדר).
//
// מתעדכן לבד, בזהירות עם המכסות של Google (כמו הגיליון החי):
//   כל שינוי במערכת (רישום, אישור) מזוהה ביומן השינויים, וכמה עשרות שניות אחרי השינוי האחרון עוברים על הגיליונות.
//   לכל גיליון מחושבת חתימה של התוכן, ונכתב רק גיליון שהתוכן שלו השתנה: בקשת batchUpdate אחת לגיליון, עם מרווח בין גיליון לגיליון.
//   שינוי ברשימה עצמה (תלמיד נוסף, הגדרות) נכתב תוך שניות. פעם בלילה: כתיבה מלאה של כולם. אחרי תקלה מ־Google: הפסקה של עשר דקות.
// העיצוב נכתב עם התאים עצמם (צבע לכל משבצת), ולכן כל כתיבה מחליפה את הגיליון כולו בלי שכללי עיצוב יצטברו.
import crypto from 'node:crypto';
import { audit, getSetting, loadPrincipal, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { studentsInScope, attendanceReport } from './staff.mjs';
import { matchStudents } from './filters.mjs';
import { recordFault } from './faults.mjs';
import { createGoogleApi } from './sheets.mjs';
import { loadToken } from './integrations/google.mjs';
import { localDate, addDays, hebrewDate } from './schedule.mjs';
import { formatPhone } from './phones.mjs';
import { weekRange, monthRange, hebrewDate as hebrewDateShort } from '../public/hebrew.mjs';
const hebrewShort = d => hebrewDateShort(d, { style: 'short' });
import { normalizeFilter, describeFilter, flatRules } from '../public/filter-core.mjs';
import { cleanSheetSettings, SHEET_COLUMNS, DEFAULT_COLUMNS, SINCE_COLUMNS } from '../public/tracking-shared.mjs';
import { dayInfo, dayPhrase } from './tracking-core.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
export const TAB_SUMMARY = 'סיכום';
export const TAB_DAILY = 'יומי';
const HEAD_ROWS = 3;            // שורה 1: כותרת · 2: עדכון והסבר · 3: שמות העמודות · 4: התלמיד הראשון
const DAILY_HEAD = 4;           // ביומי: כותרת · הסבר · יום · סדר

const rgb = hex => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });
const C = { text: rgb('#202124'), note: rgb('#5f6368'), faint: rgb('#9aa0a6'), head: rgb('#eef1ec'), white: rgb('#ffffff'), band: rgb('#f8f9fa'),
  green: rgb('#e6f4ea'), greenText: rgb('#188038'), yellow: rgb('#fef7e0'), amberText: rgb('#b06000'), red: rgb('#fce8e6'), redText: rgb('#c5221f'), blue: rgb('#e8f0fe'), blueText: rgb('#1967d2') };
const quote = s => String(s ?? '').replace(/"/g, '""');
const BASE = { verticalAlignment: 'MIDDLE', horizontalAlignment: 'CENTER', wrapStrategy: 'CLIP', textFormat: { fontSize: 10, foregroundColor: C.text } };
const fmt = (extra = {}) => ({ ...BASE, ...extra, textFormat: { ...BASE.textFormat, ...(extra.textFormat ?? {}) } });
const str = (v, f = {}) => ({ userEnteredValue: { stringValue: String(v ?? '') }, userEnteredFormat: fmt(f) });
const num = (v, f = {}) => ({ userEnteredValue: { numberValue: v }, userEnteredFormat: fmt(f) });
const link = (url, text, f = {}) => ({ userEnteredValue: { formulaValue: `=HYPERLINK("${quote(url)}","${quote(text)}")` }, userEnteredFormat: fmt({ horizontalAlignment: 'RIGHT', textFormat: { bold: true }, ...f }) });
const tone = ratio => (ratio == null ? {} : ratio > 0.7 ? { backgroundColor: C.green } : ratio > 0.4 ? { backgroundColor: C.yellow } : { backgroundColor: C.red });
const pctCell = s => (s?.actual == null ? str('—', { textFormat: { foregroundColor: C.faint } }) : num(Math.round(s.actual * 1000) / 1000, { numberFormat: { type: 'PERCENT', pattern: '0%' }, ...tone(s.actual) }));
const DAILY_SYMBOL = { P: ['V', { textFormat: { foregroundColor: C.greenText } }], A: ['X', { backgroundColor: C.red, textFormat: { foregroundColor: C.redText } }],
  R: ['ר', { backgroundColor: C.blue, textFormat: { foregroundColor: C.blueText } }], '-': ['—', { textFormat: { foregroundColor: C.faint } }], S: ['מושהה', { textFormat: { foregroundColor: C.faint } }],
  s: ['מושהה', { textFormat: { foregroundColor: C.faint } }], '.': ['·', { textFormat: { foregroundColor: C.faint } }], C: ['בוטל', { textFormat: { foregroundColor: C.faint } }], p: ['—', { textFormat: { foregroundColor: C.faint } }], l: ['—', { textFormat: { foregroundColor: C.faint } }] };
const dailyCell = (code, minutes, approved = false) => {
  // round 22: a late seder with an approval shows both ("ר44"), so it is read neither as absent nor as late without permission
  if (code === 'L' && approved) return str(minutes != null ? `ר${minutes}` : 'ר איחור', { backgroundColor: C.yellow, textFormat: { foregroundColor: C.blueText } });
  if (code === 'L') return minutes != null ? num(minutes, { backgroundColor: C.yellow, textFormat: { foregroundColor: C.amberText } }) : str('איחור', { backgroundColor: C.yellow, textFormat: { foregroundColor: C.amberText } });
  const [v, f] = DAILY_SYMBOL[code] ?? ['', {}];
  return str(v, f);
};
const hash = v => crypto.createHash('sha1').update(JSON.stringify(v)).digest('base64url').slice(0, 16);
const shortDay = iso => hebrewDate(iso).replace(/ תש\S+$/, '');
const WD = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

/** רצף החיסורים עד היום (כמו בסינון): חיסורים מהסוף, עד נוכחות, איחור או אישור */
function streakOf(st) {
  let n = 0;
  for (let i = (st?.cells?.length ?? 0) - 1; i >= 0; i--) { const c = st.cells[i]; if (c === 'A') n++; else if (c === 'P' || c === 'L' || c === 'R') break; }
  return n;
}

/**
 * התוכן של גיליון: מי בשורות, מה בעמודות, ושתי הלשוניות כמשבצות מוכנות.
 * @returns {Promise<{ summary: any[][], daily: any[][], merges: any[], widths: any, students: number, hash: string } | null>}
 */
export async function sheetModel(db, { list, sheet, now = new Date(), baseUrl = 'https://rishum.school.example' }) {
  const principal = await loadPrincipal(db, list.owner_id);
  if (!principal || !can(principal, 'students.view_full')) return null;
  const settings = cleanSheetSettings(sheet.settings, sheet.kind, normalizeFilter);
  const today = localDate(now);
  const yearStart = await getSetting(db, 'report_start', '2026-10-12');
  const members = new Map((await db.query('SELECT student_id, note FROM tracking_members WHERE list_id = $1', [list.id])).rows.map(r => [r.student_id, r.note]));
  const scope = (await studentsInScope(db, principal)).filter(s => members.has(s.id) && s.status !== 'left');
  let chosen = settings.students ? scope.filter(s => settings.students.includes(s.id)) : scope;
  if (settings.filter) {
    const smartOk = can(principal, 'smart.view') || !flatRules(settings.filter).some(r => r.field.startsWith('smart'));
    const hit = smartOk ? await matchStudents(db, principal, settings.filter, { students: chosen, today }) : new Set();
    chosen = chosen.filter(s => hit?.has(s.id));
  }
  const ids = chosen.map(s => s.id);
  const rep = await attendanceReport(db, principal, { from: yearStart <= today ? yearStart : today, to: today, studentIds: ids });
  const byId = new Map(rep.students.map(s => [s.id, s]));
  // round 21: "since <date>" (the user: since 12 Kislev instead of since 1 Cheshvan), from a report of its own that starts on the date
  const since = settings.since && settings.columns.some(k => SINCE_COLUMNS.has(k)) ? settings.since : null;
  const repSince = since && since <= today ? await attendanceReport(db, principal, { from: since, to: today, studentIds: ids }) : null;
  const sinceById = new Map((repSince?.students ?? []).map(s => [s.id, s]));
  const sinceLabel = since ? `מאז ${hebrewShort(since)}` : '';
  const names = displayNames(chosen);
  const idxIn = (a, b) => rep.slots.map((sl, i) => (sl.date >= a && sl.date <= b ? i : -1)).filter(i => i >= 0);
  const [ws] = weekRange(today);
  const ranges = { today: [today, today], week: [ws, today], lastweek: [addDays(ws, -7), addDays(ws, -1)], month: [monthRange(today)[0], today], days30: [addDays(today, -29), today], year: [yearStart, today] };
  const idx = Object.fromEntries(Object.entries(ranges).map(([k, [a, b]]) => [k, idxIn(a, b)]));
  const dates14 = Array.from({ length: 14 }, (_, i) => addDays(today, -i));
  const dayIdx = new Map(dates14.map(d => [d, idxIn(d, d)]));
  const otherLists = settings.columns.includes('lists') ? (await db.query(`SELECT m.student_id, l.title FROM tracking_members m JOIN tracking_lists l ON l.id = m.list_id
    WHERE m.student_id = ANY($1) AND l.id <> $2 AND (l.owner_id = $3 OR l.shares @> $4::jsonb)`, [ids, list.id, list.owner_id, JSON.stringify([{ userId: list.owner_id }])])).rows : [];
  const listsOf = new Map();
  for (const r of otherLists) { if (!listsOf.has(r.student_id)) listsOf.set(r.student_id, []); listsOf.get(r.student_id).push(r.title); }
  const buckets = rep.buckets ?? [];

  const rows = chosen.map(s => {
    const st = byId.get(s.id);
    const info = k => dayInfo(st, rep.slots, idx[k], rep.rules);
    const todayInfo = info('today');
    return { s, st, name: names.get(s.id) ?? `${s.last_name} ${s.first_name}`, todayInfo, week: info('week').summary, lastweek: info('lastweek').summary, month: info('month').summary, days30: info('days30').summary,
      year: st?.overall ?? info('year').summary, streak: streakOf(st), absentDays: dates14.filter(d => dayInfo(st, rep.slots, dayIdx.get(d), rep.rules).allDayAbsent).length };
  });
  const weak = r => (r.year?.actual ?? 2);
  rows.sort((a, b) => (settings.sort === 'worst' ? weak(a) - weak(b) : settings.sort === 'group' ? String(a.s.group_name ?? '').localeCompare(String(b.s.group_name ?? ''), 'he') : 0) || a.name.localeCompare(b.name, 'he'));

  // ===== לשונית הסיכום =====
  const sinceBuckets = repSince?.buckets ?? buckets;
  const cols = settings.columns.flatMap(k => (k === 'sedarim' ? buckets.map(b => ({ key: `b:${b.id}`, label: b.shortName ?? b.name, bucket: b.id }))
    : k === 'sinceSedarim' ? sinceBuckets.map(b => ({ key: `s:${b.id}`, label: `${b.shortName ?? b.name} (${sinceLabel})`, bucket: b.id }))
      : k === 'since' ? [{ key: k, label: sinceLabel }] : [{ key: k, label: SHEET_COLUMNS.find(c => c[0] === k)?.[1] ?? k }]));
  const cardUrl = id => `${baseUrl}/student/${encodeURIComponent(id)}/attendance`;
  const todayCell = i => {
    if (!i.held) return str('—', { textFormat: { foregroundColor: C.faint } });
    const f = i.attended === i.held ? { backgroundColor: C.green } : i.allDayAbsent ? { backgroundColor: C.red } : i.approved === i.held ? { backgroundColor: C.blue } : { backgroundColor: C.yellow };
    return { ...str(`${i.attended}/${i.held}`, f), note: dayPhrase(i, 'היום') };
  };
  const cellOf = (key, r) => {
    switch (key) {
      case 'yeshiva': return str(r.s.yeshiva_name ?? '');
      case 'group': return str(r.s.group_name ?? '');
      case 'today': return todayCell(r.todayInfo);
      case 'week': case 'lastweek': case 'month': case 'days30': case 'year': return pctCell(r[key]);
      case 'streak': return r.streak ? num(r.streak, r.streak >= 3 ? { backgroundColor: C.red, textFormat: { foregroundColor: C.redText, bold: true } } : {}) : str('');
      case 'absentDays': return r.absentDays ? num(r.absentDays, r.absentDays >= 2 ? { backgroundColor: C.red } : {}) : str('');
      case 'note': return str(members.get(r.s.id) ?? '', { horizontalAlignment: 'RIGHT', wrapStrategy: 'WRAP' });
      case 'lists': return str((listsOf.get(r.s.id) ?? []).join(', '), { horizontalAlignment: 'RIGHT' });
      case 'phone': return str(r.s.phone ? formatPhone(r.s.phone) : '');
      case 'since': return repSince ? pctCell(sinceById.get(r.s.id)?.overall) : str('—', { textFormat: { foregroundColor: C.faint } });
      default:
        if (key.startsWith('b:')) return pctCell(r.st?.byBucket?.[key.slice(2)]);
        if (key.startsWith('s:')) return repSince ? pctCell(sinceById.get(r.s.id)?.byBucket?.[key.slice(2)]) : str('—', { textFormat: { foregroundColor: C.faint } });
        return str('');
    }
  };
  const width = 1 + cols.length;
  const blank = n => Array.from({ length: n }, () => str(''));
  const title = sheet.kind === 'fixed' ? `מעקב: ${list.title}` : `${sheet.title}`;
  const explain = [sheet.kind === 'fixed' ? 'כל התלמידים ברשימה' : settings.students ? 'תלמידים שנבחרו מהרשימה' : 'כל התלמידים ברשימה',
    settings.filter ? `רק מי שמתאים לכלל: ${describeFilter(settings.filter)}` : null, `${rows.length} תלמידים`, 'אחוזים לפי כללי המערכת · לחיצה על שם פותחת את הכרטיס'].filter(Boolean).join(' · ');
  // העמודה הראשונה קפואה, ו־Google לא ממזג תאים מעבר לקו ההקפאה: הכותרת בעמודה הראשונה (נשברת לשורות), וההסבר ממוזג מהעמודה השנייה
  const TITLE = { horizontalAlignment: 'RIGHT', verticalAlignment: 'TOP', wrapStrategy: 'WRAP', textFormat: { bold: true, fontSize: 11 } };
  const NOTE = { horizontalAlignment: 'RIGHT', verticalAlignment: 'TOP', wrapStrategy: 'WRAP', textFormat: { fontSize: 9, foregroundColor: C.note } };
  const summary = [
    [str(title, TITLE), ...(width > 1 ? [str(explain, NOTE), ...blank(width - 2)] : [])],
    // the calculation line (src/attendance.mjs, calcLine), as in every staff report
    [str('', NOTE), ...(width > 1 ? [str(rep.calcLine ?? '', NOTE), ...blank(width - 2)] : [])],
    [str('תלמיד', { backgroundColor: C.head, textFormat: { bold: true }, wrapStrategy: 'WRAP' }), ...cols.map(c => str(c.label, { backgroundColor: C.head, textFormat: { bold: true }, wrapStrategy: 'WRAP' }))],
    ...rows.map((r, n) => [link(cardUrl(r.s.id), r.name, n % 2 ? { backgroundColor: C.band } : {}), ...cols.map(c => cellOf(c.key, r))]),
  ];
  if (!rows.length) summary.push([str('אין כרגע תלמידים שמתאימים להגדרות של הגיליון', { horizontalAlignment: 'RIGHT', textFormat: { foregroundColor: C.note } }), ...blank(Math.max(0, width - 1))]);

  // ===== הלשונית היומית: הימים האחרונים, סדר־סדר =====
  const from = addDays(today, -(Math.max(1, settings.days) - 1));
  const dslots = settings.days ? rep.slots.map((sl, i) => ({ ...sl, i })).filter(sl => sl.date >= from) : [];
  const dailyWidth = 1 + dslots.length;
  const dayGroups = [];
  for (const [k, sl] of dslots.entries()) { if (!dayGroups.length || dayGroups.at(-1).date !== sl.date) dayGroups.push({ date: sl.date, start: k, count: 0 }); dayGroups.at(-1).count++; }
  const daily = settings.days ? [
    [str(`${title} · רישום יומי`, TITLE), ...(dailyWidth > 1 ? [str('V נוכח · X חסר · מספר = דקות איחור · ר אישור · — לא התקיים רישום', NOTE), ...blank(dailyWidth - 2)] : [])],
    [str(`${settings.days} הימים האחרונים`, NOTE), ...blank(Math.max(0, dailyWidth - 1))],
    [str('', { backgroundColor: C.head }), ...dslots.map((sl, k) => str(dayGroups.find(g => g.start === k) ? `${WD[new Date(`${sl.date}T12:00:00Z`).getUTCDay()]} ${shortDay(sl.date)}` : '', { backgroundColor: C.head, textFormat: { bold: true, fontSize: 9 } }))],
    [str('תלמיד', { backgroundColor: C.head, textFormat: { bold: true } }), ...dslots.map(sl => str(sl.shortName ?? sl.name, { backgroundColor: C.head, textFormat: { fontSize: 9 }, wrapStrategy: 'WRAP' }))],
    ...rows.map((r, n) => [link(cardUrl(r.s.id), r.name, n % 2 ? { backgroundColor: C.band } : {}), ...dslots.map(sl => dailyCell(r.st?.cells?.[sl.i] ?? '', r.st?.minutes?.[sl.i] ?? null, !!r.st?.approved?.[sl.i]))]),
  ] : [[str('בגיליון הזה בחרו בלי לשונית יומית (0 ימים).', { horizontalAlignment: 'RIGHT', textFormat: { foregroundColor: C.note } })]];
  const merges = dayGroups.filter(g => g.count > 1).map(g => ({ row: 2, c0: 1 + g.start, c1: 1 + g.start + g.count }));
  const out = { summary, daily, merges, widths: { summary: [150, ...cols.map(c => (c.key === 'note' ? 220 : c.key === 'lists' ? 180 : c.key === 'phone' ? 120 : c.key === 'yeshiva' || c.key === 'group' ? 110 : c.key === 'since' || c.key.startsWith('s:') ? 96 : 72))], daily: [150, ...dslots.map(() => 34)] },
    students: rows.length, ids: rows.map(r => r.s.id) };
  out.hash = hash([out.summary, out.daily, out.merges, out.widths]);
  // שורת העדכון לא נכנסת לחתימה (אחרת כל גיליון היה נכתב בכל פעם)
  summary[1][0] = str(`נכון ל${hebrewDate(today)}, ${new Intl.DateTimeFormat('he-IL', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(now)}`, NOTE);
  return out;
}

/** כל הבקשות של כתיבה אחת: שתי הלשוניות מחדש (ערכים, עיצוב, הערות), באותה batchUpdate */
export function writeRequests(m, gids) {
  const req = [];
  for (const [tab, gid, grid, frozenRows] of [[TAB_SUMMARY, gids.summary, m.summary, HEAD_ROWS], [TAB_DAILY, gids.daily, m.daily, m.daily.length > 1 ? DAILY_HEAD : 0]]) {
    const width = Math.max(...grid.map(r => r.length), 1);
    req.push({ updateSheetProperties: { properties: { sheetId: gid, rightToLeft: true, gridProperties: { rowCount: Math.max(grid.length + 10, 30), columnCount: Math.max(width + 2, 8), frozenRowCount: Math.min(frozenRows, grid.length), frozenColumnCount: 1 } },
      fields: 'rightToLeft,gridProperties(rowCount,columnCount,frozenRowCount,frozenColumnCount)' } });
    req.push({ unmergeCells: { range: { sheetId: gid } } });
    req.push({ updateCells: { range: { sheetId: gid }, fields: 'userEnteredValue,userEnteredFormat,note' } });     // ניקוי מלא
    req.push({ updateCells: { start: { sheetId: gid, rowIndex: 0, columnIndex: 0 }, rows: grid.map(values => ({ values })), fields: 'userEnteredValue,userEnteredFormat,note' } });
    // מיזוג רק מימין לעמודה הקפואה (Google דוחה מיזוג שחוצה את קו ההקפאה)
    if (width >= 3) req.push({ mergeCells: { range: { sheetId: gid, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 1, endColumnIndex: Math.min(width, 12) }, mergeType: 'MERGE_ALL' } });
    // the calculation line in the second row of the summary, across the same columns
    if (tab === TAB_SUMMARY && width >= 3) req.push({ mergeCells: { range: { sheetId: gid, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 1, endColumnIndex: Math.min(width, 12) }, mergeType: 'MERGE_ALL' } });
    if (tab === TAB_DAILY) for (const g of m.merges) req.push({ mergeCells: { range: { sheetId: gid, startRowIndex: g.row, endRowIndex: g.row + 1, startColumnIndex: g.c0, endColumnIndex: g.c1 }, mergeType: 'MERGE_ALL' } });
    const widths = tab === TAB_SUMMARY ? m.widths.summary : m.widths.daily;
    // רוחב העמודות: בקשה אחת לכל רצף של עמודות באותו רוחב
    for (let i = 0; i < widths.length;) {
      let j = i;
      while (j + 1 < widths.length && widths[j + 1] === widths[i]) j++;
      req.push({ updateDimensionProperties: { range: { sheetId: gid, dimension: 'COLUMNS', startIndex: i, endIndex: j + 1 }, properties: { pixelSize: widths[i] }, fields: 'pixelSize' } });
      i = j + 1;
    }
    req.push({ updateDimensionProperties: { range: { sheetId: gid, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 46 }, fields: 'pixelSize' } });
    req.push({ updateDimensionProperties: { range: { sheetId: gid, dimension: 'ROWS', startIndex: 1, endIndex: 2 }, properties: { pixelSize: 32 }, fields: 'pixelSize' } });
  }
  return req;
}

/**
 * @param {{ db: any, demo?: boolean, api?: Function, tokenOf?: Function, account?: string, baseUrl?: string, now?: () => Date, routes?: any,
 *           getList: Function, debounceMs?: number, maxWaitMs?: number, listDebounceMs?: number, watchMs?: number, gapMs?: number }} deps
 */
export function trackingSheets({ db, demo = false, api = token => createGoogleApi(token), tokenOf = loadToken, account = 'hanhala', baseUrl = process.env.PUBLIC_URL || 'https://rishum.school.example',
  now = () => new Date(), routes = null, getList, debounceMs = 60_000, maxWaitMs = 180_000, listDebounceMs = 5000, watchMs = 15_000, gapMs = 1200 }) {
  const mem = { pausedUntil: 0, lastFault: 0, seq: null, timer: null, firstAt: 0, listTimer: null, dirtyLists: new Set(), lastFull: '' };
  let chain = Promise.resolve();
  const exclusive = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function client() {
    if (demo) return null;
    const token = await tokenOf(account);
    if (!token) throw fail(409, 'חשבון Google של ההנהלה עדיין לא חובר (ניהול ← חיבורים).');
    if (!/auth\/drive(\.file)?(\s|$)/.test(`${token.scopes ?? ''} `)) throw fail(409, 'לחיבור של חשבון Google אין עדיין הרשאה ליצור גיליונות. צריך לחבר אותו מחדש פעם אחת (ניהול ← חיבורים).');
    return api(token);
  }

  const shape = r => ({ id: r.id, listId: Number(r.list_id), kind: r.kind, title: r.title, url: r.url, settings: cleanSheetSettings(r.settings, r.kind, normalizeFilter), lastSync: r.state?.lastSync ?? null,
    lastError: r.state?.lastError ?? null, students: r.state?.students ?? null, createdAt: r.created_at ? new Date(r.created_at).toISOString() : null, demo: !!r.state?.demo });
  const listRow = async id => (await db.query('SELECT * FROM tracking_lists WHERE id = $1', [id])).rows[0] ?? null;

  /** כתיבה של גיליון אחד, אם התוכן השתנה (או force) */
  async function writeOne(row, { force = false, call = undefined } = {}) {
    const list = await listRow(row.list_id);
    if (!list) return { skipped: 'no list' };
    const m = await sheetModel(db, { list, sheet: row, now: now(), baseUrl });
    if (!m) return { skipped: 'owner' };
    const state = row.state ?? {};
    if (!force && state.hash === m.hash) return { same: true };
    if (!demo) {
      const c = call ?? await client();
      await c('POST', `${SHEETS}/${encodeURIComponent(row.id)}:batchUpdate`, { requests: writeRequests(m, row.gids ?? { summary: 0, daily: 1 }) });
    }
    const next = { ...state, hash: m.hash, lastSync: now().toISOString(), lastError: null, students: m.students, ...(demo ? { demo: true } : {}) };
    await db.query('UPDATE tracking_sheets SET state = $2 WHERE id = $1', [row.id, JSON.stringify(next)]);
    row.state = next;
    return { wrote: true, students: m.students };
  }

  /**
   * מעבר על הגיליונות: רק מה שהשתנה נכתב. onlyLists: רק הגיליונות של הרשימות האלה. force: הכל (הכתיבה הלילית, "עדכון עכשיו").
   * מחזיר כמה נכתבו. תקלה מ־Google עוצרת את המעבר לעשר דקות.
   */
  async function pass({ force = false, onlyLists = null, onlyIds = null } = {}) {
    if (!force && Date.now() < mem.pausedUntil) return { paused: true };
    const rows = (await db.query('SELECT * FROM tracking_sheets ORDER BY created_at')).rows
      .filter(r => (!onlyLists || onlyLists.has(Number(r.list_id))) && (!onlyIds || onlyIds.includes(r.id)));
    if (!rows.length) return { wrote: 0 };
    let call = null, wrote = 0;
    for (const row of rows) {
      try {
        if (!demo && !call) call = await client();
        const r = await writeOne(row, { force, call });
        if (r.wrote) { wrote++; if (!demo && gapMs) await sleep(gapMs); }
      } catch (error) {
        const state = { ...(row.state ?? {}), lastError: String(error.message).slice(0, 300), lastErrorAt: now().toISOString() };
        await db.query('UPDATE tracking_sheets SET state = $2 WHERE id = $1', [row.id, JSON.stringify(state)]).catch(() => {});
        mem.pausedUntil = Date.now() + 10 * 60_000;
        if (Date.now() - mem.lastFault > 60 * 60_000) {
          mem.lastFault = Date.now();
          await recordFault(db, { kind: 'sheet', severity: 'warn', summary: `גיליון של רשימת מעקב לא התעדכן: ${error.message}`, details: { sheet: row.id, list: Number(row.list_id) } }).catch(() => {});
        }
        if (onlyIds) throw error;
        break;
      }
    }
    return { wrote };
  }
  const run = opts => exclusive(() => pass(opts));

  /** שינוי ברשימה (תלמידים, הגדרות): הגיליונות שלה נכתבים תוך כמה שניות */
  async function noteListChange(listId) {
    if (!(await db.query('SELECT 1 FROM tracking_sheets WHERE list_id = $1 LIMIT 1', [Number(listId)])).rows.length) return;
    mem.dirtyLists.add(Number(listId));
    clearTimeout(mem.listTimer);
    mem.listTimer = setTimeout(() => {
      const lists = new Set(mem.dirtyLists); mem.dirtyLists.clear(); mem.listTimer = null;
      run({ onlyLists: lists }).catch(error => console.error('tracking sheets', error.message));
    }, listDebounceMs);
    mem.listTimer.unref?.();
  }
  /** שינוי במערכת (רישום, אישור): מעבר על הכל אחרי שקט של debounceMs, ולכל היותר maxWaitMs מהשינוי הראשון */
  function noteChange() {
    const t = Date.now();
    if (!mem.firstAt) mem.firstAt = t;
    clearTimeout(mem.timer);
    mem.timer = setTimeout(() => { mem.timer = null; mem.firstAt = 0; run({}).catch(error => console.error('tracking sheets', error.message)); }, Math.max(0, Math.min(debounceMs, mem.firstAt + maxWaitMs - t)));
    mem.timer.unref?.();
  }
  async function watchOnce() {
    const cur = Number((await db.query('SELECT COALESCE(max(seq), 0) AS m FROM change_log')).rows[0].m);
    if (mem.seq == null) { mem.seq = cur; return false; }
    if (cur === mem.seq) return false;
    mem.seq = cur;
    noteChange();
    return true;
  }
  async function idle() { while (mem.timer || mem.listTimer) await sleep(5); await chain; }

  // ===== יצירה =====
  async function create(me, list, { kind, title, settings }) {
    const clean = cleanSheetSettings(settings, kind, normalizeFilter);
    const name = String(title ?? '').trim().slice(0, 150) || (kind === 'fixed' ? `מעקב: ${list.title}` : `${list.title}: גיליון דינמי`);
    let id, url, gids;
    if (demo) {
      // בהדגמה אין Google: הגיליון נרשם דרך הייצוא המדומה, כדי שהקישור והשיתוף יעבדו במסך
      const made = await routes['POST /api/export/sheets']({ me, body: { title: name, columns: [{ header: 'תלמיד' }], rows: [] } });
      ({ id, url } = made);
      gids = { summary: 0, daily: 1 };
    } else {
      const call = await client();
      const created = await call('POST', SHEETS, { properties: { title: name, locale: 'iw_IL', timeZone: 'America/New_York' },
        sheets: [TAB_SUMMARY, TAB_DAILY].map((t, i) => ({ properties: { title: t, index: i, rightToLeft: true, tabColor: i ? C.blueText : C.greenText, gridProperties: { rowCount: 50, columnCount: 20, frozenRowCount: 3, frozenColumnCount: 1 } } })) });
      id = created.spreadsheetId;
      url = created.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${id}/edit`;
      gids = Object.fromEntries([['summary', TAB_SUMMARY], ['daily', TAB_DAILY]].map(([k, t]) => [k, created.sheets.find(s => s.properties.title === t)?.properties.sheetId ?? 0]));
      // מי שהרשימה שלו (ומי שיצר) מקבל גישת צפייה, בלי מייל. אפשר לשנות במסך השיתוף.
      const emails = (await db.query('SELECT DISTINCT email FROM users WHERE id = ANY($1) AND email IS NOT NULL', [[list.owner_id, me.id]])).rows.map(r => r.email);
      for (const emailAddress of emails) await call('POST', `${DRIVE}/${encodeURIComponent(id)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`, { type: 'user', role: 'reader', emailAddress }).catch(() => {});
    }
    await db.query('INSERT INTO tracking_sheets (id, list_id, kind, title, url, settings, gids, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, list.id, kind, name, url, JSON.stringify(clean), JSON.stringify(gids), me.id]);
    await db.query(`INSERT INTO shared_sheets (id, title, url, kind, created_by) VALUES ($1,$2,$3,'tracking',$4)
      ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, kind = 'tracking', created_by = EXCLUDED.created_by`, [id, name, url, list.owner_id]);
    await audit(db, { userId: me.id, action: 'tracking.sheet.create', entity: 'tracking_list', entityId: String(list.id), after: { kind, sheet: id } });
    const row = (await db.query('SELECT * FROM tracking_sheets WHERE id = $1', [id])).rows[0];
    await exclusive(() => writeOne(row, { force: true })).catch(async error => {
      await db.query('UPDATE tracking_sheets SET state = $2 WHERE id = $1', [id, JSON.stringify({ lastError: String(error.message).slice(0, 300) })]);
    });
    return shape((await db.query('SELECT * FROM tracking_sheets WHERE id = $1', [id])).rows[0]);
  }

  const sheetOf = async (me, id, { edit = true } = {}) => {
    const row = (await db.query('SELECT * FROM tracking_sheets WHERE id = $1', [String(id ?? '')])).rows[0];
    if (!row) throw fail(404, 'הגיליון לא נמצא');
    const list = await getList(me, row.list_id, { edit });
    return { row, list };
  };
  const needExport = me => { if (!can(me, 'export')) throw fail(403, 'אין הרשאה לייצוא לגיליונות'); };

  const routesOut = {
    /** גיליון חדש לרשימה: kind = fixed (אחד לרשימה) או dynamic (עם הגדרות) */
    'POST /api/tracking/sheets/create': async ({ me, body }) => {
      const list = await getList(me, body.listId, { edit: true });
      needExport(me);
      const kind = body.kind === 'fixed' ? 'fixed' : 'dynamic';
      if (kind === 'fixed' && (await db.query("SELECT 1 FROM tracking_sheets WHERE list_id = $1 AND kind = 'fixed'", [list.id])).rows.length) throw fail(409, 'לרשימה הזו כבר יש גיליון קבוע');
      if ((await db.query('SELECT count(*)::int AS n FROM tracking_sheets WHERE list_id = $1', [list.id])).rows[0].n >= 12) throw fail(400, 'אפשר עד 12 גיליונות לרשימה');
      if (body.settings?.filter && !can(me, 'smart.view') && flatRules(normalizeFilter(body.settings.filter)).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
      return { ok: true, sheet: await create(me, list, { kind, title: body.title, settings: body.settings }) };
    },
    'POST /api/tracking/sheets/update': async ({ me, body }) => {
      const { row, list } = await sheetOf(me, body.id);
      needExport(me);
      const title = body.title !== undefined ? String(body.title).trim().slice(0, 150) || row.title : row.title;
      const settings = row.kind === 'fixed' ? row.settings : cleanSheetSettings(body.settings ?? row.settings, 'dynamic', normalizeFilter);
      if (settings.filter && !can(me, 'smart.view') && flatRules(settings.filter).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
      await db.query('UPDATE tracking_sheets SET title = $2, settings = $3 WHERE id = $1', [row.id, title, JSON.stringify(settings)]);
      await db.query('UPDATE shared_sheets SET title = $2 WHERE id = $1', [row.id, title]);
      if (title !== row.title && !demo) {
        const call = await client().catch(() => null);
        await call?.('POST', `${SHEETS}/${encodeURIComponent(row.id)}:batchUpdate`, { requests: [{ updateSpreadsheetProperties: { properties: { title }, fields: 'title' } }] }).catch(() => {});
      }
      await audit(db, { userId: me.id, action: 'tracking.sheet.update', entity: 'tracking_list', entityId: String(list.id), after: { sheet: row.id } });
      const r = await run({ onlyIds: [row.id], force: true }).catch(error => ({ error: error.message }));
      return { ok: true, ...(r.error ? { warning: r.error } : {}), sheet: shape((await db.query('SELECT * FROM tracking_sheets WHERE id = $1', [row.id])).rows[0]) };
    },
    /** "עדכון עכשיו": כתיבה מלאה של הגיליון */
    'POST /api/tracking/sheets/sync': async ({ me, body }) => {
      const { row } = await sheetOf(me, body.id, { edit: false });
      await run({ onlyIds: [row.id], force: true });
      return { ok: true, sheet: shape((await db.query('SELECT * FROM tracking_sheets WHERE id = $1', [row.id])).rows[0]) };
    },
    /** הפסקת העדכון: הקובץ נשאר ב־Drive של ההנהלה, אבל המערכת כבר לא כותבת אליו ולא מציגה אותו */
    'POST /api/tracking/sheets/delete': async ({ me, body }) => {
      const { row, list } = await sheetOf(me, body.id);
      await db.query('DELETE FROM tracking_sheets WHERE id = $1', [row.id]);
      await db.query('UPDATE shared_sheets SET archived_at = now() WHERE id = $1', [row.id]);
      await audit(db, { userId: me.id, action: 'tracking.sheet.delete', entity: 'tracking_list', entityId: String(list.id), after: { sheet: row.id } });
      return { ok: true };
    },
    /** מה בגיליון עכשיו (לשונית הסיכום, כטקסט): תצוגה מקדימה במסך, גם בלי Google */
    'GET /api/tracking/sheets/preview': async ({ me, url }) => {
      const { row, list } = await sheetOf(me, url.searchParams.get('id'), { edit: false });
      const m = await sheetModel(db, { list, sheet: row, now: now(), baseUrl });
      if (!m) return { rows: [], students: 0 };
      const text = c => { const v = c.userEnteredValue ?? {}; return v.stringValue ?? (v.numberValue != null ? (c.userEnteredFormat?.numberFormat?.type === 'PERCENT' ? `${Math.round(v.numberValue * 100)}%` : String(v.numberValue)) : v.formulaValue ? /","(.*)"\)$/.exec(v.formulaValue)?.[1] ?? '' : ''); };
      return { header: m.summary[2].map(text), rows: m.summary.slice(3, 203).map(r => r.map(text)), students: m.students };
    },
  };

  /** הפעלה ברקע (רק בשרת האמיתי): יומן השינויים כל watchMs, וכתיבה מלאה פעם בלילה אחרי 01:00 */
  function start() {
    const loops = [];
    const every = (ms, fn) => { const t = setInterval(() => { fn().catch(error => console.error('tracking sheets', error.message)); }, ms); t.unref?.(); loops.push(t); };
    every(watchMs, async () => { if (Date.now() >= mem.pausedUntil) await watchOnce(); });
    every(5 * 60_000, async () => {
      const day = localDate(now());
      const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(now()));
      if (day !== mem.lastFull && hour >= 1) { mem.lastFull = day; await run({ force: true }); }
    });
    return () => { loops.forEach(clearInterval); clearTimeout(mem.timer); clearTimeout(mem.listTimer); };
  }

  return { routes: routesOut, start, pass: run, writeOne, noteListChange, noteChange, watchOnce, idle, shape, create, DEFAULT_COLUMNS };
}
