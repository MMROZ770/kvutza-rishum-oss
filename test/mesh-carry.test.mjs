// Round 22, the phones' mesh, stage 1 (the server): POST /api/mesh/carry, a phone nobody signed in to (no device row, no
// certificate) that delivers items members signed and encrypted to the server, with signed receipts; and the search windows in
// GET /api/mesh/keys (15 minutes before each seder until an hour after it, by the schedule, without names).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sealItem, verifyServerSig, receiptText, itemHash, carryText, carryId, relayText } from '../src/mesh-crypto.mjs';
import { CARRY_LABEL, viaName, isCarryId, searchWindows, searchWindowsFor, SEARCH_MEMO_MS } from '../src/mesh.mjs';
import { loadScheduleConfig } from '../src/store.mjs';
import { cacheFor } from '../src/cache.mjs';
import { setup, device, mark, cell, appKey, NOW, DAY } from './mesh-helpers.mjs';

const checkReceipt = (keys, r) => verifyServerSig(keys.signKey, receiptText(r), r.sig);
const count = async (t, ids) => (await t.db.query('SELECT count(*)::int AS n FROM attendance_events WHERE id = ANY($1::uuid[])', [ids])).rows[0].n;

/** a phone nobody signed in to: only the app's own key; it sends from `ip` (x-forwarded-for, as Heroku's router adds it) */
function carrier(t, { ip = '203.0.113.7' } = {}) {
  const app = appKey();
  const key = { x: app.jwk.x, y: app.jwk.y };
  const send = async (body) => {
    const res = await fetch(`${t.base}/api/mesh/carry`, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base, 'x-forwarded-for': ip }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const carry = async (items, { ts = t.clock.t, signer = app, as = key } = {}) => {
    const payload = JSON.stringify({ items });
    return send({ key: as, ts, payload, signature: signer.sign(carryText(as, ts, payload)) });
  };
  return { app, key, id: carryId(key), carry, send };
}

test('carry: a phone nobody signed in to delivers what a member signed; signed receipts; no device row; the mark keeps "c-…" as the way it came', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const sessionId = await t.login('registrar', a.deviceId);
    const m1 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001', deviceTime: '2026-11-17T17:00:00Z', baseVersion: null });
    const m2 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's004', status: 'absent', deviceTime: '2026-11-17T17:30:00Z' });
    const devicesBefore = (await t.db.query('SELECT count(*)::int AS n FROM devices')).rows[0].n;
    const c = carrier(t);
    const r = await c.carry([sealItem(keys, m1), sealItem(keys, m2)]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.receipts.map(x => [x.id, x.deviceId, x.result]).sort(), [[m1.id, a.deviceId, 'accepted'], [m2.id, a.deviceId, 'accepted']].sort());
    assert.ok(r.body.receipts.every(x => checkReceipt(keys, x) && x.kid === keys.kid && !x.h));
    assert.deepEqual(r.body.counts, { accepted: 2, duplicate: 0, rejected: 0, skipped: 0 });
    assert.equal(r.body.via, c.id);
    assert.ok(isCarryId(c.id), c.id);
    assert.equal(c.id.length, 14);
    assert.equal((await cell(t, 's001')).status, 'present');
    assert.equal((await cell(t, 's004')).status, 'absent');
    // the server keeps no row for the carrier
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM devices')).rows[0].n, devicesBefore);
    // the mark keeps the way it came: "c-" and 12 characters of the key's hash, and after how long
    const ev = (await t.db.query('SELECT device_id, via_device_id, via_delay_ms FROM attendance_events WHERE id = $1', [m1.id])).rows[0];
    assert.deepEqual([ev.device_id, ev.via_device_id, Number(ev.via_delay_ms)], [a.deviceId, c.id, 60 * 60_000]);
    assert.equal(viaName(ev.via_device_id, null), CARRY_LABEL);
    assert.equal(CARRY_LABEL, 'טלפון שלא נכנסו בו');
    assert.equal(viaName('abcdefghi', 'טאבלט ב'), 'טאבלט ב');
    // the same key is the same carrier next time; another phone is another
    assert.equal(carryId(c.key), c.id);
    assert.notEqual(carrier(t).id, c.id);
    // the device that signed them did not "sync"; on the tablets screen: 2 of A's came through another device today
    assert.equal((await t.db.query('SELECT last_sync_at FROM devices WHERE id = $1', [a.deviceId])).rows[0].last_sync_at, null);
    const list = (await t.call('GET', '/api/devices', null, 'admin')).body.devices;
    assert.equal(list.find(d => d.id === a.deviceId).via_others_today, 2);
    // a carry with nothing in it is fine (the app may ask only for receipts)
    const empty = await c.carry([]);
    assert.deepEqual([empty.status, empty.body.receipts], [200, []]);
  } finally { await t.close(); }
});

