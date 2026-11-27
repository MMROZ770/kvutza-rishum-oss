// Round 22 (24.11.2026): the phone app on Google Play. Play App Signing re-signs it with keys Google made, and enrolled it in
// the hybrid signing (APK Signature Scheme v3.2, Android 17 and up): three SHA-256 fingerprints from Play Console besides our
// upload key. The server takes all four: assetlinks.json, the passkey origins, and Play Integrity's certificateSha256Digest in
// every form it may come in (src/app-signing.mjs, src/integrations/play-integrity.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { APP_CERT_SHA256, PHONE_PACKAGE, assetLinks, androidOrigins, certDigestHex, isAppCert } from '../src/app-signing.mjs';
import { checkAppIntegrity, createPlayIntegrity, CERT_MISMATCH } from '../src/integrations/play-integrity.mjs';
import { integrityNonce, integrityText } from '../src/android.mjs';
import { setup, device } from './mesh-helpers.mjs';

// as Play Console (Setup > App signing) and keytool show them; the upload key as `apksigner verify --print-certs` checked it
const CERTS = {
  upload: '93:6F:C2:05:93:85:80:34:B4:D4:A0:E4:24:70:4F:D9:1B:DD:95:3E:AB:A3:14:92:5F:6E:87:28:33:56:25:DB',
  deployment: 'DE:80:25:82:E9:4D:DF:67:AB:5E:84:88:39:98:4F:84:C2:B0:19:77:96:F0:DF:E7:C2:32:40:87:F5:E1:49:2B',       // Android 16 and below
  hybridClassical: '04:B7:9A:1E:9D:FA:D8:D0:0E:B2:3B:88:EE:21:9F:3A:67:23:C6:31:01:8F:10:17:95:42:CF:CB:76:0F:4B:27',  // Android 17 and up
  hybridPqc: 'ED:13:4B:41:A9:BA:29:00:2F:17:20:D1:55:28:A9:3C:D0:BD:AC:09:34:98:67:2C:18:D6:00:0C:A1:2C:2F:90',        // Android 17 and up
};
const hex = colons => colons.replace(/:/g, '').toLowerCase();
const bytes = colons => Buffer.from(hex(colons), 'hex');
/** every form a digest may come in, each with where it comes from */
const FORMS = {
  // Play Console, keytool -list -v: upper case hex with colons
  colons: c => c,
  colonsLower: c => c.toLowerCase(),
  // apksigner verify --print-certs: "certificate SHA-256 digest: 936fc205...", lower case hex without colons
  hex: c => hex(c),
  hexUpper: c => hex(c).toUpperCase(),
  // Play Integrity: "base64 web-safe encoded" (discovery document playintegrity v1, AppIntegrity.certificateSha256Digest) and
  // "base64-encoded URL-safe" (developer.android.com/google/play/integrity/verdicts); padding is not stated, so with and without
  base64url: c => bytes(c).toString('base64url'),
  base64urlPadded: c => `${bytes(c).toString('base64url')}=`,
  // plain base64, in case a client library decodes it so
  base64: c => bytes(c).toString('base64'),
};

