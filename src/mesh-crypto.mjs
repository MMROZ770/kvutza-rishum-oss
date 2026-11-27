// Round 22: the cryptography of the Bluetooth mesh (docs/mesh-protocol.md). No database here: the server's keys, the signed
// texts (receipt, membership certificate, relay and carry envelopes), and opening an item the page encrypted to the server.
// The page does the same in WebCrypto (public/offline.mjs); the Android app verifies receipts and certificates in Java.
import { createECDH, createPrivateKey, createPublicKey, createHash, sign as signData, verify as verifyData, diffieHellman, hkdfSync,
  createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes } from 'node:crypto';

const P256_ORDER = BigInt('0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551');
/** a new key version (a new kid) is a new info here: devices get the new public keys in their next report */
const KEY_VERSION = 'v1';
export const ITEM_KEY_INFO = 'rishum-mesh-item-key|1';
const B64URL = /^[A-Za-z0-9_-]+$/;

const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => (typeof s === 'string' && B64URL.test(s) ? Buffer.from(s, 'base64url') : null);
const publicJwk = jwk => ({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y });

/** a P-256 key pair from a 32-byte private scalar */
function pairFromScalar(d) {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey(null, 'uncompressed');
  const jwk = { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) };
  return { privateKey: createPrivateKey({ key: jwk, format: 'jwk' }), publicJwk: publicJwk(jwk) };
}

/** HKDF output until it is a valid P-256 scalar (one try in 2^32 is not) */
function scalar(cipher, purpose) {
  for (let i = 0; i < 8; i++) {
    const d = cipher.derive(`rishum-mesh-${purpose}-${KEY_VERSION}${i ? `-${i}` : ''}`, 32);
    const n = BigInt(`0x${d.toString('hex')}`);
    if (n > 0n && n < P256_ORDER) return d;
  }
  throw new Error('mesh key derivation failed');
}

const cache = new WeakMap();
/**
 * The server's mesh keys, derived from RISHUM_INTERNAL_KEY (through cipher.derive): ECDSA P-256 to sign receipts and
 * certificates, ECDH P-256 to open items. The kid names both; it changes only with the internal key or KEY_VERSION.
 * null when the cipher cannot derive keys.
 */
export function serverMeshKeys(cipher) {
  if (!cipher || typeof cipher.derive !== 'function') return null;
  if (cache.has(cipher)) return cache.get(cipher);
  const sign = pairFromScalar(scalar(cipher, 'sign'));
  const enc = pairFromScalar(scalar(cipher, 'enc'));
  const kid = `m1-${b64u(createHash('sha256').update(`${sign.publicJwk.x}.${sign.publicJwk.y}.${enc.publicJwk.x}.${enc.publicJwk.y}`).digest()).slice(0, 12)}`;
  const keys = { kid, sign, enc, publicInfo: { kid, signKey: sign.publicJwk, encKey: enc.publicJwk } };
  cache.set(cipher, keys);
  return keys;
}

// ===== the signed texts (fields joined by "|"; none of them can contain one) =====
export const receiptText = r => ['rishum-mesh-receipt', 1, r.kid, r.id, r.deviceId, r.result, r.reason ?? '', r.h ?? '', r.at].join('|');
export const certText = c => ['rishum-mesh-cert', 1, c.kid, c.deviceId, c.kind, c.key.x, c.key.y, c.issuedAt, c.expiresAt].join('|');
export const relayText = (deviceId, ts, payload) => `rishum-mesh-relay|${deviceId}|${ts}|${payload}`;
/** the envelope of a phone nobody signed in to (POST /api/mesh/carry): no device id, only its local key */
export const carryText = (key, ts, payload) => `rishum-mesh-carry|${key.x}|${key.y}|${ts}|${payload}`;
/**
 * names a phone nobody signed in to by its local key, where a device id would be (attendance_events.via_device_id):
 * "c-" + 12 base64url characters. Never a device id (those are 9 characters).
 */
export const carryId = key => `c-${b64u(createHash('sha256').update(`rishum-mesh-carry-id|${key.x}|${key.y}`).digest()).slice(0, 12)}`;
export const itemAad = item => ['rishum-mesh-item', 1, item.kid, item.id, item.deviceId, item.at].join('|');
/** names one encrypted copy of an item: a receipt that carries it applies to that copy only */
export const itemHash = item => b64u(createHash('sha256').update(['rishum-mesh-item-copy', 1, item.kid, item.id, item.deviceId, item.at,
  item.epk?.x, item.epk?.y, item.iv, item.ct].join('|')).digest());