test('carry: a bad envelope signature, a stale or malformed one, a forged item, an item of a device that is not a member: refused, nothing written', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const sessionId = await t.login('registrar', a.deviceId);
    const genuine = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001' });
    const c = carrier(t);
    // the envelope: signed with another key, an old time, a key that is not a key, no signature
    const other = appKey();
    const forged = await c.carry([sealItem(keys, genuine)], { signer: other });
    assert.deepEqual([forged.status, forged.body.code], [403, 'E_MESH_SIGNATURE']);
    const stale = await c.carry([sealItem(keys, genuine)], { ts: t.clock.t - 2 * 86_400_000 });
    assert.deepEqual([stale.status, stale.body.code], [403, 'E_MESH_SIGNATURE']);
    const badKey = await c.send({ key: { x: 'short', y: c.key.y }, ts: t.clock.t, payload: '{"items":[]}', signature: 'A'.repeat(96) });
    assert.deepEqual([badKey.status, badKey.body.code], [400, 'E_MESH_BAD']);
    const noSig = await c.send({ key: c.key, ts: t.clock.t, payload: '{"items":[]}' });
    assert.deepEqual([noSig.status, noSig.body.code], [400, 'E_MESH_BAD']);
    // more than 100 items
    const many = await c.carry(Array.from({ length: 101 }, () => sealItem(keys, genuine)));
    assert.deepEqual([many.status, many.body.code], [400, 'E_MESH_BAD']);
    assert.equal(await count(t, [genuine.id]), 0);

    // an item signed with another key (someone who wants the genuine one dropped): rejected for that copy only (its hash)
    const intruder = await device(t, { label: 'אחר' });
    const fake = { ...genuine, status: 'absent' };
    fake.signature = await intruder.key.sign(fake);
    const fakeItem = sealItem(keys, fake);
    const damaged = { ...sealItem(keys, genuine) };
    damaged.ct = damaged.ct.slice(0, -4) + (damaged.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    const r = await c.carry([fakeItem, damaged]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const got = r.body.receipts.map(x => [x.result, x.reason, x.h]).sort((x, y) => x[2].localeCompare(y[2]));
    assert.deepEqual(got, [['rejected', 'bad-signature', itemHash(fakeItem)], ['rejected', 'undecryptable', itemHash(damaged)]].sort((x, y) => x[2].localeCompare(y[2])));
    assert.ok(r.body.receipts.every(x => checkReceipt(keys, x)));
    assert.equal(await cell(t, 's001'), null);
    assert.equal(await count(t, [genuine.id]), 0);
    // one fault, not one per request: anyone can send a carry
    const faults = async () => (await t.db.query("SELECT count(*)::int AS n FROM faults WHERE summary LIKE '%טלפון שלא נכנסו בו%' AND summary LIKE '%חתימה לא תקינה%'")).rows[0].n;
    assert.equal(await faults(), 1);
    const again = await c.carry([sealItem(keys, fake)]);
    assert.deepEqual(again.body.receipts.map(x => [x.result, x.reason]), [['rejected', 'bad-signature']]);
    assert.equal(await faults(), 1);
    // the genuine copy still gets in
    const ok = await c.carry([sealItem(keys, genuine)]);
    assert.deepEqual(ok.body.receipts.map(x => x.result), ['accepted']);
    assert.equal((await cell(t, 's001')).status, 'present');

    // an item a revoked device signed, or one of a device nobody knows: 403 E_MESH_ORIGIN, nothing from the envelope goes in
    const d = await device(t, { label: 'טאבלט שבוטל' });
    const sd = await t.login('registrar', d.deviceId);
    const good = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's007' });
    const fromRevoked = await mark(d, { userId: 'u-registrar', sessionId: sd, studentId: 's010', deviceTime: '2026-11-17T16:50:00Z' });
    await t.call('POST', '/api/devices/revoke', { deviceId: d.deviceId }, 'admin');
    const refused = await c.carry([sealItem(keys, good), sealItem(keys, fromRevoked), { ...sealItem(keys, good), deviceId: 'nobody' }]);
    assert.deepEqual([refused.status, refused.body.code], [403, 'E_MESH_ORIGIN']);
    // both sides sorted the same way: the device id is random, so 'nobody' may sort before it or after it
    const byText = (x, y) => String(x).localeCompare(String(y));
    assert.deepEqual(refused.body.refused.map(x => [x.deviceId, x.reason]).sort(byText), [[d.deviceId, 'device-revoked'], ['nobody', 'unknown-device']].sort(byText));
    assert.equal(await count(t, [good.id, fromRevoked.id]), 0);
    // the carrier drops what was refused and sends the rest
    const rest = await c.carry([sealItem(keys, good)]);
    assert.deepEqual(rest.body.receipts.map(x => x.result), ['accepted']);
  } finally { await t.close(); }
});

