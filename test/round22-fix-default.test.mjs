// "תיקון רישום" opens on the seder held now; when none is, on the last one that ended, even yesterday's (docs/decisions.md, 24.11).
// The rule is one function on the server (fixDefaultSlot, src/schedule.mjs), which the dialog reads from GET /api/attendance/fix-default.
// Live incident (Tuesday, י״ד כסלו, 8:52, inside חסידות בוקר 07:30-09:00): the dialog opened on חסידות ערב of the same day,
// because the day's list carries no seder times and every seder looked as if it had started.
// The same rule in the assistant (propose_attendance_fix without a date or a seder, with a card that shows them) and in MCP
// (attendance_fix_default; attendance_set still takes them explicitly). Today's sedarim in the day's list carry their start time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { loadScheduleConfig, loadPrincipal } from '../src/store.mjs';
import { zonedTime, fixDefaultSlot } from '../src/schedule.mjs';
import { staffRoutes } from '../src/staff.mjs';
import { assistantToolset } from '../src/ai.mjs';

// the demo's schedule (src/seed-demo.mjs): Sunday to Thursday חסידות בוקר 07:30-09:00, נגלה בוקר 11:30-14:15, נגלה אחה"צ 15:30-19:00,
// חסידות ערב 20:00-21:30; Friday חסידות בוקר 08:00-09:00; Saturday night נגלה מוצ"ש 19:30-21:30 (from 21 November 2026)
const FRI0 = '2026-11-13', SAT0 = '2026-11-14', SUN0 = '2026-11-15';
const FRI = '2026-11-20', SAT = '2026-11-21', SUN = '2026-11-22', MON = '2026-11-23', TUE = '2026-11-24', FRI2 = '2026-11-27';
const ny = (iso, hhmm) => zonedTime(iso, hhmm);

async function demoConfig() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 6 });
  return { db, config: await loadScheduleConfig(db) };
}
const pick = (config, at) => { const s = fixDefaultSlot(config, at); return s && [s.date, s.sederId, s.running]; };

test('fixDefaultSlot: inside a seder, between sedarim, after the last and before the first of the day', async () => {
  const { db, config } = await demoConfig();
  try {
    assert.deepEqual(pick(config, ny(TUE, '08:52')), [TUE, 'chb', true], 'Tuesday 8:52 → חסידות בוקר (the live incident)');
    assert.deepEqual(pick(config, ny(TUE, '07:30')), [TUE, 'chb', true], 'the first minute of the seder');
    assert.deepEqual(pick(config, ny(TUE, '09:00')), [TUE, 'chb', false], 'the end of the seder: the last that ended');
    assert.deepEqual(pick(config, ny(TUE, '10:00')), [TUE, 'chb', false], 'between sedarim → חסידות בוקר that ended');
    assert.deepEqual(pick(config, ny(TUE, '12:00')), [TUE, 'nb', true]);
    assert.deepEqual(pick(config, ny(TUE, '15:00')), [TUE, 'nb', false]);
    assert.deepEqual(pick(config, ny(TUE, '19:30')), [TUE, 'na', false]);
    assert.deepEqual(pick(config, ny(TUE, '21:00')), [TUE, 'che', true]);
    assert.deepEqual(pick(config, ny(TUE, '22:00')), [TUE, 'che', false], 'after the last → חסידות ערב');
    assert.deepEqual(pick(config, ny(TUE, '23:59')), [TUE, 'che', false]);
    assert.deepEqual(pick(config, ny(TUE, '06:00')), [MON, 'che', false], 'before the first of the day → yesterday\'s חסידות ערב');
    assert.deepEqual(pick(config, ny(TUE, '00:30')), [MON, 'che', false], 'after midnight (New York) it is still yesterday\'s');
  } finally { await db.close(); }
});

