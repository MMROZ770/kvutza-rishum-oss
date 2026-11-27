// Task 4.4, R1 (the parents' portal): a suspended student, and the messages to the parents.
// A. A suspended student: no access to the portal at all, with no sentence that says why, and no summaries.
//    - an account whose students are all suspended gets exactly the answer of an address that is on no card: no code is sent, the
//      answer is the same, and the work behind it is the same (the same queries, so no difference in time);
//    - an account linked to another student too sees only him; whoever is signed in already is turned back at the next opening;
//    - the old switch login.suspended is fixed off (a stored "on" is not read, saving "on" is refused);
//    - a staff member's "תצוגה כהורה" still works, and only his card says suspended: true;
//    - no summary: neither the regular one nor "שלחו לי עכשיו".
// B. Messages: every message is shown until "הבנתי" (no frequency to choose). Messages already on the live site: a "once" message
//    is not shown again to whoever saw it in an earlier sign-in, a "pinned" one closes, an "every sign-in" one closes for good.
// Demo data and invented addresses and numbers only; the portal key is a test key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { resolveViewer, phoneKey } from '../src/portal-core.mjs';
import { portalSettings, FIXED_SETTINGS } from '../src/portal-settings.mjs';
import { portalNotify, SKIP } from '../src/portal-notify.mjs';
import { portalMcpTools, portalAiTools } from '../src/portal-tools.mjs';
import { ONCE_SEEN_BEFORE } from '../src/portal-messages.mjs';
import { cacheFor } from '../src/cache.mjs';
import { slotsBetween } from '../src/schedule.mjs';

const cipher = internalCipher('4a'.repeat(32));
const PORTAL_TOKEN = 'test-portal-token-r23-access-' + 'q'.repeat(24);   // a test key only
const P1 = 'parent1@example.test';          // the father of s002 (and, here, of s005 too)
const P3 = 'parent3@example.test';          // the father of s004 only
const NOBODY = 'nobody-r23@example.test';   // on no card
const IL = '+972501234567', IL_NOBODY = '+972501234599';
const ADMIN = DEMO_USERS.admin.email;

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

async function setup({ settings = {} } = {}) {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true }, notifications: { enabled: true }, ...settings })]);
  const waSent = [], smsSent = [];
  const transports = { ...demoTransports(), sms: async (phone, text) => { smsSent.push([phone, text]); } };
  const server = createApp({ db, demo: true, cipher, transports, whatsappCode: async (phone, code) => { waSent.push([phone, code]); } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: ADMIN, password: DEMO_USERS.admin.password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const read = async res => { const type = res.headers.get('content-type') ?? ''; return { status: res.status, body: type.startsWith('application/json') ? await res.json() : await res.text() }; };
  /** a request of a staff member in the system */
  const call = async (method, path, body) => read(await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body && JSON.stringify(body) }));
  /** a request of the portal, the viewer in the headers (as the portal sends him) */
  const portal = async (path, { viewer, role = 'family', ...params } = {}) => read(await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`,
    { headers: { authorization: `Bearer ${PORTAL_TOKEN}`, ...(viewer ? { 'x-portal-viewer': encodeURIComponent(viewer), 'x-portal-role': role } : {}) } }));
  const post = async (path, body) => read(await fetch(`${base}/api/v1/portal/${path}`, { method: 'POST', headers: { authorization: `Bearer ${PORTAL_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  return { db, call, portal, post, transports, waSent, smsSent, close: async () => { server.close(); server.closeAllConnections?.(); await db.close(); } };
}
const suspend = (db, id) => db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'suspended', CURRENT_DATE - 1)", [id]);

/** the SQL of every query resolveViewer makes for this viewer (the work behind the answer) */
async function queriesOf(db, viewer, as = 'code') {
  const seen = [];
  const spy = Object.create(db);
  spy.query = (sql, params) => { seen.push(String(sql).replace(/\s+/g, ' ').trim()); return db.query(sql, params); };
  const who = await resolveViewer(spy, viewer, { as });
  return { who, seen };
}

