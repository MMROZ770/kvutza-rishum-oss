// Round 22: the fixes from the test report (a partial user update keeps what was not sent, a new mashgiach is limited to his
// groups, a mashgiach changes only his groups' declaration settings), the registrars' count with the approvals afterwards,
// and the personal code for every role only on tablets that run 1.6.0 or later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { addDays, localDate } from '../src/schedule.mjs';
import { codeEligible, registrarsKey, legacyApp } from '../src/tablet-signin.mjs';

const cipher = internalCipher('ef'.repeat(32));

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = async (who, email, password) => call('POST', '/api/login/password', { email: email ?? DEMO_USERS[who].email, password: password ?? DEMO_USERS[who].password }, who);
  return { db, call, login, close: async () => { server.close(); await db.close(); } };
}

/** a mashgiach of the friedman group only, with a password (demo) */
async function addMashgiach(t, extra = {}) {
  const out = await t.call('POST', '/api/users/save', { displayName: 'משגיח בדיקה', role: 'mashgiach', emails: ['m22@example.test'], phones: ['929-555-0122'], password: 'mashgiach-22-pass',
    scopes: [{ kind: 'group', id: 'friedman' }], ...extra }, 'admin');
  assert.equal(out.status, 200, JSON.stringify(out.body));
  return out.body.id;
}

test('עדכון חלקי של משתמש (כמו מחיבור AI) משאיר את מה שלא נשלח; משגיח חדש מוגבל לקבוצות שלו', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const id = await addMashgiach(t);
    const row = async () => (await t.db.query('SELECT scope_all, phone, extra_phones, email, is_active, role FROM users WHERE id = $1', [id])).rows[0];
    const scopes = async () => (await t.db.query('SELECT scope_kind, scope_id FROM user_scopes WHERE user_id = $1 ORDER BY scope_id', [id])).rows.map(r => `${r.scope_kind}:${r.scope_id}`);
    assert.equal((await row()).scope_all, false, 'משגיח חדש בלי בחירה מפורשת: רק הקבוצות שלו');
    assert.deepEqual(await scopes(), ['group:friedman']);
    // an exception that stays through a partial update
    await t.db.query("INSERT INTO user_permission_overrides VALUES ($1, 'messages.send', false)", [id]);
    // only a phone: nothing else changes
    const upd = await t.call('POST', '/api/users/save', { id, phones: ['929-555-0122', '929-555-0133'] }, 'admin');
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    const after = await row();
    assert.equal(after.scope_all, false, 'scopeAll לא נשלח: נשאר מוגבל');
    assert.equal(after.role, 'mashgiach');
    assert.equal(after.email, 'm22@example.test', 'המייל נשאר');
    assert.equal(after.is_active, true);
    assert.equal(after.extra_phones.length, 1);
    assert.deepEqual(await scopes(), ['group:friedman'], 'הקבוצות נשארות');
    assert.equal((await t.db.query("SELECT granted FROM user_permission_overrides WHERE user_id = $1 AND permission = 'messages.send'", [id])).rows[0]?.granted, false, 'החריג נשאר');
    // an explicit "all students" is still possible, and is kept by the next partial update
    await t.call('POST', '/api/users/save', { id, scopeAll: true }, 'admin');
    await t.call('POST', '/api/users/save', { id, displayName: 'משגיח בדיקה 2' }, 'admin');
    assert.equal((await row()).scope_all, true);
    // the users list says a mashgiach is limited by default (the form opens with "only chosen groups")
    assert.ok((await t.call('GET', '/api/users', null, 'admin')).body.scopedRoles.includes('mashgiach'));
  } finally { await t.close(); }
});

test('משגיח: לא משנה הגדרות כלליות של ההצהרה ולא את התעריף; סף ואישור בדיעבד רק בקבוצות שלו', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await addMashgiach(t);
    await t.login('m', 'm22@example.test', 'mashgiach-22-pass');
    const sederId = (await t.db.query('SELECT id FROM sedarim ORDER BY sort_order LIMIT 1')).rows[0].id;
    const date = addDays(localDate(), -1);
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'off' }, 'm')).status, 403, 'חובת ההצהרה לכל הישיבה: רק מנהל או אדמין');
    assert.equal((await t.call('POST', '/api/declaration/settings', { text: 'נוסח אחר לגמרי של ההצהרה, ארוך מספיק' }, 'm')).status, 403);
    assert.equal((await t.call('POST', '/api/declaration/settings', { groupThresholds: { arshinov: 3 } }, 'm')).status, 403, 'סף של קבוצה שאינה שלו');
    assert.equal((await t.call('POST', '/api/declaration/settings', { groupThresholds: { friedman: 3 } }, 'm')).status, 200, 'סף של הקבוצה שלו');
    assert.equal((await t.db.query("SELECT declaration_threshold FROM registration_groups WHERE id = 'friedman'")).rows[0].declaration_threshold, 3);
    assert.equal((await t.call('POST', '/api/registrars/pay', { rate: 500, unit: 'seder' }, 'm')).status, 403, 'התעריף: רק מנהל או אדמין');
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId, date, groupId: 'arshinov' }, 'm')).status, 403);
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId, date, groupId: '*' }, 'm')).status, 403, '"כל הקבוצות" רק למי שרואה את כולן');
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId, date, groupId: 'friedman' }, 'm')).status, 200);
    // the admin still changes everything
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'optional' }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/registrars/pay', { rate: 5, unit: 'seder' }, 'admin')).status, 200);
  } finally { await t.close(); }
});

