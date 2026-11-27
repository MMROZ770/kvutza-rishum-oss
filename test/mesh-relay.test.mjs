// Round 22: the Bluetooth mesh, the server side (docs/mesh-protocol.md): the server's derived keys, membership certificates,
// POST /api/mesh/relay (signed receipts, duplicates, late delivery by the signed time), and 403 for a relay or an originator
// that is not a member, with nothing let in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { internalCipher } from '../src/security.mjs';
import { serverMeshKeys, sealItem, verifyServerSig, receiptText, certText, itemHash } from '../src/mesh-crypto.mjs';
import { setup, device, mark, cell, DAY, INTERNAL_KEY } from './mesh-helpers.mjs';

const checkReceipt = (keys, r) => verifyServerSig(keys.signKey, receiptText(r), r.sig);

test('the server keys come from RISHUM_INTERNAL_KEY: the same key gives the same kid, another key another; GET /api/mesh/keys is public', async () => {
  const a = serverMeshKeys(internalCipher(INTERNAL_KEY));
  const b = serverMeshKeys(internalCipher(INTERNAL_KEY));
  const c = serverMeshKeys(internalCipher('cd'.repeat(32)));
  assert.equal(a.kid, b.kid);
  assert.deepEqual(a.publicInfo, b.publicInfo);
  assert.notEqual(a.kid, c.kid);
  assert.match(a.kid, /^m1-[A-Za-z0-9_-]{12}$/);
  assert.equal(serverMeshKeys({ encrypt() {}, decrypt() {} }), null);       // a cipher that cannot derive keys: no mesh
  const t = await setup();
  try {
    const keys = await t.call('GET', '/api/mesh/keys');
    assert.equal(keys.status, 200);
    // the public keys, and the search windows (test/mesh-carry.test.mjs)
    const { windows, windowsUntil, ...publicKeys } = keys.body;
    assert.deepEqual(publicKeys, a.publicInfo);
    assert.ok(Array.isArray(windows) && windowsUntil);
    assert.equal(JSON.stringify(keys.body).includes('"d"'), false);         // no private part
  } finally { await t.close(); }
});

test('a member gets the server keys and a certificate in its signed report; the certificate checks out, a changed one does not; a non-member gets none', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const r = await a.report();
    assert.equal(r.mesh.kid, keys.kid);
    assert.deepEqual(r.mesh.signKey, keys.signKey);
    assert.equal(r.mesh.member, true);
    const cert = r.mesh.cert;
    assert.deepEqual([cert.deviceId, cert.kind, cert.key.x, cert.key.y], [a.deviceId, 'tablet', a.app.jwk.x, a.app.jwk.y]);
    assert.equal(Date.parse(cert.expiresAt) - Date.parse(cert.issuedAt), 7 * 86_400_000);
    assert.equal(verifyServerSig(keys.signKey, certText(cert), cert.sig), true);
    assert.equal(verifyServerSig(keys.signKey, certText({ ...cert, kind: 'phone' }), cert.sig), false);
    assert.equal(verifyServerSig(keys.signKey, certText({ ...cert, deviceId: 'other' }), cert.sig), false);
    // enrolled but not approved for the registrars: the keys, no certificate
    const b = await device(t, { label: 'טאבלט ב', approve: false });
    const rb = await b.report();
    assert.equal(rb.mesh.member, false);
    assert.equal(rb.mesh.cert, null);
    // an unsigned report gets nothing about the mesh
    const unsigned = await t.call('POST', '/api/devices/native', { deviceId: a.deviceId, info: {} });
    assert.equal(unsigned.body.mesh, undefined);
  } finally { await t.close(); }
});

