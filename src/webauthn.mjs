// אימות מפתחות גישה (WebAuthn / Passkeys) בצד השרת, בלי ספריות חיצוניות: node:crypto בלבד.
//
// למה בלי @simplewebauthn/server: אנחנו מבקשים attestation: 'none' (לא בודקים איזה דגם של מכשיר יצר את המפתח,
// רק שהמשתמש המחובר הוא שיצר אותו), ולכן האימות כולו הוא: פענוח CBOR קטן, בדיקת clientDataJSON (סוג, אתגר, מקור),
// בדיקת authenticatorData (גיבוב ה־rpId, דגלי נוכחות ואימות משתמש, מונה) ובדיקת חתימה במפתח הציבורי.
// זה כ־200 שורות שאפשר לקרוא עד הסוף, מול ספרייה עם שבע תלויות נוספות. הבדיקות (test/round10-security.test.mjs)
// מריצות מאמת תוכנה מלא (יצירת מפתח, attestationObject, חתימה) מול הקוד הזה.
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { androidOrigins } from './app-signing.mjs';

const fail = (message, reason = 'passkey-invalid') => Object.assign(new Error(message), { status: 400, reason });
export const b64url = buf => Buffer.from(buf).toString('base64url');
export const fromB64url = s => Buffer.from(String(s ?? ''), 'base64url');
const sha256 = data => createHash('sha256').update(data).digest();

/** האלגוריתמים שמותרים (COSE): ES256 (כמעט כל המכשירים), EdDSA, RS256 (Windows Hello ישן) */
export const ALGS = [-7, -8, -257];
const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 };

// ===== CBOR (RFC 8949): רק מה שמאמתים צריכים =====
export function decodeCbor(buf, start = 0) {
  const b = Buffer.from(buf);
  let pos = start;
  const need = n => { if (pos + n > b.length) throw fail('מבנה לא תקין (CBOR קצר)'); };
  const length = info => {
    if (info < 24) return info;
    if (info === 24) { need(1); return b[pos++]; }
    if (info === 25) { need(2); const v = b.readUInt16BE(pos); pos += 2; return v; }
    if (info === 26) { need(4); const v = b.readUInt32BE(pos); pos += 4; return v; }
    if (info === 27) { need(8); const v = Number(b.readBigUInt64BE(pos)); pos += 8; return v; }
    throw fail('מבנה לא תקין (CBOR באורך לא מוגדר)');
  };
  let depth = 0;
  const item = () => {
    if (++depth > 16) throw fail('מבנה לא תקין (CBOR עמוק מדי)');
    need(1);
    const head = b[pos++];
    const major = head >> 5, info = head & 31;
    let out;
    if (major === 0) out = length(info);
    else if (major === 1) out = -1 - length(info);
    else if (major === 2) { const n = length(info); need(n); out = b.subarray(pos, pos + n); pos += n; }
    else if (major === 3) { const n = length(info); need(n); out = b.subarray(pos, pos + n).toString('utf8'); pos += n; }
    else if (major === 4) { const n = length(info); if (n > 1000) throw fail('מבנה לא תקין'); out = []; for (let i = 0; i < n; i++) out.push(item()); }
    else if (major === 5) { const n = length(info); if (n > 1000) throw fail('מבנה לא תקין'); out = new Map(); for (let i = 0; i < n; i++) { const k = item(); out.set(k, item()); } }
    else if (major === 6) { length(info); out = item(); }                       // תגית: הערך שבתוכה
    else if (info === 20) out = false;
    else if (info === 21) out = true;
    else if (info === 22) out = null;
    else if (info === 23) out = undefined;
    else if (info === 25) { need(2); out = b.readUInt16BE(pos); pos += 2; }    // half float: לא בשימוש במאמתים, נשמר כמספר גולמי
    else if (info === 26) { need(4); out = b.readFloatBE(pos); pos += 4; }
    else if (info === 27) { need(8); out = b.readDoubleBE(pos); pos += 8; }
    else throw fail('מבנה לא תקין (CBOR)');
    depth--;
    return out;
  };
  const value = item();
  return { value, end: pos };
}

