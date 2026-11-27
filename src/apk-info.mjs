// What an uploaded Android install file (APK) is, read on the server with no Android tools (Heroku has none):
// the package name and version from the binary AndroidManifest.xml, and the fingerprint of the signing certificate from the
// APK Signing Block (scheme v2/v3). Used before a new version is published to the tablets (src/android.mjs): a file signed with
// another key, a debug build or an older version would fail on every tablet, so it is refused at upload instead.
// This does not verify the signature itself; Android does that when it installs.
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const fail = message => Object.assign(new Error(message), { status: 400 });
const NOT_APK = 'הקובץ אינו קובץ התקנה של אנדרואיד (APK)';

/** The ZIP's entries (name -> where its data is), from the central directory */
function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw fail(NOT_APK);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > eocd) throw fail(NOT_APK);
  const entries = new Map();
  for (let p = cdOffset; p < cdOffset + cdSize;) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw fail(NOT_APK);
    const method = buf.readUInt16LE(p + 10), compSize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    entries.set(buf.toString('utf8', p + 46, p + 46 + nameLen), { method, compSize, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, cdOffset };
}

function readEntry(buf, e) {
  if (buf.readUInt32LE(e.local) !== 0x04034b50) throw fail(NOT_APK);
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const raw = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return raw;
  if (e.method === 8) return inflateRawSync(raw, { maxOutputLength: 8_000_000 });
  throw fail(NOT_APK);
}

/** The strings of a binary XML string pool chunk */
function stringPool(x, at) {
  const headerSize = x.readUInt16LE(at + 2), count = x.readUInt32LE(at + 8), utf8 = (x.readUInt32LE(at + 16) & 0x100) !== 0;
  const stringsStart = at + x.readUInt32LE(at + 20);
  const out = [];
  for (let i = 0; i < count; i++) {
    let p = stringsStart + x.readUInt32LE(at + headerSize + i * 4);
    if (utf8) {
      p += x[p] & 0x80 ? 2 : 1;                                  // length in UTF-16 units (skipped)
      let len = x[p]; if (len & 0x80) { len = ((len & 0x7f) << 8) | x[p + 1]; p += 2; } else p += 1;
      out.push(x.toString('utf8', p, p + len));
    } else {
      let len = x.readUInt16LE(p); if (len & 0x8000) { len = ((len & 0x7fff) << 16) | x.readUInt16LE(p + 2); p += 4; } else p += 2;
      out.push(x.toString('utf16le', p, p + len * 2));
    }
  }
  return out;
}

const ATTR_VERSION_CODE = 0x0101021b, ATTR_VERSION_NAME = 0x0101021c;

/** package, versionCode, versionName of the <manifest> element */
export function manifestInfo(x) {
  if (x.length < 8 || x.readUInt16LE(0) !== 0x0003) throw fail(NOT_APK);
  let strings = [], resIds = [];
  for (let p = x.readUInt16LE(2); p + 8 <= x.length;) {
    const type = x.readUInt16LE(p), headerSize = x.readUInt16LE(p + 2), size = x.readUInt32LE(p + 4);
    if (size < 8) break;
    if (type === 0x0001) strings = stringPool(x, p);
    else if (type === 0x0180) for (let i = p + headerSize; i < p + size; i += 4) resIds.push(x.readUInt32LE(i));
    else if (type === 0x0102) {
      const ext = p + headerSize;
      const name = strings[x.readUInt32LE(ext + 4)];
      if (name === 'manifest') {
        const attrStart = x.readUInt16LE(ext + 8), attrSize = x.readUInt16LE(ext + 10), attrCount = x.readUInt16LE(ext + 12);
        const info = {};
        for (let i = 0; i < attrCount; i++) {
          const a = ext + attrStart + i * attrSize;
          const nameIdx = x.readUInt32LE(a + 4), raw = x.readUInt32LE(a + 8), dataType = x[a + 15], data = x.readUInt32LE(a + 16);
          const attr = strings[nameIdx], resId = resIds[nameIdx];
          const str = raw !== 0xffffffff ? strings[raw] : dataType === 0x03 ? strings[data] : String(data);
          if (attr === 'package') info.packageName = str;
          else if (attr === 'versionCode' || resId === ATTR_VERSION_CODE) info.versionCode = dataType >= 0x10 && dataType <= 0x11 ? data : Number(str);
          else if (attr === 'versionName' || resId === ATTR_VERSION_NAME) info.versionName = str;
        }
        return info;
      }
    }
    p += size;
  }
  throw fail(NOT_APK);
}

/** The first signer's certificate (DER) from the APK Signing Block, scheme v3 or v2 */
function signingCert(buf, cdOffset) {
  if (cdOffset < 32 || buf.toString('latin1', cdOffset - 16, cdOffset) !== 'APK Sig Block 42') return null;
  const size = Number(buf.readBigUInt64LE(cdOffset - 24));
  const start = cdOffset - size - 8;
  if (start < 0) return null;
  const blocks = new Map();
  for (let p = start + 8; p < cdOffset - 24;) {
    const len = Number(buf.readBigUInt64LE(p));
    blocks.set(buf.readUInt32LE(p + 8), buf.subarray(p + 12, p + 8 + len));
    p += 8 + len;
  }
  const value = blocks.get(0xf05368c0) ?? blocks.get(0x7109871a);    // v3, otherwise v2
  if (!value) return null;
  const lp = (b, off) => { const len = b.readUInt32LE(off); return [b.subarray(off + 4, off + 4 + len), off + 4 + len]; };
  const [signers] = lp(value, 0);
  const [signer] = lp(signers, 0);
  const [signedData] = lp(signer, 0);
  const [, afterDigests] = lp(signedData, 0);
  const [certs] = lp(signedData, afterDigests);
  const [cert] = lp(certs, 0);
  return cert.length ? cert : null;
}

/**
 * Everything the server needs to know about an APK.
 * certSha256: hex; signatureChecksum: the same in base64url (as in the provisioning QR and dist/apk/release.json).
 */
export function apkInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 100 || buf.readUInt32LE(0) !== 0x04034b50) throw fail(NOT_APK);
  let entries, cdOffset;
  try { ({ entries, cdOffset } = zipEntries(buf)); } catch (e) { throw e.status ? e : fail(NOT_APK); }
  const manifest = entries.get('AndroidManifest.xml');
  if (!manifest) throw fail(NOT_APK);
  let info;
  try { info = manifestInfo(readEntry(buf, manifest)); } catch (e) { throw e.status ? e : fail(NOT_APK); }
  if (!info.packageName || !Number.isInteger(info.versionCode)) throw fail(NOT_APK);
  let cert = null;
  try { cert = signingCert(buf, cdOffset); } catch { cert = null; }
  if (!cert) throw fail('הקובץ לא חתום (צריך גרסת release חתומה במפתח של הישיבה)');
  const certDigest = createHash('sha256').update(cert).digest();
  return { packageName: info.packageName, versionCode: info.versionCode, versionName: info.versionName ?? String(info.versionCode),
    certSha256: certDigest.toString('hex'), signatureChecksum: certDigest.toString('base64url'),
    apkSha256: createHash('sha256').update(buf).digest('hex'), sizeBytes: buf.length };
}
