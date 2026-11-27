// Plan 4.4, R2: the attendance PDF of the portal. Invented data only (seedDemo and hand-made attendances).
// - The footer of every report (the user, 2026-11-25): "הופק ב{the date} באמצעות האתר {the portal's address}", and a summary that
//   is sent carries the moment it is sent.
// - The date on Shabbat and Yom Tov (src/rest-dates.mjs): ערש״ק / מוצ״ש פ׳ {parsha}, ערב / מוצאי {the holiday}, a block of Yom Tov
//   and Shabbat by its first and last day, the diaspora calendar and the day by New York.
// - A Saturday whose seder of מוצאי שבת was planned is in the days the portal gets even with no register (label, motzash), and
//   the PDF marks that seder in its column with "מוצ״ש" small under it.
// - A suspended day says "מושהה" in its cell through the server's own path (the reviewer of #28).
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { inflateSync } from 'node:zlib';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { internalCipher } from '../src/security.mjs';
import { cacheFor } from '../src/cache.mjs';
import { portalNotify } from '../src/portal-notify.mjs';
import { attendancePdf, madeOn, footerOf, siteOf } from '../src/portal-pdf.mjs';
import { buildAttendance, isMotzash, motzashSedarim, MOTZASH_LABEL, MOTZASH_MARK } from '../src/portal-card.mjs';
import { restDayText, restDayAt, isChag } from '../src/rest-dates.mjs';

/** a moment in New York: '2026-11-27 10:00' (November: EST, UTC-5; the summer cases add an hour by their own offset) */
const ny = (s, offset = 5) => { const [d, t] = s.split(' '); const [h, m] = t.split(':').map(Number); return new Date(Date.parse(`${d}T00:00:00Z`) + ((h + offset) * 60 + m) * 60_000); };

test('rest dates: Friday is ערש״ק and Saturday מוצ״ש of the week\'s parsha, by the midnights of New York', () => {
  assert.deepEqual(restDayText('2026-11-27'), { text: 'ערש״ק פ׳ וישלח', date: '2026-11-27' });
  assert.deepEqual(restDayText('2026-11-28'), { text: 'מוצ״ש פ׳ וישלח', date: '2026-11-28' });
  assert.equal(restDayText('2026-11-26'), null, 'Thursday: an ordinary day');
  assert.equal(restDayText('2026-11-29'), null, 'Sunday: an ordinary day');
  assert.equal(restDayText('2026-11-23'), null, 'Monday');
  // the midnights in New York: Thursday 23:59 is ordinary, Friday 00:00 is ערש״ק; Saturday 23:59 is מוצ״ש, Sunday 00:00 ordinary
  assert.equal(restDayAt(ny('2026-11-26 23:59')), null);
  assert.equal(restDayAt(ny('2026-11-27 00:00'))?.text, 'ערש״ק פ׳ וישלח');
  assert.equal(restDayAt(ny('2026-11-27 10:00'))?.text, 'ערש״ק פ׳ וישלח', 'Friday morning');
  assert.equal(restDayAt(ny('2026-11-28 13:00'))?.text, 'מוצ״ש פ׳ וישלח', 'Saturday at noon');
  assert.equal(restDayAt(ny('2026-11-28 23:59'))?.text, 'מוצ״ש פ׳ וישלח');
  assert.equal(restDayAt(ny('2026-11-29 00:00')), null);
  // Saturday 22:00 in New York is already Sunday in UTC: the day is New York's
  assert.equal(restDayAt(ny('2026-11-28 22:00'))?.text, 'מוצ״ש פ׳ וישלח');
  // a double parsha, written as the system writes it
  assert.equal(restDayText('2027-07-30')?.text, 'ערש״ק פ׳ מטות־מסעי');
});

