// The app's mesh code is tested in the JVM against vectors the server's own implementation made (android/tools/mesh-vectors.mjs →
// android/app/src/test/resources/mesh-vectors.json). This keeps the two sides on one format: if a signed text or the copy hash
// changes on the server, this test fails until the vectors are made again (and the app's tests run against them).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verify, createPublicKey } from 'node:crypto';
import { receiptText, certText, verifyServerSig, itemHash } from '../src/mesh-crypto.mjs';

const v = JSON.parse(readFileSync(new URL('../android/app/src/test/resources/mesh-vectors.json', import.meta.url), 'utf8'));

test('the vectors of the app still match the server: receipts, certificates, the copy hash, a local key signature', () => {
  for (const r of Object.values(v.receipts)) assert.equal(verifyServerSig(v.keys.signKey, receiptText(r), r.sig), true, r.result);
  assert.equal(verifyServerSig(v.keys.signKey, certText(v.cert), v.cert.sig), true);
  assert.equal(verifyServerSig(v.keys.signKey, certText(v.expired), v.expired.sig), true);
  assert.equal(itemHash(v.item), v.itemHash);
  assert.equal(v.receipts.rejectedCopy.h, v.itemHash);
  assert.deepEqual(Object.keys(v.item).sort(), ['at', 'ct', 'deviceId', 'epk', 'id', 'iv', 'kid', 'v']);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: v.hello.key.x, y: v.hello.key.y }, format: 'jwk' });
  assert.equal(verify('sha256', Buffer.from(v.hello.text), { key, dsaEncoding: 'der' }, Buffer.from(v.hello.sig, 'base64')), true);
  assert.equal(v.cert.key.x, v.hello.key.x);
});
