// סבב 10, אבטחה: מפתחות גישה (WebAuthn) מול מאמת תוכנה, Cloudflare Turnstile, הגבלת קצב עם המתנה שגדלה,
// יציאה מכל המכשירים (כולל טאבלט שהיה בלי אינטרנט), משתמש "קריאה בלבד" בשרת וב־MCP, ושינוי שם של משתמש.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, generateKeyPairSync, sign as cryptoSign, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp } from '../src/server.mjs';
import { internalCipher, signingPayload, hashPassword } from '../src/security.mjs';
import { createTurnstile } from '../src/turnstile.mjs';
import { verifyRegistration, verifyAssertion, decodeCbor } from '../src/webauthn.mjs';
import { checkReadOnly } from '../src/readonly.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { createThrottle } from '../src/throttle.mjs';

const cipher = internalCipher('5e'.repeat(32));
const NOW = new Date('2026-11-17T18:00:00Z');        // יום שלישי; נגלה בוקר 16:30–19:15 UTC
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const sha = d => createHash('sha256').update(d).digest();
const b64u = b => Buffer.from(b).toString('base64url');

// ===== CBOR קטן (רק לבניית תשובות של מאמת תוכנה) =====
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, b.length), b]); }
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('cbor: unsupported');
}

/** מאמת תוכנה: יוצר מפתח P-256, מחזיר תשובות create/get כמו שהדפדפן מחזיר (base64url) */
function softAuthenticator({ rpId, origin, uv = true }) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = randomBytes(32);
  let counter = 0;
  let userHandle = null;
  const flags = extra => 0x01 | (uv ? 0x04 : 0) | extra;
  const counterBytes = () => { const b = Buffer.alloc(4); b.writeUInt32BE(counter); return b; };
  return {
    credId: b64u(credId),
    setCounter(n) { counter = n; },
    create(options, { originOverride, rpOverride } = {}) {
      userHandle = options.user.id;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: originOverride ?? origin, crossOrigin: false }));
      const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([sha(rpOverride ?? rpId), Buffer.from([flags(0x40)]), counterBytes(), Buffer.alloc(16), len, credId, cbor(cose)]);
      const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return { id: b64u(credId), rawId: b64u(credId), type: 'public-key', response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal'] } };
    },
    get(options, { originOverride, bump = 1 } = {}) {
      counter += bump;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: originOverride ?? origin }));
      const authenticatorData = Buffer.concat([sha(rpId), Buffer.from([flags(0)]), counterBytes()]);
      const signature = cryptoSign('sha256', Buffer.concat([authenticatorData, sha(clientDataJSON)]), privateKey);
      return { id: b64u(credId), rawId: b64u(credId), type: 'public-key', response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authenticatorData), signature: b64u(signature), userHandle } };
    },
  };
}

