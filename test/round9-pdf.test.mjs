// סבב 9: הדפסה ל־PDF. הפריסה של טבלה על דפי A4 (print-layout.mjs): כיוון, גופן, חלוקה לקבוצות עמודות ולדפים.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planPrint, paginate, balancedPartition, fitWidths, detectKeep, statusParser, cellView, columnKinds, longPeriod, pageBox, rangeLabel, subLabel, STATUS_MARK, GEOM, A4, FONT, PAPER } from '../public/print-layout.mjs';
import { addDays, weekdayIndex, hebrewDate } from '../public/hebrew.mjs';

// רוחב משוער של טקסט בגופן 10pt (מ"מ), במקום מדידה בדפדפן
const measure = (t, bold) => [...String(t)].length * (bold ? 1.95 : 1.8);
const STATUS = { present: { label: 'נוכח' }, late: { label: 'איחור' }, absent: { label: 'חסר' }, approved: { label: 'באישור' }, none: { label: 'לא התקיים רישום' }, suspended: { label: 'מושהה' },
  uncounted: { label: 'נרשם, הסדר לא נספר' }, 'uncounted-late': { label: 'נרשם באיחור, הסדר לא נספר' }, 'suspended-marked': { label: 'מושהה שנרשם (לא נספר)' } };
const parseStatus = statusParser(STATUS);

/** טבלה במבנה של ייצוא טבלת הנוכחות: שם, ישיבה, קבוצה, אחוזים, ומשבצת לכל סדר בכל יום (date + short) */
function attendanceSheet(from, days, students = 72) {
  const columns = [{ header: 'שם', width: 26 }, { header: 'ישיבה', width: 16 }, { header: 'קבוצה', width: 18 }, { header: 'כללי', type: 'percent', width: 9 },
    ...['חסידות בוקר', 'נגלה אחה״צ', 'נגלה ערב', 'חסידות ערב'].map(header => ({ header, type: 'percent', width: 12 }))];
  for (let d = 0; d < days; d++) {
    const date = addDays(from, d);
    const wd = weekdayIndex(date);
    if (wd === 6) continue;
    for (const short of wd === 5 ? ['ח״ב'] : ['ח״ב', 'נ״ב', 'נ״א', 'ח״ע']) columns.push({ header: `${hebrewDate(date, { style: 'short' })} ${short}`, width: 11, date, short });
  }
  const labels = ['נוכח', 'נוכח', 'נוכח', 'איחור 23', 'חסר', 'באישור', 'לא התקיים רישום', ''];
  const rows = Array.from({ length: students }, (_, s) => columns.map((c, i) => (i === 0 ? `תלמיד ${s} כהן` : i === 1 ? 'כפר חב"ד' : i === 2 ? 'קבוצת הרב פרידמן' : c.type === 'percent' ? ((s * 7 + i) % 100) / 100 : labels[(s + i) % labels.length])));
  return { sheetName: 'נוכחות', columns, rows };
}
const nonKeep = (plan, sheet) => sheet.columns.map((_, i) => i).filter(i => !plan.keep.includes(i));

test('התוויות של מצבי הנוכחות בבדיקה הן אלה שבמערכת (ui.mjs)', () => {
  const ui = readFileSync(new URL('../public/ui.mjs', import.meta.url), 'utf8');
  for (const [key, s] of Object.entries(STATUS)) {
    assert.ok(STATUS_MARK[key], key);
    assert.match(ui, new RegExp(`['"]?${key}['"]?: \\{ label: '${s.label.replace(/[()]/g, '\\$&')}'`), `${key}: ${s.label}`);
  }
});