/** מפתח COSE -> JWK (לאימות חתימה ב־node:crypto) */
export function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw fail('מפתח ציבורי לא תקין');
  const kty = cose.get(1), alg = cose.get(3);
  if (!ALGS.includes(alg)) throw fail('סוג המפתח לא נתמך');
  const bytes = v => { if (!Buffer.isBuffer(v) && !(v instanceof Uint8Array)) throw fail('מפתח ציבורי לא תקין'); return b64url(v); };
  let jwk;
  if (kty === 2 && alg === -7) {
    if (cose.get(-1) !== 1) throw fail('עקומה לא נתמכת');
    const x = cose.get(-2), y = cose.get(-3);
    if (x?.length !== 32 || y?.length !== 32) throw fail('מפתח ציבורי לא תקין');
    jwk = { kty: 'EC', crv: 'P-256', x: bytes(x), y: bytes(y) };
  } else if (kty === 1 && alg === -8) {
    if (cose.get(-1) !== 6 || cose.get(-2)?.length !== 32) throw fail('מפתח ציבורי לא תקין');
    jwk = { kty: 'OKP', crv: 'Ed25519', x: bytes(cose.get(-2)) };
  } else if (kty === 3 && alg === -257) {
    const n = cose.get(-1), e = cose.get(-2);
    if (!n || n.length < 256 || !e) throw fail('מפתח RSA קצר מדי');
    jwk = { kty: 'RSA', n: bytes(n), e: bytes(e) };
  } else throw fail('סוג המפתח לא נתמך');
  createPublicKey({ key: jwk, format: 'jwk' });            // נכשל כאן אם הנקודה לא על העקומה וכדומה
  return { jwk, alg };
}

/** פירוק authenticatorData */
export function parseAuthData(buf) {
  const b = Buffer.from(buf);
  if (b.length < 37) throw fail('נתוני המאמת קצרים מדי');
  const out = { rpIdHash: b.subarray(0, 32), flags: b[32], signCount: b.readUInt32BE(33), raw: b };
  out.up = !!(out.flags & FLAG.UP); out.uv = !!(out.flags & FLAG.UV); out.be = !!(out.flags & FLAG.BE); out.bs = !!(out.flags & FLAG.BS);
  if (out.flags & FLAG.AT) {
    if (b.length < 55) throw fail('נתוני המאמת קצרים מדי');
    out.aaguid = b.subarray(37, 53).toString('hex');
    const len = b.readUInt16BE(53);
    if (len < 16 || len > 1023 || 55 + len > b.length) throw fail('מזהה מפתח לא תקין');
    out.credentialId = b.subarray(55, 55 + len);
    const { value, end } = decodeCbor(b, 55 + len);
    out.cose = value;
    out.rest = end;
  }
  return out;
}

function clientData(raw, { type, challenge, origins }) {
  if (raw.length > 4096) throw fail('נתוני הדפדפן ארוכים מדי');
  let c;
  try { c = JSON.parse(raw.toString('utf8')); } catch { throw fail('נתוני הדפדפן לא תקינים'); }
  if (c.type !== type) throw fail('סוג הבקשה לא תואם');
  if (typeof c.challenge !== 'string' || c.challenge !== challenge) throw fail('האתגר לא תואם או שפג תוקפו', 'passkey-challenge');
  if (!origins.includes(c.origin)) throw fail('הבקשה הגיעה מאתר אחר', 'passkey-origin');
  if (c.crossOrigin === true) throw fail('הבקשה הגיעה מתוך מסגרת של אתר אחר', 'passkey-origin');
  return c;
}

const str = (v, max) => { if (typeof v !== 'string' || !v || v.length > max) throw fail('נתונים חסרים או ארוכים מדי'); return v; };

/**
 * אימות רישום של מפתח חדש (navigator.credentials.create).
 * @param {{ credential: any, challenge: string, rpId: string, origins: string[] }} p
 */
export function verifyRegistration({ credential, challenge, rpId, origins }) {
  if (!credential || credential.type !== 'public-key') throw fail('תשובה לא תקינה מהדפדפן');
  const rawId = fromB64url(str(credential.rawId ?? credential.id, 1400));
  const cdj = fromB64url(str(credential.response?.clientDataJSON, 6000));
  const att = fromB64url(str(credential.response?.attestationObject, 48_000));
  clientData(cdj, { type: 'webauthn.create', challenge, origins });
  const { value } = decodeCbor(att);
  if (!(value instanceof Map) || typeof value.get('fmt') !== 'string' || !Buffer.isBuffer(value.get('authData'))) throw fail('תשובת הרישום לא תקינה');
  // attestation: 'none' — לא בודקים את דגם המכשיר (attStmt), רק שהמפתח נוצר עכשיו, לאתר הזה, אחרי אימות של המשתמש.
  const auth = parseAuthData(value.get('authData'));
  if (!auth.rpIdHash.equals(sha256(rpId))) throw fail('המפתח נוצר לאתר אחר', 'passkey-rpid');
  if (!auth.up) throw fail('המכשיר לא אישר נוכחות של המשתמש');
  if (!auth.uv) throw fail('נדרש אימות במכשיר (טביעת אצבע, זיהוי פנים או קוד)', 'passkey-uv');
  if (!auth.credentialId) throw fail('לא התקבל מפתח');
  if (!auth.credentialId.equals(rawId)) throw fail('מזהה המפתח לא תואם');
  const { jwk, alg } = coseToJwk(auth.cose);
  const transports = Array.isArray(credential.response?.transports) ? credential.response.transports.filter(t => typeof t === 'string' && /^[a-z-]{2,20}$/.test(t)).slice(0, 6) : [];
  return { credentialId: b64url(rawId), publicKey: jwk, alg, signCount: auth.signCount, aaguid: auth.aaguid, backedUp: auth.bs, transports };
}