async function app({ turnstile, now } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  const server = createApp({ db, demo: true, cipher, now: now ? () => now : undefined, ...(turnstile ? { turnstile } : {}) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who, extraHeaders = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36', ...(who && jar[who] ? { cookie: jar[who] } : {}), ...extraHeaders }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  };
  const users = { ...DEMO_USERS };
  const addUser = async (key, { role, email, password = `${key}-pass-1234`, id = `u-${key}` }) => {
    await db.query('INSERT INTO users (id, display_name, email, role, password_hash) VALUES ($1,$2,$3,$4,$5)', [id, `${key} (בדיקה)`, email, role, await hashPassword(password)]);
    users[key] = { email, password, id };
  };
  const login = (who, extra = {}) => call('POST', '/api/login/password', { email: users[who].email, password: users[who].password, ...extra }, who);
  const outside = async (method, path, { body, form, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  let rpcId = 0;
  const rpc = async (token, method, params) => (await outside('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).body;
  const connect = async who => {
    const client = (await outside('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [CALLBACK] } })).body;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const approve = await call('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'x' }, who);
    assert.equal(approve.status, 200, JSON.stringify(approve.body));
    const code = new URL(approve.body.redirect).searchParams.get('code');
    return (await outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: verifier } })).body.access_token;
  };
  return { db, base, call, login, addUser, users, outside, rpc, connect, jar, close: async () => { server.close(); await db.close(); } };
}

/** רישום מפתח גישה למשתמש המחובר, דרך הנתיבים האמיתיים */
async function registerPasskey(t, who, auth) {
  const opts = await t.call('POST', '/api/passkeys/register/options', {}, who);
  assert.equal(opts.status, 200, JSON.stringify(opts.body));
  const verify = await t.call('POST', '/api/passkeys/register/verify', { challengeId: opts.body.challengeId, credential: auth.create(opts.body.publicKey), name: 'הטלפון שלי' }, who);
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  return { opts: opts.body, id: verify.body.id };
}
async function passkeyLogin(t, who, auth, { deviceId, tamper } = {}) {
  const opts = await t.call('POST', '/api/passkeys/login/options', {});
  assert.equal(opts.status, 200);
  const credential = auth.get(opts.body.publicKey, tamper ?? {});
  const r = await t.call('POST', '/api/passkeys/login/verify', { challengeId: opts.body.challengeId, credential, deviceId }, who);
  return { ...r, credential, challengeId: opts.body.challengeId };
}

test('passkeys: registration and sign-in are verified (challenge, origin, rpId, user verification, signature, counter), and respect disabled users, forced password change and the tablet binding', async () => {
  const t = await app();
  try {
    const rp = { rpId: '127.0.0.1', origin: t.base };
    assert.equal((await t.login('admin')).status, 200);
    const auth = softAuthenticator(rp);
    const reg = await registerPasskey(t, 'admin', auth);
    assert.equal(reg.opts.publicKey.authenticatorSelection.userVerification, 'required');
    assert.equal(reg.opts.publicKey.rp.id, '127.0.0.1');
    assert.equal(reg.opts.publicKey.attestation, 'none');
    // the user handle is random bytes, never the email or name
    // (random bytes can contain the byte of "@" by chance, so the test looks for the actual email and user id instead)
    const handle = Buffer.from(reg.opts.publicKey.user.id, 'base64url');
    assert.ok(handle.length >= 16, 'a random handle of at least 16 bytes');
    assert.ok(!handle.toString('latin1').includes('admin@example.test') && !handle.toString('latin1').includes('u-admin'));
    const list = await t.call('GET', '/api/passkeys', null, 'admin');
    assert.equal(list.body.passkeys.length, 1);
    assert.equal(list.body.passkeys[0].name, 'הטלפון שלי');
    // a second registration of the same authenticator is excluded
    assert.equal((await t.call('POST', '/api/passkeys/register/options', {}, 'admin')).body.publicKey.excludeCredentials[0].id, auth.credId);

    // sign in with the passkey (no password, no cookie)
    delete t.jar.pk;
    const ok = await passkeyLogin(t, 'pk', auth);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const me = await t.call('GET', '/api/me', null, 'pk');
    assert.equal(me.body.id, 'u-admin');
    const session = (await t.db.query('SELECT method, passkey_id, user_agent FROM sessions WHERE id = $1', [ok.body.sessionId])).rows[0];
    assert.equal(session.method, 'passkey');
    assert.equal(session.passkey_id, reg.id);
    const logged = (await t.db.query("SELECT after FROM audit_log WHERE action = 'user.login' AND entity_id = $1", [ok.body.sessionId])).rows[0];
    assert.equal(logged.after.method, 'passkey');
    assert.equal(logged.after.passkey, 'הטלפון שלי');
    assert.ok((await t.db.query('SELECT last_used_at FROM passkeys WHERE id = $1', [reg.id])).rows[0].last_used_at);

    // replay: the same signed answer with the same (used) challenge is refused
    const replay = await t.call('POST', '/api/passkeys/login/verify', { challengeId: ok.challengeId, credential: ok.credential });
    assert.equal(replay.status, 400);
    // another site, a counter that did not move, and a missing user verification are refused
    assert.equal((await passkeyLogin(t, null, auth, { tamper: { originOverride: 'https://evil.example' } })).status, 401);
    auth.setCounter(1);                                                // same as the stored counter: a copied key would look like this
    assert.equal((await passkeyLogin(t, null, auth, { tamper: { bump: 0 } })).status, 401);
    const noUv = softAuthenticator({ ...rp, uv: false });
    const opts = await t.call('POST', '/api/passkeys/register/options', {}, 'admin');
    const bad = await t.call('POST', '/api/passkeys/register/verify', { challengeId: opts.body.challengeId, credential: noUv.create(opts.body.publicKey) }, 'admin');
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /אימות במכשיר/);
    const wrongRp = await t.call('POST', '/api/passkeys/register/options', {}, 'admin');
    assert.equal((await t.call('POST', '/api/passkeys/register/verify', { challengeId: wrongRp.body.challengeId, credential: softAuthenticator(rp).create(wrongRp.body.publicKey, { rpOverride: 'evil.example' }) }, 'admin')).status, 400);
    // the failures are in the logins log, with the method and the reason
    const failed = (await t.db.query("SELECT after FROM audit_log WHERE action = 'auth.login_failed' AND user_id = 'u-admin'")).rows.map(r => r.after.reason);
    assert.ok(failed.includes('passkey-origin') && failed.includes('passkey-counter'), failed.join(','));

    // a disabled user cannot sign in with a passkey
    await t.addUser('mash', { role: 'mashgiach', email: 'mash@example.test' });
    assert.equal((await t.login('mash')).status, 200);
    const mashKey = softAuthenticator(rp);
    await registerPasskey(t, 'mash', mashKey);
    await t.db.query("UPDATE users SET is_active = false WHERE id = 'u-mash'");
    const off = await passkeyLogin(t, null, mashKey);
    assert.equal(off.status, 401);
    // forced password change applies after a passkey sign-in too
    await t.db.query("UPDATE users SET is_active = true, must_change_password = true WHERE id = 'u-mash'");
    delete t.jar.mash2;
    assert.equal((await passkeyLogin(t, 'mash2', mashKey)).status, 200);
    const blocked = await t.call('GET', '/api/students', null, 'mash2');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.mustChangePassword, true);
    // tablet binding: a passkey sign-in on an enrolled tablet binds the session to it (signed marks need that)
    await t.db.query("UPDATE users SET must_change_password = false WHERE id = 'u-mash'");
    await t.db.query("INSERT INTO devices (id, label, public_key, enrolled_by) VALUES ('dev-1', 'טאבלט', '{}', 'u-admin')");
    const bound = await passkeyLogin(t, 'mash3', mashKey, { deviceId: 'dev-1' });
    assert.equal((await t.db.query('SELECT device_id FROM sessions WHERE id = $1', [bound.body.sessionId])).rows[0].device_id, 'dev-1');

    // the admin sees who has passkeys and can remove them; a removed passkey no longer signs in
    const users = (await t.call('GET', '/api/users', null, 'admin')).body.users;
    assert.equal(users.find(u => u.id === 'u-mash').passkeys, 1);
    const sec = await t.call('GET', '/api/users/security?id=u-mash', null, 'admin');
    assert.equal(sec.body.passkeys.length, 1);
    assert.equal((await t.call('POST', '/api/passkeys/remove', { id: sec.body.passkeys[0].id }, 'admin')).status, 200);
    assert.equal((await passkeyLogin(t, null, mashKey)).status, 401);
    // a user cannot remove someone else's passkey
    assert.equal((await t.call('POST', '/api/passkeys/remove', { id: reg.id }, 'mash3')).status, 403);
    // the admin can turn passkeys off for everyone
    await t.call('POST', '/api/features', { key: 'passkeys', enabled: false }, 'admin');
    assert.equal((await t.call('POST', '/api/passkeys/login/options', {})).status, 403);
    assert.equal((await t.call('GET', '/api/login/options')).body.passkeys, false);
  } finally { await t.close(); }
});

test('webauthn verification as a pure function: fixed vectors from the software authenticator, bad CBOR and wrong challenge', () => {
  const rp = { rpId: 'rishum.school.example', origin: 'https://rishum.school.example' };
  const auth = softAuthenticator(rp);
  const challenge = b64u(randomBytes(32));
  const cred = auth.create({ challenge, user: { id: b64u(randomBytes(16)) } });
  const reg = verifyRegistration({ credential: cred, challenge, rpId: rp.rpId, origins: [rp.origin] });
  assert.equal(reg.alg, -7);
  assert.equal(reg.publicKey.crv, 'P-256');
  assert.throws(() => verifyRegistration({ credential: cred, challenge: 'other', rpId: rp.rpId, origins: [rp.origin] }), /האתגר/);
  assert.throws(() => verifyRegistration({ credential: cred, challenge, rpId: rp.rpId, origins: ['https://rishum.school.example.evil.example'] }), /מאתר אחר/);
  const c2 = b64u(randomBytes(32));
  const a = auth.get({ challenge: c2 });
  const out = verifyAssertion({ credential: a, challenge: c2, rpId: rp.rpId, origins: [rp.origin], stored: { publicKey: reg.publicKey, alg: reg.alg, signCount: 0 } });
  assert.equal(out.signCount, 1);
  // a flipped byte in the signed data breaks the signature
  const broken = { ...a, response: { ...a.response, clientDataJSON: b64u(Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: c2, origin: rp.origin, extra: 1 }))) } };
  assert.throws(() => verifyAssertion({ credential: broken, challenge: c2, rpId: rp.rpId, origins: [rp.origin], stored: { publicKey: reg.publicKey, alg: -7, signCount: 0 } }), /החתימה/);
  assert.throws(() => decodeCbor(Buffer.from([0x5f, 0x41])), /CBOR/);
});

