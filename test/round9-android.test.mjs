// סבב 9: אפליקציית האנדרואיד. דיווח האפליקציה, שחרור ונעילה של טאבלט בקיוסק, קוד השחרור המקומי.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { cleanNativeInfo, hashPin, kioskState, nativeText } from '../src/android.mjs';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  const clock = { t: Date.parse('2026-11-19T10:00:00Z') };
  const server = createApp({ db, demo: true, now: () => new Date(clock.t), cipher: internalCipher('5a'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin', headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(who && jar[who] ? { cookie: jar[who] } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set && who) jar[who] = set.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    const parsed = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: parsed, type };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, clock, call, login, close: async () => { server.close(); await db.close(); } };
}

const publicJwk = () => {
  const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  return { kty: 'EC', crv: 'P-256', x, y };
};

test('android: the app reports to the server, and an admin releases and re-locks a kiosk tablet', async () => {
  const t = await app();
  try {
    // an unknown device stays locked and learns nothing else (no login needed for the report)
    const unknown = await t.call('POST', '/api/devices/native', { deviceId: 'nope', info: {} }, null);
    assert.equal(unknown.status, 200);
    assert.deepEqual([unknown.body.known, unknown.body.kiosk], [false, 'locked']);

    await t.login('admin');
    const { deviceId } = (await t.call('POST', '/api/devices/enroll', { publicKey: publicJwk(), label: 'טאבלט בית מדרש' })).body;
    assert.ok(deviceId);

    // the report: stored with known fields only, and the tablet is locked until an admin releases it
    const report = await t.call('POST', '/api/devices/native', { deviceId, info: { app: '1.0.0', versionCode: 1, model: 'Pixel Tablet', sdk: 36, deviceOwner: true, kiosk: true, locked: true, pending: 3, evil: 'x'.repeat(5000) } }, null);
    assert.equal(report.status, 200);
    assert.deepEqual([report.body.known, report.body.kiosk, report.body.pin], [true, 'locked', null]);
    // the version a kiosk tablet updates itself to: the published install file (dist/apk), or nothing before the first one
    assert.ok(report.body.latest === null || (Number.isInteger(report.body.latest.versionCode) && /^[0-9a-f]{64}$/.test(report.body.latest.apkSha256)));
    const listed = (await t.call('GET', '/api/devices')).body.devices.find(d => d.id === deviceId);
    assert.equal(listed.native_info.model, 'Pixel Tablet');
    assert.equal(listed.native_info.pending, 3);
    assert.equal('evil' in listed.native_info, false);
    assert.ok(listed.native_seen_at);

    // a registrar may not release a tablet
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/devices/kiosk', { deviceId, minutes: 60 }, 'registrar')).status, 403);

    // released for an hour: the tablet hears "released", and the audit log records who did it
    const rel = await t.call('POST', '/api/devices/kiosk', { deviceId, minutes: 60 });
    assert.equal(rel.status, 200);
    assert.equal(rel.body.kiosk, 'released');
    assert.equal(Date.parse(rel.body.releasedUntil), t.clock.t + 60 * 60_000);
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null)).body.kiosk, 'released');
    const logged = (await t.db.query("SELECT action, user_id FROM audit_log WHERE entity_id = $1 AND action LIKE 'device.kiosk%'", [deviceId])).rows;
    assert.deepEqual(logged.map(r => [r.action, r.user_id]), [['device.kiosk_release', 'u-admin']]);

    // the release ends by itself
    t.clock.t += 61 * 60_000;
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null)).body.kiosk, 'locked');

    // released again, then locked again at once
    await t.call('POST', '/api/devices/kiosk', { deviceId, minutes: 15 });
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null)).body.kiosk, 'released');
    const lock = await t.call('POST', '/api/devices/kiosk', { deviceId, minutes: 0 });
    assert.deepEqual([lock.body.kiosk, lock.body.releasedUntil], ['locked', null]);
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null)).body.kiosk, 'locked');
    assert.equal((await t.call('POST', '/api/devices/kiosk', { deviceId, minutes: -5 })).status, 400);

    // a revoked device stays locked and cannot be released
    await t.call('POST', '/api/devices/revoke', { deviceId });
    const revoked = await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null);
    assert.deepEqual([revoked.body.revoked, revoked.body.kiosk], [true, 'locked']);
    assert.equal((await t.call('POST', '/api/devices/kiosk', { deviceId, minutes: 60 })).status, 400);

    // a report needs the site's own origin, like every other write
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null, { origin: 'https://evil.example' })).status, 403);
  } finally { await t.close(); }
});

