// The attendance PDF for the parents in its approved design (docs/pdf-design.md, section 11): checks on PDFs built from invented
// data, here and through the server's own path (src/pdf-samples.mjs, the data of the approved samples).
// - The embedded fonts are only Tinos (regular and bold) and FrankRuhlLibre-Regular; no Heebo.
// - No colour but black in any drawing command (the letterhead is an image and is not checked).
// - The student's line: the full first name and "שיחי׳"; no "איחור" but in the calculation line; no forbidden words.
// - The calculation line follows the switch; "מרחשון", never "חשון" or "חשוון"; the summary's columns exactly.
// - A4 and Letter: the page size and the letterhead made for that size.
// - The user, 2026-11-24: every status of a seder has a text in its cell (a cancelled seder "–", a suspended day "מושהה", an open
//   seder not shown, a seder that does not exist that day an empty cell), and the legend's item for a suspended day only with one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { attendancePdf, CELL_TEXT, NO_DATA_TEXT, SUSPENDED_LEGEND, SUMMARY_COLUMNS, subtitleOf, periodOf, LETTERHEAD } from '../src/portal-pdf.mjs';
import { CODE_STATUS } from '../src/portal-card.mjs';
import { calcLine } from '../src/attendance.mjs';
import { makeSamples } from '../src/pdf-samples.mjs';

const SEDARIM = [{ id: 'chb', name: 'חסידות בוקר' }, { id: 'nb', name: 'נגלה בוקר' }, { id: 'na', name: 'נגלה אחה"צ' }, { id: 'che', name: 'חסידות ערב' }];
const STUDENT = { name: 'ישראל מאיר לוי', firstName: 'ישראל מאיר', lastName: 'לוי', kvutzaYear: 'תשפ"ז' };
const AT = new Date('2026-11-23T17:00:00Z');
const FONTS = ['FrankRuhlLibre-Regular', 'Tinos-Bold', 'Tinos-Regular'];
const FORBIDDEN = ['נספר כחיסור', 'חיסור באישור', 'כולל אישורים'];

/**
 * An attendance as buildAttendance gives it, from the cells of each day: { date, cells: { sederId: status, ... } }.
 * Every late is present (as for the parents); none counts the cells that show "–".
 */
function attendanceOf(days, approvalMode = 'excluded') {
  const zero = () => ({ present: 0, late: 0, absent: 0, approved: 0, none: 0 });
  const per = Object.fromEntries(SEDARIM.map(s => [s.id, zero()])), all = zero();
  const KEY = { present: 'present', late: 'present', absent: 'absent', approved: 'approved', none: 'none', cancelled: 'none' };
  for (const d of days) for (const [id, status] of Object.entries(d.cells)) { const k = KEY[status]; if (k) { per[id.replace('nm', 'na')][k] += 1; all[k] += 1; } }
  const shape = c => { const of = c.present + c.absent + (approvalMode === 'separate' ? c.approved : 0); return { ...c, attended: c.present, of, percent: of ? Math.round(100 * c.present / of) : null }; };
  return {
    sedarim: SEDARIM, rules: { lateAbsentAfter: null, approvalMode }, overall: shape(all), bySeder: Object.fromEntries(SEDARIM.map(s => [s.id, shape(per[s.id])])),
    // the seder of מוצאי שבת says so, as buildAttendance marks it (motzash: true; plan 4.4 R2)
    days: days.map(d => ({ date: d.date, sessions: Object.entries(d.cells).map(([id, status]) => ({ sederId: id, bucket: id.replace('nm', 'na'), name: id === 'nm' ? 'נגלה מוצ"ש' : SEDARIM.find(s => s.id === id).name, status, ...(id === 'nm' ? { motzash: true } : {}) })) })),
  };
}
/** a week of the yeshiva, ה׳–י״א כסלו תשפ״ז, with the cells given for some days and every seder present on the others */
const WEEK = ['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19'];
const week = (special = {}) => [...WEEK.map(date => ({ date, cells: special[date] ?? { chb: 'present', nb: 'present', na: 'present', che: 'present' } })),
  { date: '2026-11-20', cells: { chb: 'present' } }, { date: '2026-11-21', cells: special['2026-11-21'] ?? { nm: 'present' } }];