test('A: an account whose students are all suspended gets exactly the answer of an address on no card, and no code is sent', async () => {
  const t = await setup();
  try {
    await t.db.query("UPDATE families SET father_phone = $1 WHERE id = 'fam-s004'", [IL]);
    await suspend(t.db, 's004');
    resetPortalApiCache();
    const unknown = { role: null, reason: 'unknown', message: null };
    // before a code, and for a session that is open: the same status and the same body, byte for byte
    for (const as of ['code', 'family']) {
      const [s, n] = [await t.portal('login', { viewer: P3, as }), await t.portal('login', { viewer: NOBODY, as })];
      assert.deepEqual([s.status, JSON.stringify(s.body)], [n.status, JSON.stringify(n.body)], `as=${as}: like an address on no card`);
      assert.deepEqual(s.body, unknown);
    }
    // the student himself (his own address), and the father's phone: the same
    const student = await t.portal('login', { viewer: 'student3@example.test' });
    assert.deepEqual(student.body, unknown);
    const [byPhone, noPhone] = [await t.portal('login', { viewer: IL }), await t.portal('login', { viewer: IL_NOBODY })];
    assert.deepEqual([byPhone.status, JSON.stringify(byPhone.body)], [noPhone.status, JSON.stringify(noPhone.body)]);
    // the same work behind the answer (no difference in time): the same queries, in the same order
    for (const as of ['code', 'family']) {
      const a = await queriesOf(t.db, { kind: 'email', value: P3, role: 'family' }, as);
      const b = await queriesOf(t.db, { kind: 'email', value: NOBODY, role: 'family' }, as);
      assert.equal(a.who.reason, 'suspended', 'inside, the reason stays (for the staff\'s log)');
      assert.equal(b.who.reason, 'unknown');
      assert.deepEqual(a.seen, b.seen, `as=${as}: the same queries`);
    }
    // the code by WhatsApp and SMS (the switch on): nothing goes, and the answer is that of a number on no card
    await t.db.query("INSERT INTO settings (key, value) VALUES ('whatsapp_codes', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(true)]);
    const [codeSusp, codeNobody] = [await t.post('code', { phone: IL, code: '123456' }), await t.post('code', { phone: IL_NOBODY, code: '123456' })];
    assert.deepEqual([codeSusp.status, JSON.stringify(codeSusp.body)], [codeNobody.status, JSON.stringify(codeNobody.body)]);
    assert.deepEqual(codeSusp.body, { whatsapp: { sent: false, reason: 'unknown' }, sms: { sent: false, reason: 'unknown' } });
    assert.deepEqual([t.waSent, t.smsSent], [[], []], 'no code was sent');
    // the card, the family, and "send me now": not found, as for any student who is not his
    assert.equal((await t.portal('card', { viewer: P3, id: 's004' })).status, 404);
    assert.deepEqual((await t.portal('family', { viewer: P3 })).body, { students: [] });
    assert.equal((await t.post('subscription/test', { viewer: P3, student: 's004' })).status, 404);
    // the staff's log keeps the real reason: the portal reports "denied" with the reason it was told ('unknown')
    for (const viewer of [P3, NOBODY]) assert.equal((await t.post('activity', { viewer, role: 'family', action: 'denied', detail: { reason: 'unknown' } })).status, 200);
    const reasons = (await t.db.query("SELECT viewer, detail FROM portal_activity WHERE action = 'denied' ORDER BY id")).rows.map(r => [r.viewer, (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail).reason]);
    assert.deepEqual(reasons, [[P3, 'suspended'], [NOBODY, 'unknown']]);
    const log = (await t.call('GET', '/api/portal/activity?action=denied')).body;
    assert.ok(JSON.stringify(log).includes('כניסה נדחתה: התלמיד מושהה'), 'the log says so in Hebrew');
  } finally { await t.close(); }
});

test('A: an account linked to a student who is not suspended sees only him; whoever is signed in is turned back at the next opening', async () => {
  const t = await setup();
  try {
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s005'", [P1]);
    resetPortalApiCache();
    const ids = async (path, as = 'code') => (await t.portal(path, { viewer: P1, as })).body.students.map(s => s.id).sort();
    assert.deepEqual(await ids('login'), ['s002', 's005']);
    await suspend(t.db, 's002');
    resetPortalApiCache();
    assert.deepEqual(await ids('login'), ['s005'], 'only the student who is not suspended');
    assert.deepEqual(await ids('login', 'family'), ['s005'], 'a session that is open: the same');
    assert.deepEqual(await ids('family'), ['s005']);
    assert.equal((await t.portal('card', { viewer: P1, id: 's002' })).status, 404);
    assert.equal((await t.portal('card', { viewer: P1, id: 's005' })).status, 200);
    // whoever was signed in to s005 only: his student is suspended now, so the next opening (login?as=family) has no role and no sentence
    await suspend(t.db, 's005');
    resetPortalApiCache();
    assert.deepEqual((await t.portal('login', { viewer: P1, as: 'family' })).body, { role: null, reason: 'unknown', message: null });
    assert.equal((await t.portal('card', { viewer: P1, id: 's005' })).status, 404);
  } finally { await t.close(); }
});

test('A: a suspended student counts as if he were not there: a parent whose other child is in a group closed to parents gets that group\'s answer', async () => {
  const t = await setup();
  try {
    // P1: s002 (an open group) and s003 ("בוגרי קבוצה", closed to parents by default)
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s003'", [P1]);
    resetPortalApiCache();
    const groupOff = (await t.portal('login', { viewer: P1 })).body;
    assert.deepEqual(groupOff.students.map(s => s.id), ['s002'], 'before: only the child in the open group');
    await suspend(t.db, 's002');
    resetPortalApiCache();
    const answer = (await t.portal('login', { viewer: P1 })).body;
    assert.deepEqual([answer.role, answer.reason], [null, 'group-off'], 'the closed group\'s answer, as if the suspended child were not on the card');
    assert.match(answer.message, /אינו פתוח להורים של תלמידי הקבוצה/);
    assert.equal((await resolveViewer(t.db, { kind: 'email', value: P1, role: 'family' }, { as: 'code' })).reason, 'group-off');
  } finally { await t.close(); }
});

test('A: login.suspended is no longer a choice: a stored "on" opens nothing and stays as it was, saving "on" is refused, and the staff, the portal, the assistant and the connector do not see it', async () => {
  assert.equal(FIXED_SETTINGS.login.suspended, undefined, 'not a fixed value that would be written over the stored one');
  const t = await setup({ settings: { login: { sms: true, suspended: true } } });
  try {
    await suspend(t.db, 's004');
    resetPortalApiCache();
    assert.deepEqual((await t.portal('login', { viewer: P3 })).body, { role: null, reason: 'unknown', message: null }, 'the stored "on" opens nothing');
    const saved = await t.call('POST', '/api/portal/settings', { settings: { login: { suspended: true } } });
    assert.equal(saved.status, 400);
    assert.match(saved.body.error ?? saved.body.message ?? JSON.stringify(saved.body), /קבועה/);
    // saving another setting (and "off" itself) does not write over the stored value
    const other = await t.call('POST', '/api/portal/settings', { settings: { show: { publishHour: 21 }, login: { suspended: false } } });
    assert.equal(other.status, 200);
    const stored = (await t.db.query("SELECT value FROM settings WHERE key = 'portal'")).rows[0].value;
    assert.equal((typeof stored === 'string' ? JSON.parse(stored) : stored).login.suspended, true, 'the stored value stays as it was');
    assert.equal(other.body.settings.login.suspended, undefined, 'the staff do not see it');
    assert.equal((await t.call('GET', '/api/portal/overview')).body.settings.login.suspended, undefined);
    assert.equal((await t.portal('config')).body.login.suspended, undefined, 'nor the portal');
    assert.deepEqual((await t.portal('login', { viewer: P3 })).body, { role: null, reason: 'unknown', message: null });
    // the help of the settings tools no longer offers it
    const save = portalMcpTools().find(x => x.name === 'portal_settings_save');
    assert.ok(!/login: \{[^}]*suspended/.test(save.description), 'the connector does not offer login.suspended');
    assert.match(save.description, /מושהה/, 'it says the rule instead');
  } finally { await t.close(); }
});

test('A: a staff member\'s "תצוגה כהורה" of a suspended student works, and only his card says suspended (a family\'s card has no status)', async () => {
  const t = await setup();
  try {
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s005'", [P1]);
    await suspend(t.db, 's002');
    resetPortalApiCache();
    const staff = await t.portal('card', { viewer: ADMIN, role: 'staff', id: 's002' });
    assert.equal(staff.status, 200);
    assert.equal(staff.body.suspended, true);
    assert.deepEqual([staff.body.student.status, staff.body.student.statusLabel], ['suspended', 'מושהה']);
    const staffActive = await t.portal('card', { viewer: ADMIN, role: 'staff', id: 's005' });
    assert.equal(staffActive.body.suspended, undefined, 'only a suspended student is marked');
    assert.equal(staffActive.body.student.status, 'active', 'a staff member sees the status');
    const family = await t.portal('card', { viewer: P1, id: 's005' });
    assert.equal(family.status, 200);
    assert.equal(family.body.suspended, undefined);
    assert.deepEqual([family.body.student.status, family.body.student.statusLabel], [undefined, undefined], 'no status to a family');
    assert.ok(family.body.student.name, 'the rest of the details are there');
    // "details" off: a staff member still gets "suspended" (and only that), a family nothing
    await t.call('POST', '/api/portal/settings', { settings: { show: { details: false } } });
    resetPortalApiCache();
    const off = await t.portal('card', { viewer: ADMIN, role: 'staff', id: 's002' });
    assert.deepEqual([off.body.suspended, off.body.student.status], [true, 'suspended']);
    assert.equal((await t.portal('card', { viewer: P1, id: 's005' })).body.student.status, undefined);
    // "send me now" from the staff's view: refused, the student is suspended
    const test1 = await t.post('subscription/test', { viewer: ADMIN, role: 'staff', student: 's002' });
    assert.equal(test1.status, 403);
    assert.match(JSON.stringify(test1.body), /מושהה/);
  } finally { await t.close(); }
});

test('A: no summary for a suspended student: the regular one is skipped ("התלמיד מושהה") and "שלחו לי עכשיו" is refused', async () => {
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 30 });
    await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', notifications: { enabled: true, requireApproval: false, copyToStudent: false } })]);
    await db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":1}' WHERE key = 'default_threshold'");
    const transports = demoTransports();
    let clock = new Date('2026-11-25T16:00:00Z');                       // a Wednesday, 11:00 in New York
    const notify = portalNotify({ db, cipher, transports, now: () => new Date(clock) });
    const base = await cacheFor(db).base();
    for (const s of slotsBetween(base.config, '2026-11-15', '2026-11-24')) {
      await db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1,$2,$3,$4,$5,gen_random_uuid())', ['s002', s.sederId, s.date, 'present', s.endsAt]);
    }
    const access = { id: 's002', relation: 'parent', settings: await portalSettings(db) };
    await notify.set(access, { kind: 'email', value: P1 }, { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s002', 'suspended', '2026-11-23')");
    await db.query('UPDATE portal_subscriptions SET next_at = $1', [new Date(clock.getTime() - 60_000)]);
    await notify.tick();
    const mails = transports.log.filter(m => m.channel === 'email' && /סיכום נוכחות/.test(m.subject ?? ''));
    assert.equal(mails.length, 0, 'no summary went out');
    assert.deepEqual((await db.query('SELECT status, detail FROM portal_deliveries ORDER BY id')).rows.map(r => [r.status, r.detail]), [['skipped', SKIP.suspended]]);
    await assert.rejects(notify.test(access, { kind: 'email', value: P1 }), e => e.status === 403 && /מושהה/.test(e.message), '"שלחו לי עכשיו": refused');
    assert.equal(transports.log.filter(m => m.channel === 'email' && /סיכום נוכחות/.test(m.subject ?? '')).length, 0);
  } finally { await db.close(); }
});