test('duplicates: the same mark through a member\'s relay, a carrier and its own device is stored once; the second copy gets "duplicate"', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    const a = await device(t, { label: 'טאבלט א' });
    const b = await device(t, { label: 'טאבלט ב' });
    const sessionId = await t.login('registrar', a.deviceId);
    const m1 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001' });
    const m2 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's004', deviceTime: '2026-11-17T17:05:00Z' });
    const c = carrier(t);
    // m1: the relay first, then the carrier (another copy of the same item)
    assert.deepEqual((await b.relay([sealItem(keys, m1)])).body.receipts.map(x => x.result), ['accepted']);
    const second = await c.carry([sealItem(keys, m1)]);
    assert.deepEqual(second.body.receipts.map(x => [x.id, x.result]), [[m1.id, 'duplicate']]);
    assert.equal(checkReceipt(keys, second.body.receipts[0]), true);
    // m2: the carrier first, then the relay, then its own device directly
    assert.deepEqual((await c.carry([sealItem(keys, m2)])).body.receipts.map(x => x.result), ['accepted']);
    assert.deepEqual((await b.relay([sealItem(keys, m2)])).body.receipts.map(x => x.result), ['duplicate']);
    assert.equal((await t.call('POST', '/api/marks', { events: [m2] })).body.results[0].result, 'duplicate');
    // two copies in one carry: one stored, the other a duplicate
    const m3 = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's007', deviceTime: '2026-11-17T17:10:00Z' });
    const twice = await c.carry([sealItem(keys, m3), sealItem(keys, m3)]);
    assert.deepEqual(twice.body.receipts.map(x => x.result).sort(), ['accepted', 'duplicate']);
    // one row each; the first path that delivered it is the one kept
    assert.equal(await count(t, [m1.id, m2.id, m3.id]), 3);
    const via = Object.fromEntries((await t.db.query('SELECT id::text AS id, via_device_id FROM attendance_events WHERE id = ANY($1::uuid[])', [[m1.id, m2.id]])).rows.map(r => [r.id, r.via_device_id]));
    assert.deepEqual([via[m1.id], via[m2.id]], [b.deviceId, c.id]);
    // "delivered today" does not grow with a duplicate: B delivered one (m1)
    const list = (await t.call('GET', '/api/devices', null, 'admin')).body.devices;
    assert.equal(list.find(d => d.id === b.deviceId).relayed_today, 1);
  } finally { await t.close(); }
});