test('rest dates: Yom Tov in the diaspora, with the user\'s names, and a block of Yom Tov and Shabbat by its first and last day', () => {
  const cases = [
    // [civil day, text, the date it speaks of]
    // Rosh Hashana on Shabbat and Sunday (5787): Friday is ערב ראש השנה, both days מוצאי ראש השנה (the date of the second)
    ['2026-09-11', 'ערב ראש השנה', '2026-09-11'], ['2026-09-12', 'מוצאי ראש השנה', '2026-09-13'], ['2026-09-13', 'מוצאי ראש השנה', '2026-09-13'],
    ['2026-09-14', null],
    // Yom Kippur on a Monday, and on Shabbat (5789)
    ['2026-09-20', 'ערב יום הכיפורים', '2026-09-20'], ['2026-09-21', 'מוצאי יום הכיפורים', '2026-09-21'],
    ['2028-09-29', 'ערב יום הכיפורים', '2028-09-29'], ['2028-09-30', 'מוצאי יום הכיפורים', '2028-09-30'],
    // Sukkot from Shabbat (5787): a holiday that starts on Shabbat is named by the holiday
    ['2026-09-25', 'ערב חג הסוכות', '2026-09-25'], ['2026-09-26', 'מוצאי חג הסוכות', '2026-09-27'], ['2026-09-27', 'מוצאי חג הסוכות', '2026-09-27'],
    // Shemini Atzeret and Simchat Torah: ערב שמיני עצרת (Hoshana Raba) and מוצאי שמחת תורה
    ['2026-10-02', 'ערב שמיני עצרת', '2026-10-02'], ['2026-10-03', 'מוצאי שמחת תורה', '2026-10-04'], ['2026-10-04', 'מוצאי שמחת תורה', '2026-10-04'],
    // Rosh Hashana on Thursday and Friday, then Shabbat (5789): the block ends on Shabbat, מוצ״ש פ׳ …
    ['2028-09-20', 'ערב ראש השנה', '2028-09-20'], ['2028-09-21', `מוצ״ש פ׳ ${'האזינו'}`, '2028-09-23'], ['2028-09-23', 'מוצ״ש פ׳ האזינו', '2028-09-23'],
    // Shemini Atzeret on Thursday and Friday, then Shabbat Bereshit (5789)
    ['2028-10-11', 'ערב שמיני עצרת', '2028-10-11'], ['2028-10-12', 'מוצ״ש פ׳ בראשית', '2028-10-14'], ['2028-10-13', 'מוצ״ש פ׳ בראשית', '2028-10-14'],
    // Sukkot on Thursday and Friday, then a Shabbat of Chol HaMoed (no parsha of its own)
    ['2028-10-04', 'ערב חג הסוכות', '2028-10-04'], ['2028-10-05', 'מוצ״ש חול המועד סוכות', '2028-10-07'],
    // Pesach on Thursday and Friday, then a Shabbat of Chol HaMoed (5787); the last days on Wednesday and Thursday
    ['2027-04-21', 'ערב חג הפסח', '2027-04-21'], ['2027-04-22', 'מוצ״ש חול המועד פסח', '2027-04-24'], ['2027-04-24', 'מוצ״ש חול המועד פסח', '2027-04-24'],
    ['2027-04-25', null],
    ['2027-04-27', 'ערב שביעי של פסח', '2027-04-27'], ['2027-04-28', 'מוצאי אחרון של פסח', '2027-04-29'], ['2027-04-29', 'מוצאי אחרון של פסח', '2027-04-29'],
    // a Shabbat of Chol HaMoed alone (5788): its Friday and the Sunday before the last days
    ['2028-04-10', 'ערב חג הפסח', '2028-04-10'], ['2028-04-12', 'מוצאי חג הפסח', '2028-04-12'], ['2028-04-13', null],
    ['2028-04-14', 'ערש״ק חול המועד פסח', '2028-04-14'], ['2028-04-15', 'מוצ״ש חול המועד פסח', '2028-04-15'], ['2028-04-16', 'ערב שביעי של פסח', '2028-04-16'],
    // Pesach from Shabbat (5789), and its last days on Friday and Shabbat: the Shabbat is Yom Tov, named by the holiday
    ['2029-03-30', 'ערב חג הפסח', '2029-03-30'], ['2029-03-31', 'מוצאי חג הפסח', '2029-04-01'],
    ['2029-04-05', 'ערב שביעי של פסח', '2029-04-05'], ['2029-04-06', 'מוצאי אחרון של פסח', '2029-04-07'], ['2029-04-07', 'מוצאי אחרון של פסח', '2029-04-07'],
    // Shavuot on Friday and Shabbat (5787): Yom Tov next to the Shabbat after it
    ['2027-06-10', 'ערב חג השבועות', '2027-06-10'], ['2027-06-11', 'מוצאי חג השבועות', '2027-06-12'], ['2027-06-12', 'מוצאי חג השבועות', '2027-06-12'],
    // Shavuot on Sunday and Monday (5789): Yom Tov next to the Shabbat before it; the block starts with Shabbat במדבר
    ['2029-05-18', 'ערש״ק פ׳ במדבר', '2029-05-18'], ['2029-05-19', 'מוצאי חג השבועות', '2029-05-21'], ['2029-05-20', 'מוצאי חג השבועות', '2029-05-21'],
    ['2029-05-21', 'מוצאי חג השבועות', '2029-05-21'], ['2029-05-22', null],
  ];
  for (const [day, text, date] of cases) {
    const got = restDayText(day);
    if (text === null) assert.equal(got, null, day);
    else assert.deepEqual(got, { text, date }, day);
  }
  // the diaspora: the second day is Yom Tov, Chol HaMoed and Hoshana Raba are not
  assert.ok(isChag('2027-04-23') && isChag('2027-06-12') && !isChag('2027-04-24') && !isChag('2026-10-02'));
});

