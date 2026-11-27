// Round 22, registration groups (migration 053, src/group-settings.mjs, src/test-groups.mjs):
// - the admin and the manager (settings.manage) create a group, rename it and mark it a test group: on the screen's routes, through the
//   internal assistant and through MCP, with the same permission. A registrar, a mashgiach and a read-only user are refused (403).
// - a test group's students are left out of the dashboard, the students list, the attendance table, the reports, the register screen,
//   the bot's automatic messages and the parents' summaries. The Google Play reviewer account sees them, a filter that picks the group
//   shows them, and one of them opens by id.
// Everything is invented here (seedDemo and a few test students); nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { createSession, loadPrincipal, rosterFor } from '../src/store.mjs';
import { cacheFor } from '../src/cache.mjs';
import { studentsInScope, studentInScope, attendanceReport } from '../src/staff.mjs';
import { groupMcpTools, groupAiTools } from '../src/group-settings.mjs';
import { portalNotify, SKIP } from '../src/portal-notify.mjs';
import { addDays, localDate, slotsBetween } from '../src/schedule.mjs';
import { portalMessages } from '../src/portal-messages.mjs';

const cipher = internalCipher('c3'.repeat(32));
const TEST_IDS = ['t-qa-1', 't-qa-2'];

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  await db.query("INSERT INTO users (id, display_name, role) VALUES ('u-ma', 'משגיח לבדיקה', 'mashgiach'), ('u-ro', 'צופה לבדיקה', 'readonly'), ('u-play', 'Google Play review', 'readonly')");
  await db.query("INSERT INTO user_scopes VALUES ('u-ma', 'group', 'friedman')");
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  for (const [who, id] of [['admin', 'u-admin'], ['manager', 'u-manager'], ['registrar', 'u-registrar'], ['mashgiach', 'u-ma'], ['readonly', 'u-ro'], ['reviewer', 'u-play']]) {
    jar[who] = `rishum=${(await createSession(db, id, null, { method: who === 'reviewer' ? 'password' : 'code' })).key}`;
  }
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  /** the invented test group with two students (phones, parents' e-mail and a few marks), made through the API like in production */
  const testGroup = async ({ mark = true } = {}) => {
    const r = await call('POST', '/api/settings/groups/create', { name: 'בדיקות פורטל – ללא נוכחות' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const gid = r.body.group.id;
    for (const [i, id] of TEST_IDS.entries()) {
      await db.query("INSERT INTO students (id, last_name, first_name, group_id, phone, enrolled_on) VALUES ($1, $2, 'דוגמה', $3, $4, '2026-10-12')", [id, `בודק${i + 1}`, gid, `+1212555090${i}`]);
      await db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'active', '2026-10-12')", [id]);
      await db.query('INSERT INTO families (id, father_name, father_email) VALUES ($1, $2, $3)', [`fam-${id}`, 'אבא לבדיקה', `qa-parent${i + 1}@example.test`]);
      await db.query('INSERT INTO student_families VALUES ($1, $2)', [id, `fam-${id}`]);
    }
    if (mark) {
      const base = await cacheFor(db).base();
      const today = localDate();
      for (const s of slotsBetween(base.config, addDays(today, -6), today).slice(0, 6)) {
        await db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1, $2, $3, 'present', $4, gen_random_uuid())", [TEST_IDS[0], s.sederId, s.date, s.startsAt]);
      }
    }
    cacheFor(db).noteWrite();
    return gid;
  };
  const markTest = async (gid, isTest = true, who = 'admin') => {
    const r = await call('POST', '/api/settings/groups/update', { groupId: gid, isTest }, who);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    cacheFor(db).noteWrite();
    return r;
  };
  return { db, base, call, testGroup, markTest, transports, close: async () => { server.close(); await db.close(); } };
}

const ids = list => new Set((list ?? []).map(s => s.id));

