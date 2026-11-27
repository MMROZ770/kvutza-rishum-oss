// Round 22: Play Integrity for the phone app (org.kvutza.rishum.phone). The server decodes the phone's integrity token with
// Google (decodeIntegrityToken), as a Google Cloud service account that has access to the app in Play Console.
// Configured only by the server's settings (their names, never their values, appear anywhere else):
//   PLAY_INTEGRITY_SERVICE_ACCOUNT  the service account's JSON key
//   PLAY_INTEGRITY_PACKAGE          optional; the phone app's package (default org.kvutza.rishum.phone)
// Without them the server has no Play Integrity, and only a manager's "trusted device" mark opens the personal codes on a phone.
// decode() also checks appIntegrity itself: the app's package and one of its signing certificates (checkAppIntegrity, below).
import { sign } from 'node:crypto';
import { PHONE_PACKAGE, APP_CERT_SHA256, certDigestHex, isAppCert } from '../app-signing.mjs';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const b64u = s => Buffer.from(s).toString('base64url');

/** what replaces Google's PLAY_RECOGNIZED when our own check of the certificate or the package fails (checkAppIntegrity) */
export const CERT_MISMATCH = 'UNRECOGNIZED_CERTIFICATE';

/**
 * Our own check of appIntegrity, on top of Google's verdict. The route (POST /api/devices/integrity, src/android.mjs) keeps a
 * verdict as good only with appRecognitionVerdict PLAY_RECOGNIZED; that stands here only when:
 * - appIntegrity.packageName is the app's. Google sets it whenever the verdict is not UNEVALUATED, and says that
 *   requestDetails.requestPackageName (which the route checks) "might be spoofed in the middle of the request"
 *   (https://developer.android.com/google/play/integrity/verdicts);
 * - appIntegrity.certificateSha256Digest names at least one of the app's signing certificates (src/app-signing.mjs), in any
 *   form (certDigestHex). It is a list, "the SHA256 hash of the requesting app's signing certificates (base64 web-safe
 *   encoded)" (the API's discovery document, playintegrity v1, AppIntegrity). Google does not say what it holds on Android 17
 *   and up with the hybrid signing (APK Signature Scheme v3.2): the PQC key alone, both hybrid keys, or the lineage with the
 *   deployment certificate. So one known digest is enough, and each of the four counts.
 *   No digest at all (the field missing or empty) is taken on Google's word: PLAY_RECOGNIZED already says "the app and
 *   certificate match the versions distributed by Google Play", and refusing it by mistake would close the personal codes on a
 *   good phone. decode() writes it to the server's log (missingDigests).
 * Otherwise (another package, or digests none of which is ours) PLAY_RECOGNIZED becomes CERT_MISMATCH (Google's own value kept
 * in googleVerdict), and the route fails the check with the problem 'app'. Any other verdict is left as Google gave it: the
 * route fails it anyway.
 * @param certificates the app's signing certificates, in any form (certDigestHex)
 * @returns the payload, as is or with that one change (a copy; the input is not changed)
 */
export function checkAppIntegrity(payload, { packageName = PHONE_PACKAGE, certificates = APP_CERT_SHA256 } = {}) {
  const app = payload?.appIntegrity;
  if (app?.appRecognitionVerdict !== 'PLAY_RECOGNIZED') return payload;
  const digests = digestList(app);
  if (app.packageName === packageName && (!digests.length || digests.some(d => isAppCert(d, certificates)))) return payload;
  return { ...payload, appIntegrity: { ...app, appRecognitionVerdict: CERT_MISMATCH, googleVerdict: app.appRecognitionVerdict } };
}

/** certificateSha256Digest as a list (a single string too, in case) */
const digestList = app => [app?.certificateSha256Digest].flat().filter(d => d != null && d !== '').slice(0, 10);

/** PLAY_RECOGNIZED that stood with no certificate digest at all (checkAppIntegrity takes it on Google's word) */
const missingDigests = payload => payload?.appIntegrity?.appRecognitionVerdict === 'PLAY_RECOGNIZED' && !digestList(payload.appIntegrity).length;

/**
 * @param {{ serviceAccount: string|object, packageName?: string, certificates?: readonly string[], fetchImpl?: typeof fetch }} options
 *   certificates: the app's signing certificates, SHA-256 in any form certDigestHex reads (default: all of src/app-signing.mjs)
 * @returns {{ packageName: string, decode: (token: string) => Promise<any> }}
 */
export function createPlayIntegrity({ serviceAccount, packageName = PHONE_PACKAGE, certificates = APP_CERT_SHA256, fetchImpl = fetch }) {
  const sa = typeof serviceAccount === 'string' ? JSON.parse(serviceAccount) : serviceAccount;
  if (!sa?.client_email || !sa?.private_key) throw new Error('PLAY_INTEGRITY_SERVICE_ACCOUNT is not a service account key');
  // as 64 hex digits, whatever form they were given in; one that is not a SHA-256 digest is a mistake in the code, not a key to skip
  const known = Object.freeze(certificates.map(c => {
    const hex = certDigestHex(c);
    if (!hex) throw new Error(`play integrity: not a SHA-256 certificate digest: ${String(c).slice(0, 100)}`);
    return hex;
  }));
  if (!known.length) throw new Error('play integrity: no signing certificates');
  let cached = null;

  async function accessToken() {
    if (cached && cached.expires > Date.now() + 60_000) return cached.value;
    const iat = Math.floor(Date.now() / 1000);
    const head = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }))}`;
    const assertion = `${head}.${sign('RSA-SHA256', Buffer.from(head), sa.private_key).toString('base64url')}`;
    const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString() });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new Error(`google token ${res.status}`);
    cached = { value: body.access_token, expires: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
    return cached.value;
  }

  return {
    packageName,
    /** the verdict inside the token (tokenPayloadExternal), as Google decoded it, after our own check of appIntegrity */
    async decode(integrityToken) {
      const res = await fetchImpl(`https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`, {
        method: 'POST', headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ integrity_token: integrityToken }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.tokenPayloadExternal) throw new Error(`play integrity ${res.status}`);
      const payload = checkAppIntegrity(body.tokenPayloadExternal, { packageName, certificates: known });
      // the package only, never the token
      if (missingDigests(payload)) console.warn(`play integrity: PLAY_RECOGNIZED without a certificate digest, taken on Google's word: package ${String(payload.appIntegrity.packageName ?? '-').slice(0, 100)}`);
      if (payload.appIntegrity?.appRecognitionVerdict === CERT_MISMATCH) {
        // the server's log only (fingerprints are public: assetlinks.json lists ours): what to add to src/app-signing.mjs
        // if Google signs the app with a key we do not know yet (a key upgrade in Play Console, or Android 17's list)
        const app = payload.appIntegrity;
        const digests = digestList(app).map(d => certDigestHex(d) ?? String(d).slice(0, 100));
        console.warn(`play integrity: not the app's certificate or package: package ${String(app.packageName ?? '-').slice(0, 100)}, certificates ${digests.join(', ') || '-'}`);
      }
      return payload;
    },
  };
}