test('fixDefaultSlot: Friday, Shabbat and Saturday night (each date by its own weekday\'s schedule)', async () => {
  const { db, config } = await demoConfig();
  try {
    assert.deepEqual(pick(config, ny(FRI2, '08:30')), [FRI2, 'chb', true], 'Friday: חסידות בוקר at its Friday hours');
    assert.deepEqual(pick(config, ny(FRI2, '07:45')), ['2026-11-26', 'che', false], 'Friday 07:45: Friday\'s seder starts at 8:00, not 7:30');
    assert.deepEqual(pick(config, ny(FRI2, '22:00')), [FRI2, 'chb', false], 'Friday night: no חסידות ערב on Friday');
    assert.deepEqual(pick(config, ny(SAT, '12:00')), [FRI, 'chb', false], 'Shabbat day → Friday\'s חסידות בוקר');
    assert.deepEqual(pick(config, ny(SAT, '20:00')), [SAT, 'nm', true], 'Saturday night: נגלה מוצ"ש');
    assert.deepEqual(pick(config, ny(SAT, '23:00')), [SAT, 'nm', false]);
    assert.deepEqual(pick(config, ny(SUN, '06:00')), [SAT, 'nm', false], 'Sunday before the first seder → נגלה מוצ"ש of Saturday');
    assert.deepEqual(pick(config, ny(SUN, '08:00')), [SUN, 'chb', true]);
    // before נגלה מוצ"ש is in season (active from 21 November) Saturday has no seder, so Sunday morning goes back to Friday
    assert.deepEqual(pick(config, ny(SAT0, '20:00')), [FRI0, 'chb', false]);
    assert.deepEqual(pick(config, ny(SUN0, '06:00')), [FRI0, 'chb', false]);
  } finally { await db.close(); }
});

test('fixDefaultSlot: a seder cancelled that day is not held; a new time that day counts; daylight saving time', async () => {
  const { db } = await demoConfig();
  try {
    await db.query("INSERT INTO seder_day_overrides (seder_id, on_date, cancelled) VALUES ('chb', $1, true)", [TUE]);
    await db.query("INSERT INTO seder_day_overrides (seder_id, on_date, starts_at, ends_at) VALUES ('nb', $1, '10:00', '12:00')", [TUE]);
    let config = await loadScheduleConfig(db);
    assert.deepEqual(pick(config, ny(TUE, '08:52')), [MON, 'che', false], 'חסידות בוקר cancelled: the last seder held is yesterday\'s');
    assert.deepEqual(pick(config, ny(TUE, '10:30')), [TUE, 'nb', true], 'נגלה בוקר moved to 10:00 that day');
    assert.deepEqual(pick(config, ny(TUE, '12:30')), [TUE, 'nb', false]);
    // a cancellation for one group only: the seder is still held for the others, and skipped for that group's student
    await db.query("UPDATE seder_day_overrides SET group_id = 'friedman' WHERE seder_id = 'chb' AND on_date = $1", [TUE]);
    config = await loadScheduleConfig(db);
    assert.deepEqual(pick(config, ny(TUE, '08:52')), [TUE, 'chb', true]);
    const forGroup = groupId => { const s = fixDefaultSlot(config, ny(TUE, '08:52'), { groupId }); return [s.date, s.sederId]; };
    assert.deepEqual(forGroup('friedman'), [MON, 'che'], 'cancelled for his group: the last seder held for him');
    assert.deepEqual(forGroup('arshinov'), [TUE, 'chb']);
    // summer clock (UTC-4): Wednesday 16 June 2027
    assert.deepEqual(pick(config, ny('2027-06-16', '08:52')), ['2027-06-16', 'chb', true]);
    assert.deepEqual(pick(config, ny('2027-06-16', '06:00')), ['2027-06-15', 'che', false]);
    // nothing within the week looked at (a long vacation): no answer, the dialog falls back to today
    assert.equal(fixDefaultSlot({ ...config, schedules: [] }, ny(TUE, '08:52')), null);
  } finally { await db.close(); }
});

