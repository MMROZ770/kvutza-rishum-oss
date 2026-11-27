// סבב 11: כניסת רושמים בטאבלטים בקוד רושם. מדיניות כניסה לפי תפקיד (נאכפת בשרת), קוד רושם לכל משתמש,
// רשימת הרושמים לטאבלט מנוהל ומאושר (בקשה חתומה במפתח הטאבלט) עם חיבור קבוע לכל רושם, ומצב הרושמים בכל דיווח של הטאבלט.
// הדיווח של האפליקציה חתום במפתח משלה (Keystore), שהדף קושר לטאבלט במפתח המכשיר.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { webcrypto, randomUUID, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, signingPayload } from '../src/security.mjs';
import { cleanRule, codeProblem, hashCode, provisionText } from '../src/tablet-signin.mjs';
import { nativeText, nativeKeyText } from '../src/android.mjs';
import { intlPhone } from '../src/phones.mjs';
import { revokeOneText, revokeManyText, deviceApp } from '../public/revoke-text.mjs';
import { securityAiTools } from '../src/security-tools.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { can } from '../src/permissions.mjs';

// Tuesday 2026-11-17, during Nigleh boker (as in marks.test.mjs)
const NOW = new Date('2026-11-17T18:00:00Z');

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 20 });
  const clock = { t: NOW.getTime() };
  const server = createApp({ db, demo: true, now: () => new Date(clock.t), cipher: internalCipher('ab'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who, cookie) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : who && jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const login = (who, deviceId, as = who) => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password, deviceId }, as);
  return { db, clock, call, login, close: async () => { server.close(); await db.close(); } };
}

async function deviceKey() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const signBytes = async text => Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(text))).toString('base64');
  return { jwk, signBytes, sign: e => signBytes(signingPayload(e)) };
}

/** the app's own report key (in the real app: the Android Keystore), DER signatures as Java makes them */
function appKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { jwk, sign: text => nodeSign('sha256', Buffer.from(text, 'utf8'), privateKey).toString('base64') };
}

/**
 * An enrolled tablet whose app bound its report key (signed by the page with the device key), reported, signed, as managed,
 * and (unless approve is false) was approved for the registrars by the admin (round 12: no tablet is approved by itself).
 */
async function managedTablet(t, label = 'טאבלט רישום', who = 'admin', { approve = true } = {}) {
  const key = await deviceKey();
  const app = appKey();
  const { deviceId } = (await t.call('POST', '/api/devices/enroll', { label, publicKey: key.jwk }, who)).body;
  const ts0 = t.clock.t;
  const bound = await t.call('POST', '/api/devices/native-key', { deviceId, ts: ts0, key: { x: app.jwk.x, y: app.jwk.y }, signature: await key.signBytes(nativeKeyText(deviceId, ts0, app.jwk)) }, null);
  assert.deepEqual(bound.body, { bound: true, changed: true });
  const report = async (fields = {}, signer = app) => {
    const payload = JSON.stringify({ deviceId, info: { app: '1.3.1', versionCode: 23, deviceOwner: true, kiosk: true, locked: true }, ...fields });
    const ts = t.clock.t;
    return (await t.call('POST', '/api/devices/native', { deviceId, ts, payload, signature: signer.sign(nativeText(deviceId, ts, payload)) }, null)).body;
  };
  assert.equal((await report()).signed, true);
  if (approve) assert.equal((await t.call('POST', '/api/tablet/approve', { deviceId }, 'admin')).status, 200);
  // every request carries a newer time (round 12: an older or repeated request is refused)
  const provision = async (have = [], ts = (t.clock.t += 1)) => t.call('POST', '/api/tablet/provision', { deviceId, ts, signature: await key.signBytes(provisionText(deviceId, ts)), have }, null);
  return { key, app, deviceId, report, provision };
}

test('personal code: 4 to 12 digits (round 16), not an obvious one; the policy keeps only known methods (no regcode)', () => {
  for (const bad of ['123', '1234567890123', '12a4', '0000', '1234', '987654', '9012']) assert.ok(codeProblem(bad), bad);
  for (const ok of ['2468', '135790', '4071', '24681357', '135792468024']) assert.equal(codeProblem(ok), null, ok);
  assert.deepEqual(cleanRule({ online: ['code', 'bogus', 'regcode'], idleMinutes: 15 }), { online: ['code'], idleMinutes: 15 });
  assert.deepEqual(cleanRule({ online: [] }).online, ['password', 'code', 'passkey']);
});

