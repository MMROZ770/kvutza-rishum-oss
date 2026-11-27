// Round 22 (docs/decisions.md): "בקשות לאישור נמחקו לגמרי, באזור האישי ובבוט. תלמיד שמבקש מופנה למשגיח." The code is gone and
// the old tables stay (CLAUDE.md, section 5). Here: the old routes answer 404; the tools are gone (the assistant, the MCP
// connector, the bot's staff channel); the portal's settings, config and screens carry no requests; a saved block of the removed
// mode "request" stays in the table and does nothing; an old open request of a student is closed, and a code no longer carries
// it out, while the staff's own proposals still work. The data is invented (seedDemo); nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { portalMcpTools } from '../src/portal-tools.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { createMcp } from '../src/mcp.mjs';
import { STAFF_TOOLS } from '../src/bot-staff.mjs';
import { botRequests } from '../src/bot-requests.mjs';
import { ALWAYS_ON } from '../src/features.mjs';

const cipher = internalCipher('e7'.repeat(32));
// a test key only (not a real one)
const PORTAL_TOKEN = 'test-portal-token-' + 'r'.repeat(30);
const P1 = 'parent1@example.test';          // the father of s002 (group arshinov)
const MASHGIACH = { id: 'u-mashgiach', email: 'mashgiach@example.test', phone: '+19295550190' };

