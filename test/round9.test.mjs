// סבב 9: סינון מתקדם (וגם / או, בין, תקופות דינמיות וכמה טווחים)
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { normalizeFilter, describeFilter, resolvePeriod, compareNum } from '../public/filter-core.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher: internalCipher('57'.repeat(32)), transports }).listen(0, '127.0.0.1');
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
  return { db, call, login, transports, close: async () => { server.close(); await db.close(); } };
}

test('filter core: cleans the tree, orders "between", drops empty rules, and describes it in Hebrew', () => {
  const f = normalizeFilter({ op: 'or', rules: [{ op: 'and', rules: [{ field: 'attendance', cmp: 'between', value: 45, value2: 30 }, { field: 'group', values: [] }, { field: 'nope' }] }, { field: 'smartWeighted', cmp: 'gte', value: 80 }] });
  assert.deepEqual(f.rules[0], { op: 'and', rules: [{ field: 'attendance', cmp: 'between', value: 30, value2: 45, period: { kind: 'year' } }] });
  assert.equal(normalizeFilter({ op: 'and', rules: [{ field: 'group', values: [] }] }), null);
  assert.match(describeFilter(f), /אחוז נוכחות בין 30% ל־45%.* או דירוג מכשיר חכם \(משוקלל\) לפחות 80/);
  assert.equal(compareNum('notBetween', 50, 30, 45), true);
  assert.equal(compareNum('between', null, 0, 10), false);
});

test('filter core: periods are dynamic, and several ranges are clipped to the school year and today', () => {
  assert.deepEqual(resolvePeriod({ kind: 'lastweek' }, '2026-11-19'), [['2026-11-08', '2026-11-14']]);
  assert.deepEqual(resolvePeriod({ kind: 'days', days: 3 }, '2026-11-19'), [['2026-11-17', '2026-11-19']]);
  assert.deepEqual(resolvePeriod({ kind: 'ranges', ranges: [{ from: '2026-10-01', to: '2026-10-20' }, { from: '2026-11-25', to: '2026-11-18' }] }, '2026-11-19', '2026-10-12'),
    [['2026-10-12', '2026-10-20'], ['2026-11-18', '2026-11-19']]);
});