test('relay: marks another tablet carried get in, each with a signed receipt; again: duplicate; the mark keeps who delivered it and after how long', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const b = await device(t, { label: 'טאבלט ב' });
    const sessionId = await t.login('registrar', a.deviceId);
    const m1 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001', deviceTime: '2026-11-17T17:00:00Z', baseVersion: null });
    const m2 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's004', status: 'absent', deviceTime: '2026-11-17T17:01:00Z' });   // an older page, no version
    const items = [sealItem(keys, m1), sealItem(keys, m2)];
    // the relay sees only the id, the device, the time and the size
    assert.equal(JSON.stringify(items).includes('s001'), false);
    assert.equal(JSON.stringify(items).includes('u-registrar'), false);
    const r = await b.relay(items);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.receipts.map(x => [x.id, x.deviceId, x.result]).sort(), [[m1.id, a.deviceId, 'accepted'], [m2.id, a.deviceId, 'accepted']].sort());
    assert.ok(r.body.receipts.every(x => checkReceipt(keys, x) && x.kid === keys.kid && !x.h));
    // a receipt that was changed on the way does not check out
    assert.equal(checkReceipt(keys, { ...r.body.receipts[0], result: 'rejected' }), false);
    assert.equal(checkReceipt(keys, { ...r.body.receipts[0], id: m2.id === r.body.receipts[0].id ? m1.id : m2.id }), false);
    assert.equal((await cell(t, 's001')).status, 'present');
    assert.equal((await cell(t, 's004')).status, 'absent');
    const ev = (await t.db.query('SELECT via_device_id, via_delay_ms, device_id FROM attendance_events WHERE id = $1', [m1.id])).rows[0];
    assert.deepEqual([ev.device_id, ev.via_device_id, Number(ev.via_delay_ms)], [a.deviceId, b.deviceId, 60 * 60_000]);
    // the same items again (another copy, from another member): duplicates
    const again = await b.relay([sealItem(keys, m1)]);
    assert.deepEqual(again.body.receipts.map(x => x.result), ['duplicate']);
    assert.equal(checkReceipt(keys, again.body.receipts[0]), true);
    // the device that signed them did not "sync" (its own older marks may still come directly)
    assert.equal((await t.db.query('SELECT last_sync_at FROM devices WHERE id = $1', [a.deviceId])).rows[0].last_sync_at, null);
    // and the same mark sent directly by its device: a duplicate too
    assert.equal((await t.call('POST', '/api/marks', { events: [m1] })).body.results[0].result, 'duplicate');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM attendance_events WHERE id = ANY($1::uuid[])', [[m1.id, m2.id]])).rows[0].n, 2);
    // the marks log and the student's card: "registered on A, came through B after an hour"
    const log = (await t.call('GET', '/api/logs?type=marks', null, 'admin')).body.rows.find(x => x.id === m1.id);
    assert.deepEqual([log.device, log.via, log.viaDelayMs], ['טאבלט א', 'טאבלט ב', 60 * 60_000]);
    const card = (await t.call('GET', '/api/student?id=s001', null, 'admin')).body;
    assert.deepEqual(card.relayed.map(x => [x.device, x.via, x.delayMs, x.sederId, x.date]), [['טאבלט א', 'טאבלט ב', 60 * 60_000, 'nb', DAY]]);
    // the tablets screen: B delivered 2 for others today, 2 of A's came through another device
    const list = (await t.call('GET', '/api/devices', null, 'admin')).body.devices;
    const row = id => list.find(d => d.id === id);
    assert.deepEqual([row(b.deviceId).relayed_today, row(a.deviceId).via_others_today, row(a.deviceId).mesh_member], [2, 2, true]);
  } finally { await t.close(); }
});

test('late delivery is always taken: the window by the signed time (with clock skew), not by the arrival; the direct path at that hour refuses', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const b = await device(t, { label: 'טאבלט ב' });
    const sessionId = await t.login('registrar', a.deviceId);
    const inWindow = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001', deviceTime: '2026-11-17T19:00:00Z' });
    const inSkew = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's004', deviceTime: '2026-11-17T19:28:00Z' });   // 3 minutes after the window
    const tooLate = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's007', deviceTime: '2026-11-17T19:40:00Z' });  // 15 minutes after
    // A synced a later mark directly first (its own older ones would now look "late" on the direct path)
    t.clock.t = Date.parse('2026-11-17T19:20:00Z');
    const later = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's010', deviceTime: '2026-11-17T19:20:00Z' });
    assert.equal((await t.call('POST', '/api/marks', { events: [later] })).body.results[0].result, 'applied');
    // three hours later, through B
    t.clock.t = Date.parse('2026-11-17T22:40:00Z');
    const r = await b.relay([sealItem(keys, inWindow), sealItem(keys, inSkew), sealItem(keys, tooLate)]);
    const by = Object.fromEntries(r.body.receipts.map(x => [x.id, x]));
    assert.equal(by[inWindow.id].result, 'accepted');
    assert.equal(by[inSkew.id].result, 'accepted');
    assert.deepEqual([by[tooLate.id].result, by[tooLate.id].reason, by[tooLate.id].h], ['rejected', 'outside-registration-window', undefined]);   // final, for every copy
    assert.ok(r.body.receipts.every(x => checkReceipt(keys, x)));
    // the same mark on the direct path at this hour: refused (the window closed long ago)
    const direct = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's013', deviceTime: '2026-11-17T19:00:00Z' });
    const d = (await t.call('POST', '/api/marks', { events: [direct] })).body.results[0];
    assert.equal(d.result, 'rejected');
  } finally { await t.close(); }
});