test('a new registration group, a new name and the test mark: the admin and the manager only, checked, in the log', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'קבוצה חדשה' }, null)).status, 401);
    for (const who of ['registrar', 'mashgiach', 'readonly', 'reviewer']) {
      assert.equal((await t.call('POST', '/api/settings/groups/create', { name: `קבוצה של ${who}` }, who)).status, 403, `${who} cannot create a group`);
      assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: 'friedman', name: 'שם אחר' }, who)).status, 403, `${who} cannot rename a group`);
      assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: 'friedman', isTest: true }, who)).status, 403, `${who} cannot mark a test group`);
    }
    assert.equal((await t.db.query("SELECT name, is_test FROM registration_groups WHERE id = 'friedman'")).rows[0].is_test, false);

    // the admin creates
    const made = await t.call('POST', '/api/settings/groups/create', { name: '  קבוצת   הרב  חדש ' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal(made.body.group.name, 'קבוצת הרב חדש', 'spaces are cleaned');
    assert.equal(made.body.group.isTest, false);
    const gid = made.body.group.id;
    const orders = (await t.db.query('SELECT id, sort_order FROM registration_groups ORDER BY sort_order DESC')).rows;
    assert.equal(orders[0].id, gid, 'a new group comes last');
    // checked: a name too short, too long, or taken (in any case), and a wrong isTest
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'א' })).status, 400);
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'א'.repeat(61) })).status, 400);
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'קבוצת הרב פרידמן' })).status, 409, 'the name of another group');
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'Group X' })).status, 200);
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'group x' })).status, 409, 'names are compared without case');
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'קבוצה', isTest: 'yes' })).status, 400);

    // the manager renames and marks; whatever is left out stays
    const ren = await t.call('POST', '/api/settings/groups/update', { groupId: gid, name: 'קבוצת הרב החדש' }, 'manager');
    assert.equal(ren.status, 200, JSON.stringify(ren.body));
    assert.deepEqual(ren.body.group, { id: gid, name: 'קבוצת הרב החדש', isTest: false });
    const mark = await t.call('POST', '/api/settings/groups/update', { groupId: gid, isTest: true }, 'manager');
    assert.deepEqual(mark.body.group, { id: gid, name: 'קבוצת הרב החדש', isTest: true });
    assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: gid, name: 'Group X' }, 'manager')).status, 409);
    assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: gid, name: 'קבוצת הרב החדש' }, 'manager')).status, 200, 'its own name again is fine');
    assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: 'nope', name: 'שם' })).status, 404);
    assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: gid })).status, 400, 'nothing to change');

    // the screen's list shows the mark and the count, and who may create
    const list = await t.call('GET', '/api/group-settings', null, 'manager');
    assert.equal(list.body.canCreate, true);
    const g = list.body.groups.find(x => x.id === gid);
    assert.deepEqual([g.name, g.isTest, g.students], ['קבוצת הרב החדש', true, 0]);
    // a mashgiach (groups.settings by default) sees his own groups' settings, and cannot create or rename
    const ma2 = await t.call('GET', '/api/group-settings', null, 'mashgiach');
    assert.equal(ma2.status, 200, JSON.stringify(ma2.body));
    assert.equal(ma2.body.canCreate, false);
    assert.deepEqual(ma2.body.groups.map(x => x.id), ['friedman']);
    assert.equal((await t.call('POST', '/api/settings/groups/create', { name: 'עוד קבוצה' }, 'mashgiach')).status, 403);

    // the log
    const log = (await t.db.query("SELECT action, user_id, before, after FROM audit_log WHERE entity = 'registration_group' AND entity_id = $1 ORDER BY id", [gid])).rows;
    assert.deepEqual(log.map(l => [l.action, l.user_id]), [['group.create', 'u-admin'], ['group.update', 'u-manager'], ['group.update', 'u-manager']]);
    assert.deepEqual(log[1].before, { name: 'קבוצת הרב חדש', isTest: false });
    assert.deepEqual(log[2].after, { name: 'קבוצת הרב החדש', isTest: true });

    // the forms still offer the test group (a student can be moved into it), marked
    const lookups = await t.call('GET', '/api/lookups');
    assert.equal(lookups.body.groups.find(x => x.id === gid).isTest, true);
    assert.equal(lookups.body.groups.find(x => x.id === 'friedman').isTest, undefined);
  } finally { await t.close(); }
});

