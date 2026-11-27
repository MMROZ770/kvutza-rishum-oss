// סבב 11: מה רושם (תלמיד שרושם נוכחות) יכול לקרוא ולעשות. הרושם רואה רק את מה שצריך לרישום של הקבוצות שלו.
// הבדיקה הראשונה היא גדר: כל כתובת קריאה חדשה שנפתחת לרושם חייבת להיכנס לרשימה כאן במודע.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { zonedTime, addDays, localDate } from '../src/schedule.mjs';

/** A recent Monday to Thursday, so the day's sedarim exist whatever day the tests run on */
function recentWeekday() {
  let d = addDays(localDate(), -1);
  while (![1, 2, 3, 4].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDays(d, -1);
  return d;
}

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

async function app({ now = null } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher: internalCipher('5c'.repeat(32)), transports, ...(now ? { now } : {}) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, p, body, who = 'registrar') => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, call, login, transports, close: async () => { server.close(); await db.close(); } };
}

/** כל כתובות הקריאה שרושם מקבל עליהן תשובה (200). כל השאר נדחות. */
const REGISTRAR_READS = [
  '/api/ai/status', '/api/altcha/challenge', '/api/attendance/texts', '/api/dashboard/layout', '/api/declaration/settings', '/api/devices/mine',
  '/api/events', '/api/features', '/api/health', '/api/login/options', '/api/lookups', '/api/mcp/connections', '/api/me', '/api/passkeys', '/api/prefs',
  // round 22: the server's public mesh keys (public keys only; the page encrypts waiting marks with them and checks receipts)
  '/api/mesh/keys',
  '/api/reminders', '/api/reminders/alerts', '/api/reminders/morning/preview', '/api/reminders/rules', '/api/reminders/staff', '/api/roster',
  '/api/session/check', '/api/sessions', '/api/settings', '/api/sheets', '/api/signin-policy', '/api/tablet-code', '/api/time', '/api/views',
];

test('a registrar can read only the routes on the list (a new read route for registrars must be added here on purpose)', async () => {
  const t = await app();
  try {
    await t.login('registrar');
    const routes = new Set();
    for (const f of readdirSync(SRC).filter(f => f.endsWith('.mjs'))) {
      for (const m of readFileSync(path.join(SRC, f), 'utf8').matchAll(/'GET (\/api\/[^']+)'/g)) routes.add(m[1]);
    }
    assert.ok(routes.size > 100, 'the route scan found the routes');
    const open = [];
    // round 16: /api/live is a stream that never ends (heartbeats for anyone, signed in or not); it carries no data of its own
    routes.delete('/api/live');
    for (const r of [...routes].sort()) {
      const res = await t.call('GET', r);
      if (res.status === 200) open.push(r);
      else assert.ok([400, 401, 403, 404].includes(res.status), `${r} answered ${res.status}`);
    }
    assert.deepEqual(open, [...REGISTRAR_READS].sort());
    // and what he gets holds nothing about students outside his groups or about the staff
    const roster = (await t.call('GET', '/api/roster')).body;
    assert.ok(roster.students.length > 0 && roster.students.every(s => ['friedman', 'arshinov'].includes(s.groupId)));
    const staff = (await t.call('GET', '/api/reminders/staff')).body.staff;
    assert.ok(staff.every(u => u.id === 'u-registrar'), 'not the staff list (at most himself)');
  } finally { await t.close(); }
});

test('a registrar uses reminders and tasks only for himself: no tasks for staff, no reminders to other addresses', async () => {
  const t = await app();
  try {
    await t.login('registrar'); await t.login('admin');
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    // a task for a staff member: refused
    const forAdmin = await t.call('POST', '/api/reminders', { kind: 'task', title: 'בדיקה', assignee: 'u-admin' });
    assert.equal(forAdmin.status, 403);
    assert.match(forAdmin.body.error, /רושם יכול ליצור משימות רק לעצמו/);
    // a reminder to somebody else's address or phone: refused
    const toStranger = await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'בדיקה', dueAt: soon, channels: ['email'], targets: { email: ['stranger@example.test'] } });
    assert.equal(toStranger.status, 403);
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'בדיקה', dueAt: soon, channels: ['sms'], targets: { sms: ['+12125550123'] } })).status, 403);
    // for himself: fine
    const mine = await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'להחזיר את הטאבלט', dueAt: soon, channels: ['email'], targets: { email: [DEMO_USERS.registrar.email] } });
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'task', title: 'משימה שלי' })).status, 200);
    // staff are not limited by this
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'task', title: 'לבדוק', assignee: 'u-manager' }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'בדיקה', dueAt: soon, channels: ['email'], targets: { email: ['other@example.test'] } }, 'admin')).status, 200);
    assert.ok((await t.call('GET', '/api/reminders/staff', null, 'admin')).body.staff.length > 1);
  } finally { await t.close(); }
});