test('Cloudflare Turnstile: required on password sign-in and code requests when configured, skipped for passkeys and tablet marks, off by an admin switch, open when Cloudflare is down', async () => {
  let down = false;
  const seen = [];
  const fetchImpl = async (url, { body }) => {
    if (down) throw new Error('network');
    const p = new URLSearchParams(body);
    seen.push({ url, secret: p.get('secret'), response: p.get('response') });
    const okToken = p.get('response') === 'good-token';
    return { json: async () => (okToken ? { success: true, action: p.get('response') === 'good-token' ? undefined : 'x', hostname: '127.0.0.1' } : { success: false, 'error-codes': ['invalid-input-response'] }) };
  };
  const t = await app({ turnstile: createTurnstile({ siteKey: 'site-key-test', secret: 'secret-test', fetchImpl }) });
  try {
    assert.equal((await t.call('GET', '/api/login/options')).body.botSiteKey, 'site-key-test');
    const csp = (await fetch(t.base + '/')).headers.get('content-security-policy');
    assert.match(csp, /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/);
    const none = await t.login('admin');
    assert.equal(none.status, 403);
    assert.equal(none.body.botCheck, true);
    assert.equal((await t.login('admin', { botToken: 'forged' })).status, 403);
    assert.equal((await t.login('admin', { botToken: 'good-token' })).status, 200);
    assert.equal(seen.at(-1).secret, 'secret-test');
    // round 15: the code request is checked by our own invisible proof of work (src/altcha.mjs, production only), not by Cloudflare
    assert.equal((await t.call('POST', '/api/login/code/request', { email: DEMO_USERS.manager.email, channel: 'email' })).status, 200);
    // passkey sign-in and tablet marks never ask Cloudflare
    const before = seen.length;
    assert.equal((await t.call('POST', '/api/passkeys/login/options', {})).status, 200);
    assert.equal((await t.call('POST', '/api/marks', { events: [] })).status, 200);
    assert.equal(seen.length, before);
    // Cloudflare down: sign-in is allowed (rate limits still apply) and a fault is recorded
    down = true;
    assert.equal((await t.login('manager', { botToken: 'anything' })).status, 200);
    assert.ok((await t.db.query("SELECT 1 FROM faults WHERE kind = 'login' AND summary LIKE '%Cloudflare%'")).rows.length);
    down = false;
    // the admin switch turns the check off
    await t.call('POST', '/api/features', { key: 'bot_check', enabled: false }, 'admin');
    assert.equal((await t.call('GET', '/api/login/options')).body.botSiteKey, null);
    assert.equal((await t.login('registrar')).status, 200);
  } finally { await t.close(); }
  // without keys (demo, tests) there is no check. The CSP still allows Cloudflare's one address, and nothing else from outside:
  // the page is kept on the device with its headers, and a copy saved before the check was turned on must not block it (round 10 fix).
  const plain = await app();
  try {
    assert.equal((await plain.call('GET', '/api/login/options')).body.botSiteKey, null);
    assert.equal((await plain.login('admin')).status, 200);
    const csp = (await fetch(plain.base + '/')).headers.get('content-security-policy');
    assert.match(csp, /script-src 'self' https:\/\/challenges\.cloudflare\.com;/);
    assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com;/);
    assert.match(csp, /connect-src 'self';/);
  } finally { await plain.close(); }
});

