// Shared helpers for the admissions tests (round 12): one app on PGlite, staff calls with cookies, and calls to the public
// site's host name (talmidim.localhost) on the same port. Not a test file itself.
import http from 'node:http';
import { openSeededDb } from './seeded-db.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { internalCipher } from '../src/security.mjs';

export const cipher = internalCipher('cd'.repeat(32));

/**
 * Starts an app. options go to createApp (e.g. now, turnstile, admissionCode). seed: also run the admissions demo seed.
 * @returns {{ db, base, port, transports, cipher, call, login, pub, pubJar, mashgiach, close }}
 */
export async function admApp({ students = 24, seed = false, ...options } = {}) {
  const db = await openSeededDb({ students });       // the demo data (a copy: test/seeded-db.mjs)
  // a mashgiach to test "grading only" and "no access by default"
  await db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash)
    SELECT 'u-mash', 'משגיח לבדיקה', 'mash@example.test', 'mashgiach', 'test', password_hash FROM users WHERE id = 'u-manager'`);
  if (seed) { const { seedAdmissions } = await import('../src/adm-seed.mjs'); await seedAdmissions(db, cipher); }
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports, ...options }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const jar = {};
  /** A staff call. who: 'admin' | 'manager' | 'registrar' | 'mashgiach' | any label you logged in with. */
  const call = async (method, p, body, who = 'admin') => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) jar[who] = set.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('json')) return { status: res.status, type, body: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, type, body: parsed };
  };
  const login = (who, creds = DEMO_USERS[who]) => call('POST', '/api/login/password', { username: creds.email, password: creds.password }, who);
  /** Sign in the test mashgiach (same password as the demo manager) */
  const mashgiach = () => login('mashgiach', { email: 'mash@example.test', password: DEMO_USERS.manager.password });

  const publicHost = `talmidim.localhost:${port}`;
  /**
   * A call to the PUBLIC site's host (Node's fetch cannot set Host, so this uses http.request).
   * jar: a plain object that keeps this visitor's cookie between calls (pubJar()). origin: false sends no Origin header; a string sends that origin.
   * @returns {Promise<{ status, headers, type, body }>} body: parsed JSON, or a Buffer for anything else
   */
  const pub = (method, p, body, { jar: visitor = null, origin = `http://${publicHost}`, host = publicHost, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host, ...(origin ? { origin } : {}), ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
      ...(visitor?.cookie ? { cookie: visitor.cookie } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const set = res.headers['set-cookie'];
        if (set && visitor) visitor.cookie = set.map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ') || undefined;
        const raw = Buffer.concat(chunks);
        const type = String(res.headers['content-type'] ?? '');
        let parsed = raw;
        if (type.includes('json')) { try { parsed = JSON.parse(raw.toString('utf8')); } catch { parsed = raw.toString('utf8'); } }
        resolve({ status: res.statusCode, headers: res.headers, type, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
  const pubJar = () => ({ cookie: undefined });

  return { db, base, port, transports, cipher, call, login, mashgiach, pub, pubJar, publicHost,
    close: () => new Promise(resolve => server.close(() => db.close().then(resolve, resolve))) };
}

/** round 21: the public site's bot check is ALTCHA (admApp({ altchaInDemo: true })): the answer a browser would send */
export async function solveBot(t) {
  const { createHash } = await import('node:crypto');
  const c = (await t.pub('GET', '/api/apply/altcha')).body;
  for (let n = 0; n <= c.maxnumber; n++) {
    if (createHash('sha256').update(c.salt + n).digest('hex') === c.challenge) return Buffer.from(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: n, salt: c.salt, signature: c.signature })).toString('base64');
  }
  return null;
}