test('advanced filter on the server: groups, AND / OR, smart scores and attendance counts, within the user\'s scope', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const students = (await t.call('GET', '/api/students')).body.students;
    const groups = [...new Set(students.map(s => s.groupId).filter(Boolean))];
    assert.ok(groups.length >= 2);
    const inGroup0 = students.filter(s => s.groupId === groups[0]).map(s => s.id).sort();
    const byGroup = await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'group', values: [groups[0]] }] } });
    assert.equal(byGroup.status, 200);
    assert.deepEqual(byGroup.body.ids.sort(), inGroup0);
    const notGroup = await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'group', cmp: 'notIn', values: [groups[0]] }] } });
    assert.equal(notGroup.body.count, new Set(students.map(s => s.id)).size - inGroup0.length);

    // smart scores: (group 0 AND score >= 50) OR score >= 80
    const [a, b, c] = [students.find(s => s.groupId === groups[0]), students.find(s => s.groupId === groups[1]), students.find(s => s.groupId === groups[1] && s.id !== students.find(x => x.groupId === groups[1]).id)];
    for (const [s, score] of [[a, 60], [b, 85], [c, 60]]) {
      await t.db.query(`INSERT INTO smart_devices (student_id, score_weighted) VALUES ($1, $2) ON CONFLICT (student_id) DO UPDATE SET score_weighted = EXCLUDED.score_weighted`, [s.id, score]);
    }
    const smart = await t.call('POST', '/api/filters/match', { filter: { op: 'or', rules: [{ op: 'and', rules: [{ field: 'group', values: [groups[0]] }, { field: 'smartWeighted', cmp: 'gte', value: 50 }] }, { field: 'smartWeighted', cmp: 'gte', value: 80 }] } });
    assert.deepEqual(smart.body.ids.sort(), [a.id, b.id].sort());
    const between = await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'smartWeighted', cmp: 'between', value: 55, value2: 70 }] } });
    assert.deepEqual(between.body.ids.sort(), [a.id, c.id].sort());

    // attendance counts over a period: nobody can have attended more slots than exist
    const none = await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'attended', cmp: 'gt', value: 100000, period: { kind: 'week' } }] } });
    assert.equal(none.body.count, 0);
    const pct = await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'attendance', cmp: 'between', value: 0, value2: 100, period: { kind: 'ranges', ranges: [{ from: '2026-10-12', to: '2026-10-20' }, { from: '2026-11-01', to: '2026-11-05' }] } }] } });
    assert.equal(pct.status, 200);

    const lookups = await t.call('GET', '/api/filters/lookups');
    assert.ok(lookups.body.groups.length >= 2 && Array.isArray(lookups.body.buckets));
    // a registrar can't use it
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'group', values: [groups[0]] }] } }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('username login without e-mail; one "mashgiach / class rabbi" role; a mashgiach sets only his own groups', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const users = await t.call('GET', '/api/users');
    assert.ok(!('rav_kita' in users.body.roles), 'the merged role is offered once');
    const groups = users.body.groups.map(g => g.id);
    const saved = await t.call('POST', '/api/users/save', { displayName: 'Moshe', username: 'משה כהן', role: 'mashgiach', password: 'moshe-pass-123', scopes: [{ kind: 'group', id: groups[0] }] });
    assert.equal(saved.status, 200);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'Other', username: 'משה כהן', role: 'registrar', password: 'other-pass-123' })).status, 409, 'usernames are unique');
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'Bad', username: 'a@b', role: 'registrar' })).status, 400);
    // login by username (Hebrew, any case for Latin)
    assert.equal((await t.call('POST', '/api/login/password', { email: 'משה כהן', password: 'moshe-pass-123' }, 'moshe')).status, 200);
    assert.equal((await t.call('POST', '/api/login/password', { email: 'משה כהן', password: 'wrong-pass-123' }, 'x')).status, 401);
    const me = await t.call('GET', '/api/me', null, 'moshe');
    assert.equal(me.body.role, 'mashgiach');
    // group settings: only his group
    const gs = await t.call('GET', '/api/group-settings', null, 'moshe');
    assert.deepEqual(gs.body.groups.map(g => g.id), [groups[0]]);
    assert.equal((await t.call('POST', '/api/group-settings/save', { groupId: groups[1], lateAfterMinutes: 5 }, 'moshe')).status, 403);
    const sederId = gs.body.sedarim[0].id;
    const ok = await t.call('POST', '/api/group-settings/save', { groupId: groups[0], declarationRequired: false, lateAfterMinutes: 7, held: { kind: 'count', value: 4 }, windowRules: [{ sederId, mode: 'from_start', minutes: 30 }] }, 'moshe');
    assert.equal(ok.status, 200);
    const after = (await t.call('GET', '/api/group-settings', null, 'moshe')).body.groups[0];
    assert.equal(after.declarationRequired, false); assert.equal(after.lateAfterMinutes, 7); assert.deepEqual(after.held, { kind: 'count', value: 4 });
    assert.deepEqual(after.windowRules, [{ sederId, mode: 'from_start', minutes: 30 }]);
    // the general rules of other groups stay; the roster carries the group's late threshold and declaration requirement
    const roster = (await t.call('GET', '/api/roster')).body;
    assert.equal(roster.groups.find(g => g.id === groups[0]).lateAfterMinutes, 7);
    assert.equal(roster.declaration.required[groups[0]], false);
    const admin = await t.call('GET', '/api/group-settings');
    assert.equal(admin.body.groups.length, groups.length, 'the admin manages every group');
    // legacy role name from an outside connector still works, limited to the chosen scope
    const legacy = await t.call('POST', '/api/users/save', { displayName: 'Rav', email: 'rav9@example.test', role: 'rav_kita', password: 'rav9-pass-123', scopes: [{ kind: 'group', id: groups[1] }] });
    assert.equal(legacy.status, 200);
    const listed = (await t.call('GET', '/api/users')).body.users.find(u => u.display_name === 'Rav');
    assert.equal(listed.role, 'mashgiach'); assert.equal(listed.scopeAll, false);
  } finally { await t.close(); }
});

test('re-registering a device replaces the old record (same name), and the signatures list can show a whole period', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const key = () => ({ kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' });
    const first = await t.call('POST', '/api/devices/enroll', { label: 'מחשב משרד', publicKey: key() });
    assert.equal(first.status, 200);
    const mine = await t.call('GET', '/api/devices/mine');
    assert.ok(mine.body.devices.some(d => d.id === first.body.deviceId));
    const second = await t.call('POST', '/api/devices/enroll', { label: 'ignored', publicKey: key(), replaceDeviceId: first.body.deviceId });
    assert.equal(second.status, 200);
    assert.equal(second.body.label, 'מחשב משרד');
    const old = (await t.db.query('SELECT revoked_at FROM devices WHERE id = $1', [first.body.deviceId])).rows[0];
    assert.ok(old.revoked_at, 'the old record is revoked');
    const range = await t.call('GET', '/api/declarations?from=2026-10-12&to=2026-11-19');
    assert.equal(range.status, 200); assert.equal(range.body.range, true); assert.ok(Array.isArray(range.body.declarations));
    assert.equal((await t.call('GET', '/api/declarations?from=2026-01-01&to=2026-11-19')).status, 200, 'more than half a year is fine (round 10)');
    assert.equal((await t.call('GET', '/api/declarations?from=2021-01-01&to=2026-11-19')).status, 400, 'at most three years at once');
  } finally { await t.close(); }
});

