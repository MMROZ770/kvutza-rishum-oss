// סבב 12: מי רשאי להוסיף אילו משתמשים ואילו הרשאות הוא מוסמך לתת; כניסה בסיסמה עם מייל או טלפון במקום שם משתמש.
// ברירת המחדל: משגיח מוסיף רושמים לקבוצות שלו, עם הרשאות ברירת המחדל של רושם בלבד. אף אחד לא נותן מה שאין לו.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

const MASH = { email: 'mash12@example.test', password: 'mash12-pass-123' };

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const server = createApp({ db, demo: true, cipher: internalCipher('5d'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, p, body, who = 'mash') => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = (who, creds = DEMO_USERS[who]) => call('POST', '/api/login/password', { email: creds.email, password: creds.password }, who);
  await login('admin'); await login('registrar');
  // a mashgiach of one group (he sees all students, and "his group" is friedman)
  const made = await call('POST', '/api/users/save', { displayName: 'משגיח פרידמן', role: 'mashgiach', emails: [MASH.email], phones: ['929-555-0177'], password: MASH.password,
    scopeAll: true, scopes: [{ kind: 'group', id: 'friedman' }] }, 'admin');          // round 22: "all students" is now an explicit choice
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await login('mash', MASH)).status, 200);
  return { db, call, login, mashId: made.body.id, close: async () => { server.close(); await db.close(); } };
}