test('pdf r2: the date line and the footer, on an ordinary day, on Friday, on Shabbat and on Yom Tov', () => {
  // the footer's site: the portal's address without its scheme or a slash
  assert.equal(siteOf('https://parents.school.example/'), 'parents.school.example');
  assert.equal(siteOf('http://talmidim.school.example'), 'talmidim.school.example');
  assert.equal(siteOf(''), '');
  const monday = ny('2026-11-23 12:00');
  assert.deepEqual(madeOn(monday), { header: 'יום ב׳ לפ׳ וישלח, י״ג כסלו ה׳תשפ״ז', footer: 'יום ב׳, י״ג כסלו ה׳תשפ״ז' });
  assert.equal(footerOf(monday, 'https://parents.school.example'), 'הופק ביום ב׳, י״ג כסלו ה׳תשפ״ז באמצעות האתר parents.school.example');
  assert.equal(footerOf(monday, ''), 'הופק ביום ב׳, י״ג כסלו ה׳תשפ״ז', 'no address: the date alone');
  // Friday and Saturday: the same line in the header and in the footer
  assert.deepEqual(madeOn(ny('2026-11-27 10:00')), { header: 'ערש״ק פ׳ וישלח, י״ז כסלו ה׳תשפ״ז', footer: 'ערש״ק פ׳ וישלח, י״ז כסלו ה׳תשפ״ז' });
  assert.equal(footerOf(ny('2026-11-28 13:00'), 'https://parents.school.example'), 'הופק במוצ״ש פ׳ וישלח, י״ח כסלו ה׳תשפ״ז באמצעות האתר parents.school.example');
  // Yom Tov: the first day of Shavuot carries the date of the second (summer: EDT, UTC-4)
  assert.equal(madeOn(ny('2027-06-11 12:00', 4)).header, 'מוצאי חג השבועות, ז׳ סיוון ה׳תשפ״ז');
  assert.equal(footerOf(ny('2027-06-10 12:00', 4), 'https://parents.school.example'), 'הופק בערב חג השבועות, ה׳ סיוון ה׳תשפ״ז באמצעות האתר parents.school.example');
});

