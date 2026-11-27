// Round 7: restoring a rejected mark, self-enroll of devices by registrars, health check, WhatsApp business profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

const cipher = internalCipher('56'.repeat(32));

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = async who => (await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who)).body;
  return { db, base, call, login, close: async () => { server.close(); await db.close(); } };
}

test('a mark the server rejected shows in the marks log and an admin can restore it (again if needed)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('manager');
    const today = (await t.call('GET', '/api/me', null, 'admin')).body.today;
    const slot = { student_id: (await t.db.query('SELECT id FROM students ORDER BY id LIMIT 1')).rows[0].id, seder_id: (await t.db.query('SELECT id FROM sedarim ORDER BY id LIMIT 1')).rows[0].id, d: today };
    const id = randomUUID();
    await t.db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome, outcome_reason) VALUES ($1,$2,$3,$4,'absent',now(),'u-registrar','rejected','bad-signature')",
      [id, slot.student_id, slot.seder_id, slot.d]);
    const row = (await t.call('GET', '/api/logs?type=marks', null, 'admin')).body.rows.find(r => r.id === id);
    assert.ok(row, 'the rejected mark is listed');
    assert.equal(row.restorable, true);
    assert.equal((await t.call('POST', '/api/marks/restore', { id }, 'manager')).status, 403, 'only an admin restores');
    const r = await t.call('POST', '/api/marks/restore', { id }, 'admin');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const mark = (await t.db.query('SELECT status FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [slot.student_id, slot.seder_id, slot.d])).rows[0];
    assert.equal(mark.status, 'absent');
    assert.equal((await t.call('POST', '/api/marks/restore', { id }, 'admin')).status, 200, 'a second restore is allowed (round 8)');
    const again = (await t.call('GET', '/api/logs?type=marks', null, 'admin')).body.rows.find(r => r.id === id);
    assert.deepEqual([again.restorable, again.restored], [true, 2]);
    const applied = (await t.db.query("SELECT id FROM attendance_events WHERE outcome = 'applied' LIMIT 1")).rows[0];
    if (applied) assert.equal((await t.call('POST', '/api/marks/restore', { id: applied.id }, 'admin')).status, 409);
  } finally { await t.close(); }
});

test('every registrar can enroll the device they use (round 15: always, there is no switch)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    const key = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' };
    const ok = await t.call('POST', '/api/devices/enroll', { publicKey: key, label: 'tablet' }, 'registrar');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.deviceId);
    assert.equal((await t.call('POST', '/api/features', { key: 'self_enroll', enabled: false }, 'admin')).status, 400, 'no switch');
    assert.equal((await t.call('POST', '/api/devices/enroll', { publicKey: key, label: 'tablet 2' }, 'registrar')).status, 200);
    const features = (await t.call('GET', '/api/features', null, 'registrar')).body.features;
    assert.ok(!features.some(f => f.key === 'self_enroll'));
  } finally { await t.close(); }
});

test('health check answers without a login', async () => {
  const t = await setup();
  try {
    const r = await t.call('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(!Number.isNaN(Date.parse(r.body.serverTime)));
  } finally { await t.close(); }
});

test('WhatsApp business profile: admin only, checks the photo and the fields', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    assert.equal((await t.call('GET', '/api/wa/profile', null, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/api/wa/profile', null, 'admin')).status, 200);
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    const r = await t.call('POST', '/api/wa/profile', { about: 'a'.repeat(200), vertical: 'EDU', websites: ['https://example.test', 'not a site'], photo: png }, 'admin');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await t.call('POST', '/api/wa/profile', { photo: 'data:image/gif;base64,R0lGOD' }, 'admin')).status, 400);
    const audit = (await t.db.query("SELECT after FROM audit_log WHERE action = 'wa.profile' ORDER BY at DESC LIMIT 1")).rows[0];
    assert.ok(audit, 'the change is in the audit log');
  } finally { await t.close(); }
});

test('templates: too many variables for the fixed text are caught before Meta; Meta errors carry its own explanation', async () => {
  const { templateProblem } = await import('../src/wa-setup.mjs');
  const base = { name: 'x', language: 'he', category: 'UTILITY' };
  assert.ok(templateProblem({ ...base, body: 'Hi {{1}} and {{2}} at {{3}} ok', examples: ['a', 'b', 'c'] }), '4 words for 3 variables');
  assert.equal(templateProblem({ ...base, body: 'Dear {{1}}, the meeting is tomorrow at {{2}}. Please come on time.', examples: ['a', 'b'] }), null);
  const { createWhatsApp } = await import('../src/integrations/whatsapp.mjs');
  const reply = error => async () => new Response(JSON.stringify({ error }), { status: 400, headers: { 'content-type': 'application/json' } });
  const wa = createWhatsApp({ token: 't', phoneId: '1', fetchImpl: reply({ code: 200, message: '(#200) Permissions error' }) });
  await assert.rejects(wa.updateBusinessProfile({ about: 'x' }), e => e.message.includes('Permissions error') && e.message.includes('200'));
  const wa100 = createWhatsApp({ token: 't', phoneId: '1', fetchImpl: reply({ code: 100, error_subcode: 2388293, message: 'Invalid parameter', error_user_msg: 'Too many variables' }) });
  await assert.rejects(wa100.updateBusinessProfile({ about: 'x' }), e => e.message.includes('Too many variables') && e.message.includes('2388293'));
});