test('ספירת רישומים: אישור בדיעבד נספר, ובלי תאריך התחלה הספירה לא תלויה בהצהרה (כמו בטבלת הנוכחות)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const date = addDays(localDate(), -1);
    const sederId = (await t.db.query('SELECT id FROM sedarim ORDER BY sort_order LIMIT 1')).rows[0].id;
    const members = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' AND deleted_at IS NULL ORDER BY id LIMIT 4")).rows;
    for (const s of members) {
      await t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now() - interval '1 hour', 'u-registrar', 'applied')`, [s.id, sederId, date]);
    }
    const stats = async () => (await t.call('GET', `/api/registrars/stats?from=${addDays(date, -3)}&to=${addDays(date, 1)}`, null, 'admin')).body;
    // "required" without a start date: the declarations are collected and the count does not depend on them
    await t.call('POST', '/api/declaration/settings', { mode: 'required', from: null }, 'admin');
    assert.equal((await stats()).total.marks, 4, 'בלי תאריך התחלה: נספר');
    await t.call('POST', '/api/declaration/settings', { mode: 'required', from: addDays(date, -3) }, 'admin');
    const before = await stats();
    assert.equal(before.total.marks, 0);
    assert.equal(before.total.unsignedMarks, 4);
    const row = before.registrars[0].rows[0];
    assert.equal(row.groups[0].groupId, 'friedman', 'הפירוט אומר באיזו קבוצה');
    assert.equal(row.sederId, sederId);
    // the approval afterwards, from the details: the row counts, and so does the attendance table
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId, date, groupId: 'friedman' }, 'admin')).status, 200);
    const after = await stats();
    assert.equal(after.total.marks, 4, 'אחרי אישור בדיעבד הרישומים נספרים');
    assert.equal(after.total.unsignedMarks, 0);
    assert.equal(after.registrars[0].rows[0].waived, true);
    // a signature of another registrar for the same group counts too (as in the attendance table); round 23: only when he marked in
    // that group of the seder himself (src/declaration-rule.mjs)
    await t.call('POST', '/api/declaration/waive', { sederId, date, groupId: 'friedman', undo: true }, 'admin');
    assert.equal((await stats()).total.marks, 0);
    await t.db.query("INSERT INTO users (id, display_name, role) VALUES ('u-reg22', 'רושם אחר', 'registrar')");
    await t.db.query(`INSERT INTO seder_declarations (seder_id, on_date, registrar, statement, signature, user_id, marks_count, group_id) VALUES ($1, $2, 'רושם אחר', 'x', 'y', 'u-reg22', 4, 'friedman')`, [sederId, date]);
    assert.equal((await stats()).total.marks, 0, 'a signature by someone who marked nothing there does not count');
    const fifth = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' AND deleted_at IS NULL ORDER BY id OFFSET 4 LIMIT 1")).rows[0].id;
    await t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), 'u-reg22', 'applied')`, [fifth, sederId, date]);
    const signedByOther = await stats();
    assert.equal(signedByOther.total.marks, 5, 'his signature covers the other registrar\'s marks too');
    assert.equal(signedByOther.total.sedarim, 1, 'the seder and group count once, for the signer');
    // the registrar's own screen counts the same way
    await t.login('registrar');
    const mine = (await t.call('GET', `/api/registrars/mine?from=${addDays(date, -3)}&to=${addDays(date, 1)}`, null, 'registrar')).body;
    assert.equal(mine.total.marks, 4);
    assert.equal(mine.total.unsignedMarks, 0);
  } finally { await t.close(); }
});

test('קוד אישי לכל התפקידים: רק בטאבלט עם 1.6.0 ומעלה; טאבלט ישן מקבל רק רושמים', async () => {
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 4 });
    await db.query("INSERT INTO users (id, display_name, email, role) VALUES ('u-m22', 'משגיח קוד', 'm22code@example.test', 'mashgiach') ON CONFLICT (id) DO NOTHING");
    await db.query("UPDATE users SET personal_code_allowed = true WHERE id IN ('u-registrar', 'u-m22')");
    assert.equal(legacyApp({ versionCode: 32 }), true);
    assert.equal(legacyApp({ versionCode: 33 }), false);
    assert.equal(legacyApp(null), true);
    assert.equal(await codeEligible(db, 'u-m22'), false, 'המתג כבוי: רק רושם');
    assert.equal(await codeEligible(db, 'u-registrar'), true);
    await db.query("INSERT INTO settings (key, value) VALUES ('personal_code_all', 'true') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
    assert.equal(await codeEligible(db, 'u-m22'), true, 'המתג דלוק: כל מי שמותר לו');
    assert.equal(await codeEligible(db, 'u-m22', { legacy: true }), false, 'טאבלט עם גרסה ישנה: רק רושמים');
    assert.equal(await codeEligible(db, 'u-registrar', { legacy: true }), true);
    await db.query("UPDATE users SET personal_code_allowed = false WHERE id = 'u-registrar'");
    assert.equal(await codeEligible(db, 'u-registrar', { legacy: true }), false, 'גם בטאבלט ישן: לפי ההגדרה של המשתמש');
    await db.query("UPDATE users SET tablet_pin = '{}' WHERE id = 'u-m22'");
    assert.notEqual(await registrarsKey(db), await registrarsKey(db, true), 'הטאבלט הישן והחדש מקבלים רשימה אחרת');
  } finally { await db.close(); }
});