test('the same through MCP and the internal assistant: settings.manage only, the same routes', async () => {
  const t = await setup();
  try {
    const mcp = Object.fromEntries(groupMcpTools().map(x => [x.name, x]));
    assert.deepEqual(Object.keys(mcp).sort(), ['registration_group_create', 'registration_group_update']);
    for (const tool of Object.values(mcp)) { assert.equal(tool.perm, 'settings.manage'); assert.equal(tool.write, true); }
    // MCP: which users the tools are offered to (src/mcp.mjs offers a tool only with its perm), and a call
    const { can } = await import('../src/permissions.mjs');
    const listFor = async userId => {
      const me = await loadPrincipal(t.db, userId);
      return Object.values(mcp).filter(x => can(me, x.perm)).map(x => x.name);
    };
    assert.deepEqual((await listFor('u-admin')).length, 2);
    assert.deepEqual((await listFor('u-manager')).length, 2);
    assert.deepEqual(await listFor('u-ma'), []);
    assert.deepEqual(await listFor('u-registrar'), []);
    assert.deepEqual(await listFor('u-ro'), []);
    // the tool runs the screen's route as the user
    const api = who => ({ me: null, call: async (key, { body } = {}) => { const [method, path] = key.split(' '); const r = await t.call(method, path, body, who); if (r.status >= 400) throw Object.assign(new Error(r.body?.error ?? String(r.status)), { status: r.status }); return r.body; } });
    const made = await mcp.registration_group_create.run({ name: 'קבוצה מ־MCP', isTest: true }, api('manager'));
    assert.equal(made.group.isTest, true);
    const upd = await mcp.registration_group_update.run({ groupId: made.group.id, name: 'קבוצה מ־MCP 2' }, api('admin'));
    assert.deepEqual(upd.group, { id: made.group.id, name: 'קבוצה מ־MCP 2', isTest: true });
    await assert.rejects(mcp.registration_group_update.run({ groupId: made.group.id, isTest: false }, api('mashgiach')), e => e.status === 403);
    await assert.rejects(mcp.registration_group_create.run({ name: 'רושם' }, api('registrar')), e => e.status === 403);

    // the assistant: the tools exist only for who may, a change is a card (propose), and the card runs the route
    const proposals = [];
    const propose = async (kind, exec, card) => { proposals.push({ kind, exec, card }); return { proposed: true }; };
    const groupRoutes = (await import('../src/group-settings.mjs')).groupSettingsRoutes({ db: t.db });
    for (const [who, id, expected] of [['admin', 'u-admin', ['registration_groups', 'propose_registration_group']], ['manager', 'u-manager', ['registration_groups', 'propose_registration_group']],
      ['registrar', 'u-registrar', []], ['readonly', 'u-ro', []], ['mashgiach', 'u-ma', ['registration_groups']]]) {
      const me = await loadPrincipal(t.db, id);
      assert.deepEqual(groupAiTools({ me, propose, routes: groupRoutes }).map(x => x.name), expected, who);
    }
    const me = await loadPrincipal(t.db, 'u-admin');
    const ai = Object.fromEntries(groupAiTools({ me, propose, routes: groupRoutes }).map(x => [x.name, x]));
    const listed = await ai.registration_groups.run({});
    assert.ok(listed.groups.some(g => g.name === 'קבוצה מ־MCP 2' && g.isTest === true));
    await ai.propose_registration_group.run({ name: 'קבוצה מהעוזר' });
    assert.deepEqual(proposals.at(-1).exec, { route: 'POST /api/settings/groups/create', body: { name: 'קבוצה מהעוזר', isTest: false } });
    await ai.propose_registration_group.run({ group: 'קבוצת הרב פרידמן', name: 'פרידמן החדשה', isTest: true });
    assert.deepEqual(proposals.at(-1).exec, { route: 'POST /api/settings/groups/update', body: { groupId: 'friedman', name: 'פרידמן החדשה', isTest: true } });
    await assert.rejects(ai.propose_registration_group.run({ group: 'קבוצה שלא קיימת' }), /לא נמצאה/);
    // a card runs as the user who approves it: the route itself checks again
    const ma = await loadPrincipal(t.db, 'u-ma');
    await assert.rejects(groupRoutes['POST /api/settings/groups/update']({ me: ma, body: proposals.at(-1).exec.body }), e => e.status === 403);
  } finally { await t.close(); }
});

