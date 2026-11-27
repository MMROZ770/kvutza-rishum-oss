// Test vectors for the app's mesh code (android/app/src/test/.../mesh/VectorsTest.kt), made with the server's own implementation
// (src/mesh-crypto.mjs): the server's public keys, a membership certificate, an item sealed as the page seals it with its copy hash,
// receipts (accepted, rejected for one copy, duplicate) and a local key's DER signature. No real key: the "internal key" here is a
// fixed test string. Run again after a change to the signed texts:
//   node android/tools/mesh-vectors.mjs
// test/mesh-vectors.test.mjs checks that the file still matches the server.
import { hkdfSync, generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serverMeshKeys, makeCert, makeReceipt, sealItem, itemHash } from '../../src/mesh-crypto.mjs';

const cipher = { derive: (info, len) => Buffer.from(hkdfSync('sha256', Buffer.from('test-only-not-a-real-internal-key'), Buffer.alloc(0), Buffer.from(info), len)) };
const keys = serverMeshKeys(cipher);
const device = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = device.publicKey.export({ format: 'jwk' });
const at = new Date('2026-11-24T10:00:00.000Z');
const cert = makeCert(keys, { deviceId: 'dev-phone-1', kind: 'phone', key: jwk }, at, 7);
const expired = makeCert(keys, { deviceId: 'dev-phone-1', kind: 'phone', key: jwk }, new Date('2026-10-01T10:00:00.000Z'), 7);
const event = { id: '3f0c2a52-8a43-4d0e-9a7b-6a1d2c3b4e5f', deviceId: 'dev-tablet-9', userId: 'u-test', sessionId: 's-test', studentId: 'st-test',
  sederId: 'sd-test', date: '2026-11-24', status: 'present', lateMinutes: null, deviceTime: '2026-11-24T09:58:00.000Z', clockOffsetMs: 1500, signature: 'test' };
const item = sealItem(keys.publicInfo, event);
const accepted = makeReceipt(keys, { id: item.id, deviceId: item.deviceId, result: 'accepted' }, at);
const rejectedCopy = makeReceipt(keys, { id: item.id, deviceId: item.deviceId, result: 'rejected', reason: 'undecryptable', h: itemHash(item) }, at);
const duplicate = makeReceipt(keys, { id: item.id, deviceId: item.deviceId, result: 'duplicate' }, at);
const helloText = 'rishum-mesh-hello|1|AAAAAAAAAAAAAAAAAAAAAA|BBBBBBBBBBBBBBBBBBBBBB|dev-phone-1';
const helloSig = sign('sha256', Buffer.from(helloText), { key: device.privateKey, dsaEncoding: 'der' }).toString('base64');

const out = { note: 'made by android/tools/mesh-vectors.mjs with src/mesh-crypto.mjs; test keys only', keys: keys.publicInfo, cert, expired,
  item, itemHash: itemHash(item), receipts: { accepted, rejectedCopy, duplicate }, hello: { text: helloText, sig: helloSig, key: { x: jwk.x, y: jwk.y } } };
const file = fileURLToPath(new URL('../app/src/test/resources/mesh-vectors.json', import.meta.url));
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
console.log(`written: ${file}`);