test('sign-in policy: OTP only for registrars refuses their password; an admin cannot restrict his own role', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'admin', rule: { online: ['code'] } }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { online: ['code'], idleMinutes: 10 } }, 'admin')).status, 200);
    const refused = await t.login('registrar');
    assert.equal(refused.status, 403);
    assert.match(refused.body.error, /קוד חד־פעמי/);
    assert.equal((await t.login('admin')).status, 200);
    await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: null }, 'admin');
    assert.equal((await t.login('registrar')).status, 200);
    assert.deepEqual((await t.call('GET', '/api/signin-policy', null, 'registrar')).body, { mine: { online: ['password', 'code', 'passkey'], idleMinutes: 0 } });
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { online: ['password'] } }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('registrar code: set by an admin or by the registrar himself, only a hash is kept, and nobody else may change it', async () => {
  const t = await setup();
  try {
    await t.login('admin'); await t.login('registrar');
    const before = (await t.call('GET', '/api/tablet-code', null, 'registrar')).body;
    assert.deepEqual([before.set, before.at, before.allowed, before.eligible, before.all], [false, null, true, true, false]);
    assert.equal((await t.call('POST', '/api/tablet-code', { code: '1234' }, 'registrar')).status, 400);
    const mine = await t.call('POST', '/api/tablet-code', { code: '2468' }, 'registrar');
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    // changing his own code needs the current one (round 12: someone who finds the tablet open cannot take over his name)
    assert.equal((await t.call('POST', '/api/tablet-code', { code: '3579' }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/tablet-code', { code: '3579', current: '1111' }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/tablet-code', { code: '2468', current: '2468' }, 'registrar')).status, 200);
    const row = (await t.db.query("SELECT tablet_pin FROM users WHERE id = 'u-registrar'")).rows[0].tablet_pin;
    assert.equal(row.hash, hashCode('2468', row.salt));
    assert.equal(JSON.stringify(row).includes('2468'), false);
    // a registrar may not touch someone else's code; an admin may (users.manage)
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-admin', code: '1357' }, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/api/tablet-code?id=u-admin', null, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '8026' }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/tablet-code?id=u-registrar', null, 'admin')).body.set, true);
    // round 12: only a plain registrar gets a code (an admin's 4-6 digits would open an admin on every tablet)
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-admin', code: '1357' }, 'admin')).status, 403);
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-manager', code: '1357' }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/tablet-code', { code: '1357' }, 'admin')).status, 403);
    const actions = (await t.db.query("SELECT action FROM audit_log WHERE action LIKE 'user.tablet_code%' ORDER BY id")).rows.map(r => r.action);
    assert.deepEqual(actions, ['user.tablet_code_set', 'user.tablet_code_set', 'user.tablet_code_set']);
  } finally { await t.close(); }
});

test('provisioning: a managed tablet gets every registrar with a code and a session of its own; marks months later count', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const tab = await managedTablet(t);
    // nobody has a code yet: an empty list. A wrong signature, an old timestamp or a tablet that is not managed are refused.
    assert.deepEqual((await tab.provision()).body.accounts, []);
    const bad = await t.call('POST', '/api/tablet/provision', { deviceId: tab.deviceId, ts: t.clock.t, signature: 'AAAA', have: [] }, null);
    assert.equal(bad.status, 403);
    assert.equal((await tab.provision([], t.clock.t - 60 * 60_000)).status, 400);
    const plainKey = await deviceKey();
    const plain = (await t.call('POST', '/api/devices/enroll', { label: 'טאבלט רגיל', publicKey: plainKey.jwk }, 'admin')).body.deviceId;
    const plainTs = t.clock.t;
    assert.equal((await t.call('POST', '/api/tablet/provision', { deviceId: plain, ts: plainTs, signature: await plainKey.signBytes(provisionText(plain, plainTs)), have: [] }, null)).status, 403);

    await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '2468' }, 'admin');
    const first = (await tab.provision()).body;
    assert.equal(first.accounts.length, 1);
    const acc = first.accounts[0];
    assert.deepEqual([acc.userId, acc.name, acc.idleMinutes, typeof acc.sessionKey, acc.code.hash === hashCode('2468', acc.code.salt)], ['u-registrar', 'רושם (הדגמה)', 0, 'string', true]);
    // the app needs the cookie's name, and the list's fingerprint (the same one every report carries)
    assert.equal(first.cookieName, 'rishum');
    assert.match(first.registrars, /^[0-9a-f]{16}$/);
    // the session works as the registrar's own (the app puts it in the WebView's cookie jar)
    const me = await t.call('GET', '/api/me', null, null, `rishum=${acc.sessionKey}`);
    assert.deepEqual([me.status, me.body.id, me.body.sessionId], [200, 'u-registrar', acc.sessionId]);

    // asked again with what it holds: the same login, no key sent again. A tablet that lost it gets a new one.
    const again = (await tab.provision([acc.loginId])).body;
    assert.deepEqual([again.accounts[0].loginId, again.accounts[0].sessionKey], [acc.loginId, undefined]);
    const lost = (await tab.provision([])).body;
    assert.notEqual(lost.accounts[0].loginId, acc.loginId);
    assert.ok(lost.accounts[0].sessionKey);
    assert.ok((await t.db.query('SELECT ended_at FROM sessions WHERE id = $1', [acc.sessionId])).rows[0].ended_at);
    const cur = lost.accounts[0];

    // weeks later, still offline: a mark signed in his tablet session is valid
    await t.db.query("UPDATE sessions SET created_at = '2026-09-01T10:00:00Z' WHERE id = $1", [cur.sessionId]);
    const e = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'present', deviceTime: '2026-11-17T17:00:00Z', clockOffsetMs: 0, studentId: 's001', deviceId: tab.deviceId, userId: 'u-registrar', sessionId: cur.sessionId };
    e.signature = await tab.key.sign(e);
    assert.equal((await t.call('POST', '/api/marks', { events: [e] })).body.results[0].result, 'applied');

    // a second tablet gets its own session for him: the registrars move between tablets freely
    const tab2 = await managedTablet(t, 'טאבלט 2');
    const other = (await tab2.provision()).body.accounts[0];
    assert.deepEqual([other.userId, other.sessionId !== cur.sessionId], ['u-registrar', true]);
    // the devices screen lists who is on a tablet
    const listed = (await t.call('GET', `/api/tablet/logins?deviceId=${tab.deviceId}`, null, 'admin')).body.logins;
    assert.deepEqual(listed.map(l => [l.id, l.userId]), [[cur.loginId, 'u-registrar']]);
  } finally { await t.close(); }
});