async function setup(at, prepare = null) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  await prepare?.(db);
  let clock = at;
  const server = createApp({ db, demo: true, cipher: internalCipher('ab'.repeat(32)), transports: demoTransports(), now: () => clock }).listen(0, '127.0.0.1');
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
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  // an MCP connection, as Claude makes it (test/mcp.test.mjs): register, the signed-in user approves, the code becomes a key
  const mcpKey = async who => {
    const outside = async (path, { body, form, token } = {}) => {
      const res = await fetch(base + path, { method: 'POST', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : new URLSearchParams(form).toString() });
      return res.json();
    };
    const redirect = 'https://claude.ai/api/mcp/auth_callback';
    const client = await outside('/oauth/register', { body: { client_name: 'Claude', redirect_uris: [redirect] } });
    const verifier = randomBytes(32).toString('base64url');
    const approve = await call('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'x' }, who);
    const code = new URL(approve.body.redirect).searchParams.get('code');
    const { access_token: token } = await outside('/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: redirect, code_verifier: verifier } });
    let id = 0;
    return async (name, args = {}) => {
      const r = await outside('/mcp', { token, body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } } });
      return { ...r.result, data: r.result?.structuredContent ?? null, error: r.error };
    };
  };
  return { db, call, login, mcpKey, setNow: d => { clock = d; }, now: () => clock, close: async () => { server.close(); await db.close(); } };
}

// s001 is in קבוצת הרב פרידמן, s002 in קבוצת הרב ארשינוב (src/seed-demo.mjs); חסידות בוקר of Tuesday cancelled for פרידמן only
const cancelForFriedman = db => db.query("INSERT INTO seder_day_overrides (seder_id, on_date, cancelled, group_id) VALUES ('chb', $1, true, 'friedman')", [TUE]);

test('GET /api/attendance/fix-default: the server\'s clock, the seder is one of that day\'s list, and who may ask', async () => {
  const t = await setup(ny(TUE, '08:52'));
  try {
    assert.equal((await t.call('GET', '/api/attendance/fix-default')).status, 401);
    await t.login('admin'); await t.login('registrar');
    assert.equal((await t.call('GET', '/api/attendance/fix-default', null, 'registrar')).status, 403, 'a registrar does not fix past sedarim');
    const cases = [[TUE, '08:52', TUE, 'chb', true], [TUE, '10:00', TUE, 'chb', false], [TUE, '22:00', TUE, 'che', false], [TUE, '06:00', MON, 'che', false],
      [SUN, '06:00', SAT, 'nm', false], [SAT, '12:00', FRI, 'chb', false]];
    for (const [d, hm, date, sederId, running] of cases) {
      t.setNow(ny(d, hm));
      const r = await t.call('GET', '/api/attendance/fix-default', null, 'admin');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.body.date, r.body.sederId, r.body.running], [date, sederId, running], `${d} ${hm}`);
      const day = await t.call('GET', `/api/attendance?from=${date}&to=${date}`, null, 'admin');
      assert.ok(day.body.slots.some(s => s.sederId === sederId), `${sederId} is in the list of ${date} that the dialog loads`);
      assert.equal(r.body.name, day.body.slots.find(s => s.sederId === sederId).name);
    }
  } finally { await t.close(); }
});