test('android: the local release code is kept only as a hash, and the tablets get the hash to check it offline', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const { deviceId } = (await t.call('POST', '/api/devices/enroll', { publicKey: publicJwk(), label: 'טאבלט' })).body;
    assert.equal((await t.call('GET', '/api/devices/android')).body.pinSet, false);
    assert.equal((await t.call('POST', '/api/devices/kiosk-pin', { pin: '12a4' })).status, 400);
    assert.equal((await t.call('POST', '/api/devices/kiosk-pin', { pin: '12345' })).status, 400);
    assert.equal((await t.call('POST', '/api/devices/kiosk-pin', { pin: '482915' })).body.pinSet, true);
    assert.equal((await t.call('GET', '/api/devices/android')).body.pinSet, true);
    const stored = (await t.db.query("SELECT value FROM settings WHERE key = 'kiosk_pin'")).rows[0].value;
    assert.equal(JSON.stringify(stored).includes('482915'), false);
    // round 12: the hash goes only to an approved tablet, in a report signed with its app key (an unsigned report gets nothing)
    assert.equal((await t.call('POST', '/api/devices/native', { deviceId, info: {} }, null)).body.pin, null);
    const appKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = appKey.publicKey.export({ format: 'jwk' });
    await t.db.query('UPDATE devices SET native_key = $2, registrars_approved = true, registrars_key = $3 WHERE id = $1', [deviceId, JSON.stringify({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }), jwk.x]);
    const signedReport = async () => {
      const payload = JSON.stringify({ deviceId, info: {} });
      const ts = t.clock.t;
      return (await t.call('POST', '/api/devices/native', { deviceId, ts, payload, signature: nodeSign('sha256', Buffer.from(nativeText(deviceId, ts, payload)), appKey.privateKey).toString('base64') }, null)).body;
    };
    const { pin } = await signedReport();
    assert.equal(pin.hash, hashPin('482915', pin.salt, pin.iterations));
    assert.notEqual(pin.hash, hashPin('482916', pin.salt, pin.iterations));
    assert.equal((await t.call('POST', '/api/devices/kiosk-pin', { pin: null })).body.pinSet, false);
    assert.equal((await signedReport()).pin, null);
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/devices/kiosk-pin', { pin: '111111' }, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/api/devices/android', null, 'registrar')).status, 403);
    // the install file is public (a new tablet's setup wizard downloads it); the QR is for admins only
    const apk = await t.call('GET', '/android/rishum.apk', null, null);
    assert.ok(apk.status === 200 ? apk.type === 'application/vnd.android.package-archive' : apk.status === 404);
    assert.equal((await t.call('GET', '/android/provision-qr.png', null, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('android: report cleaning and the lock state', () => {
  assert.deepEqual(cleanNativeInfo({ app: 'x'.repeat(50), sdk: 36.5, pending: -1, locked: 'yes', battery: 80 }),
    { app: 'x'.repeat(20), versionCode: null, model: null, sdk: null, deviceOwner: null, kiosk: null, locked: null, pending: null, battery: 80, charging: null, online: null,
      update: null, wifi: null, adb: null,      // round 10: the last update attempt and the Wi-Fi network; round 12: adb kept open
      kind: null, bluetooth: null, meshPeers: null, meshRelayedToday: null, meshHeld: null });   // round 22: the app's kind and the Bluetooth mesh
  const at = new Date('2026-11-19T10:00:00Z');
  assert.equal(kioskState({ kiosk_released_until: null }, at), 'locked');
  assert.equal(kioskState({ kiosk_released_until: new Date('2026-11-19T10:00:01Z') }, at), 'released');
  assert.equal(kioskState({ kiosk_released_until: new Date('2026-11-19T09:59:59Z') }, at), 'locked');
});
