// סבב 8: הספק הישראלי בלי IP קבוע (כתובת sapi), ובלי שרת מתווך אלא אם הוגדר במפורש.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGlobalSms, DEFAULT_HOST } from '../src/integrations/globalsms.mjs';

test('GlobalSMS: requests go to the no-IP host by default, without a proxy, and the key stays out of the send URL', async () => {
  const calls = [];
  const sms = createGlobalSms({ apiKey: 'test-key', requestImpl: async req => { calls.push(req); return { status: 200, body: req.method === 'GET' ? '"125"' : '1' }; } });
  assert.equal(DEFAULT_HOST, 'sapi.itnewsletter.co.il');
  assert.equal(sms.host, DEFAULT_HOST);
  assert.equal(sms.viaProxy, false);
  assert.equal(await sms.balance(), 125);
  assert.deepEqual(await sms.sendSms('+972585550123', 'שלום'), { ok: true, provider: 'globalsms', count: 1 });
  assert.ok(calls.every(c => c.host === DEFAULT_HOST && !c.proxyUrl));
  assert.ok(!calls[1].path.includes('test-key'));
  assert.equal(JSON.parse(calls[1].body).destinations, '0585550123');
});

test('GlobalSMS: the no-IP host answers in JSON; success, a wrong key and an old plain-text answer are all read correctly', async () => {
  const { parseReply } = await import('../src/integrations/globalsms.mjs');
  assert.deepEqual(parseReply('{"success":false,"result":0,"resultJSON":"","errDesc":"e 1"}'), { ok: false, error: 'e 1' });
  assert.deepEqual(parseReply('{"success":true,"result":"250","resultJSON":"","errDesc":""}'), { ok: true, value: 250 });
  assert.deepEqual(parseReply('{"success":true,"result":0,"resultJSON":"[]","errDesc":""}'), { ok: true, value: 0 });
  assert.deepEqual(parseReply('"125"'), { ok: true, value: 125 });
  assert.deepEqual(parseReply('bad request'), { ok: false, error: 'bad request' });
  const wrongKey = createGlobalSms({ apiKey: 'k', requestImpl: async () => ({ status: 200, body: '{"success":false,"result":0,"resultJSON":"[]","errDesc":"e 1"}' }) });
  await assert.rejects(wrongKey.sendSms('0585550123', 'x'), e => /מפתח ה־API/.test(e.message) && !e.uncertain);
  await assert.rejects(wrongKey.balance(), e => /מפתח ה־API/.test(e.message));
  const okJson = createGlobalSms({ apiKey: 'k', requestImpl: async req => ({ status: 200, body: req.method === 'GET' ? '{"success":true,"result":"310","resultJSON":"","errDesc":""}' : '{"success":true,"result":1,"resultJSON":"[]","errDesc":""}' }) });
  assert.equal(await okJson.balance(), 310);
  assert.equal((await okJson.sendSms('0585550123', 'x')).count, 1);
  const zero = createGlobalSms({ apiKey: 'k', requestImpl: async () => ({ status: 200, body: '{"success":true,"result":0,"resultJSON":"[]","errDesc":""}' }) });
  await assert.rejects(zero.sendSms('0585550123', 'x'));
});

test('GlobalSMS: a refusal on the no-IP host says to check the access with the provider', async () => {
  const sms = createGlobalSms({ apiKey: 'k', requestImpl: async () => ({ status: 403, body: 'Forbidden' }) });
  await assert.rejects(sms.balance(), e => /בלי IP קבוע/.test(e.message));
  const old = createGlobalSms({ apiKey: 'k', host: 'api.itnewsletter.co.il', requestImpl: async () => ({ status: 403, body: 'Forbidden' }) });
  await assert.rejects(old.balance(), e => /לא אושרה/.test(e.message));
});