test('משבצת נוכחות: סימן וצבע; אחוז בצבע לפי הסף של המערכת; טלפון ומייל משמאל לימין', () => {
  assert.deepEqual(cellView('נוכח', 'status', parseStatus), { text: '✓', cls: 'mark g' });
  assert.deepEqual(cellView('איחור 16', 'status', parseStatus), { text: '16׳', cls: 'mark a' });
  assert.deepEqual(cellView('איחור', 'status', parseStatus), { text: '◷', cls: 'mark a' });
  assert.deepEqual(cellView('חסר', 'status', parseStatus), { text: '✗', cls: 'mark r' });
  assert.deepEqual(cellView('באישור', 'status', parseStatus), { text: 'א', cls: 'mark b' });
  assert.deepEqual(cellView('נרשם, הסדר לא נספר', 'status', parseStatus), { text: '✓', cls: 'mark u' });
  assert.deepEqual(cellView(0.87, 'percent'), { text: '87%', cls: 'num g' });
  assert.equal(cellView(0.7, 'percent').cls, 'num y');           // ירוק רק מעל 70%
  assert.equal(cellView(0.4, 'percent').cls, 'num r');           // צהוב רק מעל 40%
  assert.deepEqual(cellView(null, 'percent'), { text: '', cls: '' });
  assert.equal(cellView('+1-718-555-1000', 'text').ltr, true);
  assert.equal(cellView('name@example.test', 'text').ltr, true);
  assert.equal(cellView('בניין 1414', 'text').ltr, false);
  // עמודה שכל הערכים בה הם מצבי נוכחות מסומנת status, גם בלי date; עמודה מעורבת נשארת טקסט
  assert.deepEqual(columnKinds([{ header: 'א' }, { header: 'ב' }, { header: 'ג', type: 'number' }], [['נוכח', 'נוכח', 3], ['חסר', 'הערה', 4]], parseStatus), ['status', 'text', 'number']);
});

test('חלוקה לדפים: שורה לא נחתכת, ושורה אחת לבד בדף האחרון לא נשארת', () => {
  assert.deepEqual(paginate([5, 5, 5, 5, 5], 12), [[0, 2], [2, 4], [4, 5]]);
  const pages = paginate(Array(10).fill(5), 24);
  assert.deepEqual(pages, [[0, 4], [4, 7], [7, 10]]);
  for (const [a, b] of pages) assert.ok((b - a) * 5 <= 24);
  assert.deepEqual(paginate([5, 5, 40, 5], 22), [[0, 2], [2, 3], [3, 4]]);   // שורה גבוהה מדף: לבד בדף
  assert.deepEqual(paginate([], 30), [[0, 0]]);                               // טבלה ריקה: דף אחד עם הכותרות
  // כל השורות מופיעות פעם אחת, לפי הסדר
  const h = Array.from({ length: 97 }, (_, i) => 4 + (i % 5));
  const p = paginate(h, 60);
  assert.equal(p[0][0], 0); assert.equal(p.at(-1)[1], 97);
  for (let k = 1; k < p.length; k++) assert.equal(p[k][0], p[k - 1][1]);
  for (const [a, b] of p) assert.ok(h.slice(a, b).reduce((n, x) => n + x, 0) <= 60);
});

test('חלוקה מאוזנת של עמודות לקבוצות, ורוחב עמודות שנכנס בדף', () => {
  assert.deepEqual(balancedPartition([10, 10, 10, 10, 10], 30), [[0, 1, 2], [3, 4]]);
  assert.deepEqual(balancedPartition([20, 20, 20, 20], 50), [[0, 1], [2, 3]]);
  assert.equal(balancedPartition([60], 50), null);
  const metrics = [{ min: 10, max: 10, pad: 2, grow: 1.6 }, { min: 5, max: 40, pad: 2, grow: 2.5 }, { min: 8, max: 12, pad: 2, grow: 2.5 }];
  const roomy = fitWidths(metrics, [0, 1, 2], 10, 100, false);
  assert.ok(roomy.reduce((n, x) => n + x, 0) <= 100.001);
  assert.ok(roomy[0] >= 12 && roomy[1] >= 42 && roomy[2] >= 14);
  assert.equal(fitWidths(metrics, [0, 1, 2], 10, 50, false), null);            // לא נכנס בלי לשבור שורות
  const tight = fitWidths(metrics, [0, 1, 2], 10, 50, true);
  assert.ok(Math.abs(tight.reduce((n, x) => n + x, 0) - 50) < 0.01);
  assert.equal(tight[2], 14);                                                 // העמודה הקצרה מקבלת את כל הרוחב שלה, הארוכה נשברת
  assert.equal(fitWidths(metrics, [0, 1, 2], 10, 20, true), null);
});

