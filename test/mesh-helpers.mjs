// Round 22: shared helpers for the Bluetooth mesh tests (test/mesh-*.test.mjs): a server on a fixed clock, managed tablets
// (a page key that signs marks, an app key that signs reports and relay envelopes), phones, and signed marks.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { webcrypto, randomUUID, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { openSeededDb } from './seeded-db.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, signingPayload, versionPayload } from '../src/security.mjs';
import { nativeText, nativeKeyText } from '../src/android.mjs';
import { relayText } from '../src/mesh-crypto.mjs';

// Tuesday 2026-11-17, during Nigleh boker (11:30-14:15 New York = 16:30-19:15 UTC; the window closes at 19:25 UTC)
export const NOW = new Date('2026-11-17T18:00:00Z');
export const DAY = '2026-11-17';
export const INTERNAL_KEY = 'ab'.repeat(32);

/**
 * a server on a clock the test moves; rulesFrom: when the conflict rules start (null = never);
 * throttleCapacity: the throttles' capacity (createApp, tests only), for a flood that must go past it
 */
export async function setup({ rulesFrom = '2026-11-01T00:00:00Z', playIntegrity = null, key = INTERNAL_KEY, throttleCapacity } = {}) {
  const db = await openSeededDb({ students: 20 });       // the demo data (a copy: test/seeded-db.mjs)
  // the demo seeds marks for the last weeks: this day starts empty, so each test decides what is in a cell
  await db.query('DELETE FROM attendance_marks WHERE on_date = $1', [DAY]);
  if (rulesFrom === null) await db.query("DELETE FROM settings WHERE key = 'conflict_rules_from'");
  else await db.query("UPDATE settings SET value = to_jsonb($1::text) WHERE key = 'conflict_rules_from'", [rulesFrom]);
  const clock = { t: NOW.getTime() };
  const cipher = internalCipher(key);
  const server = createApp({ db, demo: true, now: () => new Date(clock.t), cipher, transports: demoTransports(), playIntegrity, throttleCapacity }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(who && jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  /** signs in; with a device, the session is bound to it and "opened" this morning (as in test/marks.test.mjs) */
  const login = async (who, deviceId) => {
    const r = await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password, deviceId }, who);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await db.query("UPDATE sessions SET created_at = '2026-11-17T15:00:00Z' WHERE id = $1", [r.body.sessionId]);
    return r.body.sessionId;
  };
  return { db, clock, cipher, base, call, login, jar, close: async () => { server.close(); await db.close(); } };
}

/** the page's device key (WebCrypto, as public/offline.mjs) */
export async function pageKey() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const signText = async text => Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(text))).toString('base64');
  return { jwk, signText, sign: e => signText(signingPayload(e)) };
}

/** the app's own key (the Android Keystore), DER signatures as Java makes them */
export function appKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { jwk, sign: text => nodeSign('sha256', Buffer.from(text, 'utf8'), privateKey).toString('base64') };
}

/**
 * A device enrolled by `who` (the page key), its app key bound (signed by the page key), and a first signed report.
 * kind 'phone': enrolled as a phone, the key bound with the cookie of `who` (approved in the mesh), reports kind 'phone'.
 * approve: a tablet approved for the registrars (a member of the mesh).
 */
export async function device(t, { label = 'טאבלט', who = 'admin', kind = 'tablet', approve = true, bindAs = who } = {}) {
  const key = await pageKey();
  const app = appKey();
  const enrolled = await t.call('POST', '/api/devices/enroll', { label, publicKey: key.jwk, ...(kind === 'phone' ? { kind } : {}) }, who);
  assert.equal(enrolled.status, 200, JSON.stringify(enrolled.body));
  const { deviceId } = enrolled.body;
  // as in test/marks.test.mjs: a device set up the day before (a mark cannot be older than the device)
  await t.db.query("UPDATE devices SET enrolled_at = enrolled_at - interval '1 day' WHERE id = $1", [deviceId]);
  const ts0 = t.clock.t;
  const bound = await t.call('POST', '/api/devices/native-key', { deviceId, ts: ts0, key: { x: app.jwk.x, y: app.jwk.y }, signature: await key.signText(nativeKeyText(deviceId, ts0, app.jwk)), ...(kind === 'phone' ? { kind } : {}) }, bindAs);
  assert.equal(bound.status, 200, JSON.stringify(bound.body));
  const report = async (fields = {}, signer = app) => {
    const payload = JSON.stringify({ deviceId, info: kind === 'phone' ? { app: '1.7.0', versionCode: 35, kind: 'phone', deviceOwner: false } : { app: '1.7.0', versionCode: 35, deviceOwner: true, kiosk: true, locked: true }, ...fields });
    const ts = t.clock.t;
    return (await t.call('POST', '/api/devices/native', { deviceId, ts, payload, signature: signer.sign(nativeText(deviceId, ts, payload)) })).body;
  };
  assert.equal((await report()).signed, true);
  if (kind === 'tablet' && approve) assert.equal((await t.call('POST', '/api/tablet/approve', { deviceId }, 'admin')).status, 200);
  /** a relay envelope signed with the app key */
  const relay = async (items, { ts = t.clock.t, signer = app } = {}) => {
    const payload = JSON.stringify({ items });
    return t.call('POST', '/api/mesh/relay', { deviceId, ts, payload, signature: signer.sign(relayText(deviceId, ts, payload)) });
  };
  return { deviceId, key, app, report, relay };
}

/** a mark signed with the device's page key; baseVersion only when given (undefined = an older page without it) */
export async function mark(dev, { userId, sessionId, studentId, status = 'present', deviceTime = '2026-11-17T17:00:00Z', baseVersion, sederId = 'nb', date = DAY, lateMinutes = null }) {
  const e = { id: randomUUID(), deviceId: dev.deviceId, userId, sessionId, studentId, sederId, date, status, lateMinutes: status === 'late' ? lateMinutes : null, deviceTime, clockOffsetMs: 0 };
  if (baseVersion !== undefined) e.baseVersion = baseVersion;
  // as the page: the eleven fields as always, and the version's own signature (src/security.mjs)
  e.signature = await dev.key.sign(e);
  if (baseVersion !== undefined) e.versionSignature = await dev.key.signText(versionPayload(e));
  return e;
}

export const cell = async (t, studentId, sederId = 'nb') => (await t.db.query('SELECT status, event_id, late_minutes FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [studentId, sederId, DAY])).rows[0] ?? null;