test('provisioning: a removed code, "sign out of all devices" and a disabled user take the registrar off the tablets', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const tab = await managedTablet(t);
    await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '2468' }, 'admin');
    const report = async id => (await tab.report({ logins: [id, 'tl-nope'] })).logins;
    let acc = (await tab.provision()).body.accounts[0];
    const first = await report(acc.loginId);
    assert.deepEqual([first[0].state, first[0].name, first[0].idleMinutes, first[1].state], ['ok', 'רושם (הדגמה)', 0, 'unknown']);
    // the report's fingerprint of the list: the same as the list's, and it changes when someone gets a code (the tablet asks at once)
    const key = async () => (await tab.report()).registrars;
    const k1 = await key();
    assert.equal(k1, (await tab.provision([acc.loginId])).body.registrars);
    await t.db.query("INSERT INTO users (id, display_name, email, role) VALUES ('u-reg2', 'רושם 2', 'reg2@example.test', 'registrar')");
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-reg2', code: '1357' }, 'admin')).status, 200);
    assert.notEqual(await key(), k1);
    await t.call('POST', '/api/tablet-code', { id: 'u-reg2', code: null }, 'admin');
    assert.equal(await key(), k1);

    // signed out of all devices: the tablet hears "revoked"; the next list gives him a new session (he still has a code)
    assert.equal((await t.call('POST', '/api/users/signout', { id: 'u-registrar' }, 'admin')).status, 200);
    assert.equal((await report(acc.loginId))[0].state, 'revoked');
    const renewed = (await tab.provision([acc.loginId])).body;
    assert.deepEqual(renewed.removed, [acc.loginId]);
    acc = renewed.accounts[0];
    assert.ok(acc.sessionKey);

    // the code removed: he leaves every tablet
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: null }, 'admin')).status, 200);
    assert.equal((await report(acc.loginId))[0].state, 'revoked');
    const gone = (await tab.provision([acc.loginId])).body;
    assert.deepEqual([gone.accounts, gone.removed], [[], [acc.loginId]]);

    // a disabled user is not on the list either
    await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '2468' }, 'admin');
    acc = (await tab.provision()).body.accounts[0];
    await t.db.query("UPDATE users SET is_active = false WHERE id = 'u-registrar'");
    assert.equal((await report(acc.loginId))[0].state, 'revoked');
    assert.deepEqual((await tab.provision([acc.loginId])).body.accounts, []);
  } finally { await t.close(); }
});

test('tablet reports: once the app key is bound only signed reports count; a tablet a registrar enrolled needs an approval', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const tab = await managedTablet(t);
    const infoOf = async id => (await t.db.query('SELECT native_info FROM devices WHERE id = $1', [id])).rows[0].native_info;
    // an unsigned report, or one signed with another key, changes nothing and gets nothing back (no release-code hash, no states)
    const before = await infoOf(tab.deviceId);
    const unsigned = (await t.call('POST', '/api/devices/native', { deviceId: tab.deviceId, info: { deviceOwner: false, app: 'x' }, logins: ['tl-x'] }, null)).body;
    assert.deepEqual([unsigned.signed, unsigned.needKey, unsigned.kiosk, unsigned.pin, unsigned.logins], [false, true, undefined, undefined, undefined]);
    assert.equal((await tab.report({}, appKey())).signed, false);
    assert.deepEqual(await infoOf(tab.deviceId), before);
    // the app also sends the plain fields (for a server from before round 11); next to a signed copy only the signed copy counts
    const payload = JSON.stringify({ deviceId: tab.deviceId, info: { deviceOwner: true, app: '1.3.1' } });
    const ts2 = t.clock.t;
    const both = (await t.call('POST', '/api/devices/native', { deviceId: tab.deviceId, info: { deviceOwner: false, app: 'fake' }, ts: ts2, payload, signature: tab.app.sign(nativeText(tab.deviceId, ts2, payload)) }, null)).body;
    assert.equal(both.signed, true);
    assert.deepEqual([(await infoOf(tab.deviceId)).app, (await infoOf(tab.deviceId)).deviceOwner], ['1.3.1', true]);
    // binding a key needs the device key: a wrong signature is refused, and the bound key stays
    const intruder = appKey();
    const ts = t.clock.t;
    assert.equal((await t.call('POST', '/api/devices/native-key', { deviceId: tab.deviceId, ts, key: { x: intruder.jwk.x, y: intruder.jwk.y }, signature: 'AAAA' }, null)).status, 403);
    assert.equal((await tab.report()).signed, true);
    // a device without a bound key still reports the old way (apps before 1.3.1) and is told to bind one, but gets no registrars
    const oldKey = await deviceKey();
    const old = (await t.call('POST', '/api/devices/enroll', { label: 'טאבלט ישן', publicKey: oldKey.jwk }, 'admin')).body.deviceId;
    const legacy = (await t.call('POST', '/api/devices/native', { deviceId: old, info: { deviceOwner: true } }, null)).body;
    assert.deepEqual([legacy.signed, legacy.needKey, legacy.kiosk], [false, true, 'locked']);
    const oldTs = t.clock.t;
    assert.equal((await t.call('POST', '/api/tablet/provision', { deviceId: old, ts: oldTs, signature: await oldKey.signBytes(provisionText(old, oldTs)), have: [] }, null)).status, 403);

    // a tablet a registrar enrolled (or his own browser, faking a managed app): signed, but no registrars until a devices manager approves it
    await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '2468' }, 'admin');
    await t.login('registrar');
    const own = await managedTablet(t, 'טאבלט של רושם', 'registrar', { approve: false });
    assert.equal((await own.provision()).status, 403);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM tablet_logins WHERE device_id = $1', [own.deviceId])).rows[0].n, 0);
    assert.equal((await t.call('POST', '/api/tablet/approve', { deviceId: own.deviceId }, 'registrar')).status, 403);
    const listed = (await t.call('GET', '/api/devices', null, 'admin')).body.devices.find(d => d.id === own.deviceId);
    assert.deepEqual([listed.registrars_approved, listed.native_key_bound], [false, true]);
    assert.deepEqual((await t.call('POST', '/api/tablet/approve', { deviceId: own.deviceId }, 'admin')).body, { approved: true, removed: 0 });
    const acc = (await own.provision()).body.accounts[0];
    assert.equal(acc.userId, 'u-registrar');
    // the approval cancelled: every registrar leaves that tablet, and it gets none until it is approved again
    assert.deepEqual((await t.call('POST', '/api/tablet/approve', { deviceId: own.deviceId, approved: false }, 'admin')).body, { approved: false, removed: 1 });
    assert.equal((await own.report({ logins: [acc.loginId] })).logins[0].state, 'revoked');
    assert.equal((await own.provision([acc.loginId])).status, 403);
    const actions = (await t.db.query('SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY id', [own.deviceId])).rows.map(r => r.action);
    for (const a of ['device.native_key', 'device.registrars_approved', 'device.registrars_unapproved']) assert.ok(actions.includes(a), a);
  } finally { await t.close(); }
});

