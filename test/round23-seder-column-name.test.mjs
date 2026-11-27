// The live bug of 2026-11-25: two test sedarim were counted inside חסידות ערב (countsAs = its id), sorted after it, and from then
// on the column of חסידות ערב was called "בדיקה טכנית 1" (the last of them) until they were turned off.
// The rule now (public/shared/summary-columns.mjs): a summary column is named after its main seder only, whatever the order, the
// times or the active state of the sedarim counted in it. Checked in the student card, /api/v1, the parents' card and its PDF,
// the assistant and MCP; a seder counted inside another sorted before the main one, and one after it, both active.
// Also the tool that was missing: a change to one seder through the screen's route (seder_update, propose_seder_update).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import PDFDocument from 'pdfkit';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { localDate } from '../src/schedule.mjs';
import { buildAttendance } from '../src/portal-card.mjs';
import { attendancePdf } from '../src/portal-pdf.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { staffRoutes } from '../src/staff.mjs';
import { sederRulesRoutes, sederRuleAiTools, sederRuleMcpTools, sederUpdatePlan } from '../src/seder-rules.mjs';
import { summaryColumns, columnIdOf, columnLabels, isMainSeder } from '../public/shared/summary-columns.mjs';

const cipher = internalCipher('d4'.repeat(32));
// the demo's columns: נגלה מוצ"ש counts in נגלה אחה"צ; the two sedarim of this test count in חסידות ערב
const MAIN = [['chb', 'חסידות בוקר', 'ח״ב'], ['nb', 'נגלה בוקר', 'נ״ב'], ['na', 'נגלה אחה"צ', 'נ״א'], ['che', 'חסידות ערב', 'ח״ע']];
const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6];

test('the rule: a column is its main seder, named after it, whatever comes before or after it, active or not', () => {
  const sedarim = [
    { id: 'early', name: 'ניסוי מוקדם', short_name: 'נס1', sort_order: 1, summary_bucket: 'che', is_active: true },
    { id: 'che', name: 'חסידות ערב', short_name: 'ח״ע', sort_order: 2, summary_bucket: null, is_active: true },
    { id: 'late', name: 'ניסוי מאוחר', short_name: 'נס2', sort_order: 3, summary_bucket: 'che', is_active: true },
    { id: 'off', name: 'כבוי', short_name: null, sort_order: 4, summary_bucket: 'che', is_active: false },
    { id: 'self', name: 'עצמאי', short_name: null, sort_order: 5, summary_bucket: 'self' },            // pointing at itself: its own column
    { id: 'once', name: 'כינוס', sort_order: 6, summary_bucket: null, is_one_time: true },             // a one-time seder: no column
  ];
  assert.deepEqual(summaryColumns(sedarim), [{ id: 'che', name: 'חסידות ערב', shortName: 'ח״ע' }, { id: 'self', name: 'עצמאי', shortName: 'עצמאי' }]);
  assert.deepEqual(sedarim.map(columnIdOf), ['che', 'che', 'che', 'che', 'self', 'once']);
  assert.deepEqual(sedarim.filter(isMainSeder).map(s => s.id), ['che', 'self', 'once']);
  // the order of the rows does not matter: sorted by sort_order
  assert.deepEqual(summaryColumns([...sedarim].reverse()).map(c => c.name), ['חסידות ערב', 'עצמאי']);
  const labels = columnLabels(summaryColumns(sedarim));
  assert.deepEqual(labels.get('che'), { name: 'חסידות ערב', shortName: 'ח״ע' });
  assert.equal(labels.get('early'), undefined, 'a seder counted in another has no label of its own');
});