/** the PDF and everything it draws: { s, x, y, page, bold } in order (pdfkit's text and addPage, wrapped) */
async function drawn(data) {
  const out = [];
  let page = 0;
  const { text, addPage } = PDFDocument.prototype;
  PDFDocument.prototype.addPage = function (...a) { page += 1; return addPage.apply(this, a); };
  PDFDocument.prototype.text = function (s, x, y, o) { out.push({ s: String(s), x, y, page, bold: !!(o?.stroke && o?.fill) || this._font?.name === 'Tinos-Bold' }); return text.call(this, s, x, y, o); };
  try {
    const pdf = await attendancePdf({ student: STUDENT, generatedAt: AT, ...data });
    return { pdf, words: out.map(w => w.s), out };
  } finally { PDFDocument.prototype.text = text; PDFDocument.prototype.addPage = addPage; }
}
/** where the words of a phrase are drawn one after the other (a line may be broken into rows) */
const at = (words, phrase) => { const w = phrase.split(' '); return words.findIndex((_, k) => w.every((x, j) => words[k + j] === x)); };

/** the objects of a PDF: { id, dict, data } (a Flate stream inflated) */
function objects(pdf) {
  const s = pdf.toString('latin1');
  const list = [];
  const re = /(\d+) 0 obj\b/g;
  for (let m; (m = re.exec(s));) {
    const stream = s.indexOf('stream\n', m.index), end = s.indexOf('endobj', m.index);
    if (stream < 0 || stream > end) { list.push({ id: Number(m[1]), dict: s.slice(m.index, end), data: null }); re.lastIndex = end; continue; }
    const dict = s.slice(m.index, stream);
    const length = Number(/\/Length (\d+)/.exec(dict)?.[1]);
    const raw = pdf.subarray(stream + 7, stream + 7 + length);
    list.push({ id: Number(m[1]), dict, data: /FlateDecode/.test(dict) ? inflateSync(raw) : raw });
    re.lastIndex = stream + 7 + length;
  }
  return list;
}
/** what the file is made of: the fonts, the colours drawn, the page sizes and the images */
function anatomy(pdf) {
  const list = objects(pdf);
  const fonts = new Set(list.flatMap(o => [...o.dict.matchAll(/\/BaseFont \/(?:[A-Z]{6}\+)?([^\s/>]+)/g)].map(m => m[1])));
  const contents = new Set(list.flatMap(o => [...o.dict.matchAll(/\/Contents (\d+) 0 R/g)].map(m => Number(m[1]))));
  const colours = [];
  for (const o of list.filter(x => contents.has(x.id))) {
    const tokens = o.data.toString('latin1').split(/\s+/);
    tokens.forEach((tk, i) => {
      if (!['rg', 'RG', 'k', 'K', 'g', 'G', 'sc', 'SC', 'scn', 'SCN'].includes(tk)) return;
      const values = [];
      for (let j = i - 1; j >= 0 && /^-?[\d.]+$/.test(tokens[j]); j--) values.push(Number(tokens[j]));
      colours.push({ op: tk, values });
    });
  }
  const sizes = list.map(o => /\/MediaBox \[([^\]]+)\]/.exec(o.dict)?.[1]).filter(Boolean).map(b => b.trim().split(/\s+/).map(Number));
  const images = list.filter(o => /\/Subtype \/Image/.test(o.dict)).map(o => ({ width: Number(/\/Width (\d+)/.exec(o.dict)[1]), height: Number(/\/Height (\d+)/.exec(o.dict)[1]) }));
  return { fonts, colours, sizes, images, text: pdf.toString('latin1') };
}
function assertDesign(pdf, paper, where) {
  const a = anatomy(pdf);
  assert.deepEqual([...a.fonts].sort(), FONTS, `${where}: the embedded fonts`);
  assert.ok(!/Heebo/.test(a.text), `${where}: no Heebo`);
  assert.ok(a.colours.length > 0 && a.colours.every(c => c.values.length > 0 && c.values.every(v => v === 0)), `${where}: black only (${JSON.stringify(a.colours.find(c => !c.values.every(v => v === 0)))})`);
  const [w, h] = paper === 'letter' ? [612, 792] : [595.28, 841.89];
  assert.ok(a.sizes.length > 0 && a.sizes.every(([x0, y0, x1, y1]) => x0 === 0 && y0 === 0 && Math.abs(x1 - w) < 0.01 && Math.abs(y1 - h) < 0.01), `${where}: the page size`);
  assert.deepEqual(a.images, [{ width: LETTERHEAD[paper].px, height: LETTERHEAD.height }], `${where}: the letterhead of the page size, once`);
}