test('עמודות הזיהוי שחוזרות בכל קבוצה: שם (או שם משפחה ושם פרטי) ות"ז', () => {
  assert.deepEqual(detectKeep([{ header: 'שם' }, { header: 'ישיבה' }]), [0]);
  assert.deepEqual(detectKeep([{ header: 'שם משפחה' }, { header: 'שם פרטי' }, { header: 'שם פרטי לתצוגה' }, { header: 'שם האב' }]), [0, 1]);
  assert.deepEqual(detectKeep([{ header: 'שם' }, { header: 'טלפון' }, { header: 'ת"ז' }]), [0, 2]);
  assert.deepEqual(detectKeep([{ header: 'תאריך' }, { header: 'סדר' }]), [0]);
  assert.deepEqual(detectKeep([{ header: 'תאריך' }, { header: 'מזהה', keep: true }]), [1]);
});

test('טבלה צרה: דף לאורך, גופן מלא, קבוצה אחת', () => {
  const sheet = { columns: [{ header: 'רושם' }, { header: 'תאריך' }, { header: 'סדר' }, { header: 'רישומים', type: 'number' }], rows: Array.from({ length: 23 }, (_, i) => [`רושם ${i}`, 'ה׳ כסלו', 'חסידות בוקר', i]) };
  const plan = planPrint(sheet, { measure, parseStatus });
  assert.equal(plan.orientation, 'portrait');
  assert.equal(plan.fontPt, FONT.max);
  assert.equal(plan.groups.length, 1);
  assert.deepEqual(plan.groups[0].cols, [0, 1, 2, 3]);
  assert.ok(plan.groups[0].widths.reduce((n, x) => n + x, 0) <= plan.box.tw + 0.01);
  assert.equal(plan.legend, false);
  assert.equal(plan.estPages, 1);
});

test('טבלת נוכחות לשבוע: טבלה אחת ברוחב הדף, עם מקרא', () => {
  const sheet = attendanceSheet('2026-11-15', 6);
  const plan = planPrint(sheet, { measure, parseStatus });
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups[0].cols.length, sheet.columns.length);
  assert.ok(plan.fontPt >= FONT.min);
  assert.ok(plan.legend);
  assert.ok(plan.groups[0].widths.reduce((n, x) => n + x, 0) <= plan.box.tw + 0.01);
  assert.equal(longPeriod(sheet), null);
});

test('טבלת נוכחות לחודש: קבוצות ברוחב דף, השם חוזר בכל אחת, כל עמודה פעם אחת ולפי הסדר, יום לא מתפצל', () => {
  const sheet = attendanceSheet('2026-10-20', 31);
  const plan = planPrint(sheet, { measure, parseStatus });
  assert.ok(plan.groups.length > 1, `${plan.groups.length} groups`);
  assert.ok(plan.fontPt >= 7.5);
  const seen = [];
  for (const g of plan.groups) {
    assert.deepEqual(g.cols.slice(0, plan.keep.length), plan.keep);
    assert.ok(g.widths.reduce((n, x) => n + x, 0) <= plan.box.tw + 0.01, 'נכנס ברוחב הדף');
    assert.ok(g.label);
    seen.push(...g.cols.slice(plan.keep.length));
  }
  assert.deepEqual(seen, nonKeep(plan, sheet));
  // היום האחרון של קבוצה לא ממשיך בקבוצה הבאה
  for (let k = 1; k < plan.groups.length; k++) {
    const prev = plan.groups[k - 1].cols.at(-1), next = plan.groups[k].cols[plan.keep.length];
    if (sheet.columns[prev].date && sheet.columns[next].date) assert.notEqual(sheet.columns[prev].date, sheet.columns[next].date);
  }
  assert.ok(plan.estPages >= plan.groups.length);
  assert.equal(longPeriod(sheet), null);                                      // עד חודש: בלי שאלה
});