/** the demo, with two sedarim counted in חסידות ערב: one sorted before it, one after it, both active, every day of the week */
async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 9 });
  // a seder is "held" with one present student (three students in a group here), so the summaries have numbers
  await db.query("UPDATE settings SET value = $1 WHERE key = 'default_threshold'", [JSON.stringify({ kind: 'count', value: 1 })]);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  assert.equal((await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password })).status, 200);
  const add = async (name, short, after, starts, ends) => {
    const r = await call('POST', '/api/settings/save', { newSeder: { name, short_name: short, after, countsAs: 'che', active_from: '2026-10-12',
      schedule: ALL_WEEK.map(weekday => ({ weekday, starts_at: starts, ends_at: ends })) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (await db.query('SELECT id FROM sedarim WHERE name = $1', [name])).rows[0].id;
  };
  const early = await add('ניסוי מוקדם', 'נס1', 'na', '19:10', '19:50');   // sorted before חסידות ערב
  const late = await add('ניסוי מאוחר', 'נס2', 'che', '21:35', '21:55');   // sorted after it (the live case)
  // marks in the three sedarim of the column on the days so far (and in נגלה אחה"צ), so every summary has numbers
  const today = localDate();
  for (const [seder, status] of [['che', 'present'], [early, 'absent'], [late, 'present'], ['na', 'present']]) {
    await db.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id)
      SELECT s.id, $1, d::date, $2, now(), gen_random_uuid() FROM students s, generate_series('2026-11-01'::date, $3::date - 1, interval '1 day') d`, [seder, status, today]);
  }
  // the API (a client with the attendance scope) and the MCP connector (a personal key)
  const key = (await call('POST', '/api/integrations/clients/create', { name: 'שם העמודה', scopes: ['students', 'attendance'] })).body.token;
  const v1 = async (path, params = {}) => { const r = await fetch(`${base}${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${key}` } }); assert.equal(r.status, 200, path); return r.json(); };
  const token = (await call('POST', '/api/mcp/token', { name: 'column-name' })).body.token;
  const mcpRaw = async (name, args) => {
    const r = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return (await r.json()).result;
  };
  const mcp = async (name, args) => { const out = await mcpRaw(name, args); assert.equal(out.isError, false, JSON.stringify(out)); return out.structuredContent; };
  return { db, base, call, v1, mcp, mcpRaw, early, late, today, close: async () => { server.close(); await db.close(); } };
}

const mainNames = MAIN.map(([, name]) => name);
const mainColumns = MAIN.map(([id, name, shortName]) => ({ id, name, shortName }));

test('a seder counted in another never names the column: the student card, /api/v1, the parents\' card and PDF, the assistant, MCP', async () => {
  const t = await setup();
  try {
    // the slots really hold both sedarim of the column, before and after חסידות ערב (what used to name it)
    const card = (await t.call('GET', '/api/student?id=s002')).body;
    const cheDay = card.slots.filter(sl => sl.sederId === 'che').at(-1).date;      // the last day חסידות ערב was held (Sunday to Thursday)
    assert.deepEqual(card.slots.filter(sl => sl.date === cheDay && sl.bucket === 'che').map(sl => sl.name), ['ניסוי מוקדם', 'חסידות ערב', 'ניסוי מאוחר']);
    // the student card: the columns and the summary by column
    assert.deepEqual(card.buckets, mainColumns, 'the student card\'s columns');
    assert.deepEqual(Object.keys(card.attendance.byBucket), MAIN.map(([id]) => id));
    assert.equal(card.attendance.byBucket.che.denominator > 0, true);
    // the attendance report (the screen) and the students list with percentages
    assert.deepEqual((await t.call('GET', `/api/attendance?from=2026-11-01&to=${t.today}`)).body.buckets, mainColumns, 'the attendance report');
    assert.deepEqual((await t.call('GET', '/api/students?att=1')).body.buckets, mainColumns, 'the students list');
    // /api/v1: the summary, one student, the grid, and the sedarim (countedIn = the main seder)
    assert.deepEqual((await t.v1('/api/v1/attendance/summary')).sedarim, mainColumns, '/api/v1/attendance/summary');
    const one = await t.v1('/api/v1/attendance/student', { id: 's002' });
    assert.deepEqual(one.sedarim, mainColumns, '/api/v1/attendance/student');
    assert.deepEqual(Object.keys(one.bySeder), MAIN.map(([id]) => id));
    assert.deepEqual((await t.v1('/api/v1/attendance/grid', { from: '2026-11-01', to: t.today })).sedarim, mainColumns, '/api/v1/attendance/grid');
    const list = (await t.v1('/api/v1/sedarim')).sedarim;
    assert.deepEqual(list.filter(s => [t.early, 'che', t.late].includes(s.id)).map(s => [s.name, s.countedIn]), [['ניסוי מוקדם', 'che'], ['חסידות ערב', 'che'], ['ניסוי מאוחר', 'che']]);
    // the parents' card (what the portal reads through the API) and its PDF: tiles and table heads
    const attendance = await buildAttendance(t.db, 's002', { today: t.today, publishHour: null });
    assert.deepEqual(attendance.sedarim, mainColumns, 'the parents\' card');
    // what the PDF draws, and whether in bold: the column heads of both tables and the names in the summary by seder are bold
    const drawn = [], heads = [];
    const { text } = PDFDocument.prototype;
    PDFDocument.prototype.text = function (s, x, y, o) { drawn.push(String(s)); if (o?.stroke && o?.fill) heads.push(String(s)); return text.call(this, s, x, y, o); };
    try {
      const pdf = await attendancePdf({ student: { name: 'תלמיד לבדיקה', group: 'קבוצה' }, kind: 'custom', period: { from: attendance.from, to: attendance.to, title: 'בדיקה' }, attendance, paper: 'a4', generatedAt: new Date() });
      assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
    } finally { PDFDocument.prototype.text = text; }
    assert.ok(heads.includes('ערב') && heads.includes('חסידות'), 'the PDF names the column חסידות ערב, in its heads and its summary');
    assert.ok(!heads.some(w => w.includes('ניסוי')), `the column heads and the summary cells never name a seder counted in a column: ${heads.filter(w => w.includes('ניסוי')).join(' ')}`);
    // the legend names a seder counted in another only when it is of מוצאי שבת (plan 4.4 R2): the test sedarim of the whole week, never
    assert.ok(!drawn.some(w => w.includes('ניסוי')), `no item in the legend for a seder that is not of מוצאי שבת: ${drawn.filter(w => w.includes('ניסוי')).join(' ')}`);
    // MCP: the student file (this one named the column after the last slot) and the attendance report
    const file = await t.mcp('student_get', { id: 's002' });
    assert.deepEqual(file.attendance.bySeder.map(x => x.seder), mainNames, 'MCP student_get');
    const report = await t.mcp('attendance_report', { from: '2026-11-01', to: t.today });
    assert.deepEqual(Object.keys(report.students[0].bySeder), mainNames, 'MCP attendance_report');
    // the assistant: the student file and the overview of several students
    const me = await loadPrincipal(t.db, 'u-admin');
    const tools = Object.fromEntries(assistantToolset({ db: t.db, cipher, me, touched: new Set(), propose: null }).map(x => [x.name, x]));
    assert.deepEqual(Object.keys((await tools.get_student_file.run({ student_id: 's002', sections: ['attendance'] })).attendance.bySeder), mainNames, 'the assistant\'s student file');
    assert.deepEqual(Object.keys((await tools.students_overview.run({ student_ids: ['s002'] })).students[0].bySeder), MAIN.map(([, , short]) => short), 'the assistant\'s overview (short names)');
  } finally { await t.close(); }
});

test('seder_update (MCP): the screen\'s route and permission; only what was sent changes; the rules of "נספר בסיכום" hold', async () => {
  const t = await setup();
  try {
    // a late-minutes value set on the screen, which the route would reset if the tool did not send it back
    const s0 = (await t.call('GET', '/api/settings')).body.sedarim.find(s => s.id === t.late);
    assert.equal((await t.call('POST', '/api/settings/save', { sedarim: [{ id: t.late, short_name: s0.short_name, late_after_minutes: 7, active_from: s0.active_from, active_until: '2027-06-30', is_active: true }] })).status, 200);
    const row = async id => (await t.db.query('SELECT name, short_name, summary_bucket, is_active, late_after_minutes, active_from::text AS f, active_until::text AS u, active_season FROM sedarim WHERE id = $1', [id])).rows[0];
    const week = async id => (await t.db.query('SELECT weekday, starts_at::text AS s, ends_at::text AS e FROM seder_schedules WHERE seder_id = $1 ORDER BY weekday', [id])).rows.map(r => `${r.weekday} ${r.s.slice(0, 5)}-${r.e.slice(0, 5)}`);
    // turn it off (the live morning): nothing else changes
    const before = await row(t.late), weekBefore = await week(t.late);
    assert.equal(before.late_after_minutes, 7);
    const off = await t.mcp('seder_update', { sederId: t.late, is_active: false });
    assert.deepEqual(off, { ok: true, seder: 'ניסוי מאוחר', changes: [{ field: 'מצב', before: 'פעיל', after: 'כבוי' }] });
    assert.deepEqual(await row(t.late), { ...before, is_active: false });
    assert.deepEqual(await week(t.late), weekBefore);
    // name, short name, the whole week (Sunday and Monday only), no end date, a column of its own, on again
    const r = await t.mcp('seder_update', { sederId: t.late, name: 'שיעור לילה', short_name: 'ש״ל', is_active: true, active_until: null, countsAs: 'own',
      schedule: [{ weekday: 0, starts_at: '21:35', ends_at: '22:05' }, { weekday: 1, starts_at: '21:35', ends_at: '21:55' }] });
    assert.deepEqual(r.changes.map(c => c.field), ['שם', 'קיצור', 'פעיל עד תאריך', 'מצב', 'בסיכומים', 'ימים ושעות']);
    assert.deepEqual(r.changes.find(c => c.field === 'בסיכומים'), { field: 'בסיכומים', before: 'בתוך חסידות ערב', after: 'עמודה משלו' });
    assert.deepEqual(await row(t.late), { ...before, name: 'שיעור לילה', short_name: 'ש״ל', summary_bucket: null, u: null });
    assert.deepEqual(await week(t.late), ['0 21:35-22:05', '1 21:35-21:55']);
    // with a column of its own it is a summary column, named after itself
    assert.ok((await t.call('GET', '/api/student?id=s002')).body.buckets.some(b => b.id === t.late && b.name === 'שיעור לילה' && b.shortName === 'ש״ל'));
    // refused, and nothing changes: inside a seder that counts in another; חסידות ערב inside another while a seder counts in it;
    // inside itself; nothing to change; an empty week
    const refused = async (args, pattern) => {
      const out = await t.mcpRaw('seder_update', args);
      assert.equal(out.isError, true, JSON.stringify(out));
      assert.match(out.content.map(c => c.text).join(' '), pattern);
    };
    const cheBefore = await row('che'), earlyBefore = await row(t.early);
    await refused({ sederId: t.early, countsAs: 'nm' }, /עמודה משלו/);
    await refused({ sederId: 'che', countsAs: 'na' }, /מצורפים סדרים אחרים/);
    await refused({ sederId: 'che', countsAs: 'che' }, /בתוך עצמו/);
    await refused({ sederId: 'che', name: 'חסידות ערב' }, /אין שינוי/);
    await refused({ sederId: 'che', schedule: [] }, /לפחות יום אחד/);
    await refused({ sederId: 'nope', is_active: false }, /לא נמצא/);
    assert.deepEqual([await row('che'), await row(t.early)], [cheBefore, earlyBefore]);
    // the permission is the screen's: settings.manage, a write tool; a registrar is refused by the route
    const tool = sederRuleMcpTools().find(x => x.name === 'seder_update');
    assert.deepEqual([tool.perm, tool.write], ['settings.manage', true]);
    const registrar = await loadPrincipal(t.db, 'u-registrar');
    const routes = staffRoutes({ db: t.db });
    const api = me => ({ call: (key, { body = {} } = {}) => routes[key]({ me, url: new URL(`http://local${key.split(' ')[1]}`), body }) });
    await assert.rejects(tool.run({ sederId: t.early, is_active: false }, api(registrar)), e => e.status === 403);
    assert.equal((await row(t.early)).is_active, true);
  } finally { await t.close(); }
});

test('propose_seder_update (assistant): a card with before and after, checked by the route before it is shown, saved only on approval', async () => {
  const t = await setup();
  try {
    const now = () => new Date();
    const routes = { ...staffRoutes({ db: t.db, now }), ...sederRulesRoutes({ db: t.db, now }) };
    const admin = await loadPrincipal(t.db, 'u-admin');
    let made = null;
    const propose = async (kind, exec, card) => { made = { kind, exec, card }; return { waiting_for_user: true }; };
    const tool = sederRuleAiTools({ me: admin, propose, routes }).find(x => x.name === 'propose_seder_update');
    const active = async id => (await t.db.query('SELECT is_active FROM sedarim WHERE id = $1', [id])).rows[0].is_active;
    // by name, as the user writes it
    await tool.run({ seder: 'ניסוי מוקדם', active: false, counts_as: 'עמודה משלו' });
    assert.equal(made.exec.route, 'POST /api/settings/save');
    assert.equal(made.card.alwaysConfirm, true);
    assert.deepEqual(made.card.fields, [['מצב', 'פעיל ← כבוי'], ['בסיכומים', 'בתוך חסידות ערב ← עמודה משלו']]);
    assert.equal(made.card.to, 'ניסוי מוקדם');
    assert.equal(made.exec.body.dryRun, undefined, 'the card saves for real');
    assert.equal(await active(t.early), true, 'nothing saved before the card is approved');
    await routes[made.exec.route]({ me: admin, body: made.exec.body });                 // "מאשר ושומר"
    assert.equal(await active(t.early), false);
    assert.equal((await t.db.query('SELECT summary_bucket FROM sedarim WHERE id = $1', [t.early])).rows[0].summary_bucket, null);
    // a week that clashes with a time rule is refused before the card (the route's dry run), and nothing is saved
    assert.equal((await routes['POST /api/settings/seder-rules/save']({ me: admin, body: { sederId: t.late, startsAt: '21:45' } })).rule.sederId, t.late);
    made = null;
    await assert.rejects(tool.run({ seder: 'ניסוי מאוחר', schedule: [{ weekday: 0, starts_at: '21:00', ends_at: '21:40' }] }), /הסדרים לא נשמרו/);
    assert.equal(made, null, 'no card');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM seder_schedules WHERE seder_id = $1', [t.late])).rows[0].n, 7);
    // a seder counted in another is offered by name too; a registrar has no such tool
    await tool.run({ seder: 'חסידות ערב', short_name: 'חס״ע' });
    assert.deepEqual(made.card.fields, [['קיצור', 'ח״ע ← חס״ע']]);
    assert.deepEqual(sederRuleAiTools({ me: await loadPrincipal(t.db, 'u-registrar'), propose, routes }).map(x => x.name), []);
    // the plan alone: only what was sent goes, and the fields the route always writes are sent as they are
    const settings = await routes['GET /api/settings']({ me: admin });
    const plan = sederUpdatePlan(settings, 'che', { shortName: 'חס״ע' });
    const che = settings.sedarim.find(s => s.id === 'che');
    assert.deepEqual(plan.body, { sedarim: [{ id: 'che', active_from: che.active_from, active_until: che.active_until, is_active: true, late_after_minutes: che.late_after_minutes ?? null, short_name: 'חס״ע' }] });
  } finally { await t.close(); }
});