test('round 16: no personal-code sign-in on the site any more: the route says why, and the sign-in page does not offer it', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('GET', '/api/login/options')).body.regcode, false);
    await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '2468' }, 'admin');
    const gone = await t.call('POST', '/api/login/regcode', { email: DEMO_USERS.registrar.email, code: '2468' }, 'phone');
    assert.equal(gone.status, 410);
    assert.match(gone.body.error, /בוטלה/);
    assert.equal((await t.call('GET', '/api/me', null, 'phone')).status, 401);
  } finally { await t.close(); }
});

test('round 16: a personal code for every allowed user once the admin switches it on; "allowed" off takes him off the tablets; the prompt and "another time"', async () => {
  const t = await setup();
  try {
    await t.login('admin'); await t.login('registrar');
    const tab = await managedTablet(t);
    // before the switch: the round 12 rule (a manager gets no code)
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-manager', code: '13579' }, 'admin')).status, 400);
    assert.equal((await t.call('GET', '/api/me', null, 'registrar')).body.personalCode.prompt, false, 'no prompt before the switch');
    // the admin switches it on, and sets the screen timeout of the tablets
    assert.equal((await t.call('POST', '/api/tablet/settings', { allCodes: true, screenOffMinutes: 15 }, 'registrar')).status, 403);
    const on = await t.call('POST', '/api/tablet/settings', { allCodes: true, screenOffMinutes: 20 }, 'admin');
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal((await t.call('GET', '/api/signin-policy', null, 'admin')).body.screenOffMinutes, 20);
    // a manager now gets a code (up to 12 digits), and appears on the tablet with a session of his own
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-manager', code: '135792468' }, 'admin')).status, 200);
    // round 22: a tablet with the app before 1.6.0 still gets plain registrars only; after it reports 1.6.0, everyone allowed
    assert.deepEqual((await tab.provision()).body.accounts.map(a => a.userId), [], 'old app: no manager');
    await tab.report({ info: { app: '1.6.0', versionCode: 33, deviceOwner: true, kiosk: true, locked: true } });
    let accounts = (await tab.provision()).body.accounts;
    assert.deepEqual(accounts.map(a => a.userId), ['u-manager']);
    // the prompt: allowed, no code yet -> offered; "another time" puts it off for 30 days
    const me = (await t.call('GET', '/api/me', null, 'registrar')).body.personalCode;
    assert.deepEqual([me.allowed, me.set, me.prompt], [true, false, true]);
    assert.equal((await t.call('POST', '/api/personal-code/later', {}, 'registrar')).status, 200);
    assert.equal((await t.call('GET', '/api/me', null, 'registrar')).body.personalCode.prompt, false);
    // "allowed" off: a registrar may not switch it; the admin does, and the manager leaves the tablet at its next report
    assert.equal((await t.call('POST', '/api/personal-code/allowed', { id: 'u-manager', allowed: false }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/personal-code/allowed', { id: 'u-manager', allowed: false }, 'admin')).status, 200);
    const loginId = accounts[0].loginId;
    accounts = (await tab.provision([loginId])).body.accounts;
    assert.deepEqual(accounts, [], 'not listed any more');
    assert.equal((await t.call('POST', '/api/tablet-code', { id: 'u-manager', code: '24680' }, 'admin')).status, 400, 'no new code while not allowed');
    const listed = (await t.call('GET', '/api/users', null, 'admin')).body;
    assert.equal(listed.allCodes, true);
    assert.equal(listed.users.find(u => u.id === 'u-manager').personalCodeAllowed, false);
    // on again: listed again with the code he kept
    await t.call('POST', '/api/personal-code/allowed', { id: 'u-manager', allowed: true }, 'admin');
    assert.deepEqual((await tab.provision()).body.accounts.map(a => a.userId), ['u-manager']);
  } finally { await t.close(); }
});

test('round 12: the release-code hash, the approval tied to the report key, replayed lists, admins never on tablets, backdated marks', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/devices/kiosk-pin', { pin: '246813' }, 'admin')).status, 200);
    const tab = await managedTablet(t);
    // the release-code hash: only in a signed report of an approved tablet
    assert.ok((await tab.report()).pin?.hash);
    const oldKey = await deviceKey();
    const old = (await t.call('POST', '/api/devices/enroll', { label: 'ישן', publicKey: oldKey.jwk }, 'admin')).body.deviceId;
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId: old, info: { deviceOwner: true } }, null)).body.pin, null);
    await t.login('registrar');
    const own = await managedTablet(t, 'הדפדפן של רושם', 'registrar', { approve: false });
    assert.equal((await own.report()).pin, null);

    // a manager-enrolled tablet is not approved by itself any more
    const fresh = await managedTablet(t, 'חדש', 'admin', { approve: false });
    assert.equal((await fresh.provision()).status, 403);
    assert.equal((await fresh.report()).registrars, 'not-approved');

    // the approval belongs to the report key: a new key (reinstall, or an impostor) needs a new approval
    await t.call('POST', '/api/tablet-code', { id: 'u-registrar', code: '2468' }, 'admin');
    assert.equal((await tab.provision()).status, 200);
    const other = appKey();
    const ts = t.clock.t;
    assert.equal((await t.call('POST', '/api/devices/native-key', { deviceId: tab.deviceId, ts, key: { x: other.jwk.x, y: other.jwk.y }, signature: await tab.key.signBytes(nativeKeyText(tab.deviceId, ts, other.jwk)) }, null)).status, 200);
    assert.equal((await tab.provision()).status, 403);
    assert.equal((await t.call('POST', '/api/tablet/approve', { deviceId: tab.deviceId }, 'admin')).status, 200);
    assert.equal((await tab.provision()).status, 200);

    // a request copied on the way is used once
    const rts = (t.clock.t += 1);
    const sig = await tab.key.signBytes(provisionText(tab.deviceId, rts));
    assert.equal((await t.call('POST', '/api/tablet/provision', { deviceId: tab.deviceId, ts: rts, signature: sig, have: [] }, null)).status, 200);
    assert.equal((await t.call('POST', '/api/tablet/provision', { deviceId: tab.deviceId, ts: rts, signature: sig, have: [] }, null)).status, 409);

    // an admin or a manager with a code in the database never reaches a tablet
    await t.db.query("UPDATE users SET tablet_pin = (SELECT tablet_pin FROM users WHERE id = 'u-registrar'), tablet_pin_at = now() WHERE id IN ('u-admin', 'u-manager')");
    assert.deepEqual((await tab.provision()).body.accounts.map(a => a.userId), ['u-registrar']);

    // a mark dated before the device existed (a new browser key does not open past days)
    await t.login('registrar');
    t.clock.t += 2 * 86_400_000;
    const nk = await deviceKey();
    const nd = (await t.call('POST', '/api/devices/enroll', { label: 'דפדפן חדש', publicKey: nk.jwk }, 'registrar')).body.deviceId;
    const me = (await t.call('GET', '/api/me', null, 'registrar')).body;
    const e = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'present', deviceTime: '2026-11-17T17:00:00Z', clockOffsetMs: 0, studentId: 's001', deviceId: nd, userId: 'u-registrar', sessionId: me.sessionId };
    e.signature = await nk.sign(e);
    const r = (await t.call('POST', '/api/marks', { events: [e] })).body.results[0];
    assert.equal(r.result, 'rejected', JSON.stringify(r));
  } finally { await t.close(); }
});