test('403: a relay that is not a member, or a bad envelope signature; nothing gets in', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const c = await device(t, { label: 'לא מאושר', approve: false });
    const sessionId = await t.login('registrar', a.deviceId);
    const m = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001' });
    const r = await c.relay([sealItem(keys, m)]);
    assert.deepEqual([r.status, r.body.code], [403, 'E_MESH_RELAY']);
    // a member's envelope signed with another key, or an old one
    const forged = await a.relay([sealItem(keys, m)], { signer: c.app });
    assert.deepEqual([forged.status, forged.body.code], [403, 'E_MESH_SIGNATURE']);
    const stale = await a.relay([sealItem(keys, m)], { ts: t.clock.t - 2 * 86_400_000 });
    assert.equal(stale.status, 403);
    // a revoked relay
    await t.call('POST', '/api/devices/revoke', { deviceId: c.deviceId }, 'admin');
    assert.equal((await c.relay([sealItem(keys, m)])).status, 403);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM attendance_events WHERE id = $1', [m.id])).rows[0].n, 0);
    assert.equal(await cell(t, 's001'), null);
  } finally { await t.close(); }
});

test('403: an item signed on a device that is not a member stops the whole envelope; the body says which items to drop, and the rest goes in after', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const b = await device(t, { label: 'טאבלט ב' });
    const d = await device(t, { label: 'טאבלט שבוטל' });
    const sa = await t.login('registrar', a.deviceId);
    const good = await mark(a, { userId: 'u-registrar', sessionId: sa, studentId: 's001' });
    const sd = await t.login('registrar', d.deviceId);
    const fromRevoked = await mark(d, { userId: 'u-registrar', sessionId: sd, studentId: 's004', deviceTime: '2026-11-17T16:50:00Z' });
    await t.call('POST', '/api/devices/revoke', { deviceId: d.deviceId }, 'admin');
    const r = await b.relay([sealItem(keys, good), sealItem(keys, fromRevoked)]);
    assert.deepEqual([r.status, r.body.code], [403, 'E_MESH_ORIGIN']);
    assert.deepEqual(r.body.refused, [{ id: fromRevoked.id, deviceId: d.deviceId, reason: 'device-revoked' }]);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM attendance_events WHERE id = ANY($1::uuid[])', [[good.id, fromRevoked.id]])).rows[0].n, 0);
    assert.equal(await cell(t, 's001'), null);
    // an unknown device, and a tablet that was never approved: the same
    const e = await device(t, { label: 'לא מאושר', approve: false });
    const se = await t.login('registrar', e.deviceId);
    const fromUnapproved = await mark(e, { userId: 'u-registrar', sessionId: se, studentId: 's007' });
    const r2 = await b.relay([sealItem(keys, fromUnapproved), { ...sealItem(keys, good), deviceId: 'nobody' }]);
    assert.equal(r2.status, 403);
    assert.deepEqual(r2.body.refused.map(x => x.reason).sort(), ['device-not-approved', 'unknown-device']);
    // the relay drops what was refused and sends the rest
    const ok = await b.relay([sealItem(keys, good)]);
    assert.deepEqual(ok.body.receipts.map(x => x.result), ['accepted']);
    assert.equal((await cell(t, 's001')).status, 'present');
  } finally { await t.close(); }
});