/** everything a PDF draws: { s, y, size, page } (pdfkit's text, wrapped) */
async function drawnBy(make) {
  const out = [];
  let page = 0;
  const { text, addPage, switchToPage } = PDFDocument.prototype;
  PDFDocument.prototype.addPage = function (...a) { page += 1; return addPage.apply(this, a); };
  PDFDocument.prototype.switchToPage = function (n) { page = n + 1; return switchToPage.call(this, n); };
  PDFDocument.prototype.text = function (s, x, y, o) { out.push({ s: String(s), x, y, size: this._fontSize, page, center: x + this.widthOfString(String(s)) / 2 }); return text.call(this, s, x, y, o); };
  try { const result = await make(); return { result, out, words: out.map(w => w.s) }; } finally { Object.assign(PDFDocument.prototype, { text, addPage, switchToPage }); }
}
const at = (words, phrase) => { const w = phrase.split(' '); return words.findIndex((_, k) => w.every((x, j) => words[k + j] === x)); };
/** every line width a PDF sets (the "w" operator of its content streams, inflated) */
function lineWidths(pdf) {
  const s = pdf.toString('latin1');
  const widths = [];
  for (let k = s.indexOf('stream\n'); k >= 0; k = s.indexOf('stream\n', k + 7)) {
    const dict = s.slice(s.lastIndexOf(' obj', k), k);
    const length = Number(/\/Length (\d+)/.exec(dict)?.[1]);
    if (!/FlateDecode/.test(dict) || /\/Subtype|\/Length1/.test(dict) || !length) continue;
    let text; try { text = inflateSync(pdf.subarray(k + 7, k + 7 + length)).toString('latin1'); } catch { continue; }
    for (const m of text.matchAll(/(?:^|\s)(\d*\.?\d+) w(?=\s)/g)) widths.push(Number(m[1]));
  }
  return widths;
}
const SEDARIM = [{ id: 'chb', name: 'חסידות בוקר' }, { id: 'nb', name: 'נגלה בוקר' }, { id: 'na', name: 'נגלה אחה"צ' }, { id: 'che', name: 'חסידות ערב' }];
const zero = () => ({ present: 0, late: 0, absent: 0, approved: 0, none: 0, attended: 0, of: 0, percent: null });
/** a week (ה׳–י״א כסלו) with every seder present, and the Saturday's seder of מוצאי שבת as given */
function week(nm) {
  const days = [];
  for (const date of ['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19']) days.push({ date, sessions: SEDARIM.map(s => ({ sederId: s.id, bucket: s.id, name: s.name, status: 'present' })) });
  days.push({ date: '2026-11-20', sessions: [{ sederId: 'chb', bucket: 'chb', name: 'חסידות בוקר', status: 'present' }] });
  days.push({ date: '2026-11-21', label: MOTZASH_LABEL, sessions: [{ sederId: 'nm', bucket: 'na', name: 'נגלה מוצ"ש', status: nm, motzash: true }] });
  const all = { ...zero(), present: 21, attended: 21, of: 21, percent: 100 };
  return { sedarim: SEDARIM, rules: { approvalMode: 'excluded' }, overall: all, bySeder: Object.fromEntries(SEDARIM.map(s => [s.id, { ...zero(), present: 5, attended: 5, of: 5, percent: 100 }])), days };
}
const STUDENT = { name: 'ישראל מאיר לוי', firstName: 'ישראל מאיר', lastName: 'לוי', kvutzaYear: 'תשפ״ז' };

