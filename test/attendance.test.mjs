import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCells, summarize, colorFor, percentLabel, approvalCovers, studentSummary, markKey, statusOn, summaryFromCounts, attendanceRules, calcLine, DEFAULT_RULES, APPROVAL_MODES } from '../src/attendance.mjs';

// קבוצה של 20 תלמידים, כדי שאפשר יהיה לעבור או לא לעבור את סף 15.
const group = (id, n) => Array.from({ length: n }, (_, i) => ({ id: `${id}${i}`, groupId: id }));
const slot = (date, sederId = 'nb', order = 2, extra = {}) => ({ date, sederId, order, ...extra });
const marksFor = (students, date, sederId, status = 'present') =>
  new Map(students.map(s => [markKey(s.id, date, sederId), status]));

test('סדר עם 15 נוכחים לפחות מאותה קבוצה נחשב שהתקיים; תלמיד בלי רישום נספר כחסר', () => {
  const students = group('f', 20);
  const marks = marksFor(students.slice(0, 15), '2026-11-17', 'nb');
  const { cells, held } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  assert.equal(held.get('f|2026-11-17|nb').held, true);
  assert.equal(cells.get(markKey('f0', '2026-11-17', 'nb')), 'present');
  assert.equal(cells.get(markKey('f19', '2026-11-17', 'nb')), 'absent');
});

test('פחות מ־15 נרשמים: "לא התקיים רישום" לכל הקבוצה, ולא נספר באחוזים', () => {
  const students = group('f', 20);
  const marks = marksFor(students.slice(0, 14), '2026-11-17', 'nb');
  const { cells } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  // מי שנרשם מוצג כ"נרשם, לא נספר"; מי שלא נרשם: "לא התקיים רישום". שניהם מחוץ לאחוזים.
  assert.equal(cells.get(markKey('f0', '2026-11-17', 'nb')), 'uncounted-present');
  assert.equal(cells.get(markKey('f19', '2026-11-17', 'nb')), 'no-registration');
  assert.equal(summarize([cells.get(markKey('f0', '2026-11-17', 'nb')), cells.get(markKey('f19', '2026-11-17', 'nb'))]).denominator, 0);
});

test('הצהרת רושם נדרשת וחסרה: הרישום מוצג, והסדר לא נספר לאף אחד', () => {
  const students = group('f', 20);
  const marks = marksFor(students.slice(0, 18), '2026-11-17', 'nb');
  const counted = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  assert.equal(counted.cells.get(markKey('f0', '2026-11-17', 'nb')), 'present');
  const waiting = computeCells({ students, slots: [{ ...slot('2026-11-17'), undeclared: true }], marks, approvals: [] });
  assert.equal(waiting.cells.get(markKey('f0', '2026-11-17', 'nb')), 'uncounted-present');
  assert.equal(waiting.cells.get(markKey('f19', '2026-11-17', 'nb')), 'no-registration');
  assert.deepEqual(waiting.held.get('f|2026-11-17|nb'), { held: false, marked: 18, members: 20, undeclared: true });
});

test('תלמיד מושהה שנרשם: מוצג כסימן שחזר, ולא נספר', () => {
  const students = group('f', 20);
  students[3].statusPeriods = [{ status: 'suspended', startsOn: '2026-11-01' }];
  const marks = marksFor(students.slice(0, 18), '2026-11-17', 'nb');
  const { cells } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  assert.equal(cells.get(markKey('f3', '2026-11-17', 'nb')), 'suspended-marked');
  assert.equal(summarize([cells.get(markKey('f3', '2026-11-17', 'nb'))]).denominator, 0);
});

test('תיקון בדיעבד שמעביר את הסף מחזיר את הסדר להיספר', () => {
  const students = group('f', 20);
  const marks = marksFor(students.slice(0, 14), '2026-11-17', 'nb');
  assert.equal(computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] }).held.get('f|2026-11-17|nb').held, false);
  marks.set(markKey('f14', '2026-11-17', 'nb'), 'late');
  assert.equal(computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] }).held.get('f|2026-11-17|nb').held, true);
});

test('רישומי היעדרות בלבד לא קובעים שהתקיים רישום', () => {
  const students = group('f', 20);
  const marks = marksFor(students, '2026-11-17', 'nb', 'absent');
  const { held } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  assert.equal(held.get('f|2026-11-17|nb').held, false);
});

test('קבוצה אחרת לא קובעת רישום לקבוצה שלי', () => {
  const students = [...group('f', 20), ...group('a', 20)];
  const marks = marksFor(students.filter(s => s.groupId === 'f'), '2026-11-17', 'nb');
  const { cells } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  assert.equal(cells.get(markKey('a0', '2026-11-17', 'nb')), 'no-registration');
});