test('איחור ואישור יחד: מוצגים שניהם, ואיחור ארוך עם אישור נספר כמו אישור', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 1 }, attendanceRules: { lateAbsentAfter: 30, approvalMode: 'separate' } }, 'admin');
    const date = addDays(localDate(), -1);
    const grid = async () => (await t.call('GET', `/api/attendance?from=${date}&to=${date}`, null, 'admin')).body;
    const g0 = await grid();
    const j = g0.slots.findIndex(sl => sl.date === date);
    assert.ok(j >= 0, 'a seder yesterday');
    const sl = g0.slots[j];
    const [a, b] = g0.students.filter(s => s.groupId === 'friedman');
    // a: late 44 minutes (a long late) with an approval; b: late 10 minutes, no approval
    assert.equal((await t.call('POST', '/api/attendance/set', { studentId: a.id, sederId: sl.sederId, date, status: 'late', lateMinutes: 44 }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/attendance/set', { studentId: b.id, sederId: sl.sederId, date, status: 'late', lateMinutes: 10 }, 'admin')).status, 200);
    const made = await t.call('POST', '/api/approvals', { studentIds: [a.id], reason: 'home', startsOn: date, startSeder: sl.sederId, endsOn: date, endSeder: sl.sederId, keepMarks: true }, 'admin');
    assert.ok([200, 409].includes(made.status), JSON.stringify(made.body));
    if (made.status === 409) assert.equal((await t.call('POST', '/api/approvals', { studentIds: [a.id], reason: 'home', startsOn: date, startSeder: sl.sederId, endsOn: date, endSeder: sl.sederId, marks: 'keep' }, 'admin')).status, 200);
    const g = await grid();
    const ra = g.students.find(s => s.id === a.id), rb = g.students.find(s => s.id === b.id);
    assert.equal(ra.cells[j], 'L', 'the mark stays a late');
    assert.equal(ra.minutes[j], 44);
    assert.equal(ra.approved?.[j], true, 'and the approval is shown with it');
    assert.ok(!rb.approved?.[j], 'no approval: a plain late');
    // counting: the long late with an approval counts as an approval (approvalMode separate: in the denominator, not attended)
    assert.equal(ra.overall.attended, 0);
    assert.equal(ra.overall.denominator, 1);
    assert.deepEqual([ra.overall.absent, ra.overall.withApprovals], [0, undefined], 'not an absence; one percentage only (calc-line round)');
    // the switch off (excluded): the long late with an approval is left out of the calculation altogether
    await t.call('POST', '/api/settings/save', { attendanceRules: { lateAbsentAfter: 30, approvalMode: 'excluded' } }, 'admin');
    const ex = (await grid()).students.find(s => s.id === a.id);
    assert.deepEqual([ex.overall.attended, ex.overall.denominator], [0, 0]);
  } finally { await t.close(); }
});

test('הגיליון החי: "ר44" נכתב וגם נקרא; הבוט לא מקבל איחור, גם לא איחור ארוך', async () => {
  const { cellValue, parseEdit, acceptsValue } = await import('../src/live-sheet.mjs');
  assert.equal(cellValue('L', 44, true), 'ר44');
  assert.equal(cellValue('L', 44), 44);
  assert.equal(cellValue('L', null, true), 'ר איחור');
  assert.deepEqual(parseEdit('ר44'), { status: 'late', minutes: 44 });
  assert.equal(acceptsValue('ר44'), true);
  assert.equal(acceptsValue('ר איחור'), true);
  const { withoutLate } = await import('../src/bot-student-data.mjs');
  const report = { rules: { lateAbsentAfter: 30, approvalMode: 'separate' }, students: [{ cells: ['L', 'L', 'L', 'P'], minutes: [10, 44, 50, null], approved: [false, true, false, false] }] };
  const out = withoutLate(report).students[0];
  // calc-line round (the user): as in the portal, every late is presence, a long late too, with or without an approval; no minutes
  assert.deepEqual(out.cells, ['P', 'P', 'P', 'P']);
  assert.deepEqual(out.minutes, [null, null, null, null]);
});