test('rate limits: growing delay per account and per address on password, code, password change and OAuth token; blocks carry an error code in the logins log', async () => {
  const t = await app();
  try {
    for (let i = 0; i < 5; i++) assert.equal((await t.call('POST', '/api/login/password', { email: DEMO_USERS.manager.email, password: 'wrong-pass-1' })).status, 401);
    const sixth = await t.call('POST', '/api/login/password', { email: DEMO_USERS.manager.email, password: 'wrong-pass-1' });
    assert.equal(sixth.status, 401);                                   // the sixth failure starts the wait
    const blocked = await t.login('manager');                           // even the right password waits now
    assert.equal(blocked.status, 429);
    assert.match(blocked.body.code, /^E429-[A-Z2-9]{6}$/);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.match(blocked.body.error, /אפשר לנסות שוב בעוד/);
    const log = (await t.db.query("SELECT after FROM audit_log WHERE action = 'auth.blocked'")).rows;
    assert.ok(log.some(r => r.after.code === blocked.body.code && r.after.kind === 'password'));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.login_failed' AND user_id = 'u-manager'")).rows[0].n, 6);
    // the logins log shows failures and blocks
    await t.login('admin');
    const logins = await t.call('GET', '/api/logs?type=logins', null, 'admin');
    assert.ok(logins.body.rows.some(r => r.action === 'auth.blocked' && r.after.code === blocked.body.code));
    // other accounts are not affected
    assert.equal((await t.login('registrar')).status, 200);

    // code requests (round 15, the sign-in policy): once a minute per address
    assert.equal((await t.call('POST', '/api/login/code/request', { email: 'nobody@example.test', channel: 'email' })).status, 200);
    const many = await t.call('POST', '/api/login/code/request', { email: 'nobody@example.test', channel: 'email' });
    assert.equal(many.status, 429);
    assert.ok(many.body.code);
    // wrong codes: the address waits after ten in an hour (round 15)
    for (let i = 0; i < 11; i++) await t.call('POST', '/api/login/code/verify', { email: DEMO_USERS.registrar.email, code: '000000' });
    assert.equal((await t.call('POST', '/api/login/code/verify', { email: DEMO_USERS.registrar.email, code: '000000' })).status, 429);

    // password change: wrong current password
    for (let i = 0; i < 6; i++) assert.equal((await t.call('POST', '/api/password/change', { current: 'not-it-123', next: 'new-pass-123' }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/password/change', { current: DEMO_USERS.admin.password, next: 'new-pass-123' }, 'admin')).status, 429);

    // OAuth token endpoint: guessing codes from one address slows it down
    let last;
    for (let i = 0; i < 22; i++) last = await t.outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code: `guess-${i}`, client_id: 'x', redirect_uri: CALLBACK, code_verifier: 'v' } });
    assert.equal(last.status, 429);
    assert.equal(last.body.error, 'slow_down');
  } finally { await t.close(); }
  // the throttle itself: doubling waits up to the cap, and a success clears the account
  let clock = 0;
  const th = createThrottle({ clock: () => clock });
  const rule = { free: 2, windowMs: 60_000, baseMs: 1000, maxMs: 4000 };
  assert.equal(th.fail('k', rule), 0); assert.equal(th.fail('k', rule), 0);
  assert.equal(th.fail('k', rule), 1); assert.equal(th.fail('k', rule), 2); assert.equal(th.fail('k', rule), 4); assert.equal(th.fail('k', rule), 4);
  assert.equal(th.check('k').ok, false);
  clock += 4001; assert.equal(th.check('k').ok, true);
  th.success('k'); assert.equal(th.fail('k', rule), 0);
});