// round 21: Wi-Fi networks shared between the managed tablets through the server
test('shared Wi-Fi: an approved tablet shares a network it joined; the others get it in their signed report; the password stays encrypted and is never listed; removal', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const a = await managedTablet(t, 'טאבלט א');
    const b = await managedTablet(t, 'טאבלט ב');
    const c = await managedTablet(t, 'טאבלט ג', 'admin', { approve: false });
    // tablet A joined a network typed into the picker, and reached the internet: it sends it (bad entries are dropped)
    const sent = await a.report({ wifi: { add: [{ ssid: 'Yeshiva-WiFi', sec: 'psk', password: 'correct horse 770' }, { ssid: 'short', sec: 'psk', password: '123' }, { ssid: 'x'.repeat(40), sec: 'open' }, { ssid: 'Lobby', sec: 'open' }] } });
    assert.deepEqual(sent.wifi.map(n => n.ssid).sort(), ['Lobby', 'Yeshiva-WiFi']);
    const row = (await t.db.query("SELECT password_enc FROM shared_wifi WHERE ssid = 'Yeshiva-WiFi'")).rows[0];
    assert.ok(row.password_enc.startsWith('v1.') && !row.password_enc.includes('horse'), 'encrypted');
    // tablet B gets it, with the password, in its signed report
    const got = (await b.report()).wifi.find(n => n.ssid === 'Yeshiva-WiFi');
    assert.deepEqual([got.sec, got.password, got.hidden], ['psk', 'correct horse 770', false]);
    // a tablet not approved for the registrars gets nothing, and what it sends is not kept
    const notApproved = await c.report({ wifi: { add: [{ ssid: 'Intruder', sec: 'psk', password: '12345678' }] } });
    assert.equal(notApproved.wifi, null);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM shared_wifi WHERE ssid = 'Intruder'")).rows[0].n, 0);
    // B says it is on it now: "last worked" moves to B
    await b.report({ wifi: { ok: ['Yeshiva-WiFi'] } });
    const list = (await t.call('GET', '/api/devices/wifi', null, 'admin')).body.networks;
    const listed = list.find(n => n.ssid === 'Yeshiva-WiFi');
    assert.deepEqual([listed.addedBy, listed.lastOkBy, listed.security], ['טאבלט א', 'טאבלט ב', 'psk']);
    assert.ok(!JSON.stringify(list).includes('horse'), 'the screen never gets a password');
    // a new password that works (A joined again): it replaces the old one
    await a.report({ wifi: { add: [{ ssid: 'Yeshiva-WiFi', sec: 'psk', password: 'new password 5787' }] } });
    assert.equal((await b.report()).wifi.find(n => n.ssid === 'Yeshiva-WiFi').password, 'new password 5787');
    // only a devices manager sees or removes; after removal the tablets no longer get it
    await t.login('registrar');
    assert.equal((await t.call('GET', '/api/devices/wifi', null, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/devices/wifi/delete', { ssid: 'Lobby' }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/devices/wifi/delete', { ssid: 'Lobby' }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/devices/wifi/delete', { ssid: 'Lobby' }, 'admin')).status, 404);
    assert.deepEqual((await b.report()).wifi.map(n => n.ssid), ['Yeshiva-WiFi']);
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'wifi.remove'")).rows.length);
  } finally { await t.close(); }
});

test('APK 1.6.2: a revoked device says how many updates it never sent, signed with its own key, before its app deletes the local data', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const tab = await managedTablet(t);
    // still in use: an ordinary answer, no "revoked" (the app deletes nothing)
    assert.equal((await tab.report()).revoked, undefined);
    assert.equal((await t.call('POST', '/api/devices/revoke', { deviceId: tab.deviceId }, 'admin')).status, 200);
    const wipes = async () => (await t.db.query("SELECT after FROM audit_log WHERE action = 'device.wipe' AND entity_id = $1 ORDER BY id", [tab.deviceId])).rows.map(r => r.after);
    // revoked: the answer says so in so many words (the app wipes only on known: true, revoked: true), and nothing else in it
    const plain = await tab.report();
    assert.deepEqual([plain.known, plain.revoked, plain.kiosk, plain.wipeLogged, plain.pin, plain.logins], [true, true, 'locked', undefined, undefined, undefined]);
    assert.deepEqual(await wipes(), []);
    // the app's last report before it deletes: how many updates were lost, kept in the audit log
    const last = await tab.report({ wipe: { waiting: 3 } });
    assert.deepEqual([last.revoked, last.wipeLogged], [true, true]);
    assert.deepEqual(await wipes(), [{ label: 'טאבלט רישום', waiting: 3 }]);
    // not its own key, or not signed at all: nothing is written in its name (the answer is still "revoked")
    const forged = await tab.report({ wipe: { waiting: 99 } }, appKey());
    assert.deepEqual([forged.revoked, forged.wipeLogged], [true, undefined]);
    const unsigned = (await t.call('POST', '/api/devices/native', { deviceId: tab.deviceId, wipe: { waiting: 98 } }, null)).body;
    assert.deepEqual([unsigned.revoked, unsigned.wipeLogged], [true, undefined]);
    // a number that is not a whole count is kept as unknown
    await tab.report({ wipe: { waiting: 'many' } });
    assert.deepEqual((await wipes()).map(w => w.waiting), [3, null]);
    // APK 1.7.0: the wipe ended unfinished after its last try: one more signed report says so, kept apart (not "deleted")
    const incompletes = async () => (await t.db.query("SELECT after FROM audit_log WHERE action = 'device.wipe_incomplete' AND entity_id = $1 ORDER BY id", [tab.deviceId])).rows.map(r => r.after);
    const unfinished = await tab.report({ wipe: { waiting: 3, incomplete: true } });
    assert.deepEqual([unfinished.revoked, unfinished.wipeLogged], [true, true]);
    assert.deepEqual(await incompletes(), [{ label: 'טאבלט רישום', waiting: 3 }]);
    assert.equal((await wipes()).length, 2, 'not counted as one more "deleted"');
    // only a real true, and only from the app's own key
    await tab.report({ wipe: { waiting: 1, incomplete: 'yes' } });
    assert.equal((await incompletes()).length, 1);
    assert.equal((await tab.report({ wipe: { waiting: 1, incomplete: true } }, appKey())).wipeLogged, undefined);
    assert.equal((await incompletes()).length, 1);
    // a device the server does not know at all is not "revoked" (the app deletes nothing for it)
    const unknown = (await t.call('POST', '/api/devices/native', { deviceId: 'no-such-device', info: {} }, null)).body;
    assert.deepEqual([unknown.known, unknown.revoked], [false, undefined]);
  } finally { await t.close(); }
});