test('סף לפי קבוצה ובאחוזים', () => {
  const students = group('b', 10); // בוגרי קבוצה, קבוצה קטנה
  const marks = marksFor(students.slice(0, 4), '2026-11-17', 'nb');
  const thresholds = new Map([['b', { kind: 'percent', value: 30 }]]); // 30% מ־10 = 3
  const { held } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [], thresholds });
  assert.equal(held.get('b|2026-11-17|nb').held, true);
});

test('אישור מכסה חיסור; נוכח עם אישור נשאר נוכח', () => {
  const students = group('f', 20);
  const marks = marksFor(students.slice(0, 15), '2026-11-17', 'nb');
  const approvals = [{ id: 'x', studentIds: ['f19', 'f0'], startsOn: '2026-11-16', startOrder: 1, endsOn: '2026-11-18', endOrder: 4 }];
  const { cells } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals });
  assert.equal(cells.get(markKey('f19', '2026-11-17', 'nb')), 'approved');
  assert.equal(cells.get(markKey('f0', '2026-11-17', 'nb')), 'present');
});

test('טווח אישור לפי סדרים: מנגלה אחה"צ ביום הראשון', () => {
  const a = { id: 'x', studentIds: [], startsOn: '2026-11-17', startOrder: 3, endsOn: '2026-11-19', endOrder: 1 };
  assert.equal(approvalCovers(a, '2026-11-17', 2), false);
  assert.equal(approvalCovers(a, '2026-11-17', 3), true);
  assert.equal(approvalCovers(a, '2026-11-18', 4), true);
  assert.equal(approvalCovers(a, '2026-11-19', 1), true);
  assert.equal(approvalCovers(a, '2026-11-19', 2), false);
  assert.equal(approvalCovers({ ...a, cancelled: true }, '2026-11-18', 2), false);
});

test('אישור חוזר: רק בימים שנקבעו, בטווח הסדרים, עד התאריך', () => {
  // 2026-11-17 is a Tuesday (2)
  const a = { id: 'r', studentIds: [], startsOn: '2026-11-01', startOrder: 2, endsOn: '2026-11-01', endOrder: 2, recurrenceWeekdays: [2], recurrenceUntil: '2026-12-31' };
  assert.equal(approvalCovers(a, '2026-11-17', 2), true);
  assert.equal(approvalCovers(a, '2026-11-17', 3), false);
  assert.equal(approvalCovers(a, '2026-11-18', 2), false);
  assert.equal(approvalCovers(a, '2027-01-05', 2), false);
});

test('מושהה: נרשם אבל לא נספר; השהיה רטרואקטיבית', () => {
  const students = group('f', 20);
  students[19].statusPeriods = [{ status: 'active', startsOn: '2026-10-01' }, { status: 'suspended', startsOn: '2026-11-10' }];
  const marks = marksFor(students.slice(0, 15), '2026-11-17', 'nb');
  const { cells } = computeCells({ students, slots: [slot('2026-11-05'), slot('2026-11-17')], marks, approvals: [] });
  assert.equal(cells.get(markKey('f19', '2026-11-17', 'nb')), 'suspended');
  assert.equal(statusOn(students[19], '2026-11-05'), 'active');
});

test('לפני הצטרפות ומיום העזיבה לא נספר', () => {
  const students = group('f', 20);
  students[18].enrolledOn = '2026-11-18';
  students[19].exitOn = '2026-11-17';
  const marks = marksFor(students.slice(0, 15), '2026-11-17', 'nb');
  const { cells } = computeCells({ students, slots: [slot('2026-11-17')], marks, approvals: [] });
  assert.equal(cells.get(markKey('f18', '2026-11-17', 'nb')), 'not-eligible');
  assert.equal(cells.get(markKey('f19', '2026-11-17', 'nb')), 'not-eligible');
});

test('סדר שבוטל לא נספר לאף אחד', () => {
  const students = group('f', 20);
  const marks = marksFor(students, '2026-11-17', 'nb');
  const { cells } = computeCells({ students, slots: [slot('2026-11-17', 'nb', 2, { cancelledFor: new Set(['*']) })], marks, approvals: [] });
  assert.equal(cells.get(markKey('f0', '2026-11-17', 'nb')), 'cancelled');
});