// ===== round 8: registration window per seder and group, approvals with several reasons, manager vs admin =====
import { windowFor, ROLE_DEFAULTS, PERMISSIONS } from '../src/permissions.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { once } from 'node:events';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 20 });
  const server = createApp({ db, demo: true, cipher: internalCipher('56'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, call, login, close: async () => { server.close(); await db.close(); } };
}

test('registration window: the most specific rule wins (seder + group, seder, group, then the general window)', () => {
  const general = { mode: 'after_end', minutes: 10 };
  const rules = [{ sederId: 'n', groupId: '*', mode: 'from_start', minutes: 60 }, { sederId: 'n', groupId: 'g1', mode: 'after_end', minutes: 30 }, { sederId: '*', groupId: 'g2', mode: 'after_end', minutes: 0 }];
  assert.deepEqual(windowFor(rules, general, 'n', 'g1'), { mode: 'after_end', minutes: 30 });
  assert.deepEqual(windowFor(rules, general, 'n', 'g3'), { mode: 'from_start', minutes: 60 });
  assert.deepEqual(windowFor(rules, general, 'c', 'g2'), { mode: 'after_end', minutes: 0 });
  assert.deepEqual(windowFor(rules, general, 'c', 'g3'), general);
  assert.deepEqual(windowFor(null, general, 'c', 'g3'), general);
});

test('settings keep window rules per seder and group; a manager has every permission an admin has', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const before = (await t.call('GET', '/api/settings')).body;
    const seder = before.sedarim[0].id, group = before.groups[0].id;
    const saved = await t.call('POST', '/api/settings/save', { registrationWindowRules: [{ sederId: seder, groupId: group, mode: 'from_start', minutes: 45 }, { sederId: '*', groupId: '*', mode: 'after_end', minutes: 5 }, { sederId: seder, groupId: group, mode: 'after_end', minutes: 1 }] });
    assert.equal(saved.status, 200);
    assert.deepEqual((await t.call('GET', '/api/settings')).body.registrationWindowRules, [{ sederId: seder, groupId: group, mode: 'from_start', minutes: 45 }], 'the general pair is skipped, duplicates keep the first');
    assert.equal((await t.call('POST', '/api/settings/save', { registrationWindowRules: [{ sederId: seder, groupId: '*', mode: 'never', minutes: 5 }] })).status, 400);
    assert.deepEqual([...ROLE_DEFAULTS.manager].sort(), [...PERMISSIONS].sort());
    // an approval with two reasons, and removing one later
    const students = (await t.call('GET', '/api/students')).body.students.slice(0, 2).map(s => s.id);
    const day = new Date().toISOString().slice(0, 10);
    const created = await t.call('POST', '/api/approvals', { studentIds: students, reasons: ['home', 'medical'], startsOn: day, startSeder: seder, endsOn: day, endSeder: seder });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const listed = (await t.call('GET', `/api/approvals?from=${day}`)).body.approvals.find(a => a.id === created.body.id);
    assert.deepEqual(listed.reasons, ['home', 'medical']);
    assert.equal((await t.call('POST', '/api/approvals/update', { id: created.body.id, studentIds: students, reasons: ['medical'], startsOn: day, startSeder: seder, endsOn: day, endSeder: seder })).status, 200);
    assert.deepEqual((await t.call('GET', `/api/approvals?from=${day}`)).body.approvals.find(a => a.id === created.body.id).reasons, ['medical']);
    assert.equal((await t.call('POST', '/api/approvals', { studentIds: students, reasons: ['nonsense'], startsOn: day, startSeder: seder, endsOn: day, endSeder: seder })).status, 400);
  } finally { await t.close(); }
});