async function setup() {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true }, requests: { enabled: true, students: true }, notifications: { enabled: true, requestUpdates: true } })]);
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ($1, 'הרב משגיח לדוגמה', $2, 'mashgiach', $3, $4)", [MASHGIACH.id, MASHGIACH.email, await hashPassword('demo-mashgiach-pass'), MASHGIACH.phone]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman'), ($1, 'group', 'arshinov')", [MASHGIACH.id]);
  await db.query('UPDATE users SET scope_all = false WHERE id = $1', [MASHGIACH.id]);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  const login = async (who, email, password) => {
    const res = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email, password }) });
    cookies[who] = res.headers.get('set-cookie').split(';')[0];
  };
  await login('admin', DEMO_USERS.admin.email, DEMO_USERS.admin.password);
  await login('mashgiach', MASHGIACH.email, 'demo-mashgiach-pass');
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie: cookies[who] }, body: body && JSON.stringify(body) });
    return { status: res.status, body: (res.headers.get('content-type') ?? '').startsWith('application/json') ? await res.json() : null };
  };
  /** a request of the portal (server to server, with the portal's key) */
  const portal = async (path, params, { post = false } = {}) => {
    const headers = { authorization: `Bearer ${PORTAL_TOKEN}`, ...(post ? { 'content-type': 'application/json' } : {}) };
    const res = post ? await fetch(`${base}/api/v1/portal/${path}`, { method: 'POST', headers, body: JSON.stringify(params) }) : await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`, { headers });
    return { status: res.status, body: (res.headers.get('content-type') ?? '').startsWith('application/json') ? await res.json() : null };
  };
  return { db, call, portal, close: async () => { server.close(); await db.close(); } };
}
/** an open request of a student, as the code before round 22 saved it */
const oldStudentRequest = (db, code, { student = 's002', expires = "now() + interval '2 days'" } = {}) => db.query(`INSERT INTO bot_requests (origin, channel, phone, who, student_id, action, summary, code, recipients, notify_sender, expires_at)
  VALUES ('student', 'sms', '+19295551001', 'student', $1, $2, 'אישור', $3, $4, true, ${expires}) RETURNING id`,
[student, JSON.stringify({ type: 'approval', studentId: student, from: '2026-11-26', to: '2026-11-26', fromSeder: 'chb', toSeder: 'chb', reason: 'medical', note: '' }), code, [MASHGIACH.id]]);
/** what is stored under a settings key, as JSON */
const storedSetting = async (db, key) => { const v = (await db.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0]?.value; return typeof v === 'string' ? JSON.parse(v) : v; };
const approvalsOf = async (db, student) => (await db.query('SELECT count(*)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1', [student])).rows[0].n;

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

test('the old routes of the requests answer 404, and nothing of them is left in the portal\'s config, settings, overview and student card', async () => {
  const t = await setup();
  try {
    for (const who of ['admin', 'mashgiach']) {
      for (const [method, path] of [['GET', '/api/bot/requests'], ['POST', '/api/bot/requests/approve'], ['POST', '/api/bot/requests/dismiss'],
        ['GET', '/api/bot/request-channels'], ['POST', '/api/bot/request-channels'], ['GET', '/api/portal/requests']]) {
        assert.equal((await t.call(method, path, method === 'POST' ? { id: 1 } : undefined, who)).status, 404, `${who}: ${method} ${path}`);
      }
    }
    // the portal's API (/api/v1): no request, no cancel, and no "requests" in the config
    const ask = { viewer: P1, role: 'family', student: 's002', from: '2026-11-26', to: '2026-11-26', fromSeder: 'chb', toSeder: 'chb', reason: 'medical' };
    assert.equal((await t.portal('request', ask, { post: true })).status, 404);
    assert.equal((await t.portal('request/cancel', { viewer: P1, role: 'family', student: 's002', id: 1 }, { post: true })).status, 404);
    const config = await t.portal('config', {});
    assert.equal(config.status, 200);
    assert.ok(!('requests' in config.body), 'the config says nothing of requests');
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).body.requests, null, 'the card never carries requests');
    // the settings: a stored value of the removed settings is not read, and a save of one is refused
    const o = (await t.call('GET', '/api/portal/overview')).body;
    assert.equal(o.settings.requests, undefined);
    assert.ok(!('requestUpdates' in o.settings.notifications));
    assert.equal(o.counts.openRequests, undefined);
    assert.deepEqual(Object.keys(o.labels.blockModes), ['access', 'edit']);
    assert.ok(!('requestLimits' in o.labels) && !('requestStatus' in o.labels));
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { requests: { enabled: true } } })).status, 400);
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { notifications: { requestUpdates: true } } })).status, 400);
    // ...but a save of another setting keeps what was stored of them, as it was (the code goes, the data stays)
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { publishHour: 22 } } })).status, 200);
    const portalStored = await storedSetting(t.db, 'portal');
    assert.equal(portalStored.show.publishHour, 22, 'the other setting was saved');
    assert.deepEqual(portalStored.requests, { enabled: true, students: true }, 'requests kept as stored');
    assert.equal(portalStored.notifications.requestUpdates, true, 'notifications.requestUpdates kept as stored');
    assert.equal((await t.call('GET', '/api/portal/overview')).body.settings.requests, undefined, 'and still not shown');
    // the student's card in the system: no recent requests, and only the two block modes
    const st = (await t.call('GET', '/api/portal/student?id=s002')).body;
    assert.ok(!('requests' in st));
    assert.deepEqual(Object.keys(st.modes), ['access', 'edit']);
    // "run now" sends the summaries only (no requests waiting for Shabbat to end, no answers to requests)
    const run = (await t.call('POST', '/api/portal/notifications/run', {})).body;
    assert.ok(run.ok && !('requests' in run) && !('told' in run));
    // the bot's overview counts only the staff's proposals that wait for a code (an old student's request is not one)
    await oldStudentRequest(t.db, '555');
    assert.equal((await t.call('GET', '/api/bot/overview')).body.openRequests, 0);
    assert.ok(!ALWAYS_ON.includes('bot_requests'), 'no feature for the approvals screen\'s panel');
  } finally { await t.close(); }
});

test('a saved block of the removed mode "request" stays in the table and does nothing: not listed, not counted, not on the student card; the family still signs in and fills in details; a new one is refused', async () => {
  const t = await setup();
  try {
    await t.db.query("INSERT INTO portal_blocks (student_id, viewer, mode, note, created_by) VALUES ('s002', '', 'request', 'ישן', 'u-admin'), ('s002', $1, 'request', 'ישן', 'u-admin')", [P1]);
    const listed = (await t.call('GET', '/api/portal/blocks')).body;
    assert.deepEqual(listed.blocks, [], 'not listed');
    assert.deepEqual(Object.keys(listed.modes), ['access', 'edit']);
    assert.equal((await t.call('GET', '/api/portal/overview')).body.counts.blocks, 0, 'not counted');
    const st = (await t.call('GET', '/api/portal/student?id=s002')).body;
    assert.deepEqual(st.fileBlocked, []);
    assert.ok(st.accounts.every(a => a.blocked.length === 0), 'no account shows a block');
    // the father signs in and sees his son; he can still fill in what is missing
    const who = await t.portal('login', { viewer: P1, as: 'family' });
    assert.equal(who.body.role, 'family');
    assert.ok(who.body.students.some(s => s.id === 's002'));
    await t.db.query("UPDATE families SET city = NULL WHERE id = 'fam-s002'");
    const filled = await t.portal('profile', { viewer: P1, role: 'family', student: 's002', changes: { city: 'ברוקלין' } }, { post: true });
    assert.equal(filled.status, 200);
    assert.equal(filled.body.status, 'applied');
    // a new block of that mode is refused, on the screen and in the connector; the old rows stay as they were
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's002', mode: 'request' })).status, 400);
    assert.deepEqual(portalMcpTools().find(x => x.name === 'portal_block_set').input.properties.mode.enum, ['access', 'edit']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM portal_blocks WHERE mode = 'request'")).rows[0].n, 2, 'nothing is deleted');
  } finally { await t.close(); }
});

test('the bot\'s settings of the removed requests (the students\' topic, the "forwarded" text, the audit\'s days and text, the staff text) are not read, a save of one is refused, and a save of anything else keeps them as stored', async () => {
  const t = await setup();
  try {
    const old = { students: { enabled: true, topics: { requests: false, schedule: true }, texts: { forwarded: 'נוסח ישן', welcome: 'שלום' } }, staff: { enabled: true },
      audit: { limits: { requestDays: 5, costDay: 7 }, texts: { requestsOld: 'נוסח שנערך: {מספר} בקשות' } }, admin: { texts: { studentRequests: 'נוסח שנערך: {מספר}' } } };
    const kept = s => [s.students.topics.requests, s.students.texts.forwarded, s.audit.limits.requestDays, s.audit.texts.requestsOld, s.admin.texts.studentRequests];
    const KEPT = [false, 'נוסח ישן', 5, 'נוסח שנערך: {מספר} בקשות', 'נוסח שנערך: {מספר}'];
    await t.db.query("INSERT INTO settings (key, value) VALUES ('bot2', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(old)]);
    const cfg = (await t.call('GET', '/api/bot/config')).body.config;
    assert.ok(!('requests' in cfg.students.topics) && !('forwarded' in cfg.students.texts) && !('requestDays' in cfg.audit.limits), 'not read, not shown');
    assert.ok(!('requestsOld' in cfg.audit.texts) && !('studentRequests' in cfg.admin.texts));
    // a save that sends one of them: 400 with a reason, nothing saved, the stored value stays
    for (const patch of [{ students: { topics: { requests: true } } }, { students: { texts: { forwarded: 'חדש' } } }, { audit: { limits: { requestDays: 9 } } },
      { audit: { texts: { requestsOld: 'חדש' } } }, { admin: { texts: { studentRequests: 'חדש' } } }]) {
      const r = await t.call('POST', '/api/bot/config', { patch: { ...patch, testPhones: ['+12125550188'] } });
      assert.equal(r.status, 400, JSON.stringify(patch));
      assert.match(r.body.error, /הוסרה/);
    }
    assert.deepEqual(kept(await storedSetting(t.db, 'bot2')), KEPT, 'nothing changed');
    assert.ok(!(await storedSetting(t.db, 'bot2')).testPhones?.length, 'nothing else was saved either');
    // a save of another setting keeps them
    assert.equal((await t.call('POST', '/api/bot/config', { patch: { testPhones: ['+12125550199'] } })).status, 200);
    let stored = await storedSetting(t.db, 'bot2');
    assert.deepEqual(stored.testPhones, ['+12125550199'], 'the other setting was saved');
    assert.deepEqual(kept(stored), KEPT, 'kept as stored');
    assert.equal(stored.audit.limits.costDay, 7);
    // the one-time move of the old "additional instructions" (a save made while reading) keeps them too
    await t.db.query("INSERT INTO settings (key, value) VALUES ('bot2', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...old, students: { ...old.students, instructions: 'הנחיה ישנה' } })]);
    await t.call('GET', '/api/bot/config');
    stored = await storedSetting(t.db, 'bot2');
    assert.equal(stored.students.instructions, '', 'the instructions were moved');
    assert.deepEqual(kept(stored), KEPT);
  } finally { await t.close(); }
});

test('the tools of the requests are gone: the internal assistant, the MCP connector, the bot\'s staff channel and the portal\'s tools', async () => {
  const t = await setup();
  try {
    const admin = await loadPrincipal(t.db, 'u-admin');
    const mashgiach = await loadPrincipal(t.db, MASHGIACH.id);
    for (const me of [admin, mashgiach]) {
      const names = assistantToolset({ db: t.db, cipher, me, touched: new Set(), propose: async () => ({ waiting_for_user: true }) }).map(x => x.name);
      for (const gone of ['bot_requests_open', 'propose_bot_request', 'portal_requests_list']) assert.ok(!names.includes(gone), `${me.id}: ${gone}`);
      assert.ok(names.includes('propose_approval'), 'giving an approval is still there');
    }
    const mcp = createMcp({ db: t.db, routes: {} }).tools.map(x => x.name);
    for (const gone of ['bot_requests_list', 'bot_request_approve', 'bot_request_dismiss', 'portal_requests_list']) assert.ok(!mcp.includes(gone), gone);
    assert.ok(mcp.includes('approval_create') || mcp.some(n => n.startsWith('approval')), 'the approvals\' own tools stay');
    assert.ok(!STAFF_TOOLS.approvals.includes('bot_requests_open'));
    assert.ok(!portalMcpTools().some(x => x.name === 'portal_requests_list'));
  } finally { await t.close(); }
});

test('an old open request of a student is closed, and its code carries nothing out; the staff\'s own proposals still work by code', async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 10 });
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ($1, 'הרב משגיח לדוגמה', $2, 'mashgiach', $3, $4)", [MASHGIACH.id, MASHGIACH.email, await hashPassword('demo-mashgiach-pass'), MASHGIACH.phone]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman'), ($1, 'group', 'arshinov')", [MASHGIACH.id]);
  const done = [];
  const routes = { 'POST /api/test/step': async ({ me, body }) => { done.push({ by: me.id, body }); return { ok: true }; } };
  const transports = demoTransports();
  const bot = botRequests({ db, cipher, transports, routes });
  try {
    const id = Number((await oldStudentRequest(db, '777')).rows[0].id);
    const r = await bot.handleReply({ userId: MASHGIACH.id, via: 'sms', text: '777' });
    assert.equal(r.handled, false);
    assert.match(r.reply, /אין יותר בקשות אישור של תלמידים דרך הבוט/);
    assert.equal((await db.query('SELECT status FROM bot_requests WHERE id = $1', [id])).rows[0].status, 'expired', 'closed, not deleted');
    assert.equal(await approvalsOf(db, 's002'), 0, 'no approval was made');
    assert.equal(transports.log.length, 0, 'nobody was told anything (not the student, not the other mashgichim)');
    // even caught at the very moment it is answered (claim), it is closed and nothing runs
    const id2 = Number((await oldStudentRequest(db, '778')).rows[0].id);
    const row = (await db.query('SELECT * FROM bot_requests WHERE id = $1', [id2])).rows[0];
    const d = await bot.decide({ ...row, root_id: row.id }, MASHGIACH.id, { via: 'sms', approve: true });
    assert.equal(d.handled, false);
    assert.equal((await db.query('SELECT status FROM bot_requests WHERE id = $1', [id2])).rows[0].status, 'expired');
    assert.equal(await approvalsOf(db, 's002'), 0);
    // the staff's own proposal: carried out by its code, in his name
    const p = await bot.createAssistant({ channel: 'sms', phone: MASHGIACH.phone, userId: MASHGIACH.id, kind: 'note', exec: { route: 'POST /api/test/step', body: { n: 1 } }, card: { title: 'בדיקה' } });
    const ok = await bot.handleReply({ userId: MASHGIACH.id, via: 'sms', text: p.code });
    assert.equal(ok.handled, true);
    assert.match(ok.reply, /^בוצע: בדיקה/);
    assert.deepEqual(done, [{ by: MASHGIACH.id, body: { n: 1 } }]);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM bot_requests WHERE origin = 'student'")).rows[0].n, 2, 'the old rows stay in the table');
  } finally { await db.close(); }
});