test('B: every message is shown until "הבנתי": a frequency that is sent is accepted and ignored, the screen and the tools have no choice', async () => {
  const t = await setup();
  try {
    const save = body => t.call('POST', '/api/portal/messages/save', body);
    const saved = await save({ title: 'קבועה כביכול', body: 'x', audience: { kind: 'students', studentIds: ['s002'] }, frequency: 'pinned' });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.frequency, 'until_dismissed');
    assert.equal((await t.db.query('SELECT frequency FROM portal_messages WHERE id = $1', [saved.body.id])).rows[0].frequency, 'until_dismissed', 'stored as until "הבנתי"');
    assert.equal((await save({ title: 'ערך לא מוכר', body: 'x', audience: { kind: 'all' }, frequency: 'whenever' })).status, 200, 'a value that is not known is ignored too, not refused');
    const card = (await t.portal('card', { viewer: P1, id: 's002', session: 'A' })).body.messages.find(m => m.id === saved.body.id);
    assert.deepEqual([card.dismissible, card.frequency], [true, 'until_dismissed']);
    // shown until "הבנתי": after it was seen, in the next sign-in too; after "הבנתי", never again
    await t.post('messages/seen', { viewer: P1, student: 's002', ids: [saved.body.id], session: 'A' });
    const shown = async session => (await t.portal('card', { viewer: P1, id: 's002', session })).body.messages.some(m => m.id === saved.body.id);
    assert.equal(await shown('B'), true);
    assert.equal((await t.post('messages/seen', { viewer: P1, student: 's002', dismiss: saved.body.id, session: 'B' })).status, 200);
    assert.deepEqual([await shown('B'), await shown('C')], [false, false]);
    // the staff's list: one way for every message
    const list = (await t.call('GET', '/api/portal/messages')).body;
    assert.ok(list.messages.every(m => m.frequency === 'until_dismissed' && m.frequencyText === 'עד שלוחצים "הבנתי"'));
    assert.deepEqual(Object.keys(list.labels.frequency), ['until_dismissed']);
    // the connector and the assistant: no frequency in the schema, and one that is sent anyway is not passed on
    const mcp = portalMcpTools().find(x => x.name === 'portal_message_save');
    assert.equal(mcp.input.properties.frequency, undefined);
    assert.match(mcp.description, /הבנתי/);
    let proposed = null;
    const routes = { 'POST /api/portal/messages/preview': async () => ({ audience: { kind: 'all' }, text: 'כל התלמידים', count: 3, missing: [] }) };
    const ai = portalAiTools({ me: { id: 'u-admin', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() }, routes, propose: (kind, action, card) => { proposed = { kind, action, card }; return { proposed: true }; } });
    const propose = ai.find(x => x.name === 'propose_portal_message');
    assert.equal(propose.input_schema.properties.frequency, undefined);
    await propose.run({ title: 'כותרת', body: 'תוכן', audience: { kind: 'all' }, frequency: 'pinned' });
    assert.equal(proposed.action.body.frequency, undefined, 'not passed on to the save');
    assert.ok(proposed.card.fields.some(([k, v]) => k === 'מוצגת' && v === 'עד שלוחצים "הבנתי"'));
  } finally { await t.close(); }
});