/** the server's signature: ECDSA P-256 / SHA-256, raw r||s (64 bytes, as WebCrypto makes it), base64url */
export const serverSign = (keys, text) => b64u(signData('sha256', Buffer.from(text, 'utf8'), { key: keys.sign.privateKey, dsaEncoding: 'ieee-p1363' }));
export function verifyServerSig(jwk, text, sig) {
  try {
    const raw = fromB64u(sig);
    if (!raw || raw.length !== 64) return false;
    return verifyData('sha256', Buffer.from(text, 'utf8'), { key: createPublicKey({ key: publicJwk(jwk), format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, raw);
  } catch { return false; }
}
/** a device's local key (the app's Keystore key): SHA256withECDSA, DER, base64 (as Java makes it) */
export function verifyDeviceSig(jwk, text, sig) {
  try {
    return verifyData('sha256', Buffer.from(text, 'utf8'), { key: createPublicKey({ key: publicJwk(jwk), format: 'jwk' }), dsaEncoding: 'der' }, Buffer.from(String(sig ?? ''), 'base64'));
  } catch { return false; }
}

/** a signed receipt for one item */
export function makeReceipt(keys, { id, deviceId, result, reason = null, h = null }, at) {
  const r = { v: 1, kid: keys.kid, id, deviceId, result, ...(reason ? { reason } : {}), ...(h ? { h } : {}), at: at.toISOString() };
  return { ...r, sig: serverSign(keys, receiptText(r)) };
}

/** a membership certificate: the device, its local key, its kind, valid for `days` */
export function makeCert(keys, { deviceId, kind, key }, at, days) {
  const c = { v: 1, kid: keys.kid, deviceId, kind, key: { x: key.x, y: key.y }, issuedAt: at.toISOString(), expiresAt: new Date(at.getTime() + days * 86_400_000).toISOString() };
  return { ...c, sig: serverSign(keys, certText(c)) };
}

/** the signed time of a mark: the device's clock corrected by the offset it learned from the server */
export const markTime = e => {
  const t = new Date(e?.deviceTime).getTime() + (Number.isFinite(e?.clockOffsetMs) ? e.clockOffsetMs : 0);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** the AES-256-GCM key of an item: HKDF-SHA256 over the ECDH secret, empty salt */
const itemKey = shared => Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from(ITEM_KEY_INFO), 32));

/** opens an item: the signed mark inside, or throws (wrong key, tampered, not JSON) */
export function openItem(keys, item) {
  if (item.kid !== keys.kid) throw new Error('wrong-key');
  const x = fromB64u(item.epk?.x), y = fromB64u(item.epk?.y), iv = fromB64u(item.iv), ct = fromB64u(item.ct);
  if (!x || x.length !== 32 || !y || y.length !== 32 || !iv || iv.length !== 12 || !ct || ct.length < 17) throw new Error('malformed');
  const shared = diffieHellman({ privateKey: keys.enc.privateKey, publicKey: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: item.epk.x, y: item.epk.y }, format: 'jwk' }) });
  const d = createDecipheriv('aes-256-gcm', itemKey(shared), iv);
  d.setAAD(Buffer.from(itemAad(item), 'utf8'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(plain.toString('utf8'));
}

/** encrypts a signed mark to the server, exactly as the page does (for tests, and as a reference for the protocol document) */
export function sealItem(serverInfo, event) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const epk = publicKey.export({ format: 'jwk' });
  const shared = diffieHellman({ privateKey, publicKey: createPublicKey({ key: publicJwk(serverInfo.encKey), format: 'jwk' }) });
  const item = { v: 1, kid: serverInfo.kid, id: event.id, deviceId: event.deviceId, at: markTime(event), epk: { x: epk.x, y: epk.y }, iv: b64u(randomBytes(12)) };
  const c = createCipheriv('aes-256-gcm', itemKey(shared), Buffer.from(item.iv, 'base64url'));
  c.setAAD(Buffer.from(itemAad(item), 'utf8'));
  const body = Buffer.concat([c.update(Buffer.from(JSON.stringify(event), 'utf8')), c.final(), c.getAuthTag()]);
  return { ...item, ct: b64u(body) };
}