test('GET /api/attendance/fix-default?studentId=: a seder cancelled for his group is skipped, a student out of reach is 404, &day=1 brings his day', async () => {
  const t = await setup(ny(TUE, '08:52'), cancelForFriedman);
  try {
    await t.login('admin');
    const ask = async q => (await t.call('GET', `/api/attendance/fix-default${q}`, null, 'admin'));
    assert.deepEqual([(await ask('')).body.date, (await ask('')).body.sederId], [TUE, 'chb'], 'without a student: as before');
    let r = await ask('?studentId=s001');
    assert.deepEqual([r.body.date, r.body.sederId, r.body.running], [MON, 'che', false], 'פרידמן: חסידות בוקר is cancelled for him');
    assert.equal(r.body.day, undefined, 'the day only when asked for');
    r = await ask('?studentId=s002');
    assert.deepEqual([r.body.date, r.body.sederId, r.body.running], [TUE, 'chb', true]);
    assert.equal((await ask('?studentId=nobody')).status, 404);
    // the dialog's one request: the opening seder and that day's list of the student (yesterday's here)
    r = await ask('?studentId=s001&day=1');
    assert.equal(r.body.day.date, MON);
    assert.deepEqual(r.body.day.students.map(s => s.id), ['s001']);
    assert.ok(r.body.day.slots.some(s => s.sederId === 'che' && s.date === MON));
    assert.equal(typeof r.body.day.students[0].cells, 'string', 'the same shape as GET /api/attendance');
    assert.ok(r.body.day.slots.every(s => !s.startsAt), 'yesterday\'s sedarim carry no start time');
  } finally { await t.close(); }
});

test('the day\'s list: only today\'s sedarim (by the server\'s clock) carry their start time', async () => {
  const t = await setup(ny(TUE, '08:52'));
  try {
    await t.login('admin');
    const r = await t.call('GET', `/api/attendance?from=${MON}&to=${TUE}`, null, 'admin');
    const today = r.body.slots.filter(s => s.date === TUE), before = r.body.slots.filter(s => s.date === MON);
    assert.ok(today.length && today.every(s => Date.parse(s.startsAt) === ny(TUE, { chb: '07:30', nb: '11:30', na: '15:30', che: '20:00' }[s.sederId]).getTime()), JSON.stringify(today));
    assert.ok(before.length && before.every(s => !('startsAt' in s)));
    const ranges = await t.call('GET', `/api/attendance?ranges=${MON}:${MON},${TUE}:${TUE}`, null, 'admin');
    assert.ok(ranges.body.slots.filter(s => s.date === TUE).every(s => s.startsAt) && ranges.body.slots.filter(s => s.date === MON).every(s => !s.startsAt));
  } finally { await t.close(); }
});

test('the assistant: propose_attendance_fix without a date or a seder takes the dialog\'s rule (with the student\'s group), and the card says which', async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  await cancelForFriedman(db);
  let clock = ny(TUE, '08:52');
  try {
    const me = await loadPrincipal(db, 'u-admin');
    let made = null;
    const tools = assistantToolset({ db, cipher: null, me, touched: new Set(), routes: staffRoutes({ db, now: () => clock }), propose: async (kind, exec, card) => { made = { kind, exec, card }; return { ok: true }; } });
    const fix = tools.find(x => x.name === 'propose_attendance_fix');
    assert.deepEqual(fix.input_schema.required, ['student_id', 'status']);
    const field = name => made.card.fields.find(f => f[0] === name)[1];
    await fix.run({ student_id: 's002', status: 'absent' });
    assert.deepEqual([made.exec.body.date, made.exec.body.sederId], [TUE, 'chb'], 'inside חסידות בוקר');
    assert.equal(field('סדר'), 'חסידות בוקר (מתקיים עכשיו)');
    assert.equal(field('תאריך'), 'י״ד כסלו תשפ״ז');
    await fix.run({ student_id: 's001', status: 'present' });
    assert.deepEqual([made.exec.body.date, made.exec.body.sederId], [MON, 'che'], 'his group\'s חסידות בוקר is cancelled');
    assert.equal(field('סדר'), 'חסידות ערב (הסדר האחרון שהסתיים)');
    clock = ny(TUE, '06:00');
    await fix.run({ student_id: 's002', status: 'late', late_minutes: 5 });
    assert.deepEqual([made.exec.body.date, made.exec.body.sederId, made.exec.body.lateMinutes], [MON, 'che', 5], 'before the first seder: yesterday\'s last');
    // a seder named without a date: the rule's date; a date and a seder: as given; a date without a seder: only the rule's date
    await fix.run({ student_id: 's002', seder: 'נגלה אחה"צ', status: 'absent' });
    assert.deepEqual([made.exec.body.date, made.exec.body.sederId], [MON, 'na']);
    assert.equal(field('סדר'), 'נגלה אחה"צ');
    await fix.run({ student_id: 's002', date: '2026-11-17', seder: 'נגלה בוקר', status: 'present' });
    assert.deepEqual([made.exec.body.date, made.exec.body.sederId], ['2026-11-17', 'nb']);
    await assert.rejects(fix.run({ student_id: 's002', date: '2026-11-17', status: 'present' }), /צריך לציין גם את הסדר/);
    await assert.rejects(fix.run({ student_id: 's002', date: '17.11', status: 'present' }), /תאריך לא תקין/);
  } finally { await db.close(); }
});

