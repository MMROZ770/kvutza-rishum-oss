// Round 22: the phone app (org.kvutza.rishum.phone) on the server: approved in the mesh after a sign-in on it; the personal
// codes on a phone only with Play Integrity or a manager's "trusted device" mark (the user, 23.11); passkeys in the app
// (assetlinks.json, the app's origin); the tablets' log of Wi-Fi passwords shown (app 1.6.1); the tools for the assistant and MCP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { provisionText } from '../src/tablet-signin.mjs';
import { integrityNonce, integrityText } from '../src/android.mjs';
import { androidMcpTools, androidAiTools } from '../src/android-tools.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { can } from '../src/permissions.mjs';
import { certText, verifyServerSig } from '../src/mesh-crypto.mjs';
import { setup, device } from './mesh-helpers.mjs';

const provision = async (t, dev, have = []) => {
  const ts = (t.clock.t += 1);
  return t.call('POST', '/api/tablet/provision', { deviceId: dev.deviceId, ts, signature: await dev.key.signText(provisionText(dev.deviceId, ts)), have });
};

test('a phone of the Play app: enrolled after a sign-in and its key bound with that user signed in: a member of the mesh, never a tablet', async () => {
  const t = await setup();
  try {
    await t.login('registrar');
    await t.login('admin');
    const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    const row = (await t.db.query('SELECT kind, mesh_user_id, mesh_key, native_key FROM devices WHERE id = $1', [phone.deviceId])).rows[0];
    assert.deepEqual([row.kind, row.mesh_user_id, row.mesh_key], ['phone', 'u-registrar', row.native_key.x]);
    const r = await phone.report();
    assert.equal(r.mesh.member, true);
    assert.equal(r.mesh.cert.kind, 'phone');
    assert.equal(verifyServerSig(r.mesh.signKey, certText(r.mesh.cert), r.mesh.cert.sig), true);
    // no release code, no Wi-Fi networks, no self-update, and no personal codes yet; Play Integrity is not configured here
    assert.deepEqual([r.pin, r.wifi, r.latest, r.registrars, r.integrity, r.phone.codes], [null, null, null, 'not-approved', 'off', false]);
    assert.equal((await provision(t, phone)).status, 403);
    assert.equal((await t.call('POST', '/api/tablet/approve', { deviceId: phone.deviceId }, 'admin')).status, 400);
    // a phone whose key was bound with nobody signed in is not a member until someone signs in on it
    const quiet = await device(t, { label: 'טלפון 2', who: 'registrar', kind: 'phone', bindAs: null });
    assert.equal((await quiet.report()).mesh.member, false);
    // the user's account turned off: his phone leaves the mesh
    await t.db.query("UPDATE users SET is_active = false WHERE id = 'u-registrar'");
    assert.equal((await phone.report()).mesh.member, false);
  } finally { await t.close(); }
});

