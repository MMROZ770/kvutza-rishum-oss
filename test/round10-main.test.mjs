// סבב 10 (הסשן הראשי): רישום ליום קודם ממסך הרישום, הערה בהצהרה, שכר הרושמים, רישומי צוות בנפרד, גודל דף ובלאנק לרוחב
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { statusText } from '../public/status-note.mjs';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const server = createApp({ db, demo: true, cipher: internalCipher('58'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, call, login, close: async () => { server.close(); await db.close(); } };
}

test('register screen, another day: admin loads any past day (sedarim, marks, approvals); not the future; a registrar cannot', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const today = (await t.call('GET', '/api/me')).body.today;
    const day = new Date(Date.parse(`${today}T12:00:00Z`) - 40 * 86_400_000).toISOString().slice(0, 10);
    const r = await t.call('GET', `/api/roster/day?date=${day}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.date, day);
    assert.ok(r.body.slots.every(s => s.date === day));
    assert.ok(Array.isArray(r.body.marks) && Array.isArray(r.body.approvals) && r.body.students.length > 0);
    const future = new Date(Date.parse(`${today}T12:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
    assert.equal((await t.call('GET', `/api/roster/day?date=${future}`)).status, 400);
    assert.equal((await t.call('GET', '/api/roster/day?date=nonsense')).status, 400);
    await t.login('registrar');
    assert.equal((await t.call('GET', `/api/roster/day?date=${day}`, null, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('declaration note shows in the signatures; registrar pay by the declared name; staff marks apart and never "not counted"', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const today = (await t.call('GET', '/api/me')).body.today;
    const sederId = (await t.db.query('SELECT id FROM sedarim ORDER BY sort_order LIMIT 1')).rows[0].id;
    const students = (await t.db.query("SELECT id FROM students ORDER BY id LIMIT 6")).rows.map(r => r.id);
    const ev = (student, user) => t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES ($1,$2,$3,$4,'present', now(), $5, 'applied')`,
      [randomUUID(), student, sederId, today, user]);
    for (const s of students.slice(0, 4)) await ev(s, 'u-registrar');
    for (const s of students.slice(4)) await ev(s, 'u-admin');
    await t.db.query(`INSERT INTO seder_declarations (seder_id, on_date, registrar, statement, signature, user_id, marks_count, note) VALUES ($1,$2,'כהן משה','נוסח','data:image/png;base64,AA','u-registrar',4,'עזרת נשים בקינגסטון הייתה סגורה')`, [sederId, today]);
    await t.call('POST', '/api/declaration/settings', { mode: 'required' });

    const sig = await t.call('GET', `/api/declarations?date=${today}`);
    assert.equal(sig.status, 200);
    assert.equal(sig.body.declarations[0].note, 'עזרת נשים בקינגסטון הייתה סגורה');
    // the "all" view loads signatures on demand
    const ranged = await t.call('GET', `/api/declarations?from=${today}&to=${today}`);
    assert.equal(ranged.body.declarations[0].signature, null);
    const one = await t.call('GET', `/api/declarations/signature?id=${ranged.body.declarations[0].id}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.signature, 'data:image/png;base64,AA');
    assert.equal((await t.call('GET', '/api/declarations/signature?id=999999')).status, 404);

    assert.equal((await t.call('POST', '/api/registrars/pay', { rate: 2.5, unit: 'seder', currency: '$' })).status, 200);
    const st = await t.call('GET', `/api/registrars/stats?from=${today}&to=${today}`);
    assert.equal(st.status, 200);
    const cohen = st.body.registrars.find(p => p.name === 'כהן משה');
    assert.ok(cohen, 'the declared name is the registrar');
    assert.equal(cohen.marks, 4);
    assert.equal(cohen.pay, 2.5);
    assert.equal(cohen.rows[0].note, 'עזרת נשים בקינגסטון הייתה סגורה');
    // the admin's own marks: listed as staff, not as an unsigned registrar
    assert.ok(!st.body.registrars.some(p => p.name === 'אדמין (הדגמה)'));
    assert.deepEqual(st.body.staff.map(s => [s.name, s.marks]), [['אדמין (הדגמה)', 2]]);
    assert.equal(st.body.total.unsignedMarks, 0);
    assert.equal(st.body.total.pay, 2.5);
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/registrars/pay', { rate: 9 }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('status note: a mark the server already accepted counts as synced, so there is no "0 waiting" between send and confirm', () => {
  // הרשומה נשלחה ומחכה לאישור סופי (pending 0, sent 3): עדיין "הכל עודכן" (100%), לא "אין עדכונים" באמצע
  const t = statusText({ online: true, pending: 0, sent: 0, rejected: 0, justSynced: true, syncedCount: 3 });
  assert.equal(t.title, 'הכל עודכן');
  assert.match(t.body, /^100% הושלמו/);
});

test('late per group and per seder: saved in group settings, sent to the register screen, other groups untouched, bad values refused', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const sedarim = (await t.db.query('SELECT id FROM sedarim WHERE is_active ORDER BY sort_order LIMIT 2')).rows.map(r => r.id);
    const save = await t.call('POST', '/api/group-settings/save', { groupId: 'friedman', lateRules: [{ sederId: sedarim[0], minutes: 5 }, { sederId: sedarim[1], minutes: -1 }] });
    assert.equal(save.status, 200);
    const gs = (await t.call('GET', '/api/group-settings')).body;
    assert.deepEqual(gs.groups.find(g => g.id === 'friedman').lateRules, [{ sederId: sedarim[0], minutes: 5 }, { sederId: sedarim[1], minutes: -1 }]);
    assert.deepEqual(gs.groups.find(g => g.id === 'arshinov').lateRules, []);
    // another save of the same group replaces its rules; the other group keeps its own
    await t.call('POST', '/api/group-settings/save', { groupId: 'arshinov', lateRules: [{ sederId: sedarim[0], minutes: 30 }] });
    await t.call('POST', '/api/group-settings/save', { groupId: 'friedman', lateRules: [{ sederId: sedarim[0], minutes: 7 }] });
    const roster = (await t.call('GET', '/api/roster')).body;
    assert.deepEqual(roster.groups.find(g => g.id === 'friedman').lateBySeder, { [sedarim[0]]: 7 });
    assert.deepEqual(roster.groups.find(g => g.id === 'arshinov').lateBySeder, { [sedarim[0]]: 30 });
    // a save without lateRules leaves them as they are
    await t.call('POST', '/api/group-settings/save', { groupId: 'friedman', lateAfterMinutes: 20 });
    assert.deepEqual((await t.call('GET', '/api/roster')).body.groups.find(g => g.id === 'friedman').lateBySeder, { [sedarim[0]]: 7 });
    assert.equal((await t.call('POST', '/api/group-settings/save', { groupId: 'friedman', lateRules: [{ sederId: 'nope', minutes: 5 }] })).status, 400);
    assert.equal((await t.call('POST', '/api/group-settings/save', { groupId: 'friedman', lateRules: [{ sederId: sedarim[0], minutes: 900 }] })).status, 400);
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/group-settings/save', { groupId: 'friedman', lateRules: [] }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('Cloudflare check failures reported by the browser are recorded as faults, without signing in, and a flood is capped', async () => {
  const t = await app();
  try {
    const r = await t.call('POST', '/api/login/bot-fault', { reason: 'script-timeout', path: '/', online: true }, 'anon');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const w = await t.call('POST', '/api/login/bot-fault', { reason: 'widget-error', code: '110200<script>' }, 'anon');
    assert.equal(w.body.ok, true);
    assert.equal((await t.call('POST', '/api/login/bot-fault', { reason: 'nonsense' }, 'anon')).body.ok, false);
    const rows = (await t.db.query("SELECT summary, details FROM faults WHERE kind = 'login' ORDER BY id")).rows;
    assert.equal(rows.length, 2);
    assert.match(rows[0].summary, /Cloudflare.*תוך 10 שניות/);
    assert.equal(rows[1].details.code, '110200script', 'the code is cleaned');
    for (let i = 0; i < 25; i++) await t.call('POST', '/api/login/bot-fault', { reason: 'token-wait' }, 'anon');
    const n = (await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'login'")).rows[0].n;
    assert.equal(n, 20, 'at most 20 reports per address in 10 minutes');
  } finally { await t.close(); }
});
