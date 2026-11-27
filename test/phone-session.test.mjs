// The phone app (the user, 24.11): "גם מי שנכנס באפליקציה בקוד חד פעמי או מפתח גישה מקבל 12 שעות". Every session of the phone
// app goes by "חזרה למסך הקוד בטלפון" (phone_idle) instead of the site's idle hour, once the app vouched for it: sha256 of the
// session cookie in its WebView, inside a report signed with its own key (src/tablet-signin.mjs, bindPhoneSession). Never by the
// device id a sign-in sends (not signed: the review). Production mode (demo: false), where the idle rule runs; the sessions are made
// as after a one-time code, and no real data or password is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { createSession } from '../src/store.mjs';
import { nativeText, nativeKeyText } from '../src/android.mjs';
import { bindPhoneSession } from '../src/tablet-signin.mjs';
import { pageKey, appKey } from './mesh-helpers.mjs';

const sha256 = text => createHash('sha256').update(text).digest('hex');

async function prodApp() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 4 });
  const server = createApp({ db, demo: false, cipher: internalCipher('7e'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  // warm up: the first /api/me reads and hashes the server's files once (the build id)
  await fetch(`${base}/sw.js`, { signal: AbortSignal.timeout(120_000) }).then(r => r.arrayBuffer());
  const call = async (method, p, body, key) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(key ? { cookie: `__Host-rishum=${key}` } : {}) },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  /** a session as after a one-time code (the cookie's key, and its id) */
  const session = async (userId = 'u-registrar') => createSession(db, userId, null, { method: 'code' });
  const admin = await session('u-admin');
  /** a device enrolled with this session's cookie (as the page does), its app key bound; reports signed with that key */
  const device = async (key, { kind = 'phone' } = {}) => {
    const page = await pageKey();
    const app = appKey();
    const enrolled = await call('POST', '/api/devices/enroll', { label: kind === 'phone' ? 'טלפון' : 'טאבלט', publicKey: page.jwk, ...(kind === 'phone' ? { kind } : {}) }, key);
    assert.equal(enrolled.status, 200, JSON.stringify(enrolled.body));
    const { deviceId } = enrolled.body;
    const ts = Date.now();
    const bound = await call('POST', '/api/devices/native-key', { deviceId, ts, key: { x: app.jwk.x, y: app.jwk.y }, signature: await page.signText(nativeKeyText(deviceId, ts, app.jwk)), ...(kind === 'phone' ? { kind } : {}) }, key);
    assert.equal(bound.status, 200, JSON.stringify(bound.body));
    const report = async (fields = {}, signer = app) => {
      const payload = JSON.stringify({ deviceId, info: kind === 'phone' ? { app: '1.7.0', versionCode: 36, kind: 'phone', deviceOwner: false } : { app: '1.7.0', versionCode: 36, deviceOwner: true, kiosk: true, locked: true }, logins: [], ...(kind === 'phone' ? { kind } : {}), ...fields });
      const t = Date.now();
      return (await call('POST', '/api/devices/native', { deviceId, ts: t, payload, signature: signer.sign(nativeText(deviceId, t, payload)) })).body;
    };
    return { deviceId, report };
  };
  /** the session idle for so many minutes, then a request with its cookie: 200 (still in) or 401 (ended) */
  const after = async (s, minutes) => {
    await db.query(`UPDATE sessions SET last_seen_at = now() - make_interval(mins => $2) WHERE id = $1`, [s.id, minutes]);
    return (await call('GET', '/api/me', null, s.key)).status;
  };
  const me = async s => (await call('GET', '/api/me', null, s.key)).body;
  const boundTo = async s => (await db.query('SELECT phone_device_id FROM sessions WHERE id = $1', [s.id])).rows[0].phone_device_id;
  const setPhoneIdle = async m => assert.equal((await call('POST', '/api/tablet/settings', { phoneIdleMinutes: m }, admin.key)).status, 200);
  return { db, call, session, device, after, me, boundTo, setPhoneIdle, admin, close: async () => { server.closeAllConnections(); server.close(); await db.close(); } };
}

test('a session the phone\'s app vouched for (signed report, the cookie\'s hash) goes by the phone\'s setting: 12 hours by default', { timeout: 180_000 }, async () => {
  const t = await prodApp();
  try {
    const s = await t.session();
    const phone = await t.device(s.key);
    assert.equal((await t.me(s)).idleMinutes, 60, 'before the binding: the site\'s hour');
    const r = await phone.report({ session: sha256(s.key) });
    assert.equal(r.signed, true);
    assert.equal(r.sessionBound, true);
    assert.equal(await t.boundTo(s), phone.deviceId);
    assert.equal((await t.me(s)).idleMinutes, 720, 'the page takes the phone\'s time (refreshMe)');
    assert.equal(await t.after(s, 70), 200, 'past the site\'s 65 minutes: still in');
    assert.equal(await t.after(s, 724), 200, '12 hours and the 5 minutes of grace');
    assert.equal(await t.after(s, 726), 401, 'past them: ended');
    // the same report again: still bound (nothing changes); a report with no session leaves the binding as it is
    const s2 = await t.session();
    assert.equal((await phone.report({ session: sha256(s2.key) })).sessionBound, true);
    assert.equal((await phone.report({})).sessionBound, undefined);
    assert.equal(await t.after(s2, 120), 200);
  } finally { await t.close(); }
});

test('the phone\'s setting: shorter than the site\'s hour ends sooner; 0 = no end by idle time (and /api/me says null)', { timeout: 180_000 }, async () => {
  const t = await prodApp();
  try {
    const s = await t.session();
    const phone = await t.device(s.key);
    await t.setPhoneIdle(30);
    assert.equal((await phone.report({ session: sha256(s.key) })).sessionBound, true);
    assert.equal((await t.me(s)).idleMinutes, 30);
    assert.equal(await t.after(s, 34), 200);
    assert.equal(await t.after(s, 36), 401, '30 minutes and the grace');
    await t.setPhoneIdle(0);
    const s0 = await t.session();
    assert.equal((await phone.report({ session: sha256(s0.key) })).sessionBound, true);
    assert.equal((await t.me(s0)).idleMinutes, null, 'the page does not sign out by itself');
    assert.equal(await t.after(s0, 3 * 24 * 60), 200, 'three days without activity: still in');
  } finally { await t.close(); }
});

test('no binding: a browser, the device id of a sign-in, a wrong signature, a revoked phone, a tablet: the site\'s 65 minutes', { timeout: 240_000 }, async () => {
  const t = await prodApp();
  try {
    // a browser (never reported): the site's hour
    const browser = await t.session();
    assert.equal(await t.after(browser, 70), 401);

    // the device id the sign-in sends (the enrollment sets sessions.device_id too): not signed, so it counts for nothing
    const s1 = await t.session();
    const phone = await t.device(s1.key);
    assert.equal((await t.db.query('SELECT device_id FROM sessions WHERE id = $1', [s1.id])).rows[0].device_id, phone.deviceId);
    assert.equal(await t.after(s1, 70), 401, 'bound to the phone by its id alone: still the site\'s hour');

    // a report signed by another key: refused as unsigned, nothing bound
    const s2 = await t.session();
    const bad = await phone.report({ session: sha256(s2.key) }, appKey());
    assert.deepEqual([bad.signed, bad.sessionBound], [false, undefined]);
    assert.equal(await t.boundTo(s2), null);
    assert.equal(await t.after(s2, 70), 401);

    // a revoked phone: its sessions go back to the site's hour (and a revoked phone binds nothing new)
    const s3 = await t.session();
    const other = await t.device(s3.key);
    assert.equal((await other.report({ session: sha256(s3.key) })).sessionBound, true);
    assert.equal((await t.call('POST', '/api/devices/revoke', { deviceId: other.deviceId }, t.admin.key)).status, 200);
    // the revoke does not touch sessions (POST /api/devices/revoke): the session bound to that phone stays open, and goes back to
    // the site's hour
    assert.equal(await t.boundTo(s3), other.deviceId);
    assert.equal((await t.me(s3)).idleMinutes, 60);
    assert.equal(await t.after(s3, 70), 401);
    const s5 = await t.session();
    assert.equal((await other.report({ session: sha256(s5.key) })).sessionBound, undefined, 'a revoked device: no answer of the kind');
    assert.equal(await t.boundTo(s5), null);

    // a tablet's signed report: never (only a phone's sessions)
    const s6 = await t.session('u-admin');
    const tablet = await t.device(s6.key, { kind: 'tablet' });
    const tr = await tablet.report({ session: sha256(s6.key) });
    assert.deepEqual([tr.signed, tr.sessionBound], [true, undefined]);
    assert.equal(await t.boundTo(s6), null);
    assert.equal(await t.after(s6, 70), 401);
  } finally { await t.close(); }
});

test('a hash of another session does not bind it: not its public id, not a made-up hash, not a session of another phone, not one already past the hour', { timeout: 180_000 }, async () => {
  const t = await prodApp();
  try {
    const s = await t.session();
    const phone = await t.device(s.key);
    const victim = await t.session('u-admin');
    // its public id (it is in every mark it signed) is not its hash
    assert.equal((await phone.report({ session: victim.id })).sessionBound, false);
    assert.equal((await phone.report({ session: sha256(victim.id) })).sessionBound, false);
    // a made-up hash, or anything not a hash
    assert.equal((await phone.report({ session: sha256('not a session key') })).sessionBound, false);
    for (const junk of [sha256(victim.key).toUpperCase(), 'x'.repeat(64), 42, null]) assert.equal((await phone.report({ session: junk })).sessionBound, false, String(junk));
    assert.equal(await t.boundTo(victim), null);
    assert.equal(await t.after(victim, 70), 401);

    // bound to one phone: another phone with the same hash (it would need the cookie) does not take it over
    const mine = await t.session();
    assert.equal((await phone.report({ session: sha256(mine.key) })).sessionBound, true);
    const s2 = await t.session();
    const second = await t.device(s2.key);
    assert.equal((await second.report({ session: sha256(mine.key) })).sessionBound, false);
    assert.equal(await t.boundTo(mine), phone.deviceId);

    // a session already past the site's idle time is not brought back by a late report
    const stale = await t.session();
    await t.db.query("UPDATE sessions SET last_seen_at = now() - interval '70 minutes' WHERE id = $1", [stale.id]);
    assert.equal(await bindPhoneSession(t.db, phone.deviceId, sha256(stale.key)), false);
    assert.equal((await phone.report({ session: sha256(stale.key) })).sessionBound, false);
    // an ended one either
    const ended = await t.session();
    await t.db.query('UPDATE sessions SET ended_at = now() WHERE id = $1', [ended.id]);
    assert.equal((await phone.report({ session: sha256(ended.key) })).sessionBound, false);
  } finally { await t.close(); }
});
