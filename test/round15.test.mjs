// Round 15, the user's rules: a registrar marks attendance and nothing else (fixed, nobody adds to it); he does not learn who has an
// approval; a real present beats an approval and the screen says so; no password sign-in in production.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { can, addableRoles, canGrant } from '../src/permissions.mjs';
import { checkSigninMethod } from '../src/tablet-signin.mjs';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const server = createApp({ db, demo: true, cipher: internalCipher('7e'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, p, body, who = 'admin') => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  for (const who of ['admin', 'registrar']) await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, call, close: async () => { server.close(); await db.close(); } };
}

test('a registrar has attendance during the seder only, whatever exceptions he has; a mashgiach opens registrars only; a manager gives all he has', () => {
  const reg = { id: 'r', role: 'registrar', overrides: new Map([['students.view_full', true], ['attendance.fix_past', true], ['users.manage', true]]) };
  assert.equal(can(reg, 'attendance.mark'), true);
  for (const p of ['students.view_full', 'attendance.fix_past', 'users.manage', 'attendance.sms', 'approvals.create']) assert.equal(can(reg, p), false, p);
  assert.deepEqual(addableRoles(reg), []);
  const mash = { id: 'm', role: 'mashgiach', addRoles: ['registrar', 'mashgiach', 'readonly'], overrides: new Map() };
  assert.deepEqual(addableRoles(mash), ['registrar']);
  const mgr = { id: 'g', role: 'manager', grantPermissions: ['export'], overrides: new Map([['audit.view', false]]) };
  assert.equal(canGrant(mgr, 'mail.send'), true, 'not limited by a list');
  assert.equal(canGrant(mgr, 'audit.view'), false, 'not what the admin took from him');
});

test('the registrar does not get approvals in his roster; a mashgiach does. Saving an approval names the present marks it covers', async () => {
  const t = await app();
  try {
    const roster = (await t.call('GET', '/api/roster', null, 'registrar')).body;
    const sid = roster.students[0].id;
    const slot = roster.slots[0];
    // a real mark of present, then an approval over that seder
    const set = await t.call('POST', '/api/attendance/bulk-set', { items: [{ studentId: sid, sederId: slot.sederId, date: slot.date }], status: 'present' });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const saved = await t.call('POST', '/api/approvals', { studentIds: [sid], reasons: ['other'], startsOn: slot.date, startSeder: slot.sederId, endsOn: slot.date, endSeder: slot.sederId });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.present.length, 1);
    assert.equal(saved.body.present[0].studentId, sid);
    assert.equal((await t.call('GET', '/api/roster', null, 'registrar')).body.approvals.length, 0, 'the registrar does not see it');
    assert.ok((await t.call('GET', '/api/roster', null, 'admin')).body.approvals.some(a => a.studentIds.includes(sid)));
  } finally { await t.close(); }
});

test('the registrar sees a suspended student like every other student (no flag); a mashgiach still sees the suspension', async () => {
  const t = await app();
  try {
    const sid = (await t.call('GET', '/api/roster', null, 'registrar')).body.students[0].id;
    await t.db.query('DELETE FROM student_status_periods WHERE student_id = $1', [sid]);   // the seed's own periods would come later than this one
    await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on, created_by) VALUES ($1, 'suspended', '2020-01-01', 'test')", [sid]);
    const reg = (await t.call('GET', '/api/roster', null, 'registrar')).body.students.find(s => s.id === sid);
    assert.ok(reg, 'still on the list of the registrar');
    assert.equal(reg.suspended, false);
    assert.equal((await t.call('GET', '/api/roster', null, 'admin')).body.students.find(s => s.id === sid).suspended, true);
  } finally { await t.close(); }
});

test('production: no password sign-in for anybody; a one-time code or a passkey for all (round 16: no personal code on the site)', async () => {
  const db = await openMemoryDb();
  try {
    for (const role of ['admin', 'manager', 'mashgiach', 'registrar']) {
      await assert.rejects(checkSigninMethod(db, { role }, 'password', { production: true }), /הכניסה בסיסמה בוטלה/, role);
      await checkSigninMethod(db, { role }, 'code', { production: true });
    }
    await assert.rejects(checkSigninMethod(db, { role: 'registrar' }, 'regcode', { production: true }), /קוד חד־פעמי או במפתח גישה/);
    await checkSigninMethod(db, { role: 'registrar' }, 'passkey', { production: true });
    await checkSigninMethod(db, { role: 'admin' }, 'passkey', { production: true });
    // the demo keeps passwords for its invented users
    await checkSigninMethod(db, { role: 'admin' }, 'password', { production: false });
  } finally { await db.close(); }
});