test('a test group is left out of the lists, the dashboard and the reports; picking it in the filter shows it; one student opens by id', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup();
    // before the mark: an ordinary group
    let students = await t.call('GET', '/api/students?att=1');
    assert.ok(TEST_IDS.every(id => ids(students.body.students).has(id)), 'not marked yet: in the list');
    await t.markTest(gid);

    // the students list: out, and the group is offered in the filter
    students = await t.call('GET', '/api/students?att=1');
    assert.equal(students.status, 200);
    assert.ok(TEST_IDS.every(id => !ids(students.body.students).has(id)), 'a test group is not in the students list');
    assert.ok(students.body.students.length >= 12);
    assert.deepEqual(students.body.testGroups, [{ id: gid, name: 'בדיקות פורטל – ללא נוכחות' }]);
    // picked in the filter: there, with the attendance
    const picked = await t.call('GET', `/api/students?att=1&tests=${encodeURIComponent(gid)}`);
    assert.ok(TEST_IDS.every(id => ids(picked.body.students).has(id)), 'picked in the filter: shown');
    assert.ok(picked.body.students.find(s => s.id === TEST_IDS[0]).att, 'with the attendance');
    // a group that is not a test group in ?tests= changes nothing
    assert.equal((await t.call('GET', '/api/students?tests=friedman')).body.students.length, students.body.students.length);

    // one student by id: the card, an edit, a note, a correction
    const card = await t.call('GET', `/api/student?id=${TEST_IDS[0]}`);
    assert.equal(card.status, 200, JSON.stringify(card.body));
    assert.ok(card.body.attendance?.overall, 'the card has the attendance');
    assert.equal((await t.call('POST', '/api/student/note', { id: TEST_IDS[0], text: 'הערה לבדיקה', visibility: 'internal' })).status, 200);
    const base = await cacheFor(t.db).base();
    const slot = slotsBetween(base.config, addDays(localDate(), -1), localDate())[0];
    assert.equal((await t.call('POST', '/api/attendance/set', { studentId: TEST_IDS[1], sederId: slot.sederId, date: slot.date, status: 'present' })).status, 200, 'invented attendance can be added');

    // the attendance table: out; picked: in
    const att = await t.call('GET', `/api/attendance?from=${addDays(localDate(), -6)}&to=${localDate()}`);
    assert.ok(TEST_IDS.every(id => !ids(att.body.students).has(id)), 'not in the attendance table');
    assert.deepEqual(att.body.testGroups.map(g => g.id), [gid]);
    const attPicked = await t.call('GET', `/api/attendance?from=${addDays(localDate(), -6)}&to=${localDate()}&tests=${encodeURIComponent(gid)}`);
    assert.ok(TEST_IDS.every(id => ids(attPicked.body.students).has(id)));
    const ranges = await t.call('GET', `/api/attendance?ranges=${addDays(localDate(), -6)}:${localDate()}`);
    assert.ok(TEST_IDS.every(id => !ids(ranges.body.students).has(id)), 'nor with several ranges');

    // the dashboard: no test group, no test student in any number
    const dash = await t.call('GET', '/api/dashboard');
    assert.equal(dash.status, 200, JSON.stringify(dash.body));
    assert.ok(!JSON.stringify(dash.body).includes(gid), 'the dashboard never names the test group');
    assert.ok(!TEST_IDS.some(id => JSON.stringify(dash.body).includes(id)), 'nor its students');

    // the server's helpers that every job uses
    const SYSTEM = { id: 'system', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() };
    const jobs = ids(await studentsInScope(t.db, SYSTEM)), jobsAll = ids(await studentsInScope(t.db, SYSTEM, { tests: true }));
    assert.ok(TEST_IDS.every(id => !jobs.has(id)), 'the jobs (the bot, Evant, the reminders) do not see them');
    assert.ok(TEST_IDS.every(id => jobsAll.has(id)));
    assert.ok(await studentInScope(t.db, SYSTEM, TEST_IDS[0]), 'one student by id');
    const rep = await attendanceReport(t.db, SYSTEM, { from: addDays(localDate(), -6), to: localDate() });
    assert.ok(TEST_IDS.every(id => !ids(rep.students).has(id)), 'a report of everyone (the sheets, the bot\'s reports) leaves them out');
    const one = await attendanceReport(t.db, SYSTEM, { from: addDays(localDate(), -6), to: localDate(), studentIds: [TEST_IDS[0]] });
    assert.deepEqual(one.students.map(s => s.id), [TEST_IDS[0]], 'a report of one student by id has him');
    // the filters: the advanced filter's lists and the matching leave the test group out
    const lookups = await t.call('GET', '/api/filters/lookups');
    assert.ok(!lookups.body.groups.some(g => g.id === gid));
    const match = await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'group', cmp: 'in', values: [gid] }] } });
    assert.equal(match.body.count, 0);
    // the register screen and the tablets
    const admin = await loadPrincipal(t.db, 'u-admin');
    const roster = await rosterFor(t.db, admin, localDate());
    assert.ok(TEST_IDS.every(id => !ids(roster.students).has(id)), 'not on the register screen nor on the tablets');
    // the approvals list and the registered external API (the sheets and the bot)
    const approvals = JSON.stringify((await t.call('GET', '/api/approvals')).body);
    assert.ok(!TEST_IDS.some(id => approvals.includes(id)));

    // the mark taken off: back everywhere
    await t.markTest(gid, false, 'manager');
    const back = ids((await t.call('GET', '/api/students')).body.students);
    assert.ok(TEST_IDS.every(id => back.has(id)), 'back in the list');
    assert.equal((await t.call('GET', '/api/students')).body.testGroups, undefined);
  } finally { await t.close(); }
});

test('the Google Play reviewer account sees its test group; a mashgiach of another group does not, even when he picks it', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup();
    await t.markTest(gid);
    await t.db.query("INSERT INTO settings (key, value) VALUES ('play_reviewer', $1)", [JSON.stringify({ enabled: true, userId: 'u-play', groupId: gid, passwordAt: new Date().toISOString() })]);
    const list = await t.call('GET', '/api/students?att=1', null, 'reviewer');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.deepEqual([...ids(list.body.students)].sort(), TEST_IDS, 'the reviewer sees exactly its test group');
    assert.equal(list.body.testGroups, undefined, 'nothing to pick: its list is its group');
    const att = await t.call('GET', `/api/attendance?from=${addDays(localDate(), -6)}&to=${localDate()}`, null, 'reviewer');
    assert.deepEqual([...ids(att.body.students)].sort(), TEST_IDS);
    const dash = await t.call('GET', '/api/dashboard', null, 'reviewer');
    assert.equal(dash.status, 200, JSON.stringify(dash.body));
    assert.equal((await t.call('GET', `/api/student?id=${TEST_IDS[0]}`, null, 'reviewer')).status, 200);
    assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: gid, isTest: false }, 'reviewer')).status, 403);
    // a mashgiach limited to friedman: the test group is not his, picked or not
    const ma = await t.call('GET', `/api/students?tests=${encodeURIComponent(gid)}`, null, 'mashgiach');
    assert.equal(ma.status, 200);
    assert.ok(TEST_IDS.every(id => !ids(ma.body.students).has(id)));
    assert.equal(ma.body.testGroups, undefined);
  } finally { await t.close(); }
});