test('pdf design: every status of a seder has its text in the cell, and the open one is not shown (the user, 2026-11-24)', async () => {
  // every code the portal can get has a status, and every status a text; a late is presence to the parents
  assert.deepEqual(Object.keys(CODE_STATUS).sort(), ['-', 'A', 'C', 'L', 'O', 'P', 'R', 'S']);
  for (const [code, status] of Object.entries(CODE_STATUS)) assert.ok(Object.hasOwn(CELL_TEXT, status), `${code} (${status}) has a text`);
  assert.deepEqual(Object.fromEntries(Object.entries(CODE_STATUS).map(([code, status]) => [code, CELL_TEXT[status]])),
    { P: 'נוכח', L: 'נוכח', A: 'חסר', R: 'אישור', '-': '–', S: 'מושהה', C: '–', O: '' });
  assert.equal(NO_DATA_TEXT, '', 'no data (a seder that does not exist that day): an empty cell');
  // a week with every status, a day whose only seder is still open, and a Friday with one seder (empty cells)
  const att = attendanceOf(week({
    '2026-11-16': { chb: 'late', nb: 'absent', na: 'approved', che: 'none' },
    '2026-11-17': { chb: 'suspended', nb: 'suspended', na: 'cancelled', che: 'present' },
    '2026-11-21': { nm: 'open' },
  }));
  const { pdf, out, words } = await drawn({ kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-21' }, attendance: att });
  assertDesign(pdf, 'a4', 'weekly');
  const cells = out.filter(w => w.page === 1);
  const row = date => { const y = cells.find(w => w.s === (date === '2026-11-16' ? 'ו׳' : 'ז׳'))?.y; return cells.filter(w => w.y === y).map(w => w.s); };
  // the day of ו׳ כסלו: נוכח (the late), חסר in bold, אישור, –
  assert.deepEqual(row('2026-11-16').slice(-4), ['נוכח', 'חסר', 'אישור', '–'], 'a late, an absence, an approval, no register');
  assert.ok(cells.some(w => w.s === 'חסר' && w.bold && w.y === cells.find(x => x.s === 'ו׳').y), 'an absence in bold');
  assert.ok(!cells.some(w => w.s === 'נוכח' && w.bold && w.y === cells.find(x => x.s === 'ו׳').y), 'presence is not bold');
  // the day of ז׳ כסלו: מושהה twice, the cancelled seder "–"
  assert.deepEqual(row('2026-11-17').slice(-4), ['מושהה', 'מושהה', '–', 'נוכח'], 'suspended, cancelled');
  // the open seder of מוצאי שבת: its day is not in the table at all
  assert.ok(!words.includes('מוצ״ש'), 'no row for a day whose only seder is open, and so no item of מוצ״ש in the legend');
  assert.equal(words.filter(w => w === 'י״א').length, 2, 'the date of the open day only in the subtitle and the student\'s line, not in a row');
  // "ללא רישום" counts every "–": the none of ו׳ and the cancelled seder of ז׳
  assert.equal(att.overall.none, 2);
  // the legend: the item of a suspended day, word for word, because there is one
  assert.ok(at(words, SUSPENDED_LEGEND.replace('בחישוב', 'בחישוב.')) >= 0, 'the item for a suspended day');
  // nothing of a late but the calculation line
  assert.equal(words.filter(w => w.includes('איחור')).length, 1);
  assert.ok(at(words, calcLine(att.rules, { audience: 'parents' }).line) >= 0);
});

test('pdf design: the legend has the item of a suspended day only when the period has one, and is otherwise exactly the spec', async () => {
  const { words } = await drawn({ kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-21' }, attendance: attendanceOf(week()) });
  // the item of מוצ״ש by the names in the settings, because the week has a row of מוצאי שבת (plan 4.4 R2)
  assert.ok(at(words, 'מקרא: נוכח · חסר · אישור – היעדרות באישור המשגיח · – לא התקיים רישום בסדר · מוצ״ש – נגלה מוצ״ש, נספר בנגלה אחה״צ.') >= 0, words.join(' '));
  const noMotzash = await drawn({ kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-20' }, attendance: attendanceOf(week().slice(0, 6)) });
  assert.ok(at(noMotzash.words, 'מקרא: נוכח · חסר · אישור – היעדרות באישור המשגיח · – לא התקיים רישום בסדר.') >= 0 && !noMotzash.words.includes('מוצ״ש'), 'no row of מוצאי שבת: no item');
  assert.ok(!words.includes('מושהה') && at(words, 'טרם הגיע') < 0, 'no item for a suspended day');
  // the daily summary: the item too, when the day has a suspended seder
  const day = await drawn({ kind: 'daily', period: { from: '2026-11-16', to: '2026-11-16' }, attendance: attendanceOf([{ date: '2026-11-16', cells: { chb: 'suspended', nb: 'present', na: 'present', che: 'present' } }]) });
  assert.ok(at(day.words, SUSPENDED_LEGEND.replace('בחישוב', 'בחישוב.')) >= 0);
  // (the parentheses are mirrored in the drawn words)
  assert.ok(at(day.words, 'אחוז הנוכחות ביום זה: 100%') >= 0 && at(day.words, 'מתוך 3 הסדרים שנכללו') >= 0, day.words.join(' '));
});

test('pdf design: the student\'s line, the calculation line in both states, no late and no forbidden words', async () => {
  for (const mode of ['excluded', 'separate']) {
    const att = attendanceOf(week({ '2026-11-16': { chb: 'late', nb: 'absent', na: 'approved', che: 'present' } }), mode);
    const { out, words } = await drawn({ kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-21' }, attendance: att, paper: 'letter' });
    const line = calcLine({ approvalMode: mode }, { audience: 'parents' });
    assert.equal(line.line, mode === 'excluded'
      ? 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור, וסדר שלא התקיים בו רישום, אינם נכללים בחישוב כלל.'
      : 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור אינה נספרת כנוכחות. סדר שלא התקיים בו רישום אינו נכלל בחישוב כלל.');
    const k = at(words, line.line);
    assert.ok(k >= 0, `${mode}: the calculation line`);
    assert.ok(out.slice(k, k + 3).every(w => w.bold) && !out[k + 3].bold, `${mode}: its label in bold`);
    // "איחור" only in the calculation line, and none of the forbidden words
    assert.equal(words.filter(w => w.includes('איחור')).length, 1, `${mode}: "איחור" only once`);
    for (const phrase of FORBIDDEN) assert.equal(at(words, phrase), -1, `${mode}: not "${phrase}"`);
    // the student: the full first name and the family name in bold, "שיחי׳" regular
    const n = at(words, 'שם התלמיד: ישראל מאיר שיחי׳ לוי');
    assert.ok(n >= 0, words.slice(0, 30).join(' '));
    assert.deepEqual(out.slice(n, n + 6).map(w => w.bold), [false, false, true, true, false, true]);
    // the group as in the samples (the user, 2026-11-24): "קבוצה" and the kvutza year, not the rabbi's group
    assert.ok(at(words, 'קבוצה תשפ״ז') >= 0 && !words.includes('הרב'), 'קבוצה תשפ״ז');
    // the percentage of the week by the switch
    assert.ok(words.includes(`${att.overall.percent}%`));
  }
});

test('pdf design: a period with no register at all: the sentence instead of the tables, then the calculation line alone (section 5a)', async () => {
  for (const [kind, from, to, days] of [['weekly', '2026-11-15', '2026-11-21', week({ '2026-11-15': { chb: 'none' } }).map(d => ({ ...d, cells: Object.fromEntries(Object.keys(d.cells).map(k => [k, 'none'])) }))],
    ['daily', '2026-11-16', '2026-11-16', [{ date: '2026-11-16', cells: { chb: 'suspended', nb: 'suspended', na: 'suspended', che: 'suspended' } }]], ['custom', '2026-11-15', '2026-11-21', []]]) {
    const att = attendanceOf(days);
    const { words } = await drawn({ kind, period: { from, to }, attendance: att });
    assert.ok(at(words, 'בתקופה הזו לא התקיים רישום נוכחות.') >= 0, `${kind}: the sentence`);
    for (const phrase of ['סיכום לפי סדרים', 'פירוט לפי ימים', 'נוכחות בסדרי היום', 'סך הכל', 'מקרא:', 'מושהה']) assert.equal(at(words, phrase), -1, `${kind}: no "${phrase}"`);
    assert.ok(at(words, calcLine(att.rules, { audience: 'parents' }).line) > at(words, 'בתקופה הזו'), `${kind}: the calculation line after it`);
  }
});

test('pdf design: dates in Hebrew with "מרחשון", the subtitles and the summary\'s columns exactly', async () => {
  assert.equal(subtitleOf('daily', '2026-11-22', '2026-11-22'), 'יום ראשון, י״ב כסלו ה׳תשפ״ז');
  assert.equal(subtitleOf('weekly', '2026-11-15', '2026-11-21'), 'שבוע פרשת ויצא · ה׳ כסלו – י״א כסלו ה׳תשפ״ז');
  assert.equal(subtitleOf('monthly', '2026-10-12', '2026-11-10'), 'חודש מרחשון ה׳תשפ״ז');
  assert.equal(subtitleOf('custom', '2026-10-12', '2026-11-22'), 'מיום א׳ מרחשון עד יום י״ב כסלו ה׳תשפ״ז');
  assert.equal(periodOf('2026-11-15', '2026-11-21'), 'ה׳ כסלו – י״א כסלו');
  assert.equal(periodOf('2026-11-22', '2026-11-22'), 'י״ב כסלו תשפ״ז');
  assert.deepEqual([...SUMMARY_COLUMNS], ['סדר', 'נוכח', 'חסר', 'באישור', 'ללא רישום', 'אחוז נוכחות']);
  // a month of מרחשון: the words drawn, with a week row before every week
  const days = [];
  for (let d = new Date('2026-10-12T12:00:00Z'); d <= new Date('2026-11-10T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10), w = d.getUTCDay();
    if (w <= 4) days.push({ date: iso, cells: { chb: 'present', nb: 'present', na: 'present', che: 'present' } });
    else if (w === 5) days.push({ date: iso, cells: { chb: 'present' } });
  }
  const att = attendanceOf(days);
  const { pdf, words } = await drawn({ kind: 'monthly', period: { from: '2026-10-12', to: '2026-11-10' }, attendance: att });
  assertDesign(pdf, 'a4', 'monthly');
  assert.ok(words.includes('מרחשון') && !words.some(w => /(^|[^ר])חשוו?ן/.test(w)), 'מרחשון, not חשון or חשוון');
  assert.ok(at(words, 'חודש מרחשון ה׳תשפ״ז') >= 0 && at(words, 'שבוע פרשת נח') >= 0 && at(words, 'שבוע פרשת לך־לך') >= 0);
  assert.ok(at(words, 'סדר נוכח חסר באישור ללא רישום אחוז נוכחות') >= 0, 'the head row of the summary');
  assert.ok(!words.includes('התקיימו') && words.filter(w => w.includes('איחור')).length === 1, 'no column of lates or of held sedarim');
  assert.ok(at(words, `סך הכל ${att.overall.present} 0 0 0 100%`) >= 0, 'the total row');
});

test('pdf design: the five samples through the server, in A4 and in Letter (npm run pdf:samples)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rishum-pdf-design-'));
  const docs = [[]];
  const { text, end } = PDFDocument.prototype;
  PDFDocument.prototype.text = function (s, x, y, o) { docs.at(-1).push(String(s)); return text.call(this, s, x, y, o); };
  PDFDocument.prototype.end = function (...a) { docs.push([]); return end.apply(this, a); };
  try {
    const made = await makeSamples(dir);
    assert.equal(made.length, 10);
    made.forEach((m, i) => {
      const where = path.basename(m.file);
      assertDesign(readFileSync(m.file), /\(Letter\)/.test(where) ? 'letter' : 'a4', where);
      const words = docs[i];
      const mode = /אינו נספר/.test(where) ? 'separate' : 'excluded';
      assert.ok(at(words, calcLine({ approvalMode: mode }, { audience: 'parents' }).line) >= 0, `${where}: the calculation line`);
      assert.ok(at(words, 'שם התלמיד: ישראל מאיר שיחי׳ לוי') >= 0 && at(words, 'קבוצה תשפ״ז') >= 0, `${where}: the student and the group`);
      assert.equal(words.filter(w => w.includes('איחור')).length, 1, `${where}: "איחור" only in the calculation line`);
      assert.ok(!words.some(w => /(^|[^ר])חשוו?ן/.test(w)), `${where}: מרחשון`);
    });
    assert.ok(docs[2].includes('מרחשון') && docs[3].includes('מרחשון'), 'the month and the range speak of מרחשון');
    assert.match(made[2].served, /מרחשון תשפ״ז\.pdf$/, 'the file name too');
  } finally { PDFDocument.prototype.text = text; PDFDocument.prototype.end = end; rmSync(dir, { recursive: true, force: true }); }
});
