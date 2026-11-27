// A throttle keeps up to 20,000 keys in each of its maps; one more and the map is cleared (src/throttle.mjs), so a flood of new keys
// cannot fill the server's memory. test/mesh-relay.test.mjs floods a server whose throttles keep 1,000 (createApp's throttleCapacity,
// tests only) instead of sending 21,000 requests; this file checks the production value itself, and that a server made without the
// option keeps 20,000 in both its throttles (the sign-in one and the mesh's).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createThrottle, THROTTLE_CAPACITY } from '../src/throttle.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

const BLOCK = { free: 0, windowMs: 60_000, baseMs: 60_000, maxMs: 60_000 };     // the first failure blocks for a minute
const ONCE = { max: 1, windowMs: 60_000 };                                       // one request a minute

/**
 * A key blocked by a failure and a key at its rate limit, then other keys up to `keys` in each map: are the two still remembered?
 * (the failures, the rates and the "logged" marks are three maps, each with the capacity)
 */
function remembersAfter(throttle, keys) {
  throttle.reset();
  throttle.fail('watched', BLOCK);
  throttle.rate('watched', ONCE);
  throttle.firstBlock('watched', 60);
  for (let i = 1; i < keys; i++) {
    throttle.fail(`k${i}`, BLOCK);
    throttle.rate(`k${i}`, ONCE);
    throttle.firstBlock(`k${i}`, 60);
  }
  return { blocked: !throttle.check('watched').ok, limited: !throttle.rate('watched', ONCE).ok, logged: !throttle.firstBlock('watched', 60) };
}
const all = { blocked: true, limited: true, logged: true };
const none = { blocked: false, limited: false, logged: false };

test('a throttle keeps 20,000 keys in each map: 20,000 are kept, the 20,001st clears the map', () => {
  assert.equal(THROTTLE_CAPACITY, 20_000);
  assert.equal(createThrottle().capacity, 20_000);
  assert.deepEqual(remembersAfter(createThrottle(), 20_000), all, '20,000 keys: nothing is cleared');
  assert.deepEqual(remembersAfter(createThrottle(), 20_001), none, '20,001 keys: every map is cleared');
  // another capacity, the same rule
  assert.deepEqual(remembersAfter(createThrottle({ capacity: 1_000 }), 1_000), all);
  assert.deepEqual(remembersAfter(createThrottle({ capacity: 1_000 }), 1_001), none);
  // anything but a positive whole number is the default (null would never clear, 0 would clear on every key)
  for (const capacity of [null, 0, -5, 1.5, '1000', NaN, Infinity]) assert.equal(createThrottle({ capacity }).capacity, 20_000, String(capacity));
  assert.deepEqual(remembersAfter(createThrottle({ capacity: null }), 20_001), none);
});

test('a server made without the option keeps 20,000 in both throttles (sign-in and the mesh\'s), two throttles apart; with it, the capacity given', async () => {
  const db = await openMemoryDb();
  try {
    const app = (options = {}) => createApp({ db, demo: true, cipher: internalCipher('cd'.repeat(32)), transports: demoTransports(), ...options });
    const plain = app();
    assert.equal(plain.throttles.signIn.capacity, 20_000);
    assert.equal(plain.throttles.mesh.capacity, 20_000);
    assert.notEqual(plain.throttles.signIn, plain.throttles.mesh, 'the mesh has a throttle of its own');
    assert.deepEqual(remembersAfter(plain.throttles.signIn, 20_000), all, 'the sign-in throttle: 20,000 are kept');
    assert.deepEqual(remembersAfter(plain.throttles.mesh, 20_000), all, 'the mesh throttle: 20,000 are kept');
    assert.deepEqual(remembersAfter(plain.throttles.signIn, 20_001), none);
    assert.deepEqual(remembersAfter(plain.throttles.mesh, 20_001), none);
    const small = app({ throttleCapacity: 1_000 });
    assert.deepEqual([small.throttles.signIn.capacity, small.throttles.mesh.capacity], [1_000, 1_000]);
  } finally {
    await db.close();
  }
});