test('the bot\'s automatic messages and the parents\' summaries leave a test group out; "send me a test now" still works', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup();
    // the bot's scheduled message to a filter that names the test student: before the mark he is a recipient, after it not
    const audience = { kind: 'filter', includeNoAccess: true, filter: { op: 'or', rules: [{ field: 'name', cmp: 'eq', value: 'בודק1' }] } };
    const preview = async () => t.call('POST', '/api/bot/schedules/preview', { body: 'תזכורת', schedule: { every: 'daily', times: ['08:00'] }, audience });
    let r = await preview();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.count, 1, 'an ordinary group: the bot would send to him');
    await t.markTest(gid);
    r = await preview();
    assert.equal(r.body.count, 0, 'a test group: the bot sends him nothing');

    // the parents' summaries: no default subscription, a due subscription makes no row and no mail
    await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [JSON.stringify({ open: 'open', notifications: { enabled: true, requireApproval: false, copyToStudent: false, defaultFrequency: 'weekly', defaultWeekday: 0, defaultTime: '08:00', onlySignedIn: false } })]);
    const notify = portalNotify({ db: t.db, cipher, transports: t.transports, now: () => new Date() });
    await notify.syncDefaults();
    const subs = (await t.db.query('SELECT student_id FROM portal_subscriptions')).rows.map(x => x.student_id);
    assert.ok(subs.length > 0, 'the other students got the default');
    assert.ok(TEST_IDS.every(id => !subs.includes(id)), 'a test group gets no default summary');
    // a parent of a test student who chose a summary himself: due now, nothing goes out, and the staff's log has no row of him
    await t.db.query("INSERT INTO portal_subscriptions (student_id, viewer, viewer_kind, frequency, send_time, weekday, timezone, channels, source, next_at) VALUES ($1, 'qa-parent1@example.test', 'email', 'daily', '08:00', 0, 'America/New_York', '{email}', 'parent', now() - interval '1 minute')", [TEST_IDS[0]]);
    const mailsBefore = t.transports.log.filter(m => m.channel === 'email' && m.to === 'qa-parent1@example.test').length;
    await notify.tick();
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM portal_deliveries WHERE student_id = $1', [TEST_IDS[0]])).rows[0].n, 0, 'no row in the deliveries log');
    assert.equal(t.transports.log.filter(m => m.channel === 'email' && m.to === 'qa-parent1@example.test').length, mailsBefore, 'no mail');
    assert.ok(new Date((await t.db.query('SELECT next_at FROM portal_subscriptions WHERE student_id = $1', [TEST_IDS[0]])).rows[0].next_at) > new Date(), 'moved to its next time');
    assert.equal(SKIP.testGroup, 'קבוצת בדיקה: בלי סיכומים אוטומטיים');
    // asked for by hand ("send me a test now"): the summary is made for him
    const report = await notify.report(TEST_IDS[0], { kind: 'weekly' });
    assert.ok(report?.pdf?.length > 0, 'a summary asked for by hand is made');
  } finally { await t.close(); }
});