test('carry limits: by the phone\'s key (20 in 10 minutes), by IP for every request (300 in 10 minutes, all the yeshiva\'s phones share one); a member\'s relay from that IP is not blocked', { timeout: 300_000 }, async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    // by the key: the 21st request waits; another phone from the same address does not
    const c = carrier(t, { ip: '198.51.100.1' });
    for (let i = 0; i < 20; i++) assert.equal((await c.carry([])).status, 200, `request ${i + 1}`);
    const over = await c.carry([]);
    assert.deepEqual([over.status, over.body.code], [429, 'E_MESH_RATE']);
    assert.ok(over.body.retryAfter > 0 && over.body.retryAfter <= 600);
    assert.equal((await carrier(t, { ip: '198.51.100.1' }).carry([])).status, 200);
    // someone else cannot use up a phone's key: an envelope with its key but a wrong signature is refused before the key counts
    const c2 = carrier(t, { ip: '198.51.100.2' });
    for (let i = 0; i < 25; i++) assert.equal((await c2.carry([], { signer: appKey() })).status, 403);
    assert.equal((await c2.carry([])).status, 200);

    // by IP: every request counts, signed or not, whatever the key (22 so far from 198.51.100.1)
    const phones = Array.from({ length: 15 }, () => carrier(t, { ip: '198.51.100.1' }));
    let n = 22;
    for (const p of phones) for (let i = 0; i < 20 && n < 300; i++, n++) assert.equal((await p.carry([])).status, 200, `request ${n + 1}`);
    const blocked = await carrier(t, { ip: '198.51.100.1' }).carry([]);
    assert.deepEqual([blocked.status, blocked.body.code], [429, 'E_MESH_RATE']);
    // another address is not affected
    assert.equal((await carrier(t, { ip: '198.51.100.3' }).carry([])).status, 200);
    // the members' relay keeps its own limits: a tablet relaying from the blocked address gets in
    const a = await device(t, { label: 'טאבלט א' });
    const sessionId = await t.login('registrar', a.deviceId);
    const m = await mark(a, { userId: 'u-registrar', sessionId, studentId: 's001' });
    const payload = JSON.stringify({ items: [sealItem(keys, m)] });
    const res = await fetch(`${t.base}/api/mesh/relay`, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base, 'x-forwarded-for': '198.51.100.1' },
      body: JSON.stringify({ deviceId: a.deviceId, ts: t.clock.t, payload, signature: a.app.sign(relayText(a.deviceId, t.clock.t, payload)) }) });
    assert.equal(res.status, 200);
    // the wait is at most the window (10 minutes)
    assert.ok(blocked.body.retryAfter > 0 && blocked.body.retryAfter <= 600);
  } finally { await t.close(); }
});