test('MCP: attendance_fix_default (read only); attendance_set still needs the seder and the date, and points to it', async () => {
  const t = await setup(ny(TUE, '08:52'), cancelForFriedman);
  try {
    await t.login('admin');
    const tool = await t.mcpKey('admin');
    let r = await tool('attendance_fix_default');
    assert.equal(r.isError, false, JSON.stringify(r));
    assert.deepEqual([r.data.date, r.data.sederId, r.data.running], [TUE, 'chb', true]);
    r = await tool('attendance_fix_default', { studentId: 's001' });
    assert.deepEqual([r.data.date, r.data.sederId], [MON, 'che']);
    assert.equal((await tool('attendance_fix_default', { studentId: 'nobody' })).isError, true);

    // a write shows the user only the arguments sent, so the seder and the date stay required; the error says where to get them
    const marks = async () => (await t.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n;
    const before = await marks();
    for (const args of [{ studentId: 's002', status: 'absent' }, { studentId: 's002', date: TUE, status: 'absent' }, { studentId: 's002', sederId: 'chb', status: 'absent' }]) {
      r = await tool('attendance_set', args);
      assert.equal(r.isError, true, JSON.stringify(args));
      assert.match(r.content[0].text, /חסרים שדות חובה: .*attendance_fix_default/);
    }
    assert.equal(await marks(), before, 'nothing written');
    // the two together: the seder from attendance_fix_default, sent explicitly
    const d = (await tool('attendance_fix_default', { studentId: 's002' })).data;
    r = await tool('attendance_set', { studentId: 's002', sederId: d.sederId, date: d.date, status: 'late', lateMinutes: 7 });
    assert.equal(r.isError, false, JSON.stringify(r));
    assert.equal((await t.db.query("SELECT late_minutes FROM attendance_marks WHERE student_id = 's002' AND seder_id = 'chb' AND on_date = $1", [TUE])).rows[0].late_minutes, 7);
  } finally { await t.close(); }
});

test('the dialog reads the rule from the server in one request, does not guess when it cannot, and shows no "null"', () => {
  const src = readFileSync(new URL('../public/student-menu.mjs', import.meta.url), 'utf8');
  const fix = src.slice(src.indexOf('export async function openFix'), src.indexOf('function replacePhoto'));
  assert.match(fix, /'GET', `\/api\/attendance\/fix-default\?studentId=\$\{encodeURIComponent\(s\.id\)\}&day=1`/);
  assert.doesNotMatch(fix, /pick === 'now'/, 'no rule of its own on the page');
  assert.match(fix, /loadDay\(today, 'none'\)/, 'when the rule cannot be read: no seder chosen, the user picks');
  assert.match(fix, /body\.replaceChildren\(skeleton\(/, 'something on screen while it loads');
  assert.match(fix, /body\.replaceChildren\(\.\.\.\[[\s\S]*\]\.filter\(Boolean\)\)/);
});