test('messages (the user\'s decision): a test group\'s student only when picked by hand or by the group filter; never everyone, a saved view or a list', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup({ mark: false });
    await t.markTest(gid);
    const rec = async body => {
      const r = await t.call('POST', '/api/messages/recipients', body);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return ids(r.body.students);
    };
    // allowed: picked by hand, or the test group picked in the group filter
    let got = await rec({ filters: { groups: [gid] } });
    assert.deepEqual([...got].sort(), TEST_IDS, 'the group filter picks the test group');
    got = await rec({ manualIds: [TEST_IDS[0]] });
    assert.ok(got.has(TEST_IDS[0]) && !got.has(TEST_IDS[1]), 'picked by hand: that student only');
    got = await rec({ filters: { groups: ['friedman'] }, manualIds: [TEST_IDS[1]] });
    assert.ok(got.has(TEST_IDS[1]) && !got.has(TEST_IDS[0]));
    // preview and send get the ids of the recipients the screen shows (choices), which had the test student only when he was picked
    const pv = await t.call('POST', '/api/messages/preview', { body: 'שלום {שם פרטי}', choices: { [TEST_IDS[0]]: { student: ['sms'] } } });
    assert.equal(pv.status, 200, JSON.stringify(pv.body));
    assert.equal(pv.body.samples.length, 1, 'the student picked by hand is resolved');
    // not allowed: every real group, the advanced filter (even one that names the test group), an attendance filter
    got = await rec({ filters: { groups: ['friedman', 'arshinov', 'bogrim'] } });
    assert.ok(got.size > 0 && TEST_IDS.every(id => !got.has(id)), 'all the real groups: no test student');
    got = await rec({ filters: { advanced: { op: 'and', rules: [{ field: 'group', values: [gid] }] } } });
    assert.equal(got.size, 0, 'the advanced filter never picks a test group, even by name');
    got = await rec({ filters: { attendance: { min: 0, max: 100 } } });
    assert.ok(TEST_IDS.every(id => !got.has(id)));
    // a test-group chip left pressed next to an advanced filter: the screen says the plain filter does not apply, so it picks nobody
    got = await rec({ filters: { groups: [gid], advanced: { op: 'and', rules: [{ field: 'status', values: ['active'] }] } } });
    assert.ok(got.size > 0 && TEST_IDS.every(id => !got.has(id)), 'a pressed test chip with an advanced filter: no test student');
    // a saved view: the screen unpresses its test-group chips (sms.mjs), and the students it names come as fromView: the test ones are
    // left out, and the answer names them so the screen drops them from its selection
    const fromView = await t.call('POST', '/api/messages/recipients', { filters: { groups: ['friedman'] }, manualIds: [TEST_IDS[0], 's002'], fromView: { students: [TEST_IDS[0], 's002'] } });
    assert.equal(fromView.status, 200, JSON.stringify(fromView.body));
    assert.ok(!ids(fromView.body.students).has(TEST_IDS[0]), 'a test student a saved view named is not a recipient');
    assert.ok(ids(fromView.body.students).has('s002'), 'a real student the view named still is');
    assert.deepEqual(fromView.body.blockedTest, [TEST_IDS[0]], 'the screen is told which to drop');
    // and still allowed after all that: picked by hand, or the group chip with no advanced filter
    assert.ok((await rec({ manualIds: [TEST_IDS[1]], fromView: { students: ['s002'] } })).has(TEST_IDS[1]), 'picked by hand next to a view\'s students');
    assert.deepEqual([...(await rec({ filters: { groups: [gid] } }))].sort(), TEST_IDS);

    // the parents' portal: students and a filter naming the group are allowed; everyone, a saved view and a tracking list are not
    const preview = async audience => {
      const r = await t.call('POST', '/api/portal/messages/preview', { audience, text: 'שלום' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };
    const everyone = await preview({ kind: 'all' });
    // task 4.4: who sees a message now, active and trial (a suspended student and his parents do not sign in)
    const inScope = await studentsInScope(t.db, await loadPrincipal(t.db, 'u-admin'));
    assert.ok(inScope.some(s => s.status === 'suspended'), 'the demo has a suspended student, so the count below means something');
    assert.equal(everyone.count, inScope.filter(s => ['active', 'trial'].includes(s.status ?? 'active')).length, '"everyone" without the test group (and without a suspended student)');
    assert.equal((await preview({ kind: 'students', studentIds: [TEST_IDS[0]] })).count, 1, 'picked by id');
    const byGroup = { op: 'and', rules: [{ field: 'group', values: [gid] }] };
    assert.equal((await preview({ kind: 'filter', filter: byGroup })).count, 2, 'a filter that names the test group');
    await t.db.query("INSERT INTO saved_views (id, user_id, screen, name, state, shared) VALUES (9001, 'u-admin', 'students', 'תצוגה לבדיקה', $1, false)", [JSON.stringify({ filter: byGroup })]);
    assert.equal((await preview({ kind: 'view', viewId: 9001 })).count, 0, 'a saved view never picks a test group');
    const list = (await t.db.query("INSERT INTO tracking_lists (owner_id, created_by, title) VALUES ('u-admin', 'u-admin', 'רשימה לבדיקה') RETURNING id")).rows[0].id;
    await t.db.query('INSERT INTO tracking_members (list_id, student_id) VALUES ($1, $2), ($1, $3)', [list, TEST_IDS[0], 's001']);
    const fromList = await preview({ kind: 'list', listId: Number(list) });
    assert.equal(fromList.count, 1, 'a tracking list drops its test student');
    // what the portal shows: a message to everyone is not on a test student's card; a message to him by id is
    const pm = portalMessages({ db: t.db });
    const admin = await loadPrincipal(t.db, 'u-admin');
    const base = { body: 'גוף ההודעה', tone: 'info', who: ['parent', 'student'], frequency: 'pinned', active: true };
    await pm.save(admin, { ...base, title: 'לכולם', audience: { kind: 'all' } });
    await pm.save(admin, { ...base, title: 'לתלמיד הבדיקה', audience: { kind: 'students', studentIds: [TEST_IDS[0]] } });
    const shown = (await pm.forViewer({ studentId: TEST_IDS[0], viewer: { kind: 'email', value: 'qa-parent1@example.test' }, relation: 'parent' })).map(m => m.title);
    assert.deepEqual(shown, ['לתלמיד הבדיקה']);
    const real = (await pm.forViewer({ studentId: 's001', viewer: { kind: 'email', value: 'parent0@example.test' }, relation: 'parent' })).map(m => m.title);
    assert.deepEqual(real, ['לכולם'], 'a real student still gets the message to everyone');
  } finally { await t.close(); }
});