test('bulk send: one mail to everyone in BCC (no personal fields), a copy to the student, extra CC, and WhatsApp by an approved template', async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 20 });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher: internalCipher('9a'.repeat(32)), transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  try {
    await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });
    await db.query("UPDATE students SET email = 'st' || id || '@example.test', phone = '+1-929-555-01' || right(id, 2)");
    await db.query("UPDATE families SET father_email = 'dad' || id || '@example.test', mother_email = NULL");
    const ids = (await call('GET', '/api/students')).body.students.slice(0, 4).map(s => s.id);
    const choices = Object.fromEntries(ids.map(id => [id, { emailParents: true }]));
    // BCC with a personal field is refused
    assert.equal((await call('POST', '/api/messages/send', { body: 'שלום {שם פרטי}', subject: 'עדכון', choices, emailMode: 'bcc' })).status, 400);
    const bcc = await call('POST', '/api/messages/send', { body: 'שלום להורים היקרים', subject: 'עדכון', choices, emailMode: 'bcc', cc: ['office@example.test'] });
    assert.equal(bcc.status, 200, JSON.stringify(bcc.body));
    const one = transports.log.filter(m => m.channel === 'email');
    assert.equal(one.length, 1, 'one mail for everyone');
    assert.equal(one[0].bcc.length, 4);
    assert.deepEqual(one[0].cc, ['office@example.test']);
    // personal mail to parents with a copy to the student, and the fathers' name field
    transports.log.length = 0;
    const personal = await call('POST', '/api/messages/send', { body: 'לכבוד הורי התלמיד {שם פרטי} שיחי׳ {שם משפחה}', subject: 'עדכון', choices, ccStudent: true });
    assert.equal(personal.status, 200);
    const mails = transports.log.filter(m => m.channel === 'email');
    assert.equal(mails.length, 4);
    assert.ok(mails.every(m => m.cc.length === 1 && m.cc[0].startsWith('st')), 'the student gets a copy');
    assert.ok(mails.every(m => !m.text.includes('{')), 'fields are filled');
    // WhatsApp: with an approved template it goes out; without one the recipients wait
    const wa = Object.fromEntries(ids.map(id => [id, { waStudent: true }]));
    const waiting = await call('POST', '/api/messages/send', { body: 'הודעה', choices: wa });
    assert.equal(waiting.status, 200);
    const hist = await call('GET', `/api/messages/detail?id=${waiting.body.id}`);
    const rows = (await db.query('SELECT status FROM message_recipients WHERE message_id = $1', [waiting.body.id])).rows;
    assert.ok(rows.length && rows.every(r => r.status === 'waiting'), `waiting without a template (${JSON.stringify(rows)}) ${hist.status}`);
    const sent = await call('POST', '/api/messages/send', { body: 'הודעה', choices: wa, whatsapp: { template: 'hodaa_klalit', language: 'he', params: ['{שם פרטי}', 'מחר אין סדר בוקר'] } });
    assert.equal(sent.status, 200);
    const done = (await db.query('SELECT status FROM message_recipients WHERE message_id = $1', [sent.body.id])).rows;
    assert.ok(done.length && done.every(r => r.status === 'sent'), JSON.stringify(done));
  } finally { server.close(); await db.close(); }
});

test('weekly backup: every table of the system goes to Drive as gzipped JSON, the folder is created once, only the last 8 are kept', async () => {
  const { backupJob } = await import('../src/backup.mjs');
  const { gunzipSync } = await import('node:zlib');
  const db = await openMemoryDb();
  await seedDemo(db, { students: 10 });
  const calls = [];
  const files = Array.from({ length: 10 }, (_, i) => ({ id: `old${i}`, name: `rishum-backup-${i}.json.gz` }));
  const call = async (method, url, body) => { calls.push({ method, url, body }); if (method === 'POST') return { id: 'folder-1' }; if (method === 'GET') return { files }; return {}; };
  call.token = async () => 'access-token';
  let uploaded = null;
  const fetchImpl = async (url, opt) => { uploaded = { url, opt }; return { ok: true, json: async () => ({ id: 'file-1', size: String(opt.body.length) }) }; };
  try {
    const job = backupJob({ db, tokenOf: async () => ({ scopes: 'drive.file' }), api: () => call, fetchImpl });
    const info = await job.run();
    assert.ok(info.tables > 10 && info.rows > 10, JSON.stringify(info));
    assert.match(uploaded.url, /uploadType=multipart/);
    assert.equal(uploaded.opt.headers.Authorization, 'Bearer access-token');
    const raw = uploaded.opt.body;
    const start = raw.indexOf(Buffer.from([0x1f, 0x8b]));
    const end = raw.lastIndexOf(Buffer.from('\r\n--rishum'));
    const json = JSON.parse(gunzipSync(raw.subarray(start, end)).toString('utf8'));
    assert.ok(json.tables.students.length === 10, 'the students are in the backup');
    assert.ok(!('sessions' in json.tables), 'sessions are not backed up');
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 2, 'only the last 8 are kept');
    await job.run();
    assert.equal(calls.filter(c => c.method === 'POST').length, 1, 'the folder is created once');
  } finally { await db.close(); }
});