test('pdf r2: the footer of every page says the date and the site, and the header the same date, also on Shabbat', async () => {
  for (const [moment, date] of [[ny('2026-11-23 12:00'), 'יום ב׳, י״ג כסלו ה׳תשפ״ז'], [ny('2026-11-28 13:00'), 'מוצ״ש פ׳ וישלח, י״ח כסלו ה׳תשפ״ז']]) {
    const { out, words, result: pdf } = await drawnBy(() => attendancePdf({ student: STUDENT, kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-21' }, attendance: week('none'), generatedAt: moment, portalUrl: 'https://parents.school.example/' }));
    // every rule 0.75pt, also the head row's, the total's and the student's line (docs/decisions.md, 24.11); the faux bold strokes are thinner
    const widths = lineWidths(pdf);
    assert.ok(widths.includes(0.75) && widths.every(w => w <= 0.75), `line widths: ${[...new Set(widths)].join(', ')}`);
    const line = `הופק ב${date} באמצעות האתר parents.school.example`;
    const k = at(words, line);
    assert.ok(k >= 0, `the footer: ${words.slice(-16).join(' ')}`);
    assert.ok(out.slice(k, k + line.split(' ').length).every(w => w.size === 8), 'the footer in 8pt');
    assert.ok(at(words, 'עמוד 1 מתוך 1') > k, 'the page number after it');
    assert.ok(!words.includes('האזור') && at(words, 'האזור האישי של הישיבה') < 0, 'no "האזור האישי של הישיבה"');
    // the header: on Shabbat the same line as in the footer
    if (date.startsWith('מוצ״ש')) assert.ok(at(words, date) >= 0 && at(words, date) < k, 'the header on Shabbat');
    else assert.ok(at(words, 'יום ב׳ לפ׳ וישלח, י״ג כסלו ה׳תשפ״ז') >= 0, 'the header on an ordinary day');
  }
});

test('pdf r2: the seder of מוצאי שבת in its column, "–" with "מוצ״ש" small under it, and its row even with no register', async () => {
  for (const [status, mark] of [['none', '–'], ['present', 'נוכח']]) {
    const { out, words } = await drawnBy(() => attendancePdf({ student: STUDENT, kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-21' }, attendance: week(status), generatedAt: ny('2026-11-23 12:00') }));
    const page = out.filter(w => w.page === 1);
    // the row of י״א כסלו: the day "מוצ״ש", the date, the mark in the column of נגלה אחה״צ, and "מוצ״ש" small under the mark
    const dateCell = page.find((w, i) => w.s === 'י״א' && page[i + 1]?.s === 'כסלו' && w.size === 10.5);
    assert.ok(dateCell, 'the row of the Saturday');
    const rowTop = dateCell.y - 12, rowBottom = dateCell.y + 14;
    const inRow = page.filter(w => w.y > rowTop && w.y < rowBottom);
    const markWord = inRow.find(w => w.s === mark && w.size === 10.5);
    const small = inRow.find(w => w.s === MOTZASH_MARK && w.size === 7.5);
    assert.ok(markWord, `${status}: the mark ${mark}`);
    assert.ok(small, `${status}: "מוצ״ש" small`);
    assert.ok(small.y > markWord.y, `${status}: under the mark`);
    assert.ok(Math.abs(small.center - markWord.center) < 0.5, `${status}: centred under it`);
    // the column of נגלה אחה״צ, the third seder: the centre of the third mark in the row of ה׳ כסלו (four sedarim, right to left)
    const sunday = page.find((w, i) => w.s === 'ה׳' && page[i + 1]?.s === 'כסלו' && w.size === 10.5);
    const marks = page.filter(w => Math.abs(w.y - sunday.y) < 0.5 && w.s === 'נוכח').sort((u, v) => v.center - u.center);
    assert.equal(marks.length, 4);
    assert.ok(Math.abs(markWord.center - marks[2].center) < 0.5, `${status}: in the column of נגלה אחה״צ`);
    // the day column says מוצ״ש as approved (docs/pdf-design.md section 5), and the legend explains it
    assert.ok(inRow.some(w => w.s === 'מוצ״ש' && w.size === 10.5), 'the day column');
    assert.ok(at(words, 'מוצ״ש – נגלה מוצ״ש, נספר בנגלה אחה״צ.') >= 0, 'the legend');
  }
  // the legend's item by the names in the settings, not a text in the code
  const renamed = week('none');
  renamed.days.at(-1).sessions[0].name = 'שיעור מוצאי שבת';
  renamed.sedarim = renamed.sedarim.map(s => (s.id === 'na' ? { ...s, name: 'עיון אחר הצהריים' } : s));
  const r = await drawnBy(() => attendancePdf({ student: STUDENT, kind: 'weekly', period: { from: '2026-11-15', to: '2026-11-21' }, attendance: renamed, generatedAt: ny('2026-11-23 12:00') }));
  assert.ok(at(r.words, 'מוצ״ש – שיעור מוצאי שבת, נספר בעיון אחר הצהריים.') >= 0, r.words.slice(-40).join(' '));
  // a daily summary of the Saturday names the seder in its row: no "מוצ״ש" under a mark, and no item
  const sat = { ...week('present'), days: [week('present').days.at(-1)] };
  const daily = await drawnBy(() => attendancePdf({ student: STUDENT, kind: 'daily', period: { from: '2026-11-21', to: '2026-11-21' }, attendance: sat, generatedAt: ny('2026-11-23 12:00') }));
  assert.ok(at(daily.words, 'נגלה מוצ״ש') >= 0, 'the daily: the seder by its name');
  assert.ok(!daily.out.some(w => w.s === MOTZASH_MARK && w.size === 7.5) && at(daily.words, `${MOTZASH_MARK} –`) < 0, 'the daily: no small mark and no item');
  // which sedarim are of מוצאי שבת: counted in another column and held on Saturday alone (the review of #60); the PDF takes the flag
  const config = { sedarim: [{ id: 'na' }, { id: 'che' }, { id: 'nm', summary_bucket: 'na' }, { id: 'test', summary_bucket: 'che' }, { id: 'sat', summary_bucket: null }],
    schedules: [{ seder_id: 'na', weekday: 0 }, { seder_id: 'nm', weekday: 6 }, ...[0, 1, 2, 3, 4, 5, 6].map(weekday => ({ seder_id: 'test', weekday })), { seder_id: 'sat', weekday: 6 }] };
  assert.deepEqual([...motzashSedarim(config)], ['nm'], 'not a seder of the whole week counted in another, not a main seder of Saturday');
  assert.equal(isMotzash({ sederId: 'nm', bucket: 'na', motzash: true }), true);
  assert.equal(isMotzash({ sederId: 'test', bucket: 'che' }), false, 'without the flag: not one');
});

test('pdf r2: a planned seder of מוצאי שבת is in the days with no register (label, motzash), and through report() the footer and a suspended day', async () => {
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 30 });
    await db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":1}' WHERE key = 'default_threshold'");
    // נגלה מוצ"ש is planned from 2026-11-21 (seedDemo). Nobody registers it on the 21st; s002 is present at it on the 28th.
    await db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ('s002', 'nm', '2026-11-28', 'present', '2026-11-29T01:00:00Z', gen_random_uuid())");
    cacheFor(db).noteWrite();
    const a = await buildAttendance(db, 's002', { today: '2026-11-30', publishHour: null, now: new Date('2026-11-30T17:00:00Z'), from: '2026-11-08', to: '2026-11-29' });
    const day = d => a.days.find(x => x.date === d);
    assert.deepEqual(day('2026-11-21'), { date: '2026-11-21', hebrew: day('2026-11-21').hebrew, weekday: day('2026-11-21').weekday, label: 'מוצאי שבת',
      sessions: [{ sederId: 'nm', bucket: 'na', name: 'נגלה מוצ"ש', shortName: 'נ״מ', status: 'none', motzash: true }] }, 'no register: "–"');
    assert.equal(day('2026-11-28').label, 'מוצאי שבת');
    assert.deepEqual(day('2026-11-28').sessions.map(s => [s.status, s.motzash]), [['present', true]]);
    assert.equal(day('2026-11-14'), undefined, 'a Saturday before the seder was planned has no row');
    const weekday = day('2026-11-23') ?? day('2026-11-24');
    assert.ok(weekday && !('label' in weekday) && weekday.sessions.every(s => !('motzash' in s)), 'a weekday has neither field');
    // counted in נגלה אחה"צ: the 28th is present there, the 21st is "ללא רישום" (none), never in the percentage
    assert.ok(a.bySeder.na.none >= 1);

    // report(): the footer with the portal's address, and the date of the moment it is made (sent), here a Saturday
    await db.query("INSERT INTO student_status_periods (student_id, status, starts_on, created_by) VALUES ('s002', 'suspended', '2026-11-26', 'test'), ('s002', 'active', '2026-11-27', 'test')");
    cacheFor(db).noteWrite();
    const notify = portalNotify({ db, cipher: internalCipher('ab'.repeat(32)), now: () => ny('2026-12-05 13:00') });
    const { result, words, out } = await drawnBy(() => notify.report('s002', { kind: 'custom', from: '2026-11-22', to: '2026-11-28' }));
    assert.ok(result?.pdf?.length > 1000);
    assert.ok(at(words, 'הופק במוצ״ש פ׳ וישב, כ״ה כסלו ה׳תשפ״ז באמצעות האתר parents.school.example') >= 0, `the footer of the moment it is made: ${words.slice(-14).join(' ')}`);
    const header = at(words, 'מוצ״ש פ׳ וישב, כ״ה כסלו ה׳תשפ״ז');
    assert.ok(header >= 0 && header < at(words, 'סיכום נוכחות'), 'and the header');
    // the suspended day (ט״ז כסלו): "מושהה" in its cells, not "–", and the legend's item for it
    const row = out.filter(w => w.page === 1);
    const d26 = row.find((w, i) => w.s === 'ט״ז' && row[i + 1]?.s === 'כסלו' && w.size === 10.5);
    assert.ok(d26, 'the row of the suspended day');
    const cells = row.filter(w => Math.abs(w.y - d26.y) < 1 && w.size === 10.5).map(w => w.s);
    assert.ok(cells.includes('מושהה') && !cells.includes('–'), `the suspended day: ${cells.join(' ')}`);
    assert.ok(at(words, 'מושהה – טרם הגיע או נסע לזמן ארוך. לא נכלל בחישוב.') >= 0, 'the legend\'s item');
  } finally { await db.close(); }
});
