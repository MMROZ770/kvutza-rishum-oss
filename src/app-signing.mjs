// Round 22: the Android apps' signing certificates, for passkeys in the phone app (org.kvutza.rishum.phone).
// - /.well-known/assetlinks.json lets the phone app use the site's passkeys (delegate_permission/common.get_login_creds).
// - A passkey used inside the app arrives with clientDataJSON.origin "android:apk-key-hash:<base64url of the SHA-256 of the
//   signing certificate>"; the server accepts that origin for these certificates only (src/webauthn.mjs, relyingParty).
// - Play Integrity: the verdict's appIntegrity.certificateSha256Digest must name one of them (src/integrations/play-integrity.mjs).
// The original deployment's upload key signs the tablet APK and the phone build alike; checked with
// `apksigner verify --print-certs` on app-release.apk (23.11.2026). It stays here as long as phones run a copy installed from
// the file (adb or the APK), which is signed with it.
// Play App Signing (24.11.2026): Play re-signs the phone app with keys Google made, and enrolled it on its own in the
// "quantum-ready" hybrid signing (APK Signature Scheme v3.2, Android 17 and up). Play Console, Setup > App signing, lists three
// SHA-256 fingerprints, and Google says to register all three wherever the app's certificate is checked, assetlinks.json
// included (https://support.google.com/googleplay/android-developer/answer/9842756, "quantum-ready, hybrid signing"):
//   - the deployment certificate: the classical key in the v3.0/v3.1 block, the one Android 16 and below verify;
//   - the hybrid pair (a new classical RSA key and an ML-DSA-65 key) in the v3.2 block, which Android 17 and up verify; there
//     the PQC key is the app's current signing identity and the classical one its predecessor
//     (https://source.android.com/docs/security/features/apksigning/v3-2).
// A key upgrade in Play Console (at most once a year, for Android 17 and up) adds two new fingerprints: they go here too.
export const PHONE_PACKAGE = 'org.kvutza.rishum.phone';
export const APP_CERT_SHA256 = Object.freeze([
  '936fc20593858034b4d4a0e424704fd91bdd953eaba314925f6e8728335625db',   // the upload key (the same certificate as the tablets)
  'de802582e94ddf67ab5e848839984f84c2b0197796f0dfe7c2324087f5e1492b',   // Play: the deployment certificate (Android 16 and below)
  '04b79a1e9dfad8d00eb23b88ee219f3a6723c631018f10179542cfcb760f4b27',   // Play: hybrid, the classical key (Android 17 and up)
  'ed134b41a9ba29002f1720d15528a93cd0bdac093498672c18d6000ca12c2f90',   // Play: hybrid, the PQC key, ML-DSA-65 (Android 17 and up)
]);

const colons = hex => hex.toUpperCase().match(/../g).join(':');

/**
 * A SHA-256 certificate digest in any form it comes in, as 64 lowercase hex digits; null when it is not one:
 * - hex with colons, as Play Console and keytool show it ("DE:80:25:...");
 * - hex without colons, as `apksigner verify --print-certs` prints it;
 * - base64url, with or without "=" padding: Play Integrity's certificateSha256Digest is "base64 web-safe encoded", and Google
 *   says nothing about padding (https://developer.android.com/google/play/integrity/verdicts, "Application integrity field");
 * - plain base64 ("+", "/"), in case a client decodes it so.
 */
export function certDigestHex(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (/^[0-9a-f]{2}(:[0-9a-f]{2}){31}$/i.test(s)) return s.replace(/:/g, '').toLowerCase();
  if (/^[0-9a-f]{64}$/i.test(s)) return s.toLowerCase();
  // 32 bytes are 43 base64 characters (+ one "=" of padding); anything else is not a SHA-256 digest
  if (!/^[A-Za-z0-9_+/-]{43}=?$/.test(s)) return null;
  const url = s.replace(/=$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const bytes = Buffer.from(url, 'base64url');
  // canonical only: the 43rd character carries 2 bits, and a different one would decode to the same bytes
  return bytes.length === 32 && bytes.toString('base64url') === url ? bytes.toString('hex') : null;
}

/** one of the app's signing certificates, in any of the forms above (the list too may be in any of them) */
export const isAppCert = (value, certificates = APP_CERT_SHA256) => {
  const hex = certDigestHex(value);
  return !!hex && certificates.some(c => certDigestHex(c) === hex);
};

/** the Digital Asset Links statement for the phone app */
export const assetLinks = () => [{ relation: ['delegate_permission/common.get_login_creds'],
  target: { namespace: 'android_app', package_name: PHONE_PACKAGE, sha256_cert_fingerprints: APP_CERT_SHA256.map(colons) } }];

/** the WebAuthn origins of the app signed with these certificates */
export const androidOrigins = () => APP_CERT_SHA256.map(hex => `android:apk-key-hash:${Buffer.from(hex, 'hex').toString('base64url')}`);