test('B: messages already on the live site: "once" seen before the fixed moment counts as "הבנתי", any later view waits for it (two sign-ins); "pinned" closes; "every sign-in" closes for good', async () => {
  assert.ok(ONCE_SEEN_BEFORE <= new Date(), 'the fixed moment is past, so a view made now is never read as an old one');
  const t = await setup();
  try {
    // rows as the live site holds them, written before every message waited for "הבנתי"
    const legacy = async (title, frequency, active = true) => Number((await t.db.query(`INSERT INTO portal_messages (title, body, tone, audience, who, frequency, starts_at, active, created_by)
      VALUES ($1, 'x', 'info', '{"kind":"students","studentIds":["s002"]}', '{parent,student}', $2, now() - interval '1 day', $3, 'u-admin') RETURNING id`, [title, frequency, active])).rows[0].id);
    const onceId = await legacy('פעם אחת', 'first_login'), pinnedId = await legacy('קבועה', 'pinned'), everyId = await legacy('בכל כניסה', 'every_login');
    const pausedId = await legacy('פעם אחת, מושהית', 'first_login', false);
    // before the fixed moment: P1 saw "once" (without "הבנתי"), and pressed "הבנתי" on "every sign-in"
    const before = new Date(ONCE_SEEN_BEFORE.getTime() - 3 * 86_400_000);
    await t.db.query("INSERT INTO portal_message_seen (message_id, viewer, student_id, first_session, first_seen_at, last_seen_at) VALUES ($1, $2, 's002', 'OLD', $3, $3)", [onceId, P1, before]);
    await t.db.query("INSERT INTO portal_message_seen (message_id, viewer, student_id, first_session, first_seen_at, last_seen_at, dismissed_at, dismissed_session) VALUES ($1, $2, 's002', 'OLD', $3, $3, $3, 'OLD')", [everyId, P1, before]);
    const shown = async (viewer, session) => (await t.portal('card', { viewer, id: 's002', session })).body.messages;
    const has = async (viewer, session, id) => (await shown(viewer, session)).some(m => m.id === id);
    const seen = (viewer, ids, session) => t.post('messages/seen', { viewer, student: 's002', ids, session });
    const dismiss = (viewer, id, session) => t.post('messages/seen', { viewer, student: 's002', dismiss: id, session });
    const p1 = await shown(P1, 'NEW');
    assert.ok(!p1.some(m => m.id === onceId), '"once" that he saw before the fixed moment counts as "הבנתי"');
    assert.ok(!p1.some(m => m.id === everyId), '"every sign-in" that he closed is closed for good');
    const pinned = p1.find(m => m.id === pinnedId);
    assert.deepEqual([pinned.dismissible, pinned.frequency], [true, 'until_dismissed'], '"pinned" can be closed');
    assert.equal((await dismiss(P1, pinnedId, 'NEW')).status, 200);
    assert.equal(await has(P1, 'NEXT', pinnedId), false);
    // the student (9295551001) sees them only now: every one waits for "הבנתי", in his first sign-in and in the next one
    const st = await shown('9295551001', 'S1');
    assert.deepEqual([onceId, pinnedId, everyId].map(id => st.find(m => m.id === id)?.dismissible), [true, true, true]);
    await seen('9295551001', [onceId, pinnedId, everyId], 'S1');
    for (const id of [onceId, pinnedId, everyId]) {
      assert.equal(await has('9295551001', 'S1', id), true, `${id}: in the sign-in where he saw it`);
      assert.equal(await has('9295551001', 'S2', id), true, `${id}: in the next sign-in too, until "הבנתי"`);
    }
    assert.equal((await dismiss('9295551001', onceId, 'S2')).status, 200);
    assert.deepEqual([await has('9295551001', 'S2', onceId), await has('9295551001', 'S3', onceId)], [false, false]);
    // an edit keeps the stored value: whoever saw the old "once" before the moment does not get it back
    assert.equal((await t.call('POST', '/api/portal/messages/save', { id: onceId, title: 'פעם אחת (תוקן)', frequency: 'until_dismissed' })).status, 200);
    assert.equal((await t.db.query('SELECT frequency FROM portal_messages WHERE id = $1', [onceId])).rows[0].frequency, 'first_login');
    assert.equal(await has(P1, 'LATER', onceId), false);
    // "להציג שוב לכולם": everyone sees it again, now until "הבנתי" (P1 too, across two sign-ins)
    assert.equal((await t.call('POST', '/api/portal/messages/reshow', { id: onceId })).status, 200);
    await seen(P1, [onceId], 'R1');
    assert.deepEqual([await has(P1, 'R1', onceId), await has(P1, 'R2', onceId)], [true, true]);
    assert.equal((await dismiss(P1, onceId, 'R2')).status, 200);
    assert.equal(await has(P1, 'R3', onceId), false);
    // a paused "once" switched on now: seen in one sign-in, still there in the next until "הבנתי"
    assert.equal((await t.call('POST', '/api/portal/messages/save', { id: pausedId, active: true })).status, 200);
    assert.equal(await has(P1, 'A1', pausedId), true);
    await seen(P1, [pausedId], 'A1');
    assert.equal(await has(P1, 'A2', pausedId), true, 'switched on later: until "הבנתי", in the next sign-in too');
    // the staff's list shows them all as until "הבנתי"
    const list = (await t.call('GET', '/api/portal/messages')).body.messages.filter(m => [onceId, pinnedId, everyId, pausedId].includes(m.id));
    assert.ok(list.length === 4 && list.every(m => m.frequency === 'until_dismissed'));
  } finally { await t.close(); }
});