test('calc-line round: an approved absence by the switch (separate by default since 2026-11-25, excluded when off); a late is presence', () => {
  const list = ['present', 'late', 'absent', 'approved', 'no-registration', 'suspended'];
  // the default (the switch on, 2026-11-25): an approved absence is in the calculation, and not as attendance
  const s = summarize(list);
  assert.deepEqual([s.denominator, s.actual], [4, 0.5]);
  const c = { present: 1, late: 1, absent: 1, approved: 1 };
  const off = summaryFromCounts(c, attendanceRules({ approvalMode: 'excluded' }));
  const on = summaryFromCounts(c, attendanceRules({ approvalMode: 'separate' }));
  assert.deepEqual([off.denominator, off.actual], [3, 2 / 3], 'off: left out of the calculation altogether');
  assert.deepEqual([on.denominator, on.actual], [4, 0.5], 'on: in the calculation, not as attendance');
  assert.deepEqual(summaryFromCounts(c), on, 'no rules = the default = on');
  // the old "counts as attendance" is gone: a stored present is read as excluded
  assert.deepEqual(attendanceRules({ approvalMode: 'present' }), { lateAbsentAfter: null, approvalMode: 'excluded' });
  // the default applies only to what was not saved: no setting, or a setting without approvalMode; a saved excluded stays
  assert.deepEqual(attendanceRules(null), DEFAULT_RULES);
  assert.deepEqual(attendanceRules({ lateAbsentAfter: 30 }), { lateAbsentAfter: 30, approvalMode: 'separate' });
  assert.deepEqual(attendanceRules({ lateAbsentAfter: null, approvalMode: 'excluded' }), { lateAbsentAfter: null, approvalMode: 'excluded' });
  assert.equal(DEFAULT_RULES.approvalMode, 'separate');
  assert.deepEqual(APPROVAL_MODES, ['excluded', 'separate']);
});

test('calc-line round: the calculation line, the two wordings exactly, label and text apart', () => {
  const OFF = 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור, וסדר שלא התקיים בו רישום, אינם נכללים בחישוב כלל.';
  const ON = 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור אינה נספרת כנוכחות. סדר שלא התקיים בו רישום אינו נכלל בחישוב כלל.';
  for (const audience of ['parents', 'staff']) {
    assert.equal(calcLine({ approvalMode: 'excluded' }, { audience }).line, OFF);
    assert.equal(calcLine({ approvalMode: 'separate' }, { audience }).line, ON);
    assert.equal(calcLine({ approvalMode: 'present' }, { audience }).line, OFF, 'a stored present reads as excluded');
  }
  const parts = calcLine({ approvalMode: 'separate' }, { audience: 'parents' });
  assert.equal(parts.label, 'חישוב אחוז הנוכחות:');
  assert.equal(parts.text, ON.slice('חישוב אחוז הנוכחות: '.length));
  assert.equal(parts.line, `${parts.label} ${parts.text}`);
  // the long-late rule: said to the staff only; to the parents a late is always presence
  const longLate = { approvalMode: 'excluded', lateAbsentAfter: 30 };
  assert.equal(calcLine(longLate, { audience: 'parents' }).line, OFF);
  assert.match(calcLine(longLate, { audience: 'staff' }).line, /^חישוב אחוז הנוכחות: איחור נספר כנוכחות, חוץ מאיחור של יותר מ־30 דקות, שאינו נספר כנוכחות\. /);
  assert.ok(!/כחיסור|חיסור באישור/.test(calcLine(longLate, { audience: 'staff' }).line + ON + OFF));
});

test('צבעים לפי האחוז המדויק: 70% צהוב, 40% אדום', () => {
  assert.equal(colorFor(0.7001), 'green');
  assert.equal(colorFor(0.7), 'yellow');
  assert.equal(colorFor(0.4001), 'yellow');
  assert.equal(colorFor(0.4), 'red');
  assert.equal(colorFor(null), 'none');
});

test('calc-line round: one percentage only, no "כולל אישורים"', () => {
  assert.deepEqual(percentLabel(summarize(['present', 'absent'])), { primary: '50%' });
  assert.deepEqual(percentLabel(summaryFromCounts({ present: 1, late: 0, absent: 0, approved: 1 }, { approvalMode: 'separate' })), { primary: '50%' });
  assert.deepEqual(percentLabel(summarize([])), { primary: '—' });
});

test('נגלה מוצ"ש נספר בתוך נגלה אחה"צ בסיכום לפי סדר', () => {
  const students = group('f', 20);
  const slots = [slot('2026-11-21', 'motzash', 5, { bucket: 'na' }), slot('2026-11-22', 'na', 3)];
  const marks = new Map([...marksFor(students.slice(0, 15), '2026-11-21', 'motzash'), ...marksFor(students.slice(0, 15), '2026-11-22', 'na')]);
  const { cells } = computeCells({ students, slots, marks, approvals: [] });
  const s = studentSummary(cells, slots, 'f0', { sederIds: new Set(['na']) });
  assert.equal(s.denominator, 2);
  assert.equal(s.actual, 1);
});