test('the search windows: from 15 minutes before each seder until an hour after it, merged, for 7 days, without names; public, for a phone nobody signed in to', async () => {
  const t = await setup();
  try {
    // no sign-in at all
    const r = await t.call('GET', '/api/mesh/keys');
    assert.equal(r.status, 200);
    const { windows, windowsUntil } = r.body;
    assert.equal(windowsUntil, new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
    // Tuesday 17.11 at 13:00 New York (EST, UTC-5): Nigleh boker 11:30-14:15, Nigleh after noon 15:30-19:00 and Chassidus
    // in the evening 20:00-21:30 touch once widened, so one window 11:15 until 22:30 (16:15Z until 03:30Z), going on now
    assert.deepEqual(windows[0], { from: '2026-11-17T16:15:00.000Z', to: '2026-11-18T03:30:00.000Z' });
    // Wednesday: Chassidus in the morning 07:30-09:00 alone (07:15-10:00), then the three again
    assert.deepEqual(windows.slice(1, 3), [{ from: '2026-11-18T12:15:00.000Z', to: '2026-11-18T15:00:00.000Z' }, { from: '2026-11-18T16:15:00.000Z', to: '2026-11-19T03:30:00.000Z' }]);
    // Friday: Chassidus in the morning 08:00-09:00 only; Saturday night: Nigleh motzei Shabbos 19:30-21:30 (from 21.11)
    assert.ok(windows.some(w => w.from === '2026-11-20T12:45:00.000Z' && w.to === '2026-11-20T15:00:00.000Z'), JSON.stringify(windows));
    assert.ok(windows.some(w => w.from === '2026-11-22T00:15:00.000Z' && w.to === '2026-11-22T03:30:00.000Z'), JSON.stringify(windows));
    // sorted, apart, none ended, none after the 7 days
    for (let i = 0; i < windows.length; i++) {
      assert.ok(Date.parse(windows[i].to) > NOW.getTime() && Date.parse(windows[i].from) < Date.parse(windowsUntil));
      assert.ok(Date.parse(windows[i].from) < Date.parse(windows[i].to));
      if (i) assert.ok(Date.parse(windows[i].from) > Date.parse(windows[i - 1].to));
    }
    // no seder, no name: only the two times
    assert.ok(windows.every(w => Object.keys(w).sort().join() === 'from,to'));
    const text = JSON.stringify(r.body);
    for (const word of ['נגלה', 'חסידות', '"nb"', '"chb"', 'name', 'seder']) assert.equal(text.includes(word), false, word);
    // the keys are as before
    assert.ok(r.body.kid && r.body.signKey && r.body.encKey);
    // the same rule, as a function of the schedule
    assert.deepEqual(searchWindows(await loadScheduleConfig(t.db), NOW).windows, windows);
  } finally { await t.close(); }
});

test('the search windows follow the schedule: a seder cancelled today leaves its window out, an added seder gets one', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    // Nigleh boker cancelled today for the whole yeshiva: the time now (13:00) is outside every window; the evening stays
    await t.db.query("INSERT INTO seder_day_overrides (seder_id, on_date, cancelled) VALUES ('nb', $1, true)", [DAY]);
    let windows = (await t.call('GET', '/api/mesh/keys')).body.windows;
    assert.deepEqual(windows[0], { from: '2026-11-17T20:15:00.000Z', to: '2026-11-18T03:30:00.000Z' });
    assert.ok(!windows.some(w => Date.parse(w.from) <= NOW.getTime() && NOW.getTime() < Date.parse(w.to)));
    // cancelled only for one group: the seder still takes place, so the window is there
    await t.db.query("DELETE FROM seder_day_overrides WHERE seder_id = 'nb' AND on_date = $1", [DAY]);
    const group = (await t.db.query('SELECT id FROM registration_groups ORDER BY sort_order LIMIT 1')).rows[0].id;
    await t.db.query("INSERT INTO seder_day_overrides (seder_id, on_date, cancelled, group_id) VALUES ('nb', $1, true, $2)", [DAY, group]);
    windows = (await t.call('GET', '/api/mesh/keys')).body.windows;
    assert.deepEqual(windows[0], { from: '2026-11-17T16:15:00.000Z', to: '2026-11-18T03:30:00.000Z' });
    // a seder added on Friday afternoon (13:00-14:00 New York): a new window on Friday
    const before = windows.filter(w => w.from.startsWith('2026-11-20')).length;
    const saved = await t.call('POST', '/api/settings/save', { newSeder: { name: 'שיעור שישי', short_name: 'ש״ו', after: 'che', countsAs: 'own', schedule: [{ weekday: 5, starts_at: '13:00', ends_at: '14:00' }] } }, 'admin');
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    windows = (await t.call('GET', '/api/mesh/keys')).body.windows;
    assert.equal(windows.filter(w => w.from.startsWith('2026-11-20')).length, before + 1);
    assert.ok(windows.some(w => w.from === '2026-11-20T17:45:00.000Z' && w.to === '2026-11-20T20:00:00.000Z'), JSON.stringify(windows));
    // a vacation day has none
    await t.db.query("INSERT INTO vacations (name, starts_on, ends_on) VALUES ('חופשה', '2026-11-19', '2026-11-19')");
    windows = (await t.call('GET', '/api/mesh/keys')).body.windows;
    // Thursday 19.11 New York: no window starts that day (Wednesday's evening window ends at 03:30Z on the 19th)
    assert.equal(windows.filter(w => Date.parse(w.from) >= Date.parse('2026-11-19T05:00:00Z') && Date.parse(w.from) < Date.parse('2026-11-20T05:00:00Z')).length, 0);
  } finally { await t.close(); }
});