test('APK 1.6.2 (send first, then delete): a mark signed before the revocation and sent after it is taken; the wipe report then counts what still waits', async () => {
  const t = await setup();
  try {
    // a registrar's phone, enrolled by him (his session is bound to it), with its app key bound
    await t.login('registrar');
    const dev = await managedTablet(t, 'טלפון רושם', 'registrar', { approve: false });
    const { sessionId } = (await t.call('GET', '/api/me', null, 'registrar')).body;
    await t.db.query("UPDATE sessions SET created_at = '2026-11-17T15:00:00Z' WHERE id = $1", [sessionId]);   // opened that morning (the test's clock)
    const mark = async studentId => {
      const e = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'present', deviceTime: new Date(t.clock.t).toISOString(), clockOffsetMs: 0, studentId, deviceId: dev.deviceId, userId: 'u-registrar', sessionId };
      e.signature = await dev.key.sign(e);
      return e;
    };
    // offline: two marks signed and kept on the phone
    const kept = [await mark('s001'), await mark('s002')];
    t.clock.t += 60_000;
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/devices/revoke', { deviceId: dev.deviceId }, 'admin')).status, 200);
    t.clock.t += 30_000;
    // the network is back: the app hears "revoked" in its report...
    assert.deepEqual([(await dev.report()).known, (await dev.report()).revoked], [true, true]);
    // ...and first asks the page to send: what was signed before the revocation is taken; a mark signed after it is refused
    const late = await mark('s003');
    const results = (await t.call('POST', '/api/marks', { events: [...kept, late] })).body.results;
    assert.deepEqual(results.map(r => r.result), ['applied', 'applied', 'rejected'], JSON.stringify(results));
    assert.equal(results[2].reason, 'device-revoked');
    // the page's second step (the server keeps them): they leave the queue, so nothing waits any more
    const { stored } = (await t.call('POST', '/api/marks/confirm', { ids: kept.map(e => e.id) })).body;
    assert.deepEqual(stored.map(s => s.outcome), ['applied', 'applied']);
    const attendance = (await t.db.query("SELECT student_id, status FROM attendance_marks WHERE on_date = '2026-11-17' AND seder_id = 'nb' AND student_id IN ('s001', 's002', 's003') ORDER BY student_id")).rows;
    assert.deepEqual(attendance.map(r => [r.student_id, r.status]), [['s001', 'present'], ['s002', 'present']]);
    // then the report before the wipe: nothing was lost
    const last = await dev.report({ wipe: { waiting: 0 } });
    assert.deepEqual([last.revoked, last.wipeLogged], [true, true]);
    const wipes = (await t.db.query("SELECT after FROM audit_log WHERE action = 'device.wipe' AND entity_id = $1", [dev.deviceId])).rows.map(r => r.after);
    assert.deepEqual(wipes.map(w => w.waiting), [0]);
  } finally { await t.close(); }
});