test('a malformed id is a bad request (400), not a server fault', async () => {
  const t = await app();
  try {
    await t.login('registrar');
    for (const r of ['/api/reminders/done', '/api/reminders/cancel', '/api/reminders/snooze', '/api/reminders/status', '/api/reminders/rules/delete', '/api/views/delete']) {
      const res = await t.call('POST', r, { id: 'abc' });
      assert.ok([400, 404].includes(res.status), `${r} answered ${res.status}`);
    }
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'server'")).rows[0].n, 0);
  } finally { await t.close(); }
});

test('a registrar learns nothing about other groups from declarations or from the attendance list by message, and signs only in his own name', async () => {
  const day = recentWeekday();
  const t = await app({ now: () => zonedTime(day, '12:00') });   // a weekday at noon: inside the late-morning seder
  try {
    await t.login('registrar'); await t.login('admin');
    const today = (await t.call('GET', '/api/me')).body.today;
    assert.equal(today, day);
    const open = (await t.call('GET', '/api/roster')).body.slots?.find(x => x.date === day && Date.parse(x.startsAt) <= zonedTime(day, '12:00').getTime() && Date.parse(x.endsAt) > zonedTime(day, '12:00').getTime());
    const seder = open?.sederId ?? (await t.db.query('SELECT id FROM sedarim WHERE is_active ORDER BY sort_order LIMIT 1')).rows[0].id;
    const other = (await t.db.query("SELECT id FROM registration_groups WHERE id NOT IN ('friedman', 'arshinov') ORDER BY sort_order LIMIT 1")).rows[0].id;
    const sign = (group, user, name) => t.db.query(`INSERT INTO seder_declarations (seder_id, on_date, registrar, statement, signature, user_id, device_id, marks_count, group_id)
      VALUES ($1,$2,$3,'x','data:image/png;base64,AAAA',$4,NULL,7,$5)`, [seder, today, name, user, group]);
    await sign(other, 'u-admin', 'רושם מקבוצה אחרת');
    await sign('friedman', 'u-admin', 'רושם של פרידמן');
    await sign('friedman', 'u-registrar', 'אני עצמי');

    // the roster: only his own declarations, no device ids, thresholds only of his groups
    const roster = (await t.call('GET', '/api/roster')).body;
    assert.deepEqual(roster.declarations.map(d => d.registrar), ['אני עצמי']);
    assert.ok(roster.declarations.every(d => d.userId === 'u-registrar' && d.deviceId === null));
    assert.deepEqual(Object.keys(roster.declaration.thresholds).sort(), ['arshinov', 'friedman']);
    assert.deepEqual(Object.keys(roster.declaration.required).sort(), ['arshinov', 'friedman']);
    // the state of the seder: who signed in his groups, not in the others
    const state = (await t.call('GET', `/api/declaration/state?seder=${seder}&date=${today}`)).body;
    assert.deepEqual(state.signed.map(s => s.registrar).sort(), ['אני עצמי', 'רושם של פרידמן'].sort());
    assert.ok(state.groups.every(g => ['friedman', 'arshinov'].includes(g.id)));
    assert.equal(state.totalMarks, state.groups.reduce((a, g) => a + g.totalMarks, 0));
    assert.ok((await t.call('GET', '/api/declaration/settings')).body.groups.every(g => ['friedman', 'arshinov'].includes(g.id)));
    // staff still see everything
    const staff = (await t.call('GET', '/api/roster', null, 'admin')).body;
    assert.equal(staff.declarations.length, 3);
    assert.equal((await t.call('GET', `/api/declaration/state?seder=${seder}&date=${today}`, null, 'admin')).body.signed.length, 3);

    // signing under the name of another user: refused; his own name and a name of nobody are fine as before
    const png = `data:image/png;base64,${'A'.repeat(800)}`;
    const adminName = (await t.db.query("SELECT display_name FROM users WHERE id = 'u-admin'")).rows[0].display_name;
    // (only when the manager lets registrars change the name; by default the account name is used anyway)
    const dcur = (await t.db.query("SELECT value FROM settings WHERE key = 'declaration'")).rows[0]?.value ?? {};
    await t.db.query("INSERT INTO settings (key, value) VALUES ('declaration', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...dcur, nameEditable: true })]);
    const asAdmin = await t.call('POST', '/api/declaration', { sederId: seder, date: today, registrar: `  ${adminName} `, signature: png, groupId: 'friedman' });
    assert.equal(asAdmin.status, 403);
    assert.match(asAdmin.body.error, /אי אפשר לחתום בשם של משתמש אחר/);

    // the list by message: a student outside his groups is not recognised, by name or by id
    const out = (await t.db.query("SELECT id, first_name, last_name FROM students WHERE group_id NOT IN ('friedman', 'arshinov') AND exit_on IS NULL ORDER BY id LIMIT 1")).rows[0];
    const mine = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' AND exit_on IS NULL ORDER BY id LIMIT 1")).rows[0];
    const byId = await t.call('POST', '/api/attendance/text', { studentIds: [out.id, mine.id], dryRun: true, sederId: seder, date: today });
    const byName = await t.call('POST', '/api/attendance/text', { text: `נוכחים\n${out.first_name} ${out.last_name}`, dryRun: true, sederId: seder, date: today });
    for (const res of [byId, byName]) {
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const all = JSON.stringify(res.body);
      assert.ok(!all.includes(out.id), 'no id of a student outside his groups');
      assert.ok(!(res.body.refused ?? []).some(r => r.reason === 'scope'), 'nobody is named as outside his groups');
    }
    // every student the answers mention is one of his own (the demo has the same family names in several groups, so the check is by id)
    const inScope = new Set((await t.db.query("SELECT id FROM students WHERE group_id IN ('friedman', 'arshinov')")).rows.map(r => r.id));
    for (const res of [byId, byName]) {
      const ids = [...JSON.stringify(res.body).matchAll(/"studentId":"([^"]+)"/g)].map(m => m[1]);
      assert.ok(ids.every(id => inScope.has(id)), 'only students of his groups are named');
    }
    assert.deepEqual(byId.body.marked.map(m => m.studentId), [mine.id], 'his own student is recognised as before');
    // an admin does get told who is outside (for him nobody is)
    const asStaff = await t.call('POST', '/api/attendance/text', { studentIds: [out.id], dryRun: true, sederId: seder, date: today }, 'admin');
    assert.equal(asStaff.status, 200, JSON.stringify(asStaff.body));
    assert.ok(JSON.stringify(asStaff.body).includes(out.id), 'staff are not limited');
  } finally { await t.close(); }
});

test('the declaration is signed in the account name by default; a typed name counts only when the manager allowed it', async () => {
  const day = recentWeekday();
  const t = await app({ now: () => zonedTime(day, '12:00') });
  try {
    await t.login('registrar'); await t.login('admin');
    const seder = (await t.db.query('SELECT id FROM sedarim WHERE is_active ORDER BY sort_order LIMIT 1')).rows[0].id;
    await t.call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 0 } }, 'admin');
    await t.db.query("UPDATE registration_groups SET declaration_threshold = 0");
    const png = `data:image/png;base64,${'A'.repeat(800)}`;
    const sign = name => t.call('POST', '/api/declaration', { sederId: seder, date: day, registrar: name, signature: png, groupId: 'friedman', clientKey: `k-${name}-${Math.random()}` });
    assert.equal((await t.call('GET', '/api/declaration/settings')).body.nameEditable, false);
    // round 23: he signs a seder and group he marked in (src/declaration-rule.mjs)
    const student = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' ORDER BY id LIMIT 1")).rows[0].id;
    await t.db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), 'u-registrar', 'applied')", [student, seder, day]);
    const r1 = await sign('שם אחר לגמרי');
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    const me = (await t.db.query("SELECT display_name FROM users WHERE id = 'u-registrar'")).rows[0].display_name;
    assert.equal((await t.db.query('SELECT registrar FROM seder_declarations WHERE id = $1', [r1.body.id])).rows[0].registrar, me, 'the account name, not the typed one');
    // the manager allows changing the name: the typed name is kept
    const cur = (await t.call('GET', '/api/declaration/settings', null, 'admin')).body;
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: cur.mode, text: cur.text, names: cur.names, from: cur.from, backDays: cur.backDays, nameEditable: true }, 'admin')).status, 200);
    const r2 = await sign('שם שהוקלד');
    assert.equal((await t.db.query('SELECT registrar FROM seder_declarations WHERE id = $1', [r2.body.id])).rows[0].registrar, 'שם שהוקלד');
  } finally { await t.close(); }
});