test('a new seder with its own column appears in the attendance buckets; joining it into another seder removes the column', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const before = (await t.call('GET', '/api/settings')).body;
    const last = before.sedarim.filter(s => !s.is_one_time).at(-1);
    const added = await t.call('POST', '/api/settings/save', { newSeder: { name: 'שיעור ערב', short_name: 'ש״ע', after: last.id, countsAs: 'own', schedule: [{ weekday: 0, starts_at: '21:00', ends_at: '21:45' }, { weekday: 2, starts_at: '21:00', ends_at: '21:45' }] } });
    assert.equal(added.status, 200);
    const after = (await t.call('GET', '/api/settings')).body;
    const mine = after.sedarim.find(s => s.name === 'שיעור ערב');
    assert.ok(mine && mine.summary_bucket == null);
    assert.ok(Number(mine.sort_order) > Number(last.sort_order));
    let att = (await t.call('GET', '/api/attendance?from=2026-11-15&to=2026-11-17')).body;
    assert.ok(att.buckets.some(b => b.id === mine.id), 'its own column');
    // joined into the first seder: no column of its own any more
    const target = after.sedarim.find(s => !s.is_one_time && !s.summary_bucket && s.id !== mine.id);
    assert.equal((await t.call('POST', '/api/settings/save', { sedarim: [{ id: mine.id, countsAs: target.id }] })).status, 200);
    att = (await t.call('GET', '/api/attendance?from=2026-11-15&to=2026-11-17')).body;
    assert.ok(!att.buckets.some(b => b.id === mine.id));
    assert.equal((await t.call('POST', '/api/settings/save', { newSeder: { name: 'בלי ימים', schedule: [] } })).status, 400);
  } finally { await t.close(); }
});

test('messages: dynamic periods and the advanced filter choose recipients; addresses edited by hand replace the defaults; unsupported numbers say why', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const all = (await t.call('GET', '/api/students')).body.students;
    const group = all[0].groupId;
    // (בנתוני הבדיקה אין רישומים, ולכן סינון לפי אחוז מחזיר 0; העיקר שהתקופה הדינמית מתקבלת)
    const withPeriod = await t.call('POST', '/api/messages/recipients', { filters: { groups: [group], yeshivot: [], statuses: [], attendance: { min: 0, max: 100, period: { kind: 'lastweek' }, sederIds: [] }, absentStreak: null } });
    assert.equal(withPeriod.status, 200);
    const basic = await t.call('POST', '/api/messages/recipients', { filters: { groups: [group], yeshivot: [], statuses: [], attendance: {}, absentStreak: null } });
    assert.equal(basic.status, 200);
    assert.ok(basic.body.students.length > 0 && basic.body.students.every(s => s.groupId === group));
    assert.ok(basic.body.students.every(s => s.phoneNotes && 'student' in s.phoneNotes));
    const adv = await t.call('POST', '/api/messages/recipients', { filters: { groups: [], yeshivot: [], statuses: [], attendance: {}, advanced: { op: 'or', rules: [{ field: 'group', values: [group] }] } } });
    assert.equal(adv.body.students.length, basic.body.students.length);
    // a landline / foreign number is explained
    const sid = basic.body.students[0].id;
    await t.db.query("UPDATE students SET phone = '+44 20 7946 0958' WHERE id = $1", [sid]);
    const again = await t.call('POST', '/api/messages/recipients', { filters: {}, manualIds: [sid] });
    assert.match(again.body.students[0].phoneNotes.student, /לא נתמך/);
    // edited addresses: the student's e-mail is replaced by the one typed in
    const before = t.transports.log.length;
    const sent = await t.call('POST', '/api/messages/send', { body: 'שלום {שם פרטי}', subject: 'בדיקה', choices: { [sid]: { emailStudent: true } }, addresses: { [sid]: { emailStudent: ['typed@example.test', 'not-an-email'] } } });
    assert.equal(sent.status, 200);
    const mails = t.transports.log.slice(before).filter(m => m.channel === 'email');
    assert.deepEqual(mails.map(m => m.to), ['typed@example.test']);
    // several date ranges in one attendance table
    const r = await t.call('GET', '/api/attendance?ranges=2026-11-01:2026-11-02,2026-11-09:2026-11-10');
    const a = await t.call('GET', '/api/attendance?from=2026-11-01&to=2026-11-02');
    const b = await t.call('GET', '/api/attendance?from=2026-11-09&to=2026-11-10');
    assert.equal(r.body.slots.length, a.body.slots.length + b.body.slots.length);
    const s0 = r.body.students[0], a0 = a.body.students.find(x => x.id === s0.id), b0 = b.body.students.find(x => x.id === s0.id);
    assert.equal(s0.overall.denominator, a0.overall.denominator + b0.overall.denominator);
    assert.equal(s0.cells.length, r.body.slots.length);
  } finally { await t.close(); }
});