async function deviceKey() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  return { jwk, sign: async e => Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(signingPayload(e)))).toString('base64') };
}

test('sign out everywhere: other devices sign out, an offline tablet signs out when it connects, its earlier marks stay valid, and revoking the tablet too blocks later marks', async () => {
  const t = await app({ now: NOW });
  try {
    await t.login('admin');
    const key = await deviceKey();
    const { body: { deviceId } } = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט קבוצה', publicKey: key.jwk }, 'admin');
    // the registrar signs in on the tablet and on a computer
    const tab = await t.login('registrar', { deviceId });
    await t.db.query("UPDATE sessions SET created_at = '2026-11-17T15:00:00Z' WHERE id = $1", [tab.body.sessionId]);
    const tabCookie = t.jar.registrar;
    assert.equal((await t.call('POST', '/api/login/password', { email: DEMO_USERS.registrar.email, password: DEMO_USERS.registrar.password }, 'regpc')).status, 200);
    // the registrar's own list of connected devices
    const mine = await t.call('GET', '/api/sessions', null, 'regpc');
    assert.equal(mine.body.sessions.length, 2);
    assert.ok(mine.body.sessions.some(s => s.tablet === 'טאבלט קבוצה'));
    assert.ok(mine.body.sessions.every(s => s.browser === 'Chrome · Windows' && s.method === 'password'));

    const mark = async (studentId, at) => {
      const e = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'present', deviceTime: at, clockOffsetMs: 0, deviceId, userId: 'u-registrar', sessionId: tab.body.sessionId, studentId };
      e.signature = await key.sign(e);
      return e;
    };
    const beforeRevoke = await mark('s001', '2026-11-17T17:00:00Z');

    // the admin signs the registrar out of every device ("ניתוק מכל המכשירים")
    const out = await t.call('POST', '/api/users/signout', { id: 'u-registrar' }, 'admin');
    assert.equal(out.status, 200);
    assert.equal(out.body.ended, 2);
    // the computer is out at once; the tablet is marked "signed out" but has not heard yet (it is offline)
    assert.equal((await t.call('GET', '/api/me', null, 'regpc')).status, 401);
    let row = (await t.db.query('SELECT revoked_at, ended_at FROM sessions WHERE id = $1', [tab.body.sessionId])).rows[0];
    assert.ok(row.revoked_at);
    assert.equal(row.ended_at, null);
    assert.ok((await t.call('GET', '/api/users/security?id=u-registrar', null, 'admin')).body.sessions.find(s => s.id === tab.body.sessionId).pendingSignout);

    // the tablet connects: its first request signs it out (401), and that moment ends the session
    t.jar.registrar = tabCookie;
    const check = await t.call('GET', '/api/session/check', null, 'registrar');
    assert.equal(check.status, 401);
    assert.match(check.headers.get('set-cookie') ?? '', /Max-Age=0/);
    row = (await t.db.query('SELECT revoked_at, ended_at FROM sessions WHERE id = $1', [tab.body.sessionId])).rows[0];
    assert.ok(row.ended_at);
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'auth.session_ended_remote' AND entity_id = $1", [tab.body.sessionId])).rows.length);

    // timeline (as if): signed out at 17:10 while the tablet was offline, the tablet connected at 17:40
    await t.db.query("UPDATE sessions SET revoked_at = '2026-11-17T17:10:00Z', ended_at = '2026-11-17T17:40:00Z' WHERE id = $1", [tab.body.sessionId]);
    const offlineAfterRevoke = await mark('s002', '2026-11-17T17:20:00Z');
    const afterConnect = await mark('s003', '2026-11-17T17:50:00Z');
    const results = (await t.call('POST', '/api/marks', { events: [beforeRevoke, offlineAfterRevoke, afterConnect] })).body.results;
    assert.equal(results[0].result, 'applied');                        // before the sign-out
    assert.equal(results[1].result, 'applied');                        // offline, before it heard: still valid
    assert.equal(results[2].reason, 'session-not-valid-at-mark-time'); // after it signed out

    // with "revoke the tablets too": marks signed on the tablet after the revocation are refused
    const tab2 = await t.login('registrar', { deviceId });
    await t.db.query("UPDATE sessions SET created_at = '2026-11-17T15:00:00Z' WHERE id = $1", [tab2.body.sessionId]);
    const r2 = await t.call('POST', '/api/users/signout', { id: 'u-registrar', revokeDevices: true }, 'admin');
    assert.equal(r2.body.devicesRevoked, 1);
    await t.db.query("UPDATE devices SET revoked_at = '2026-11-17T17:30:00Z' WHERE id = $1", [deviceId]);
    const m = async (studentId, at) => { const e = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'present', deviceTime: at, clockOffsetMs: 0, deviceId, userId: 'u-registrar', sessionId: tab2.body.sessionId, studentId }; e.signature = await key.sign(e); return e; };
    const res2 = (await t.call('POST', '/api/marks', { events: [await m('s004', '2026-11-17T17:20:00Z'), await m('s005', '2026-11-17T17:35:00Z')] })).body.results;
    assert.equal(res2[0].result, 'applied');
    assert.equal(res2[1].reason, 'device-revoked');

    // self service: "sign out of all other devices" keeps the current one
    await t.login('manager');
    await t.call('POST', '/api/login/password', { email: DEMO_USERS.manager.email, password: DEMO_USERS.manager.password }, 'manager2');
    const self = await t.call('POST', '/api/sessions/end-others', {}, 'manager');
    assert.equal(self.body.ended, 1);
    assert.equal((await t.call('GET', '/api/me', null, 'manager')).status, 200);
    assert.equal((await t.call('GET', '/api/me', null, 'manager2')).status, 401);
    // a manager cannot sign out an admin
    assert.equal((await t.call('POST', '/api/users/signout', { id: 'u-admin' }, 'manager')).status, 403);
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'auth.signout_all' AND entity_id = 'u-registrar'")).rows.length);
  } finally { await t.close(); }
});