test('kind "phone" never turns an existing device into a phone, and a new phone needs self-enrollment on', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    // a managed tablet whose key is bound again with kind "phone": still a tablet, not in the mesh as a phone
    const tablet = await device(t, { label: 'טאבלט מנוהל' });
    const app2 = (await import('./mesh-helpers.mjs')).appKey();
    const { nativeKeyText } = await import('../src/android.mjs');
    const ts = t.clock.t;
    const rebind = await t.call('POST', '/api/devices/native-key', { deviceId: tablet.deviceId, ts, key: { x: app2.jwk.x, y: app2.jwk.y },
      signature: await tablet.key.signText(nativeKeyText(tablet.deviceId, ts, app2.jwk)), kind: 'phone' }, 'admin');
    assert.equal(rebind.status, 200);
    const row = (await t.db.query('SELECT kind, mesh_user_id FROM devices WHERE id = $1', [tablet.deviceId])).rows[0];
    assert.deepEqual([row.kind, row.mesh_user_id], [null, null]);
    // a browser of a registrar: the same
    const browser = await device(t, { label: 'דפדפן', who: 'registrar', kind: 'tablet', approve: false });
    const app3 = (await import('./mesh-helpers.mjs')).appKey();
    const ts3 = t.clock.t;
    await t.call('POST', '/api/devices/native-key', { deviceId: browser.deviceId, ts: ts3, key: { x: app3.jwk.x, y: app3.jwk.y },
      signature: await browser.key.signText(nativeKeyText(browser.deviceId, ts3, app3.jwk)), kind: 'phone' }, 'registrar');
    assert.equal((await t.db.query('SELECT kind FROM devices WHERE id = $1', [browser.deviceId])).rows[0].kind, null);
    // a device enrolled as a phone is the one that becomes a member (with the user signed in)
    const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    assert.ok((await t.db.query('SELECT mesh_approved_at FROM devices WHERE id = $1', [phone.deviceId])).rows[0].mesh_approved_at);
    // self-enrollment is one of the switches that are always on (round 15, src/features.mjs ALWAYS_ON): the check that a new
    // phone needs it on is in place for the day it gets a switch again; today it cannot be turned off
    const { ALWAYS_ON, disabledFeatures } = await import('../src/features.mjs');
    assert.ok(ALWAYS_ON.includes('self_enroll'));
    await t.db.query(`INSERT INTO settings (key, value) VALUES ('features', '{"self_enroll": false}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    assert.equal((await disabledFeatures(t.db)).includes('self_enroll'), false);
  } finally { await t.close(); }
});

test('"trusted device": a devices manager opens the personal codes on a phone; off, every account leaves it in its next report', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/tablet-code', { code: '2468' }, 'registrar')).status, 200);
    const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    const tablet = await device(t, { label: 'טאבלט' });
    // only a devices manager, only for a phone
    assert.equal((await t.call('POST', '/api/devices/trusted', { deviceId: phone.deviceId, trusted: true }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/devices/trusted', { deviceId: tablet.deviceId, trusted: true }, 'admin')).status, 400);
    assert.deepEqual((await t.call('POST', '/api/devices/trusted', { deviceId: phone.deviceId, trusted: true }, 'admin')).body, { trusted: true, removed: 0 });
    const r = await phone.report();
    assert.equal(r.phone.codes, true);
    assert.notEqual(r.registrars, 'not-approved');
    const list = await provision(t, phone);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const mine = list.body.accounts.find(a => a.userId === 'u-registrar');
    assert.ok(mine?.sessionKey && mine.code?.hash);
    assert.equal(JSON.stringify(list.body).includes('2468'), false);
    // the tablets screen and the audit log
    const row = (await t.call('GET', '/api/devices', null, 'admin')).body.devices.find(d => d.id === phone.deviceId);
    const registrarName = (await t.db.query("SELECT display_name FROM users WHERE id = 'u-registrar'")).rows[0].display_name;
    assert.deepEqual([row.kind, row.phone_trusted, row.codes_allowed, row.mesh_member, row.mesh_user_name], ['phone', true, true, true, registrarName]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'device.trusted' AND entity_id = $1", [phone.deviceId])).rows[0].n, 1);
    // off: the accounts end now, and the next report says so (and that there is no list)
    const off = await t.call('POST', '/api/devices/trusted', { deviceId: phone.deviceId, trusted: false }, 'admin');
    assert.deepEqual(off.body, { trusted: false, removed: 1 });
    const after = await phone.report({ logins: [mine.loginId] });
    assert.equal(after.registrars, 'not-approved');
    assert.deepEqual(after.logins.map(l => l.state), ['revoked']);
    assert.equal((await provision(t, phone)).status, 403);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'device.untrusted' AND entity_id = $1", [phone.deviceId])).rows[0].n, 1);
    // the mark is for the phone's key: a reinstall (a new key) needs it again
    await t.call('POST', '/api/devices/trusted', { deviceId: phone.deviceId, trusted: true }, 'admin');
    await t.db.query("UPDATE devices SET native_key = jsonb_set(native_key, '{x}', '\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\"') WHERE id = $1", [phone.deviceId]);
    assert.equal((await t.call('GET', '/api/devices', null, 'admin')).body.devices.find(d => d.id === phone.deviceId).phone_trusted, false);
  } finally { await t.close(); }
});

test('Play Integrity: a good verdict for this phone opens the personal codes; a bad one, another nonce or signature does not; not configured: 409', async () => {
  const verdicts = [];
  const playIntegrity = { packageName: 'org.kvutza.rishum.phone', decode: async token => verdicts.shift()?.(token) };
  const t = await setup({ playIntegrity });
  try {
    await t.login('admin');
    await t.login('registrar');
    const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    assert.equal((await phone.report()).integrity, 'needed');
    const send = async ({ ts = t.clock.t, nonce = integrityNonce(phone.deviceId, ts), signer = phone.app, token = 'TOKEN' } = {}) =>
      t.call('POST', '/api/devices/integrity', { deviceId: phone.deviceId, ts, nonce, token, signature: signer.sign(integrityText(phone.deviceId, ts, nonce)) });
    const good = ts => () => ({ requestDetails: { requestPackageName: 'org.kvutza.rishum.phone', nonce: integrityNonce(phone.deviceId, ts), timestampMillis: String(t.clock.t) },
      appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED' }, deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY', 'MEETS_DEVICE_INTEGRITY'] }, accountDetails: { appLicensingVerdict: 'LICENSED' } });
    // the nonce is "=" padded base64url, as the app makes it
    assert.match(integrityNonce('abc', 1), /^[A-Za-z0-9_-]{43}=$/);
    // a nonce that is not this device's and time, or another key's signature: refused before Google is asked
    assert.equal((await send({ nonce: integrityNonce('other', t.clock.t) })).status, 400);
    const other = await device(t, { label: 'טלפון אחר', who: 'registrar', kind: 'phone' });
    assert.equal((await send({ signer: other.app })).status, 403);
    // a rooted phone (no MEETS_DEVICE_INTEGRITY): kept as a failed check
    verdicts.push(() => ({ ...good(t.clock.t)(), deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'] } }));
    const bad = await send();
    assert.deepEqual([bad.status, bad.body.ok, bad.body.verdict.problems], [200, false, ['device']]);
    assert.equal((await provision(t, phone)).status, 403);
    // a good verdict
    verdicts.push(good(t.clock.t));
    const ok = await send();
    assert.deepEqual([ok.status, ok.body.ok], [200, true]);
    const r = await phone.report();
    assert.deepEqual([r.integrity, r.phone.codes, r.phone.trusted], ['ok', true, false]);
    assert.equal((await provision(t, phone)).status, 200);
    const row = (await t.call('GET', '/api/devices', null, 'admin')).body.devices.find(d => d.id === phone.deviceId);
    assert.deepEqual([row.integrity_valid, row.codes_allowed, row.integrity_verdict.app], [true, true, 'PLAY_RECOGNIZED']);
    // a verdict lasts 7 days
    t.clock.t += 8 * 86_400_000;
    const later = await phone.report();
    assert.deepEqual([later.integrity, later.phone.codes, later.registrars], ['needed', false, 'not-approved']);
    // Google refuses: 502, nothing kept
    verdicts.push(() => { throw new Error('google says no'); });
    assert.equal((await send()).status, 502);
    // a limit by phone: 10 checks an hour (3 counted so far: after the signature; the refused nonce and signature are not)
    for (let i = 0; i < 7; i++) { verdicts.push(good(t.clock.t)); assert.equal((await send()).status, 200); }
    const limited = await send();
    assert.deepEqual([limited.status, limited.body.code], [429, 'E_INTEGRITY_RATE']);
  } finally { await t.close(); }
  // a setting that is not a service account key: refused here, and the server keeps Play Integrity off (src/main.mjs)
  const { createPlayIntegrity } = await import('../src/integrations/play-integrity.mjs');
  assert.throws(() => createPlayIntegrity({ serviceAccount: 'not json' }));
  assert.throws(() => createPlayIntegrity({ serviceAccount: '{"type":"service_account"}' }));
  const u = await setup();
  try {
    await u.login('registrar');
    const phone = await device(u, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    const ts = u.clock.t;
    const nonce = integrityNonce(phone.deviceId, ts);
    const off = await u.call('POST', '/api/devices/integrity', { deviceId: phone.deviceId, ts, nonce, token: 'x', signature: phone.app.sign(integrityText(phone.deviceId, ts, nonce)) });
    assert.deepEqual([off.status, off.body.code], [409, 'E_INTEGRITY_OFF']);
  } finally { await u.close(); }
});

test('the list of personal codes comes in Hebrew alphabetical order of the full name, as in the users\' settings', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const pin = JSON.stringify({ salt: '00'.repeat(16), iterations: 1000, hash: '0'.repeat(64) });
    // added in another order; Latin names too (the database's own order puts "Zalman" before "aharon")
    for (const [id, name] of [['u-z', 'Zalman Levin'], ['u-a', 'aharon Katz'], ['u-tav', 'תבורי שמואל'], ['u-alef', 'אברהם כהן'], ['u-mem', 'מנדל יוסף'], ['u-bet', 'בן ציון גרין']]) {
      await t.db.query("INSERT INTO users (id, display_name, email, role, tablet_pin, tablet_pin_at) VALUES ($1, $2, $3, 'registrar', $4, now())", [id, name, `${id}@example.test`, pin]);
    }
    const tab = await device(t, { label: 'טאבלט' });
    const list = await provision(t, tab);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const names = list.body.accounts.map(a => a.name);
    assert.deepEqual(names, [...names].sort(new Intl.Collator('he').compare));
    assert.ok(names.indexOf('aharon Katz') < names.indexOf('Zalman Levin'));
    assert.ok(names.indexOf('אברהם כהן') < names.indexOf('בן ציון גרין') && names.indexOf('מנדל יוסף') < names.indexOf('תבורי שמואל'));
  } finally { await t.close(); }
});

test('passkeys in the phone app: assetlinks.json names the package and the signing certificates', async () => {
  const t = await setup();
  try {
    const r = await t.call('GET', '/.well-known/assetlinks.json');
    assert.equal(r.status, 200);
    // the upload key, and the three of Play App Signing as Play Console shows them (test/round22-play-app-signing.test.mjs)
    assert.deepEqual(r.body, [{ relation: ['delegate_permission/common.get_login_creds'], target: { namespace: 'android_app', package_name: 'org.kvutza.rishum.phone',
      sha256_cert_fingerprints: ['93:6F:C2:05:93:85:80:34:B4:D4:A0:E4:24:70:4F:D9:1B:DD:95:3E:AB:A3:14:92:5F:6E:87:28:33:56:25:DB',
        'DE:80:25:82:E9:4D:DF:67:AB:5E:84:88:39:98:4F:84:C2:B0:19:77:96:F0:DF:E7:C2:32:40:87:F5:E1:49:2B',
        '04:B7:9A:1E:9D:FA:D8:D0:0E:B2:3B:88:EE:21:9F:3A:67:23:C6:31:01:8F:10:17:95:42:CF:CB:76:0F:4B:27',
        'ED:13:4B:41:A9:BA:29:00:2F:17:20:D1:55:28:A9:3C:D0:BD:AC:09:34:98:67:2C:18:D6:00:0C:A1:2C:2F:90'] } }]);
  } finally { await t.close(); }
});

test('the tablets\' log of Wi-Fi passwords shown: kept in the audit log without any password, once, and listed on the tablets screen', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const tab = await device(t, { label: 'טאבלט' });
    // the shape app 1.6.1 sends (a password is never sent; one here must still not be kept)
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const reveals = [{ id, ssid: 'Yeshiva-5G', userId: 'u-registrar', loginId: 'tl-abc', name: 'רושם', at: '2026-11-17T17:30:00Z', password: 'secret-pass-123' },
      { id: 'not-a-uuid', ssid: 'X', at: '2026-11-17T17:31:00Z' }, { id: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', ssid: '', at: 'x' }];
    const r = await tab.report({ wifiReveals: reveals });
    assert.deepEqual(r.wifiRevealsReceived, [id]);
    assert.deepEqual((await tab.report({ wifiReveals: reveals })).wifiRevealsReceived, [id]);   // the answer was lost: sent again, kept once, acknowledged again
    const rows = (await t.db.query("SELECT user_id, entity_id, after FROM audit_log WHERE action = 'device.wifi_reveal'")).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].user_id, rows[0].entity_id, rows[0].after.ssid, rows[0].after.id], ['u-registrar', tab.deviceId, 'Yeshiva-5G', id]);
    const kept = (await t.db.query('SELECT device_id, user_id, login_id, name, ssid FROM wifi_reveals WHERE id = $1', [id])).rows[0];
    assert.deepEqual(kept, { device_id: tab.deviceId, user_id: 'u-registrar', login_id: 'tl-abc', name: 'רושם', ssid: 'Yeshiva-5G' });
    assert.equal(JSON.stringify(rows).includes('secret-pass-123'), false);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM wifi_reveals')).rows[0].n, 1);
    // not from a phone, nor from a tablet that is not approved: nobody can write reveals in someone else's name
    await t.login('registrar');
    const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    const fake = [{ id: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee', ssid: 'Yeshiva-5G', userId: 'u-admin', name: 'אדמין', at: '2026-11-17T17:40:00Z' }];
    assert.equal((await phone.report({ wifiReveals: fake })).wifiRevealsReceived, undefined);
    const loose = await device(t, { label: 'לא מאושר', approve: false });
    assert.equal((await loose.report({ wifiReveals: fake })).wifiRevealsReceived, undefined);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM wifi_reveals')).rows[0].n, 1);
    const list = (await t.call('GET', '/api/devices/wifi', null, 'admin')).body;
    assert.deepEqual(list.reveals.map(x => [x.ssid, x.device, x.at]), [['Yeshiva-5G', 'טאבלט', '2026-11-17T17:30:00.000Z']]);
    assert.equal(JSON.stringify(list).includes('secret-pass-123'), false);
    // the same log in the assistant's tablets_wifi
    const tools = androidAiTools({ db: t.db, me: await loadPrincipal(t.db, 'u-admin'), propose: null, can });
    const viaAi = await tools.find(x => x.name === 'tablets_wifi').run({});
    assert.deepEqual(viaAi.reveals, list.reveals);
  } finally { await t.close(); }
});

test('the assistant and MCP: the same mesh and phone fields, revoking a device and the trusted mark, with the tablets permission', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    await phone.report({ info: { app: '1.7.0', versionCode: 35, kind: 'phone', deviceOwner: false, battery: 41, charging: true, bluetooth: true, meshPeers: ['nobody'], meshHeld: 3, meshRelayedToday: 2 } });
    const mcp = androidMcpTools();
    for (const name of ['tablets_status', 'device_revoke', 'phone_trusted_set']) assert.equal(mcp.find(x => x.name === name)?.perm, 'devices.manage', name);
    const admin = await loadPrincipal(t.db, 'u-admin');
    const tools = androidAiTools({ db: t.db, me: admin, propose: async (kind, exec) => ({ kind, exec }), can });
    const overview = await tools.find(x => x.name === 'tablets_overview').run({});
    const p = overview.devices.find(d => d.id === phone.deviceId);
    assert.deepEqual([p.kind, p.trusted, p.personalCodes, p.playIntegrity, p.app.battery, p.app.charging], ['phone', false, false, 'not checked', 41, true]);
    assert.deepEqual([p.mesh.member, p.mesh.bluetooth, p.mesh.peers, p.mesh.heldForOthers, p.mesh.relayedTodayReported], [true, true, ['nobody'], 3, 2]);
    const card = await tools.find(x => x.name === 'propose_phone_trusted').run({ device: 'טלפון' });
    assert.deepEqual(card.exec, { route: 'POST /api/devices/trusted', body: { deviceId: phone.deviceId, trusted: true } });
    const proposals = [];
    const withCards = androidAiTools({ db: t.db, me: admin, propose: async (kind, exec, c) => { proposals.push(c); return { kind, exec }; }, can });
    const revoke = await withCards.find(x => x.name === 'propose_device_revoke').run({ device: phone.deviceId });
    assert.deepEqual(revoke.exec, { route: 'POST /api/devices/revoke', body: { deviceId: phone.deviceId } });
    // APK 1.6.2 (the user's decision): one wording, the app sends first and deletes after (not "taken" and "deleted" side by side)
    const what = proposals.at(-1).fields.find(f => f[0] === 'מה')[1];
    assert.match(what, /תנסה קודם לשלוח את הרישומים שממתינים \(עד דקה, כשיש רשת\), ואחר כך תמחק/);
    assert.doesNotMatch(what, /כולל רישומים שעוד לא נשלחו/);
    // irreversible: always a card to confirm, even when confirming writes is off
    const { mustConfirm } = await import('../src/ai.mjs');
    assert.equal(proposals.at(-1).alwaysConfirm, true);
    assert.equal(mustConfirm(revoke.exec, proposals.at(-1)), true);
    // a registrar has none of these
    const reg = await loadPrincipal(t.db, 'u-registrar');
    assert.equal(androidAiTools({ db: t.db, me: reg, propose: async () => ({}), can }).some(x => ['tablets_overview', 'propose_phone_trusted', 'propose_device_revoke'].includes(x.name)), false);
  } finally { await t.close(); }
});