// The throttles keep 1,000 keys here instead of 20,000 (createApp's throttleCapacity, tests only), so a flood from 1,200 addresses
// goes past them as 21,000 would in production; test/throttle-capacity.test.mjs checks that the server keeps 20,000 without it.
test('limits: requests that fail before verification count by IP in the relay\'s own throttle; a flood of random ids does not clear a sign-in block', { timeout: 120_000 }, async () => {
  const t = await setup({ throttleCapacity: 1_000 });
  try {
    // a sign-in block: five wrong passwords for the admin, then even the right one waits
    const wrong = () => t.call('POST', '/api/login/password', { email: 'admin@example.test', password: 'not-the-password' });
    const right = () => t.call('POST', '/api/login/password', { email: 'admin@example.test', password: 'demo-admin-pass' });
    for (let i = 0; i < 6; i++) await wrong();
    assert.equal((await right()).status, 429);
    // a flood from 1,200 addresses with random, well-formed device ids (more keys than a throttle keeps before it clears its maps)
    const send = (i, body) => fetch(`${t.base}/api/mesh/relay`, { method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.base, 'x-forwarded-for': `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` }, body: JSON.stringify(body) });
    const junk = i => ({ deviceId: `x${i}`, ts: t.clock.t, payload: '{"items":[]}', signature: 'A'.repeat(96) });
    for (let i = 0; i < 1_200; i += 25) {
      await Promise.all(Array.from({ length: 25 }, (_, k) => send(i + k, junk(i + k)).then(r => r.arrayBuffer())));
    }
    // the sign-in throttle still remembers the admin's failures: one more wrong password and the right one waits again
    // (had the flood cleared its maps, that would be a first failure, and the right password would get in)
    await wrong();
    assert.equal((await right()).status, 429, 'the sign-in failures were kept');
    // one address that keeps failing (unknown devices, well formed): after 300 failures it waits, without asking the database again
    const forged = i => send(1, { deviceId: `dev${i}`, ts: t.clock.t, payload: '{"items":[]}', signature: 'A'.repeat(96) });
    let last;
    for (let i = 0; i < 302; i++) last = await forged(i);
    assert.equal(last.status, 429);
    assert.equal((await last.json()).code, 'E_MESH_RATE');
    // another address is not affected by that one
    assert.equal((await send(2, { deviceId: 'dev-other', ts: t.clock.t, payload: '{"items":[]}', signature: 'A'.repeat(96) })).status, 403);
  } finally { await t.close(); }
});

test('a forged or damaged item is refused for that copy only (the receipt names its hash); the genuine copy still gets in', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const b = await device(t, { label: 'טאבלט ב' });
    const sessionId = await t.login('registrar', a.deviceId);
    const genuine = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001' });
    // the same id and device, signed with another key (someone who wants the genuine one dropped)
    const other = await device(t, { label: 'אחר' });
    const forged = { ...genuine, status: 'absent' };
    forged.signature = await other.key.sign(forged);
    const forgedItem = sealItem(keys, forged);
    // a damaged copy of the genuine one
    const damaged = { ...sealItem(keys, genuine) };
    damaged.ct = damaged.ct.slice(0, -4) + (damaged.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    // an item whose inside does not match its outside
    const swapped = { ...sealItem(keys, genuine), id: '00000000-0000-4000-8000-000000000000' };
    const r = await b.relay([forgedItem, damaged, swapped]);
    assert.equal(r.status, 200);
    const reasons = r.body.receipts.map(x => [x.result, x.reason, x.h]).sort((x, y) => x[2].localeCompare(y[2]));
    const want = [['rejected', 'bad-signature', itemHash(forgedItem)], ['rejected', 'undecryptable', itemHash(damaged)], ['rejected', 'undecryptable', itemHash(swapped)]];
    assert.deepEqual(reasons, want.sort((x, y) => x[2].localeCompare(y[2])));
    assert.ok(r.body.receipts.every(x => checkReceipt(keys, x)));
    const genuineItem = sealItem(keys, genuine);
    assert.notEqual(itemHash(genuineItem), itemHash(forgedItem));
    assert.equal(await cell(t, 's001'), null);
    assert.ok((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE summary LIKE '%רשת הבלוטוס%'")).rows[0].n >= 1);
    const ok = await b.relay([genuineItem]);
    assert.deepEqual(ok.body.receipts.map(x => x.result), ['accepted']);
    assert.equal((await cell(t, 's001')).status, 'present');
  } finally { await t.close(); }
});