test('read-only user: reads, adds a note and keeps personal things; every other write is refused on the server, through the assistant actions and in MCP, unless granted explicitly', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const created = await t.call('POST', '/api/users/save', { displayName: 'צופה', role: 'readonly', emails: ['ro@example.test'], password: 'ro-pass-1234' }, 'admin');
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id;
    t.users.ro = { email: 'ro@example.test', password: 'ro-pass-1234' };
    await t.db.query("UPDATE users SET phone = '+19295550177' WHERE id = $1", [id]);
    await t.call('POST', '/api/student/note', { id: 's001', text: 'פנימית לבדיקה', visibility: 'internal' }, 'admin');
    await t.call('POST', '/api/student/note', { id: 's001', text: 'חיצונית לבדיקה', visibility: 'external' }, 'admin');
    assert.equal((await t.login('ro')).status, 200);
    const me = (await t.call('GET', '/api/me', null, 'ro')).body;
    assert.equal(me.readOnly, true);
    assert.ok(me.permissions.includes('notes.add') && me.permissions.includes('students.view_full'));
    assert.ok(!me.permissions.includes('students.edit'));

    // reading works, both kinds of notes are readable by default
    assert.equal((await t.call('GET', '/api/students', null, 'ro')).status, 200);
    const card = (await t.call('GET', '/api/student?id=s001', null, 'ro')).body;
    assert.deepEqual(card.notes.map(n => n.visibility).sort(), ['external', 'internal']);
    // allowed by default: a note in the student file
    assert.equal((await t.call('POST', '/api/student/note', { id: 's001', text: 'הערה מהצופה' }, 'ro')).status, 200);
    // refused: editing, approvals, attendance, messages, settings, users, a route nobody classified
    const refused = [['POST', '/api/student/update', { id: 's001', changes: { nickname: 'x' } }], ['POST', '/api/approvals', { studentIds: ['s001'] }],
      ['POST', '/api/attendance/set', { studentId: 's001', sederId: 'nb', date: '2026-11-17', status: 'present' }], ['POST', '/api/messages/send', { body: 'x' }],
      ['POST', '/api/settings/save', {}], ['POST', '/api/users/save', { displayName: 'x', role: 'registrar' }], ['POST', '/api/student/status', { id: 's001', status: 'left', startsOn: '2026-11-17' }]];
    for (const [method, path, body] of refused) {
      const r = await t.call(method, path, body, 'ro');
      assert.equal(r.status, 403, path);
      assert.equal(r.body.readOnly, true, path);
      assert.match(r.body.error, /קריאה בלבד/);
    }
    // personal: a reminder and a task for himself, private views, alerts only to his own addresses
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'לבדוק', dueAt: new Date(Date.now() + 3_600_000).toISOString() }, 'ro')).status, 200);
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'task', title: 'משימה לעצמי' }, 'ro')).status, 200);
    const forOther = await t.call('POST', '/api/reminders', { kind: 'task', title: 'למנהל', assignee: 'u-admin' }, 'ro');
    assert.equal(forOther.status, 403);
    assert.match(forOther.body.error, /רק לעצמו/);
    const toStranger = await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'x', dueAt: new Date(Date.now() + 3_600_000).toISOString(), channels: ['sms'], targets: { sms: ['+19295559999'] } }, 'ro');
    assert.equal(toStranger.status, 403);
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'x', dueAt: new Date(Date.now() + 3_600_000).toISOString(), channels: ['sms'], targets: { sms: ['929-555-0177'] } }, 'ro')).status, 200);
    assert.equal((await t.call('POST', '/api/views', { screen: 'students', name: 'שלי', state: { sort: 'name' } }, 'ro')).status, 200);
    assert.equal((await t.call('POST', '/api/views', { screen: 'students', name: 'לכולם', state: { sort: 'name' }, shared: true }, 'ro')).status, 403);

    // each default can be taken away, and a write permission can be given explicitly
    const save = overrides => t.call('POST', '/api/users/save', { id, displayName: 'צופה', role: 'readonly', emails: ['ro@example.test'], overrides }, 'admin');
    assert.equal((await save({ 'notes.add': false, 'notes.view_internal': false })).status, 200);
    assert.equal((await t.call('POST', '/api/student/note', { id: 's001', text: 'שוב' }, 'ro')).status, 403);
    assert.deepEqual((await t.call('GET', '/api/student?id=s001', null, 'ro')).body.notes.map(n => n.visibility), ['external']);   // the internal ones are hidden now
    assert.equal((await save({ 'students.edit': true })).status, 200);
    assert.equal((await t.call('POST', '/api/student/update', { id: 's001', changes: { nickname: 'מותר' } }, 'ro')).status, 200);

    // the same guard covers the assistant's confirmed actions (they run the same routes)
    const principal = await loadPrincipal(t.db, id);
    await assert.rejects(() => checkReadOnly(t.db, principal, 'POST /api/approvals', {}), /קריאה בלבד/);
    await assert.doesNotReject(() => checkReadOnly(t.db, principal, 'POST /api/student/update', {}));
    await assert.doesNotReject(() => checkReadOnly(t.db, { ...principal, role: 'mashgiach' }, 'POST /api/approvals', {}));

    // MCP: reading works, writing is refused with a clear Hebrew message
    await save({ 'ai.connect': true, 'notes.add': false });          // connectors allowed; notes still taken away
    const token = await t.connect('ro');
    assert.ok(token);
    const who = await t.rpc(token, 'tools/call', { name: 'whoami', arguments: {} });
    assert.equal(who.result.structuredContent.readOnly, true);
    const list = await t.rpc(token, 'tools/call', { name: 'students_list', arguments: { limit: 2 } });
    assert.equal(list.result.isError, false);
    const write = await t.rpc(token, 'tools/call', { name: 'approval_create', arguments: { studentIds: ['s001'], reason: 'home', startsOn: '2026-11-18', endsOn: '2026-11-18' } });
    assert.equal(write.result.isError, true);
    assert.match(write.result.content[0].text, /קריאה בלבד/);
    const statusTool = await t.rpc(token, 'tools/call', { name: 'student_status_set', arguments: { id: 's001', status: 'left', startsOn: '2026-11-17' } });
    assert.equal(statusTool.result.isError, true);
    assert.match(statusTool.result.content[0].text, /קריאה בלבד/);
    const note = await t.rpc(token, 'tools/call', { name: 'student_note_add', arguments: { id: 's001', text: 'מ־Claude' } });
    assert.equal(note.result.isError, true);                          // notes.add is taken away
    assert.match(note.result.content[0].text, /קריאה בלבד/);
    await save({ 'ai.connect': true });                               // back to the defaults (notes allowed)
    assert.equal((await t.rpc(token, 'tools/call', { name: 'student_note_add', arguments: { id: 's001', text: 'מ־Claude' } })).result.isError, false);
  } finally { await t.close(); }
});