test('the windows are computed once for the schedule, for a minute at most: two requests in a row reuse them, a change in the schedule shows at once', async () => {
  const t = await setup();
  try {
    // the server's cache settles first (its first poll only notes where the change log is; the second reads the seed's changes)
    await cacheFor(t.db).base();
    await cacheFor(t.db).base();
    const first = await searchWindowsFor(t.db, NOW);
    const second = await searchWindowsFor(t.db, new Date(NOW.getTime() + 30_000));
    assert.equal(second, first, 'the second call reuses the first computation');
    // the route gives the same, twice
    const r1 = (await t.call('GET', '/api/mesh/keys')).body;
    const r2 = (await t.call('GET', '/api/mesh/keys')).body;
    assert.deepEqual(r1.windows, first.windows);
    assert.deepEqual(r2, r1);
    // a change in the schedule: computed again at once
    await t.db.query("INSERT INTO seder_day_overrides (seder_id, on_date, cancelled) VALUES ('nb', $1, true)", [DAY]);
    const changed = await searchWindowsFor(t.db, new Date(NOW.getTime() + 31_000));
    assert.notEqual(changed, first);
    assert.equal(changed.windows[0].from, '2026-11-17T20:15:00.000Z');
    assert.equal((await t.call('GET', '/api/mesh/keys')).body.windows[0].from, '2026-11-17T20:15:00.000Z');
    // the same schedule a minute later: computed again (a window that ended leaves, windowsUntil moves)
    const later = new Date(NOW.getTime() + 31_000 + SEARCH_MEMO_MS);
    const fresh = await searchWindowsFor(t.db, later);
    assert.notEqual(fresh, changed);
    assert.equal(fresh.windowsUntil, new Date(later.getTime() + 7 * 86_400_000).toISOString());
  } finally { await t.close(); }
});

test('GET /api/mesh/keys has a generous limit by IP (600 in 10 minutes); another address is not affected', { timeout: 300_000 }, async () => {
  const t = await setup();
  try {
    const get = ip => fetch(`${t.base}/api/mesh/keys`, { headers: { 'x-forwarded-for': ip } });
    for (let i = 0; i < 600; i += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => get('192.0.2.10').then(async r => { await r.arrayBuffer(); return r.status; })));
      assert.ok(batch.every(s => s === 200), `requests ${i + 1}-${i + 50}`);
    }
    const over = await get('192.0.2.10');
    assert.equal(over.status, 429);
    assert.equal((await over.json()).code, 'E_MESH_RATE');
    assert.equal((await get('192.0.2.11')).status, 200);
  } finally { await t.close(); }
});

test('relay and carry: a body that is not an object (null, an array, a number) is a bad request (400), not a server fault', async () => {
  const t = await setup();
  try {
    const faults = async () => (await t.db.query('SELECT count(*)::int AS n FROM faults')).rows[0].n;
    const before = await faults();
    const post = (path, text) => fetch(t.base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base }, body: text });
    for (const path of ['/api/mesh/relay', '/api/mesh/carry']) {
      for (const text of ['null', '[]', '5', '"text"', JSON.stringify({ key: null, deviceId: null, payload: null })]) {
        const res = await post(path, text);
        assert.equal(res.status, 400, `${path} ${text}`);
        assert.equal((await res.json()).code, 'E_MESH_BAD', `${path} ${text}`);
      }
    }
    assert.equal(await faults(), before, 'no fault was recorded');
  } finally { await t.close(); }
});