test('APK 1.6.2: the revoke wording says what each device really does, by its app version (only 1.6.2, versionCode 35, deletes)', () => {
  // the app from 1.6.2: sends first, then deletes, and the number lost goes to the audit log
  const now = revokeOneText({ app: '1.6.2', versionCode: 35 });
  assert.equal(now, 'האפליקציה במכשיר (מגרסה 1.6.2) תנסה קודם לשלוח את הרישומים שממתינים (עד דקה, כשיש רשת), ואחר כך תמחק ממנו את הנתונים שנשמרו בו. מה שלא יישלח יימחק, ומספרם יירשם ביומן הפעולות כשהמכשיר מדווח.');
  assert.equal(revokeOneText(JSON.stringify({ app: '1.7.0', versionCode: 36 })), now);
  // an older app deletes nothing (and a revoked tablet gets no update): never "deleted" for it
  const old = revokeOneText({ app: '1.6.1', versionCode: 34 });
  assert.doesNotMatch(old, /תמחק|יימחק,/);
  assert.match(old, /גרסה 1\.6\.1\) לא מוחקת את הנתונים שבו/);
  assert.match(old, /לפני הביטול עדיין יתקבלו/);
  assert.match(revokeOneText({ versionCode: 21 }), /גרסה ישנה\) לא מוחקת/);
  // a browser: no app, its queue is still taken when sent
  assert.equal(revokeOneText(null), 'רישומים שנחתמו בו לפני הביטול עדיין יתקבלו כשיישלחו.');
  assert.deepEqual([deviceApp(null), deviceApp({ app: '1.6.2', versionCode: 35 }).wipes, deviceApp({ app: '1.6.1', versionCode: 34 }).wipes], [null, true, false]);
  // "sign out of all devices": all new, all old, or both kinds named
  const allNew = revokeManyText([{ label: 'א', info: { app: '1.6.2', versionCode: 35 } }, { label: 'ב', info: { app: '1.6.2', versionCode: 35 } }]);
  assert.match(allNew, /^האפליקציה בהם \(מגרסה 1\.6\.2\) תנסה קודם לשלוח/);
  const allOld = revokeManyText([{ label: 'א', info: { app: '1.6.1', versionCode: 34 } }]);
  assert.doesNotMatch(allOld, /תנסה קודם|תמחק/);
  assert.match(allOld, /ב־"א" \(גרסה 1\.6\.1\) הנתונים לא יימחקו/);
  const mixed = revokeManyText([{ label: 'חדר אוכל', info: { app: '1.6.2', versionCode: 35 } }, { label: 'ספרייה', info: { app: '1.6.0', versionCode: 32 } }, { label: 'מחשב', info: null }]);
  assert.match(mixed, /ב־"חדר אוכל" \(גרסה 1\.6\.2 ומעלה\) האפליקציה תנסה קודם לשלוח .* שנשמרו בו,/);
  assert.match(mixed, /ב־"ספרייה" \(גרסה 1\.6\.0\) הנתונים לא יימחקו/);
  // a browser has no app: never "update the app" for it (review finding), also when all are browsers
  assert.match(mixed, /ב־"מחשב" \(דפדפן\) רישומים שנחתמו שם לפני הביטול עדיין יתקבלו כשיישלחו\.$/);
  const browsers = revokeManyText([{ label: 'מחשב', info: null }, { label: 'נייד', info: undefined }]);
  assert.equal(browsers, 'ב־"מחשב", "נייד" (דפדפן) רישומים שנחתמו שם לפני הביטול עדיין יתקבלו כשיישלחו.');
  assert.doesNotMatch(browsers, /לעדכן/);
});