test('Play App Signing: the four certificates (the upload key, the deployment certificate, the hybrid pair) in assetlinks.json and the passkey origins', () => {
  assert.deepEqual([...APP_CERT_SHA256], Object.values(CERTS).map(hex));
  assert.ok(Object.isFrozen(APP_CERT_SHA256));
  // Google: register all three of the hybrid signing wherever the certificate is checked, assetlinks.json included
  // (support.google.com/googleplay/android-developer/answer/9842756); the upload key stays for the copies installed from the file
  assert.deepEqual(assetLinks(), [{ relation: ['delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: PHONE_PACKAGE, sha256_cert_fingerprints: Object.values(CERTS) } }]);
  // a passkey inside the app: "android:apk-key-hash:" and the base64url digest, no padding (as test/round10-security.test.mjs)
  assert.deepEqual(androidOrigins(), ['android:apk-key-hash:k2_CBZOFgDS01KDkJHBP2RvdlT6roxSSX26HKDNWJds', 'android:apk-key-hash:3oAlgulN32erXoSIOZhPhMKwGXeW8N_nwjJAh_XhSSs',
    'android:apk-key-hash:BLeaHp362NAOsjuI7iGfOmcjxjEBjxAXlULPy3YPSyc', 'android:apk-key-hash:7RNLQam6KQAvFyDRVSipPNC9rAk0mGcsGNYADKEsL5A']);
});

test('a certificate digest in each form: hex with or without colons, base64url with or without padding, base64; anything else is not one', () => {
  for (const [name, colons] of Object.entries(CERTS)) {
    for (const [form, make] of Object.entries(FORMS)) {
      assert.equal(certDigestHex(make(colons)), hex(colons), `${name} as ${form}: ${make(colons)}`);
      assert.equal(isAppCert(make(colons)), true, `${name} as ${form}`);
    }
  }
  // the deployment certificate tells base64 from base64url apart ("/" and "_")
  assert.equal(FORMS.base64(CERTS.deployment), '3oAlgulN32erXoSIOZhPhMKwGXeW8N/nwjJAh/XhSSs=');
  assert.equal(certDigestHex(' 3oAlgulN32erXoSIOZhPhMKwGXeW8N_nwjJAh_XhSSs\n'), hex(CERTS.deployment));
  // not a SHA-256 digest
  const other = 'ab'.repeat(32);
  for (const bad of [null, undefined, 42, {}, '', 'PLAY_RECOGNIZED', hex(CERTS.upload).slice(2), `${hex(CERTS.upload)}00`,
    CERTS.upload.slice(3), CERTS.upload.replace(/:/g, '-'), Buffer.alloc(31).toString('base64url'), Buffer.alloc(33).toString('base64url'),
    `${FORMS.base64url(CERTS.upload)}==`, '6a6a1474b5cbbb2b1aa57e0bc3',
    // the 43rd character carries 2 bits: "t" decodes to the same bytes as "s", but it is not how the digest is written
    'k2_CBZOFgDS01KDkJHBP2RvdlT6roxSSX26HKDNWJdt']) {
    assert.equal(certDigestHex(bad), null, String(bad));
    assert.equal(isAppCert(bad), false, String(bad));
  }
  // a well formed digest of another certificate is a digest, but not ours
  assert.equal(certDigestHex(other), other);
  assert.equal(isAppCert(other), false);
  assert.equal(isAppCert(other, [other]), true);
});

const verdict = (appIntegrity = {}) => ({
  requestDetails: { requestPackageName: PHONE_PACKAGE, nonce: 'n', timestampMillis: '1' },
  appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: PHONE_PACKAGE, versionCode: '36', ...appIntegrity },
  deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
  accountDetails: { appLicensingVerdict: 'LICENSED' },
});

test('Play Integrity: PLAY_RECOGNIZED stands with any of the four certificates in any form, on old devices and on Android 17; a foreign one or another package does not', () => {
  // each certificate alone, in each form
  for (const [name, colons] of Object.entries(CERTS)) {
    for (const [form, make] of Object.entries(FORMS)) {
      const payload = verdict({ certificateSha256Digest: [make(colons)] });
      assert.equal(checkAppIntegrity(payload), payload, `${name} as ${form}`);
    }
  }
  const b64 = name => FORMS.base64url(CERTS[name]);
  // Android 16 and below (S24 on 15, Jelly Star on 13): the device verifies the v3.0/v3.1 block only, signed with the deployment
  // certificate (source.android.com/docs/security/features/apksigning/v3-2: "doesn't process this hybrid signature block")
  // Android 17 and up: the hybrid pair; the PQC key is the app's current identity, the classical one its predecessor (ibid.).
  // Google does not say which of them the list holds, so each of these is taken:
  for (const list of [['deployment'], ['hybridPqc'], ['hybridClassical'], ['hybridClassical', 'hybridPqc'], ['deployment', 'hybridClassical', 'hybridPqc'], ['upload']]) {
    const payload = verdict({ certificateSha256Digest: list.map(b64) });
    assert.equal(checkAppIntegrity(payload), payload, list.join(' + '));
  }
  // a single string instead of a list, and one known digest beside one we do not know (a key upgrade not added yet)
  const one = verdict({ certificateSha256Digest: b64('deployment') });
  assert.equal(checkAppIntegrity(one), one);
  const mixed = verdict({ certificateSha256Digest: [Buffer.alloc(32, 7).toString('base64url'), b64('hybridPqc')] });
  assert.equal(checkAppIntegrity(mixed), mixed);

  // no digest at all (missing, empty, nulls): taken on Google's word, since PLAY_RECOGNIZED already says the certificate matches
  // Play's (developer.android.com/google/play/integrity/verdicts); decode() writes it to the log (the route test below)
  for (const digests of [undefined, null, [], [null], '']) {
    const payload = verdict({ certificateSha256Digest: digests });
    assert.equal(checkAppIntegrity(payload), payload, JSON.stringify(digests));
  }

  // not ours: PLAY_RECOGNIZED becomes CERT_MISMATCH, Google's value kept beside it, and the input is not changed
  for (const app of [{ certificateSha256Digest: [Buffer.alloc(32, 7).toString('base64url')] }, { certificateSha256Digest: Buffer.alloc(32, 7).toString('base64url') },
    { certificateSha256Digest: ['not a digest'] }, { certificateSha256Digest: [b64('deployment')], packageName: 'com.other.app' },
    { certificateSha256Digest: [], packageName: 'com.other.app' },
    { certificateSha256Digest: [b64('deployment')], packageName: undefined }, { certificateSha256Digest: [b64('deployment')], packageName: 'org.kvutza.rishum' }]) {
    const payload = verdict(app);
    const before = JSON.stringify(payload);
    const out = checkAppIntegrity(payload);
    assert.equal(out.appIntegrity.appRecognitionVerdict, CERT_MISMATCH, JSON.stringify(app));
    assert.equal(out.appIntegrity.googleVerdict, 'PLAY_RECOGNIZED');
    assert.deepEqual(out.deviceIntegrity, payload.deviceIntegrity);
    assert.equal(JSON.stringify(payload), before);
  }
  assert.equal(CERT_MISMATCH, 'UNRECOGNIZED_CERTIFICATE');
  // Google's other verdicts are left as they are (the route fails them anyway); UNEVALUATED has no digest at all
  for (const app of [{ appRecognitionVerdict: 'UNRECOGNIZED_VERSION', certificateSha256Digest: [Buffer.alloc(32).toString('base64url')] },
    { appRecognitionVerdict: 'UNEVALUATED', packageName: undefined, versionCode: undefined }]) {
    const payload = verdict(app);
    assert.equal(checkAppIntegrity(payload), payload);
  }
  assert.equal(checkAppIntegrity(null), null);
  assert.deepEqual(checkAppIntegrity({}), {});
  // another list of certificates and another package, as createPlayIntegrity passes them; the list in any form too
  const own = verdict({ certificateSha256Digest: [b64('upload')], packageName: 'x.y' });
  for (const [form, make] of Object.entries(FORMS)) {
    assert.equal(checkAppIntegrity(own, { packageName: 'x.y', certificates: [make(CERTS.upload)] }), own, form);
    assert.equal(checkAppIntegrity(own, { packageName: 'x.y', certificates: [make(CERTS.deployment)] }).appIntegrity.appRecognitionVerdict, CERT_MISMATCH, form);
    assert.equal(isAppCert(hex(CERTS.upload), [make(CERTS.upload)]), true, form);
  }
  assert.equal(isAppCert(hex(CERTS.upload), ['not a digest']), false);
});

test('createPlayIntegrity: the certificates in any form; one that is not a SHA-256 digest, or none, is refused', () => {
  const serviceAccount = { client_email: 'sa@example.test', private_key: 'unused here' };
  assert.equal(createPlayIntegrity({ serviceAccount, certificates: [CERTS.deployment, FORMS.base64url(CERTS.hybridPqc), hex(CERTS.upload)] }).packageName, PHONE_PACKAGE);
  assert.throws(() => createPlayIntegrity({ serviceAccount, certificates: [CERTS.deployment, 'DE:80'] }), /not a SHA-256 certificate digest/);
  assert.throws(() => createPlayIntegrity({ serviceAccount, certificates: [] }), /no signing certificates/);
});

test('Play Integrity through the route: the deployment certificate, the hybrid pair or no digest at all (logged) open the codes; a foreign certificate fails as "app"', async (t) => {
  // createPlayIntegrity as the server makes it (src/main.mjs), with Google faked: the token, then decodeIntegrityToken
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const answers = [];
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url);
    if (url === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'access', expires_in: 3600 }), { status: 200 });
    assert.equal(url, `https://playintegrity.googleapis.com/v1/${PHONE_PACKAGE}:decodeIntegrityToken`);
    assert.equal(init.headers.authorization, 'Bearer access');
    return new Response(JSON.stringify({ tokenPayloadExternal: answers.shift()(JSON.parse(init.body).integrity_token) }), { status: 200 });
  };
  const playIntegrity = createPlayIntegrity({ serviceAccount: { client_email: 'sa@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }, fetchImpl });
  assert.equal(playIntegrity.packageName, PHONE_PACKAGE);
  const warn = t.mock.method(console, 'warn', () => {});
  const warned = () => warn.mock.calls.map(c => String(c.arguments[0])).filter(m => m.startsWith('play integrity:'));
  const s = await setup({ playIntegrity });
  try {
    await s.login('admin');
    await s.login('registrar');
    const phone = await device(s, { label: 'טלפון', who: 'registrar', kind: 'phone' });
    const send = async () => {
      const ts = s.clock.t;
      const nonce = integrityNonce(phone.deviceId, ts);
      return s.call('POST', '/api/devices/integrity', { deviceId: phone.deviceId, ts, nonce, token: 'TOKEN', signature: phone.app.sign(integrityText(phone.deviceId, ts, nonce)) });
    };
    const google = digests => token => {
      assert.equal(token, 'TOKEN');
      return { ...verdict({ certificateSha256Digest: digests }), requestDetails: { requestPackageName: PHONE_PACKAGE, nonce: integrityNonce(phone.deviceId, s.clock.t), timestampMillis: String(s.clock.t) } };
    };
    // a foreign certificate: Google said PLAY_RECOGNIZED, our check says no; the server's log names the digest
    answers.push(google([Buffer.alloc(32, 7).toString('base64url')]));
    const foreign = await send();
    assert.deepEqual([foreign.status, foreign.body.ok, foreign.body.verdict.app, foreign.body.verdict.problems], [200, false, CERT_MISMATCH, ['app']]);
    assert.deepEqual(warned(), [`play integrity: not the app's certificate or package: package ${PHONE_PACKAGE}, certificates ${'07'.repeat(32)}`]);
    assert.equal((await phone.report()).integrity, 'needed');
    // no certificate digest at all: taken on Google's PLAY_RECOGNIZED, and the log says so (the package only, no token)
    answers.push(google(undefined));
    const missing = await send();
    assert.deepEqual([missing.status, missing.body.ok, missing.body.verdict.app, missing.body.verdict.problems], [200, true, 'PLAY_RECOGNIZED', []]);
    assert.equal((await phone.report()).integrity, 'ok');
    assert.equal(warned()[1], `play integrity: PLAY_RECOGNIZED without a certificate digest, taken on Google's word: package ${PHONE_PACKAGE}`);
    assert.ok(!warned().some(m => m.includes('TOKEN')));
    // an old device: the deployment certificate
    answers.push(google([FORMS.base64url(CERTS.deployment)]));
    const old = await send();
    assert.deepEqual([old.status, old.body.ok, old.body.verdict.app, old.body.verdict.problems], [200, true, 'PLAY_RECOGNIZED', []]);
    // Android 17: the hybrid pair
    answers.push(google([FORMS.base64url(CERTS.hybridClassical), FORMS.base64url(CERTS.hybridPqc)]));
    const hybrid = await send();
    assert.deepEqual([hybrid.status, hybrid.body.ok], [200, true]);
    // a foreign certificate again, after good ones: still refused
    answers.push(google([Buffer.alloc(32, 9).toString('base64url')]));
    const again = await send();
    assert.deepEqual([again.status, again.body.ok, again.body.verdict.problems], [200, false, ['app']]);
    assert.equal(warned().length, 3);
    // the access token was asked for once, and kept
    assert.equal(asked.filter(u => u.includes('oauth2')).length, 1);
  } finally { await s.close(); }
});