test('the registrars\' count and pay leave a test group\'s marks out (also the reviewer account\'s marks)', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup({ mark: false });
    const day = localDate();
    const base = await cacheFor(t.db).base();
    const slot = slotsBetween(base.config, addDays(day, -1), day)[0];
    const ev = (student, user) => t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome)
      VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), $4, 'applied')`, [student, slot.sederId, slot.date, user]);
    await ev('s001', 'u-registrar'); await ev(TEST_IDS[0], 'u-registrar'); await ev(TEST_IDS[1], 'u-play');
    const total = async () => {
      const r = await t.call('GET', `/api/registrars/stats?from=${addDays(day, -2)}&to=${day}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.registrars.reduce((n, p) => n + p.marks + p.unsignedMarks, 0) + r.body.staff.reduce((n, s) => n + s.marks, 0);
    };
    assert.equal(await total(), 3, 'an ordinary group: every mark counts');
    await t.markTest(gid);
    assert.equal(await total(), 1, 'a test group: only the real student\'s mark');
    const mine = await t.call('GET', `/api/registrars/mine?from=${addDays(day, -2)}&to=${day}`, null, 'registrar');
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.ok(!JSON.stringify(mine.body).includes(gid), 'the registrar\'s own count has no test group');
    // the declaration dialog: a test group in his scope shows its own marks (as its declaration saves them); the total leaves it out
    await t.db.query("INSERT INTO user_scopes VALUES ('u-registrar', 'group', $1)", [gid]);
    const state = await t.call('GET', `/api/declaration/state?seder=${slot.sederId}&date=${slot.date}`, null, 'registrar');
    assert.equal(state.status, 200, JSON.stringify(state.body));
    assert.equal(state.body.groups.find(g => g.id === gid)?.myMarks, 1, 'the test group: its own mark');
    assert.equal(state.body.myMarks, 1, 'the total: the real student\'s mark only');
    assert.equal(state.body.groups.find(g => g.id === gid)?.totalMarks, 0, 'the test group\'s marks (attendance_marks): none yet');
    // a mark of the test student in the marks table: in his group's own number, not in the registrar's total
    await t.db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1, $2, $3, 'present', now(), gen_random_uuid()), ('s001', $2, $3, 'present', now(), gen_random_uuid())", [TEST_IDS[0], slot.sederId, slot.date]);
    const state2 = await t.call('GET', `/api/declaration/state?seder=${slot.sederId}&date=${slot.date}`, null, 'registrar');
    assert.equal(state2.body.groups.find(g => g.id === gid)?.totalMarks, 1, 'the test group: its own mark');
    assert.equal(state2.body.totalMarks, state2.body.groups.filter(g => g.id !== gid).reduce((n, g) => n + g.totalMarks, 0), 'the registrar\'s total leaves the test group out');
    assert.equal(state2.body.totalMarks, 1);
  } finally { await t.close(); }
});