test('an install code enrolls a fresh managed tablet by itself, approved for the registrars; a wrong code does nothing', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const jwk = () => { const { kty, crv, x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }); return { kty, crv, x, y }; };
  const t = await app();
  try {
    assert.equal((await t.call('POST', '/api/devices/install-code', {}, 'registrar')).status, 403, 'a registrar makes no codes');
    const made = await t.call('POST', '/api/devices/install-code', {});
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal((await t.call('POST', '/api/devices/auto-enroll', { code: 'x'.repeat(32), publicKey: jwk(), nativeKey: jwk() }, 'nobody')).status, 403);
    const nk = jwk();
    const r = await t.call('POST', '/api/devices/auto-enroll', { code: made.body.code, publicKey: jwk(), nativeKey: nk }, 'nobody');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.label, /^טאבלט רושמים \d+$/);
    const row = (await t.db.query('SELECT registrars_approved, registrars_key, native_key FROM devices WHERE id = $1', [r.body.deviceId])).rows[0];
    assert.equal(row.registrars_approved, true);
    assert.equal(row.registrars_key, nk.x);
    // the next one gets the next number
    const r2 = await t.call('POST', '/api/devices/auto-enroll', { code: made.body.code, publicKey: jwk(), nativeKey: jwk() }, 'nobody');
    assert.notEqual(r2.body.label, r.body.label);
  } finally { await t.close(); }
});

test('the provisioning QR is made on request, for a devices manager only', async ctx => {
  const dist = await mkdtemp(join(tmpdir(), 'rishum-provision-'));
  const previousDist = process.env.RISHUM_APK_DIR;
  process.env.RISHUM_APK_DIR = dist;
  ctx.after(async () => {
    if (previousDist === undefined) delete process.env.RISHUM_APK_DIR;
    else process.env.RISHUM_APK_DIR = previousDist;
    await rm(dist, { recursive: true, force: true });
  });
  const t = await app();
  try {
    assert.equal((await t.call('GET', '/android/provision-qr.svg', null, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/android/provision-qr.svg')).status, 404);
    await writeFile(join(dist, 'release.json'), JSON.stringify({
      versionCode: 1,
      apkSha256: '0'.repeat(64),
      provisioning: { 'android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION': 'https://school.example/rishum.apk' },
    }));
    const r = await t.call('GET', '/android/provision-qr.svg');
    assert.equal(r.status, 200);
    assert.match(String(r.body), /^<svg /);
  } finally { await t.close(); }
});

test('the Evant contact name: full name, "קבוצה" or "בוגרי קבוצה" with the student\'s own year, the yeshiva; a nickname only for a twin name', async () => {
  const { evantContactName } = await import('../src/evant-sync.mjs');
  const a = { id: 'a', first_name: 'שלום', first_name_full: 'שלום דוב בער', last_name: 'כהן', kvutza_year: 'תשפ״ז', group_name: 'קבוצת הרב פרידמן', yeshiva_name: 'צפת', nickname: 'שלומי' };
  assert.equal(evantContactName(a, [a]), 'שלום דוב בער כהן קבוצה פ״ז צפת');
  const b = { ...a, id: 'b', group_name: 'בוגרי קבוצה', kvutza_year: 'תשפ״ה', nickname: 'ב״ר משה' };
  assert.equal(evantContactName(b, [b, { ...a, id: 'c' }]), 'שלום דוב בער כהן (ב״ר משה) בוגרי קבוצה פ״ה צפת');
});

test('the invisible check: a solved challenge passes once; a wrong, reused, expired or too-fast one does not', async () => {
  const { createAltcha } = await import('../src/altcha.mjs');
  const { createHash } = await import('node:crypto');
  let t = 1_000_000;
  const a = createAltcha({ key: 'k'.repeat(40), maxNumber: 500, now: () => t });
  const c = a.challenge();
  let n = 0; while (createHash('sha256').update(c.salt + n).digest('hex') !== c.challenge) n++;
  const pay = num => Buffer.from(JSON.stringify({ algorithm: 'SHA-256', challenge: c.challenge, number: num, salt: c.salt, signature: c.signature })).toString('base64');
  assert.equal(a.verify(pay(n)).reason, 'too-fast', 'a form sent within 2 seconds');
  t += 3000;
  assert.equal(a.verify(pay(n + 1)).ok, false, 'a wrong number');
  assert.equal(a.verify(pay(n)).ok, true);
  assert.equal(a.verify(pay(n)).reason, 'reused');
  const c2 = a.challenge(); t += 11 * 60_000;
  let m = 0; while (createHash('sha256').update(c2.salt + m).digest('hex') !== c2.challenge) m++;
  assert.equal(a.verify(Buffer.from(JSON.stringify({ ...c2, number: m })).toString('base64')).reason, 'expired');
  assert.equal(a.verify('').reason, 'missing');
});