test('APK 1.6.2: "sign out of all devices" knows each tablet\'s app version (the manager\'s view and the AI card only, not a user\'s own list)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    // the registrar on an old app tablet (1.3.1), on a 1.6.2 tablet, and in an enrolled browser: a session bound to each
    await t.login('registrar');
    const old = await managedTablet(t, 'טאבלט ישן', 'registrar', { approve: false });
    await t.login('registrar', undefined, 'registrar2');
    const fresh = await managedTablet(t, 'טאבלט חדש', 'registrar2', { approve: false });
    await fresh.report({ info: { app: '1.6.2', versionCode: 35, deviceOwner: true, kiosk: true, locked: true } });
    await t.login('registrar', undefined, 'registrar3');
    const key = await deviceKey();
    const browser = (await t.call('POST', '/api/devices/enroll', { label: 'מחשב המשרד', publicKey: key.jwk }, 'registrar3')).body.deviceId;
    // the manager's view: the tablet's id and app version with each session
    const sec = (await t.call('GET', '/api/users/security?id=u-registrar', null, 'admin')).body;
    const byTablet = Object.fromEntries(sec.sessions.filter(s => s.tablet).map(s => [s.tablet, [s.tabletId, s.tabletApp]]));
    assert.deepEqual(byTablet, { 'טאבלט ישן': [old.deviceId, { app: '1.3.1', versionCode: 23 }], 'טאבלט חדש': [fresh.deviceId, { app: '1.6.2', versionCode: 35 }], 'מחשב המשרד': [browser, null] });
    // a user's own list (GET /api/sessions, also a registrar's): no tablet ids or versions
    const own = (await t.call('GET', '/api/sessions', null, 'registrar')).body.sessions;
    assert.ok(own.length >= 3);
    assert.ok(own.every(s => !('tabletId' in s) && !('tabletApp' in s)), JSON.stringify(own[0]));
    // the AI card, from the same route: what happens on each tablet, by its version
    const cards = [];
    const routes = { 'GET /api/users/security': async ({ url }) => (await t.call('GET', url.pathname + url.search, null, 'admin')).body };
    const tools = securityAiTools({ db: t.db, me: await loadPrincipal(t.db, 'u-admin'), propose: async (kind, exec, c) => { cards.push(c); return { kind, exec }; }, can, routes });
    const r = await tools.find(x => x.name === 'propose_user_signout').run({ user: 'u-registrar', revoke_devices: true });
    assert.equal(r.exec.body.revokeDevices, true);
    const field = cards.at(-1).fields.find(f => f[0] === 'בטאבלטים שיבוטלו');
    assert.ok(field, JSON.stringify(cards.at(-1).fields));
    assert.match(field[1], /ב־"טאבלט חדש" \(גרסה 1\.6\.2 ומעלה\) האפליקציה תנסה קודם לשלוח את הרישומים שממתינים \(עד דקה, כשיש רשת\)/);
    assert.match(field[1], /ב־"טאבלט ישן" \(גרסה 1\.3\.1\) הנתונים לא יימחקו/);
    assert.match(field[1], /ב־"מחשב המשרד" \(דפדפן\) רישומים שנחתמו שם לפני הביטול עדיין יתקבלו כשיישלחו\.$/);
    // without revoking the tablets: no such field
    await tools.find(x => x.name === 'propose_user_signout').run({ user: 'u-registrar' });
    assert.equal(cards.at(-1).fields.some(f => f[0] === 'בטאבלטים שיבוטלו'), false);
  } finally { await t.close(); }
});

test('APK 1.6.2 review: a manager with users.manage and without devices.manage is not offered the tablets in the AI card (no 403 at the approval)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    await managedTablet(t, 'טאבלט חדש', 'registrar', { approve: false });
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-manager', 'devices.manage', false)");
    await t.login('manager');
    const me = await loadPrincipal(t.db, 'u-manager');
    assert.deepEqual([can(me, 'users.manage'), can(me, 'devices.manage')], [true, false]);
    // the route: his sessions, without the tablets' apps, and canRevokeDevices: false
    const sec = (await t.call('GET', '/api/users/security?id=u-registrar', null, 'manager')).body;
    assert.equal(sec.canRevokeDevices, false);
    assert.ok(sec.sessions.some(s => s.tablet === 'טאבלט חדש'));
    const cards = [];
    const routes = { 'GET /api/users/security': async ({ url }) => (await t.call('GET', url.pathname + url.search, null, 'manager')).body };
    const tools = securityAiTools({ db: t.db, me, propose: async (kind, exec, c) => { cards.push(c); return { kind, exec }; }, can, routes });
    const tool = tools.find(x => x.name === 'propose_user_signout');
    assert.match(tool.description, /דורש הרשאת ניהול טאבלטים/);
    // asked to revoke the tablets too: the card says they will not be, and the approval sends no revokeDevices
    const r = await tool.run({ user: 'u-registrar', revoke_devices: true });
    assert.equal(r.exec.body.revokeDevices, false);
    const fields = Object.fromEntries(cards.at(-1).fields);
    assert.equal(fields['הטאבלטים'], 'לא יבוטלו: ביטול טאבלטים דורש הרשאת ניהול טאבלטים');
    assert.equal(fields['רישומים שכבר נעשו'], 'נשארים תקפים');
    assert.equal(fields['בטאבלטים שיבוטלו'], undefined, 'no tablet named as "(דפדפן)"');
    // the approval goes through (no 403), and no tablet is revoked
    const done = await t.call('POST', '/api/users/signout', r.exec.body, 'manager');
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM devices WHERE label = 'טאבלט חדש' AND revoked_at IS NOT NULL")).rows[0].n, 0);
    // the route itself still refuses it (the screen does not offer it either)
    assert.equal((await t.call('POST', '/api/users/signout', { id: 'u-registrar', revokeDevices: true }, 'manager')).status, 403);
    // an admin (devices.manage): offered, as before
    const adminTools = securityAiTools({ db: t.db, me: await loadPrincipal(t.db, 'u-admin'), propose: async (kind, exec, c) => ({ kind, exec, c }), can, routes });
    assert.doesNotMatch(adminTools.find(x => x.name === 'propose_user_signout').description, /ואין אותה/);
  } finally { await t.close(); }
});