test('a mashgiach adds registrars for his own groups, with the default registrar permissions and nothing more', async () => {
  const t = await app();
  try {
    const list = (await t.call('GET', '/api/users')).body;
    assert.equal(list.limited, true);
    assert.deepEqual(list.addableRoles, ['registrar']);
    assert.deepEqual(list.grantable, [], 'he is not authorized to give any permission');
    assert.deepEqual(list.groups.map(g => g.id), ['friedman'], 'only his own groups to give');
    assert.ok(list.users.every(u => u.role === 'registrar'), 'he sees registrars only');
    assert.ok(!list.users.some(u => u.id === 'u-registrar'), 'not a registrar who also has a group that is not his');

    // a new registrar for his group; the extra permission he tried to give is not saved
    const reg = await t.call('POST', '/api/users/save', { displayName: 'רושם חדש', username: 'rosham12', role: 'registrar', password: 'rosham-pass-12', scopes: [{ kind: 'group', id: 'friedman' }],
      overrides: { 'students.view_full': true, 'approvals.create': true }, addRoles: ['registrar'], grantPermissions: ['attendance.mark'] });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    const row = (await t.call('GET', '/api/users', null, 'admin')).body.users.find(u => u.id === reg.body.id);
    assert.deepEqual(row.overrides, {}, 'no permissions beyond the role');
    assert.equal(row.addRoles, null); assert.equal(row.grantPermissions, null);
    assert.equal(row.scopeAll, false);
    assert.ok((await t.call('GET', '/api/users')).body.users.some(u => u.id === reg.body.id && u.canManage));

    // not another role, not another group, not "all students", not without a group
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'mashgiach', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'readonly', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'registrar', scopes: [{ kind: 'group', id: 'arshinov' }] })).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'registrar', scopeAll: true, scopes: [{ kind: 'group', id: 'friedman' }] })).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'registrar', scopes: [] })).status, 400);

    // he manages only his own users: not the manager, not the admin, not a registrar of other groups, not himself
    for (const id of ['u-manager', 'u-admin', 'u-registrar', t.mashId]) {
      const res = await t.call('POST', '/api/users/save', { id, displayName: 'שם אחר', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }] });
      assert.ok([403, 404].includes(res.status), `${id}: ${res.status}`);
      assert.ok([400, 403, 404].includes((await t.call('POST', '/api/users/delete', { id })).status), `delete ${id}`);
      if (id !== t.mashId) assert.equal((await t.call('POST', '/api/tablet-code', { id, code: '482915' })).status, 403, `code ${id}`);
    }
    const everyone = (await t.call('GET', '/api/users', null, 'admin')).body.users;
    assert.ok(['u-manager', 'u-admin', 'u-registrar', t.mashId].every(id => everyone.some(u => u.id === id && u.display_name !== 'שם אחר')), 'nobody was changed or deleted');

    // the registrar code of his registrar: he sets it, and the list shows it
    assert.equal((await t.call('POST', '/api/tablet-code', { id: reg.body.id, code: '482915' })).status, 200);
    assert.equal((await t.call('GET', `/api/tablet-code?id=${reg.body.id}`)).body.set, true);
    assert.equal((await t.call('GET', '/api/users')).body.users.find(u => u.id === reg.body.id).hasTabletCode, true);

    // a group that a manager gave his registrar beyond the mashgiach's groups stays when the mashgiach edits him
    await t.call('POST', '/api/users/save', { id: reg.body.id, displayName: 'רושם חדש', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }, { kind: 'group', id: 'arshinov' }] }, 'admin');
    assert.equal((await t.call('POST', '/api/users/save', { id: reg.body.id, displayName: 'רושם ששמו שונה', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 200);
    const after = (await t.call('GET', '/api/users', null, 'admin')).body.users.find(u => u.id === reg.body.id);
    assert.equal(after.display_name, 'רושם ששמו שונה');
    assert.deepEqual(after.scopes.map(s => s.id).sort(), ['arshinov', 'friedman']);

    // and he deletes his own registrar
    assert.equal((await t.call('POST', '/api/users/delete', { id: reg.body.id })).status, 200);
    // a registrar has no part in any of this
    assert.equal((await t.call('GET', '/api/users', null, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }] }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-manager', code: '482915' }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('nobody gives what he does not have: "authorized to give" needs the permission itself, and the roles one may add are limited', async () => {
  const t = await app();
  try {
    const save = (extra, who = 'admin') => t.call('POST', '/api/users/save', { id: t.mashId, displayName: 'משגיח פרידמן', role: 'mashgiach', emails: [MASH.email], phones: ['929-555-0177'],
      scopes: [{ kind: 'group', id: 'friedman' }], ...extra }, who);
    // "authorized to give" a permission the user himself does not have: refused
    const bad = await save({ grantPermissions: ['users.manage'] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /אי אפשר להסמיך לתת הרשאה שאין למשתמש עצמו/);
    // with the permission ticked for him, it is accepted
    assert.equal((await save({ grantPermissions: ['approvals.create'], addRoles: ['registrar', 'readonly'] })).status, 200);
    const list = (await t.call('GET', '/api/users')).body;
    assert.deepEqual(list.grantable, ['approvals.create']);
    // round 15: a mashgiach opens registrars only, whatever was set for him
    assert.deepEqual([...list.addableRoles].sort(), ['registrar']);

    // now the mashgiach gives that one permission, and only it
    const reg = await t.call('POST', '/api/users/save', { displayName: 'רושם עם אישורים', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }],
      overrides: { 'approvals.create': true, 'students.view_full': true, 'messages.send': true } });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    const users = (await t.call('GET', '/api/users', null, 'admin')).body.users;
    // round 15: a registrar's permissions are fixed, so no exception is kept for him (not even one the mashgiach may give)
    assert.deepEqual(users.find(u => u.id === reg.body.id).overrides, {});
    // and no read-only user either, though it was set for him; nor a mashgiach or a manager
    const ro = await t.call('POST', '/api/users/save', { displayName: 'צופה', role: 'readonly', scopes: [{ kind: 'group', id: 'friedman' }] });
    assert.equal(ro.status, 403, JSON.stringify(ro.body));
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'manager', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 403);

    // the permission is taken from him: the authorization to give it goes with it
    assert.equal((await save({ overrides: { 'approvals.create': false } })).status, 200);
    assert.deepEqual((await t.call('GET', '/api/users', null, 'admin')).body.users.find(u => u.id === t.mashId).grantPermissions, []);
    assert.deepEqual((await t.call('GET', '/api/users')).body.grantable, []);

    // a manager does not let anybody add admins, and does not add one himself
    await t.login('manager');
    assert.equal((await save({ addRoles: ['admin'] }, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'admin' }, 'manager')).status, 403);
    // back to "by the role": a mashgiach adds registrars only
    assert.equal((await save({ addRoles: null, grantPermissions: null })).status, 200);
    assert.deepEqual((await t.call('GET', '/api/users')).body.addableRoles, ['registrar']);
    // without "adding users" he adds nobody
    assert.equal((await save({ overrides: { 'users.create': false } })).status, 200);
    assert.equal((await t.call('GET', '/api/users')).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 403);
  } finally { await t.close(); }
});