/**
 * אימות כניסה עם מפתח קיים (navigator.credentials.get).
 * @param {{ credential: any, challenge: string, rpId: string, origins: string[], stored: { publicKey: object, alg: number, signCount: number } }} p
 * @returns {{ signCount: number, backedUp: boolean, userHandle: string|null }}
 */
export function verifyAssertion({ credential, challenge, rpId, origins, stored }) {
  if (!credential || credential.type !== 'public-key') throw fail('תשובה לא תקינה מהדפדפן');
  const cdj = fromB64url(str(credential.response?.clientDataJSON, 6000));
  const authRaw = fromB64url(str(credential.response?.authenticatorData, 4000));
  const sig = fromB64url(str(credential.response?.signature, 2000));
  clientData(cdj, { type: 'webauthn.get', challenge, origins });
  const auth = parseAuthData(authRaw);
  if (!auth.rpIdHash.equals(sha256(rpId))) throw fail('המפתח שייך לאתר אחר', 'passkey-rpid');
  if (!auth.up) throw fail('המכשיר לא אישר נוכחות של המשתמש');
  if (!auth.uv) throw fail('נדרש אימות במכשיר (טביעת אצבע, זיהוי פנים או קוד)', 'passkey-uv');
  const signed = Buffer.concat([authRaw, sha256(cdj)]);
  const key = createPublicKey({ key: stored.publicKey, format: 'jwk' });
  let ok = false;
  try {
    if (stored.alg === -7) ok = cryptoVerify('sha256', signed, { key, dsaEncoding: 'der' }, sig);
    else if (stored.alg === -257) ok = cryptoVerify('sha256', signed, key, sig);
    else if (stored.alg === -8) ok = cryptoVerify(null, signed, key, sig);
  } catch { ok = false; }
  if (!ok) throw fail('החתימה של המפתח לא תקינה', 'passkey-signature');
  // מונה: מכשיר שמונה אצלו מונה (רוב מפתחות האבטחה) חייב לעלות בכל כניסה. מונה שלא עלה = ייתכן שהמפתח הועתק.
  // מפתחות מסונכרנים (Apple, Google) שולחים תמיד 0, ואז אין מה לבדוק.
  if ((auth.signCount > 0 || stored.signCount > 0) && auth.signCount <= stored.signCount) throw fail('מונה המפתח לא התקדם. ייתכן שהמפתח הועתק.', 'passkey-counter');
  const handle = credential.response?.userHandle;
  return { signCount: auth.signCount, backedUp: auth.bs, userHandle: typeof handle === 'string' && handle ? handle : null };
}

/**
 * rpId ורשימת המקורות המותרים: מ־RISHUM_ORIGIN בייצור (https://rishum.school.example), ומכתובת הבקשה בהדגמה.
 * round 22: also the phone app's origin (android:apk-key-hash:..., src/app-signing.mjs): a passkey used inside the app.
 */
export function relyingParty(allowedOrigins, req) {
  const list = [...allowedOrigins];
  if (list.length) {
    // הכתובת שממנה הגיעה הבקשה, אם היא ברשימה (בפועל rishum.school.example: כל דף בכתובת אחרת מופנה אליה); אחרת הראשונה ברשימה
    const here = list.find(o => { try { return new URL(o).host === req?.headers?.host; } catch { return false; } });
    const rpId = new URL(here ?? list[0]).hostname;
    return { rpId, origins: [...list.filter(o => { const h = new URL(o).hostname; return h === rpId || h.endsWith(`.${rpId}`); }), ...androidOrigins()] };
  }
  const host = String(req?.headers?.host ?? 'localhost');
  const rpId = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const secure = req?.headers?.['x-forwarded-proto'] === 'https';
  return { rpId, origins: [`${secure ? 'https' : 'http'}://${host}`, ...androidOrigins()] };
}
