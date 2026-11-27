// כלי אבטחה: סיסמאות, מזהים, קודים, הצפנת נתונים פנימיים ואימות חתימות של טאבלטים.
import { scrypt as scryptCb, randomBytes, randomInt, createHash, timingSafeEqual, createCipheriv, createDecipheriv, webcrypto, hkdfSync } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const newId = (bytes = 12) => randomBytes(bytes).toString('base64url');
export const sha256 = text => createHash('sha256').update(text).digest('hex');
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) throw Object.assign(new Error('הסיסמה צריכה לכלול לפחות 8 תווים'), { status: 400 });
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string') return false;
  const [kind, saltB64, keyB64] = stored.split('$');
  if (kind !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return timingSafeEqual(key, expected);
}

// ===== הצפנת נתונים פנימיים =====
// המפתח (32 בתים, hex) נמצא רק בהגדרות של מערכת הרישום: RISHUM_INTERNAL_KEY.
// לאזור האישי אין אותו, ולכן גם אם הוא קורא את המסד הוא רואה רק טקסט מוצפן.
export function internalCipher(hexKey) {
  if (!/^[0-9a-f]{64}$/i.test(hexKey ?? '')) throw new Error('RISHUM_INTERNAL_KEY must be 64 hex characters');
  const key = Buffer.from(hexKey, 'hex');
  return {
    encrypt(plain) {
      if (plain == null) return null;
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
      return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${body.toString('base64')}`;
    },
    decrypt(token) {
      if (token == null) return null;
      const [v, iv, tag, body] = token.split('.');
      if (v !== 'v1') throw new Error('unknown cipher version');
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
    },
    /** קבצים (מסמכים פנימיים): גרסה (1) + iv (12) + תג (16) + תוכן מוצפן */
    encryptBytes(bytes) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(bytes), c.final()]);
      return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
    },
    decryptBytes(blob) {
      const b = Buffer.from(blob);
      if (b[0] !== 1) throw new Error('unknown cipher version');
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(1, 13));
      d.setAuthTag(b.subarray(13, 29));
      return Buffer.concat([d.update(b.subarray(29)), d.final()]);
    },
    /**
     * Round 22 (the mesh): key material derived from the internal key (HKDF-SHA256), so the server's own signing and
     * encryption keys need no new setting and nobody types them. info names the purpose; a new purpose gets a new info.
     */
    derive(info, length = 32) {
      return Buffer.from(hkdfSync('sha256', key, Buffer.from('rishum-internal-derive-v1'), Buffer.from(String(info)), length));
    },
  };
}

// ===== חתימות טאבלט =====
// הרשומה נחתמת בטאבלט במפתח ECDSA P-256 שלא ניתן להוצאה מהמכשיר.
// חותמים על מחרוזת קבועה של השדות, באותו סדר בדיוק בטאבלט ובשרת.
export const SIGNED_FIELDS = ['id', 'deviceId', 'userId', 'sessionId', 'studentId', 'sederId', 'date', 'status', 'lateMinutes', 'deviceTime', 'clockOffsetMs'];
export const signingPayload = event => JSON.stringify(SIGNED_FIELDS.map(f => event[f] ?? null));
// Round 22: a mark from a page that knows the cell's version carries it (baseVersion: the version of the student+seder cell
// the device saw, or null for an empty cell). `signature` stays over the eleven fields exactly as before, so a server rolled
// back to an older version still accepts every mark waiting on the tablets; the version gets a second signature,
// `versionSignature`, over the eleven fields and the version. This server checks both.
export const versionPayload = event => JSON.stringify(['rishum-mark-version', 1, ...SIGNED_FIELDS.map(f => event[f] ?? null), event.baseVersion ?? null]);

async function verifyText(key, signature, text) {
  return webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(String(signature ?? ''), 'base64'), new TextEncoder().encode(text));
}

/** the mark's signature; and for a mark that carries a version, the version's own signature too */
export async function verifyEventSignature(publicJwk, event) {
  try {
    const key = await webcrypto.subtle.importKey('jwk', publicJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!(await verifyText(key, event.signature, signingPayload(event)))) return false;
    return !Object.hasOwn(event, 'baseVersion') || await verifyText(key, event.versionSignature, versionPayload(event));
  } catch {
    return false;
  }
}