test('one test student by id: the bin, his tracking lists, a bulk correction, his grades; the study list and "מצב המערכת" leave him out', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup({ mark: false });
    await t.markTest(gid);
    const base = await cacheFor(t.db).base();
    const slot = slotsBetween(base.config, addDays(localDate(), -1), localDate())[0];
    // the tracking tab of his card
    const tr = await t.call('GET', `/api/tracking/student?id=${TEST_IDS[0]}`);
    assert.equal(tr.status, 200, JSON.stringify(tr.body));
    // a bulk correction of his cells
    const bulk = await t.call('POST', '/api/attendance/bulk-set', { items: [{ studentId: TEST_IDS[0], sederId: slot.sederId, date: slot.date, status: 'present' }] });
    assert.equal(bulk.status, 200, JSON.stringify(bulk.body));
    // his grades (the grade columns of the students list, when the group is picked)
    await t.db.query("INSERT INTO events (id, kind, title, on_date, max_grade, created_by) VALUES ('ex-qa', 'exam', 'מבחן לבדיקה', $1, 100, 'u-admin')", [addDays(localDate(), -3)]);
    await t.db.query("INSERT INTO event_invitees (event_id, student_id, grade) VALUES ('ex-qa', $1, 91)", [TEST_IDS[0]]);
    const grades = await t.call('GET', '/api/grades/summary');
    assert.equal(grades.status, 200, JSON.stringify(grades.body));
    assert.ok(!grades.body.grades.some(g => g.studentId === TEST_IDS[0]), 'the summary of everyone: not his grade');
    assert.ok(!grades.body.exams.some(e => e.id === 'ex-qa'), 'nor the exam only he was graded in ("graded" counts no test student)');
    const picked = await t.call('GET', `/api/grades/summary?tests=${encodeURIComponent(gid)}`);
    assert.ok(picked.body.grades.some(g => g.studentId === TEST_IDS[0] && Number(g.grade) === 91), 'the test group picked: his grade');
    assert.equal(picked.body.exams.find(e => e.id === 'ex-qa').graded, 1);
    const one = await t.call('GET', `/api/grades/summary?student=${TEST_IDS[0]}`);
    assert.deepEqual(one.body.grades.map(g => [g.studentId, Number(g.grade)]), [[TEST_IDS[0], 91]], 'one student by id: his grades only');
    // the MCP tool asks for the one student it was given
    const { dataMcpTools } = await import('../src/data-tools.mjs');
    const gradesTool = dataMcpTools().find(x => x.name === 'grades_summary');
    const api = { call: async (key, { query } = {}) => (await t.call('GET', `${key.split(' ')[1]}${query ? `?${new URLSearchParams(query)}` : ''}`)).body };
    assert.ok(JSON.stringify(await gradesTool.run({ studentId: TEST_IDS[0] }, api)).includes('91'), 'grades_summary with studentId has his grade');
    assert.ok(!JSON.stringify(await gradesTool.run({}, api)).includes(TEST_IDS[0]), 'grades_summary of everyone does not');
    // the study material: not in the list, on his own card yes
    await t.db.query("INSERT INTO study_items (seder_id, student_id, material) VALUES ($1, $2, 'גמרא לבדיקה')", [slot.sederId, TEST_IDS[0]]);
    const study = await t.call('GET', '/api/study');
    assert.equal(study.status, 200, JSON.stringify(study.body));
    assert.ok(!study.body.rows.some(r => r.studentId === TEST_IDS[0]), 'not in the study list');
    const own = await t.call('GET', `/api/study?student=${TEST_IDS[0]}`);
    assert.ok(own.body.rows.some(r => r.studentId === TEST_IDS[0]), 'on his own card');
    // "מצב המערכת": the number of students without the test group
    const status = await t.call('GET', '/api/system/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    const real = (await t.db.query('SELECT count(*)::int AS n FROM students WHERE deleted_at IS NULL AND (exit_on IS NULL OR exit_on > CURRENT_DATE) AND id <> ALL($1)', [TEST_IDS])).rows[0].n;
    assert.ok(JSON.stringify(status.body).includes(`"students":${real}`), `the count is ${real}: ${JSON.stringify(status.body).slice(0, 300)}`);
    // the bin: deleting him works (it said "not found" before)
    const del = await t.call('POST', '/api/students/delete', { ids: [TEST_IDS[1]] });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(del.body.results[0].ok, true, JSON.stringify(del.body));
  } finally { await t.close(); }
});

test('the assistant finds a test group by its full name only; MCP attendance_report and students_list with its groupId show it, as the screen', async () => {
  const t = await setup();
  try {
    const gid = await t.testGroup();
    await t.markTest(gid);
    // a name that shares a word with the real groups ("קבוצת הרב פרידמן")
    assert.equal((await t.call('POST', '/api/settings/groups/update', { groupId: gid, name: 'קבוצת בדיקה' })).status, 200);
    cacheFor(t.db).noteWrite();
    const { assistantToolset } = await import('../src/ai.mjs');
    const me = await loadPrincipal(t.db, 'u-admin');
    const tools = Object.fromEntries(assistantToolset({ db: t.db, cipher, me, touched: new Set(), propose: null }).map(x => [x.name, x]));
    const find = async group => (await tools.find_students.run({ group, limit: 100 })).students.map(s => s.id);
    assert.deepEqual((await find('קבוצת בדיקה')).sort(), TEST_IDS, 'the full name: the test group');
    const part = await find('קבוצת');
    assert.ok(part.length > 0 && TEST_IDS.every(id => !part.includes(id)), 'part of a name: real groups only');
    assert.deepEqual(await find('בדיקה'), [], 'part of the test group\'s own name: nothing');

    // MCP, with a personal key
    const token = (await t.call('POST', '/api/mcp/token', { name: 'test' })).body.token;
    const rpc = async (name, args) => {
      const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const result = (await r.json()).result;
      assert.equal(result?.isError, false, JSON.stringify(result));
      return result.structuredContent;
    };
    const from = addDays(localDate(), -6), to = localDate();
    assert.deepEqual((await rpc('attendance_report', { from, to, groupId: gid })).students.map(s => s.id).sort(), TEST_IDS, 'attendance_report with the test groupId');
    assert.deepEqual((await rpc('attendance_report', { groupId: gid, ranges: [{ from, to }] })).students.map(s => s.id).sort(), TEST_IDS, 'and with ranges');
    const everyone = (await rpc('attendance_report', { from, to })).students.map(s => s.id);
    assert.ok(everyone.length > 0 && TEST_IDS.every(id => !everyone.includes(id)), 'without groupId: no test student');
    assert.deepEqual((await rpc('students_list', { groupId: gid })).students.map(s => s.id).sort(), TEST_IDS, 'students_list with the test groupId');
  } finally { await t.close(); }
});