test('sign-in with a password takes a username, an e-mail address or a phone number', async () => {
  const t = await app();
  try {
    await t.call('POST', '/api/users/save', { id: t.mashId, displayName: 'משגיח פרידמן', username: 'mash12', role: 'mashgiach', emails: [MASH.email], phones: ['929-555-0177'],
      scopes: [{ kind: 'group', id: 'friedman' }] }, 'admin');
    for (const ident of ['mash12', 'MASH12', MASH.email, '929-555-0177', '(929) 555 0177', '+19295550177', '9295550177']) {
      const res = await t.call('POST', '/api/login/password', { username: ident, password: MASH.password }, `as-${ident}`);
      assert.equal(res.status, 200, `${ident}: ${JSON.stringify(res.body)}`);
      assert.equal((await t.call('GET', '/api/me', null, `as-${ident}`)).body.id, t.mashId, ident);
    }
    const wrong = await t.call('POST', '/api/login/password', { username: '929-555-0177', password: 'not-the-password' }, 'x1');
    assert.equal(wrong.status, 401);
    assert.match(wrong.body.error, /שם המשתמש .או המייל או הטלפון. או הסיסמה שגויים/);
    assert.equal((await t.call('POST', '/api/login/password', { username: '929-555-0100', password: MASH.password }, 'x2')).status, 401, 'a phone of nobody');
  } finally { await t.close(); }
});

test('whoever only adds users does not manage a user who has more than he has (he could set his password and sign in as him)', async () => {
  const t = await app();
  try {
    const mine = { displayName: 'רושם של המשגיח', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }] };
    const reg = await t.call('POST', '/api/users/save', { ...mine, password: 'rosham-pass-12' });
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    const id = reg.body.id;
    assert.ok((await t.call('GET', '/api/users')).body.users.some(u => u.id === id));

    // round 15: even the admin cannot give a registrar more (the exception is dropped), so he stays the mashgiach's to manage
    assert.equal((await t.call('POST', '/api/users/save', { id, ...mine, overrides: { 'mail.send': true } }, 'admin')).status, 200);
    assert.deepEqual((await t.call('GET', '/api/users', null, 'admin')).body.users.find(u => u.id === id).overrides, {});
    assert.ok((await t.call('GET', '/api/users')).body.users.some(u => u.id === id), 'still on his list');
    assert.equal((await t.call('POST', '/api/users/save', { id, ...mine })).status, 200);

    // a mashgiach who is limited to his own group: a registrar who got another group from a manager is out of his hands too
    assert.equal((await t.call('POST', '/api/users/save', { id: t.mashId, displayName: 'משגיח פרידמן', role: 'mashgiach', emails: [MASH.email], phones: ['929-555-0177'],
      scopeAll: false, scopes: [{ kind: 'group', id: 'friedman' }] }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/users/save', { id, ...mine })).status, 200, 'all his groups are the mashgiach own groups');
    assert.equal((await t.call('POST', '/api/users/save', { id, ...mine, scopes: [{ kind: 'group', id: 'friedman' }, { kind: 'group', id: 'arshinov' }] }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/users/save', { id, ...mine })).status, 404);
    assert.equal((await t.call('POST', '/api/tablet-code', { id, code: '482915' })).status, 403);
    assert.ok(!(await t.call('GET', '/api/users')).body.users.some(u => u.id === id));
  } finally { await t.close(); }
});

test('a role is permissions too: whoever only adds users cannot be let to add a role that holds more than he has', async () => {
  const t = await app();
  try {
    const save = extra => t.call('POST', '/api/users/save', { id: t.mashId, displayName: 'משגיח פרידמן', role: 'mashgiach', emails: [MASH.email], phones: ['929-555-0177'],
      scopes: [{ kind: 'group', id: 'friedman' }], ...extra }, 'admin');
    // a manager role holds permissions a mashgiach lacks: refused, with the reason
    const bad = await save({ addRoles: ['registrar', 'manager'] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /יש בתפקיד הרשאות שאין למשתמש עצמו/);
    // his own role fits him
    assert.equal((await save({ addRoles: ['registrar', 'mashgiach'] })).status, 200);
    // round 15: a mashgiach opens registrars only, whatever was set for him
    assert.deepEqual([...(await t.call('GET', '/api/users')).body.addableRoles].sort(), ['registrar']);
    // a permission of that role is taken from him: he no longer adds that role, though it is still on his list
    assert.equal((await save({ overrides: { 'messages.send': false } })).status, 200);
    assert.deepEqual((await t.call('GET', '/api/users')).body.addableRoles, ['registrar']);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'x', role: 'mashgiach', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 403);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'רושם', role: 'registrar', scopes: [{ kind: 'group', id: 'friedman' }] })).status, 200);
    // a manager of users is not limited by this (he adds every role but admin, as before)
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'משגיח חדש', role: 'mashgiach' }, 'manager')).status, 200);
  } finally { await t.close(); }
});