test('rename a user: the admin changes the display name and username, the audit log keeps the old name, and the new name shows everywhere; MCP tools for sessions and passkeys', async () => {
  const t = await app();
  try {
    await t.login('admin');
    await t.login('manager');
    const r = await t.call('POST', '/api/users/rename', { id: 'u-registrar', displayName: 'יוסף רושם', username: 'yosef' }, 'admin');
    assert.equal(r.status, 200);
    const audit = (await t.db.query("SELECT before, after FROM audit_log WHERE action = 'user.rename' AND entity_id = 'u-registrar'")).rows[0];
    assert.equal(audit.before.name, 'רושם (הדגמה)');
    assert.equal(audit.after.name, 'יוסף רושם');
    assert.equal(audit.after.username, 'yosef');
    assert.equal((await t.call('GET', '/api/users', null, 'admin')).body.users.find(u => u.id === 'u-registrar').display_name, 'יוסף רושם');
    // the new username signs in
    assert.equal((await t.call('POST', '/api/login/password', { username: 'yosef', password: DEMO_USERS.registrar.password }, 'yosef')).status, 200);
    assert.equal((await t.call('GET', '/api/me', null, 'yosef')).body.name, 'יוסף רושם');
    // a taken username, an empty name, and a manager renaming the admin are refused
    assert.equal((await t.call('POST', '/api/users/rename', { id: 'u-manager', username: 'YOSEF' }, 'admin')).status, 409);
    assert.equal((await t.call('POST', '/api/users/rename', { id: 'u-manager', displayName: '  ' }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/users/rename', { id: 'u-admin', displayName: 'x' }, 'manager')).status, 403);
    // renaming through the edit form is also recorded with the old name
    await t.call('POST', '/api/users/save', { id: 'u-registrar', displayName: 'יוסף ר.', role: 'registrar', emails: [DEMO_USERS.registrar.email], scopeAll: false, scopes: [{ kind: 'group', id: 'friedman' }] }, 'admin');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'user.rename' AND entity_id = 'u-registrar'")).rows[0].n, 2);

    // MCP: list a user's sessions, sign out everywhere, rename, list passkeys
    const token = await t.connect('admin');
    const tools = (await t.rpc(token, 'tools/list')).result.tools.map(x => x.name);
    for (const name of ['user_sessions_list', 'user_signout_all', 'user_passkeys_list', 'user_passkey_remove', 'user_rename', 'my_sessions', 'my_signout_others']) assert.ok(tools.includes(name), name);
    const userSave = (await t.rpc(token, 'tools/list')).result.tools.find(x => x.name === 'user_save');
    assert.ok(userSave.inputSchema.properties.role.enum.includes('readonly'));
    const sessions = await t.rpc(token, 'tools/call', { name: 'user_sessions_list', arguments: { id: 'u-registrar' } });
    assert.equal(sessions.result.structuredContent.sessions.length, 1);
    const out = await t.rpc(token, 'tools/call', { name: 'user_signout_all', arguments: { id: 'u-registrar' } });
    assert.equal(out.result.structuredContent.ended, 1);
    assert.equal((await t.call('GET', '/api/me', null, 'yosef')).status, 401);
    const renamed = await t.rpc(token, 'tools/call', { name: 'user_rename', arguments: { id: 'u-manager', displayName: 'מנהל חדש' } });
    assert.equal(renamed.result.isError, false);
    assert.equal((await t.db.query("SELECT display_name FROM users WHERE id = 'u-manager'")).rows[0].display_name, 'מנהל חדש');
    // the admin's own MCP connection is not cut by "sign out everywhere" unless asked
    assert.equal((await t.rpc(token, 'tools/call', { name: 'whoami', arguments: {} })).result.isError, false);
  } finally { await t.close(); }
});

test('security headers: strict CSP, no framing, HSTS with subdomains, and passkeys allowed only for this site', async () => {
  const t = await app();
  try {
    const h = (await fetch(t.base + '/')).headers;
    assert.match(h.get('content-security-policy'), /object-src 'none'/);
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(h.get('x-frame-options'), 'DENY');
    assert.match(h.get('strict-transport-security'), /includeSubDomains/);
    assert.match(h.get('permissions-policy'), /publickey-credentials-get=\(self\)/);
    // a large upload is not read at all without a session
    const big = await fetch(t.base + '/api/documents/upload', { method: 'POST', headers: { origin: t.base, 'content-type': 'application/json' }, body: JSON.stringify({ x: 'y'.repeat(3_000_000) }) });
    assert.equal(big.status, 401);
  } finally { await t.close(); }
});

test('passkeys bind to rishum.school.example in production (RISHUM_ORIGIN), and to the request host in the demo', async () => {
  const { relyingParty } = await import('../src/webauthn.mjs');
  const prod = new Set(['https://kvutza-rishum-0000.herokuapp.com', 'https://rishum.school.example']);
  // round 22: and the phone app's origins (a passkey used inside org.kvutza.rishum.phone): signed with the yeshiva's upload key,
  // or by Play App Signing (the deployment certificate, and the hybrid pair of Android 17; src/app-signing.mjs)
  const app = ['android:apk-key-hash:k2_CBZOFgDS01KDkJHBP2RvdlT6roxSSX26HKDNWJds', 'android:apk-key-hash:3oAlgulN32erXoSIOZhPhMKwGXeW8N_nwjJAh_XhSSs',
    'android:apk-key-hash:BLeaHp362NAOsjuI7iGfOmcjxjEBjxAXlULPy3YPSyc', 'android:apk-key-hash:7RNLQam6KQAvFyDRVSipPNC9rAk0mGcsGNYADKEsL5A'];
  assert.deepEqual(relyingParty(prod, { headers: { host: 'rishum.school.example' } }), { rpId: 'rishum.school.example', origins: ['https://rishum.school.example', ...app] });
  assert.equal(relyingParty(new Set(['https://rishum.school.example']), { headers: { host: 'evil.example' } }).rpId, 'rishum.school.example');
  assert.deepEqual(relyingParty(new Set(), { headers: { host: 'localhost:4201' } }), { rpId: 'localhost', origins: ['http://localhost:4201', ...app] });
});
