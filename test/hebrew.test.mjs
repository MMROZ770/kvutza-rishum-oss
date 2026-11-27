// The Hebrew calendar used by the server (@hebcal) and by the browser (Intl) must agree, on known dates of 5787.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hebrewDate as serverDate } from '../src/schedule.mjs';
import { hebrewDate as clientDate, hebrewParts } from '../public/hebrew.mjs';

const KNOWN = [
  ['2026-09-12', 1, 'תשרי', 5787],     // Rosh Hashana 5787
  ['2026-10-12', 1, 'מרחשון', 5787],    // Cheshvan has 30 days this year
  ['2026-11-11', 1, 'כסלו', 5787],
  ['2026-11-18', 8, 'כסלו', 5787],
  ['2026-12-05', 25, 'כסלו', 5787],    // first day of Chanukah
  ['2027-03-23', 14, 'אדר ב׳', 5787],  // Purim in a leap year
  ['2027-04-22', 15, 'ניסן', 5787],    // Pesach
];

test('Hebrew dates: server and browser calendars agree on known dates of 5787', () => {
  for (const [iso, day, month, year] of KNOWN) {
    const p = hebrewParts(iso);
    assert.equal(p.day, day, `${iso} day`);
    assert.equal(p.year, year, `${iso} year`);
    assert.ok(p.month.replace(/[״"׳']/g, '').startsWith(month.replace(/[״"׳']/g, '').split(' ')[0]), `${iso} month: ${p.month}`);
    const server = serverDate(iso);
    assert.ok(server.includes(p.dayText.replace(/[׳״]/g, '').slice(0, 1)), `${iso} server: ${server}`);
    assert.ok(clientDate(iso).includes(p.yearText), `${iso} client year`);
  }
  assert.match(clientDate('2026-11-18'), /^ח׳ בכסלו תשפ״ז$/);
});

// ===== בדיקה מלאה של לוח השנה =====
// לוח השנה העברי קבוע ומחושב (אין בו נתונים שתלויים במקום: המקום משפיע רק על זמני היום, שהמערכת לא מציגה).
// כדי לוודא שאין טעות בשום תאריך, כל יום בין תש"ן לתת"י (כ־22,000 ימים, כולל שנות הלידה של התלמידים) נבדק בשלוש דרכים בלתי תלויות:
// ספריית hebcal שבשרת, לוח השנה של הדפדפן (Intl), וחישוב ישיר של הלוח לפי כללי המולד והדחיות שכתוב כאן.

const MONTHS_COMMON = ['תשרי', 'מרחשון', 'כסלו', 'טבת', 'שבט', 'אדר', 'ניסן', 'אייר', 'סיוון', 'תמוז', 'אב', 'אלול'];
const MONTHS_LEAP = ['תשרי', 'מרחשון', 'כסלו', 'טבת', 'שבט', 'אדר א׳', 'אדר ב׳', 'ניסן', 'אייר', 'סיוון', 'תמוז', 'אב', 'אלול'];
const isLeap = y => (7 * y + 1) % 19 < 7;
/** מספר הימים מתחילת הלוח עד ראש השנה של שנה נתונה (מולד תשרי + ארבע הדחיות) */
function elapsedDays(year) {
  const monthsElapsed = Math.floor((235 * year - 234) / 19);
  const parts = 12084 + 13753 * monthsElapsed;
  let day = monthsElapsed * 29 + Math.floor(parts / 25920);
  if ((3 * (day + 1)) % 7 < 3) day += 1;
  return day;
}
function newYearDelay(year) {
  const last = elapsedDays(year - 1), present = elapsedDays(year), next = elapsedDays(year + 1);
  if (next - present === 356) return 2;
  if (present - last === 382) return 1;
  return 0;
}
const roshHashana = year => elapsedDays(year) + newYearDelay(year);
function monthLengths(year) {
  const days = roshHashana(year + 1) - roshHashana(year);
  const cheshvan = days % 10 === 5 ? 30 : 29;
  const kislev = days % 10 === 3 ? 29 : 30;
  return isLeap(year) ? [30, cheshvan, kislev, 29, 30, 30, 29, 30, 29, 30, 29, 30, 29] : [30, cheshvan, kislev, 29, 30, 29, 30, 29, 30, 29, 30, 29];
}
const clean = s => String(s).replace(/[׳״'"\s]/g, '');

test('לוח השנה העברי: השרת, הדפדפן וחישוב ישיר מסכימים על כל יום בין תש״ן לתת״י', () => {
  // עוגן: א׳ בתשרי תש״ן = 30 בספטמבר 1989
  let iso = '1989-09-30';
  const next = d => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
  let checked = 0;
  for (let year = 5750; year <= 5810; year++) {
    const names = isLeap(year) ? MONTHS_LEAP : MONTHS_COMMON;
    const lengths = monthLengths(year);
    assert.ok([353, 354, 355, 383, 384, 385].includes(lengths.reduce((a, b) => a + b, 0)), `אורך שנת ${year}`);
    for (let m = 0; m < names.length; m++) {
      for (let day = 1; day <= lengths[m]; day++) {
        const p = hebrewParts(iso);
        if (p.day !== day || p.year !== year || clean(p.month) !== clean(names[m])) assert.fail(`${iso}: הדפדפן אומר ${p.day} ${p.month} ${p.year}, החישוב אומר ${day} ${names[m]} ${year}`);
        const server = serverDate(iso);
        if (!clean(server).includes(clean(p.dayText)) || !clean(server).includes(clean(p.yearText))) assert.fail(`${iso}: השרת אומר ${server}, הדפדפן ${p.dayText} ${p.month} ${p.yearText}`);
        iso = next(iso);
        checked++;
      }
    }
  }
  assert.ok(checked > 11000);
  assert.equal(iso, '2050-09-17');                                // א׳ בתשרי תתי״א
});

test('בורר תאריך הלידה: החודשים והימים של כל שנה לפי הלוח', async () => {
  const { hebrewYearMonths } = await import('../public/hebrew.mjs');
  const y5766 = hebrewYearMonths(5766);                           // שנה פשוטה
  assert.equal(y5766.length, 12);
  assert.ok(!y5766.some(m => clean(m.name).startsWith('אדרא')));
  const y5768 = hebrewYearMonths(5768);                           // שנה מעוברת
  assert.equal(y5768.length, 13);
  assert.ok(y5768.some(m => clean(m.name) === 'אדרא') && y5768.some(m => clean(m.name) === 'אדרב'));
  for (let year = 5740; year <= 5790; year++) {
    const got = hebrewYearMonths(year);
    assert.deepEqual(got.map(m => m.days), monthLengths(year), `ימי החודשים בשנת ${year}`);
    assert.equal(clean(got[0].name), 'תשרי');
  }
});

test('"מרחשון" (the user, 2026-11-24): the system writes it so everywhere, never "חשון" / "חשוון"; typed text is not touched elsewhere', async () => {
  const { hebrewMonthName, withMarcheshvan, hebrewYearMonths: months, hebrewMonth } = await import('../public/hebrew.mjs');
  assert.equal(hebrewParts('2026-10-12').month, 'מרחשון');
  assert.equal(clientDate('2026-11-01'), 'כ״א במרחשון תשפ״ז');
  assert.equal(clientDate('2026-11-01', { style: 'short' }), 'כ״א מרחשון');
  assert.equal(serverDate('2026-11-01'), 'כ״א מרחשון תשפ״ז', 'the server\'s calendar (@hebcal) too');
  assert.equal(hebrewMonth('2026-11-01').title, 'מרחשון תשפ״ז');
  assert.equal(months(5787)[1].name, 'מרחשון');
  for (let d = '2026-09-12'; d < '2027-09-12'; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
    for (const text of [clientDate(d), serverDate(d)]) assert.ok(!/(^|[\sב])חשוו?ן/.test(text), `${d}: ${text}`);
  }
  for (const m of ['חשון', 'חשוון', 'מרחשוון', 'מרחשון']) assert.equal(hebrewMonthName(m), 'מרחשון');
  assert.equal(hebrewMonthName('כסלו'), 'כסלו');
  assert.equal(withMarcheshvan('ראש חודש חשון'), 'ראש חודש מרחשון');
  assert.equal(withMarcheshvan('ג׳ בחשוון'), 'ג׳ במרחשון');
  assert.equal(withMarcheshvan('נחשון'), 'נחשון', 'a word that only holds the letters is not a month');
});