test('תקופה ארוכה: בחירה בין סיכום לבין שבוע־שבוע, וכל אחד נכנס בדף', () => {
  const sheet = attendanceSheet('2025-11-20', 365, 40);
  const long = longPeriod(sheet);
  assert.equal(long.days, 365);
  assert.ok(long.slots > 900);
  const summary = planPrint(sheet, { measure, parseStatus, mode: 'summary' });
  assert.equal(summary.groups.length, 1);
  assert.ok(summary.groups[0].cols.every(i => !sheet.columns[i].date));
  assert.equal(summary.legend, false);
  assert.ok(summary.estPages <= 3);
  const weeks = planPrint(sheet, { measure, parseStatus, mode: 'weeks' });
  assert.equal(weeks.groups[0].label, 'סיכום');
  assert.ok(weeks.groups[0].cols.every(i => !sheet.columns[i].date));
  const weekOf = d => addDays(d, -weekdayIndex(d));
  for (const g of weeks.groups.slice(1)) {
    const ws = new Set(g.cols.filter(i => sheet.columns[i].date).map(i => weekOf(sheet.columns[i].date)));
    assert.equal(ws.size, 1, g.label);
    assert.match(g.label, /^שבוע /);
    assert.ok(g.widths.reduce((n, x) => n + x, 0) <= weeks.box.tw + 0.01);
  }
  assert.ok(weeks.groups.length >= 52);
});

test('הבלאנק: לאורך ביחס המקורי, לרוחב נמתח לכל הרוחב באותו גובה; הדף A4 או Letter בשני הכיוונים', () => {
  for (const paper of ['a4', 'letter']) {
    const size = PAPER[paper];
    const portrait = pageBox('portrait', { legend: true, paper });
    const land = pageBox('landscape', { legend: true, paper });
    for (const box of [portrait, land]) {
      assert.deepEqual([box.page.w, box.page.h].sort(), [size.w, size.h].sort());
      assert.ok(box.lhW <= box.w + 1e-9);
      assert.ok(box.body > 100);
    }
    assert.ok(Math.abs(portrait.lhH / portrait.lhW - GEOM.lhRatio) < 1e-9);
    assert.ok(Math.abs(land.lhW - land.w) < 1e-9, 'לרוחב: הבלאנק ברוחב הדף');
    assert.ok(Math.abs(land.lhH - portrait.lhH) < 1e-9, 'לרוחב: אותו גובה כמו לאורך (הכיתוב לא גדל)');
    assert.ok(portrait.w < land.w);
  }
  assert.equal(pageBox('portrait').paper, 'a4');
  assert.equal(pageBox('portrait', { paper: 'letter' }).page.w, 215.9);
});

test('תוויות: טווח תאריכים עברי ושם הסדר בכותרת', () => {
  assert.equal(rangeLabel('2026-11-15', '2026-11-20'), 'ה׳–י׳ כסלו');
  assert.equal(rangeLabel('2026-11-08', '2026-11-15'), 'כ״ח מרחשון – ה׳ כסלו');
  assert.equal(subLabel({ header: 'ה׳ כסלו ח״ב', date: '2026-11-15' }), 'ח״ב');
  assert.equal(subLabel({ header: 'משהו', date: '2026-11-15', short: 'נ״ב' }), 'נ״ב');
  assert.equal(longPeriod({ columns: [{ header: 'שם' }] }), null);
  assert.ok(longPeriod({ columns: [{ header: 'a', date: '2026-01-01' }, { header: 'b', date: '2026-02-01' }] }));
});
