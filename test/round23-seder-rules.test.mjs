// Round 23, the seder time rules (migration 055; docs/decisions.md, "זמני הסדרים: כללים"). The weekly table stays the base; a rule
// gives one seder another start and / or end time on the dates it applies to, as a step for each date inside slotsBetween. So every
// part of the system gets the same times: the roster's slots[] (registration window and late on the devices), the mesh windows,
// the dashboard, the server's registration window, the bots, the parents' portal card, the assistant and MCP. The shape of a
// slot and of the windows does not change (the contract with the Android manager).
// The two rules the manager will put on the live site are built here exactly, and checked on real dates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { webcrypto, randomUUID } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, signingPayload, hashPassword } from '../src/security.mjs';
import { loadScheduleConfig, loadPrincipal } from '../src/store.mjs';
import { slotsBetween, zonedTime, localTime, isRoshChodesh, seasonOf, ruleApplies, heldWeekdays, effectiveTimes } from '../src/schedule.mjs';
import { daySederIn } from '../src/staff-reports.mjs';
import { sedarimToday } from '../src/bot-staff.mjs';
import { studentsChannel } from '../src/bot-students.mjs';
import { cleanBotConfig } from '../public/bot-shared.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { sederRulesRoutes, sederRuleMcpTools, sederRuleAiTools } from '../src/seder-rules.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { ruleWhenText } from '../public/seder-rules-text.mjs';
import { GUIDE, guideFor, hasFor } from '../public/screens/help-content.mjs';
import { can } from '../src/permissions.mjs';

const cipher = internalCipher('c3'.repeat(32));
const PORTAL_TOKEN = 'test-seder-rules-portal-token-' + 'q'.repeat(30);
// Real dates of 5787 (checked with the Hebrew calendar): Kislev is full (30 days), so Rosh Chodesh Tevet is Thursday 30 Kislev
// (2026-12-10) and Friday 1 Tevet (2026-12-11). Rosh Chodesh Kislev: Tuesday 30 Cheshvan (2026-11-10) and Wednesday 1 Kislev.
// New York: winter time from Sunday 2026-11-01, summer time from Sunday 2027-03-14.
const MON = '2026-11-30', SUN = '2026-11-22', WED = '2026-11-18', SUN29 = '2026-11-29';
const RC_TEVET_1 = '2026-12-10', RC_TEVET_2 = '2026-12-11', RC_KISLEV_1 = '2026-11-10', RC_KISLEV_2 = '2026-11-11';
const SUMMER_MON = '2027-03-15', SUMMER_SUN = '2027-03-21';
const SLOT_KEYS = ['date', 'sederId', 'name', 'order', 'bucket', 'countsInOverall', 'cancelledFor', 'startsAt', 'endsAt', 'allCancelled'];
const ROSTER_SLOT_KEYS = ['date', 'sederId', 'name', 'shortName', 'order', 'startsAt', 'endsAt', 'cancelled', 'lateAfterMinutes'];
const ny = (iso, hhmm) => zonedTime(iso, hhmm);
/** a "read only" staff member (students.view_full, no settings.manage): test values only */
const EXTRA_USERS = { viewer: { id: 'u-viewer', email: 'viewer-r23@example.test', password: 'viewer-r23-pass', role: 'readonly' } };

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

/** the demo, a server with a clock the test moves, and a sign-in per role */
async function setup({ at = ny(SUN29, '12:00') } = {}) {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  for (const u of Object.values(EXTRA_USERS)) {
    await db.query('INSERT INTO users (id, display_name, email, role, password_hash) VALUES ($1, $2, $3, $4, $5)', [u.id, 'צופה (בדיקה)', u.email, u.role, await hashPassword(u.password)]);
  }
  const clock = { at };
  const server = createApp({ db, demo: true, now: () => clock.at, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const login = async (who, deviceId) => {
    const creds = DEMO_USERS[who] ?? EXTRA_USERS[who];
    const r = await call('POST', '/api/login/password', { email: creds.email, password: creds.password, deviceId }, who);
    assert.equal(r.status, 200, `login ${who}`);
    return r.body.sessionId;
  };
  await login('admin');
  return { db, clock, base, call, login, close: async () => { server.close(); await db.close(); } };
}

/** the live site's weekly table for נגלה בוקר (11:00, Sunday to Thursday) and its two first rules, through the screen's routes */
async function liveRules(t) {
  const schedules = [0, 1, 2, 3, 4].map(weekday => ({ seder_id: 'nb', weekday, starts_at: '11:00', ends_at: '14:15' }));
  assert.equal((await t.call('POST', '/api/settings/save', { schedules })).status, 200);
  const winter = await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'na', season: 'winter', endsAt: '18:45' });
  assert.equal(winter.status, 200, JSON.stringify(winter.body));
  const morning = await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', weekdays: [1, 4], roshChodesh: true, startsAt: '11:15' });
  assert.equal(morning.status, 200, JSON.stringify(morning.body));
  return { winter: winter.body.rule, morning: morning.body.rule };
}

/** a seder's real times on a date, "HH:MM" in New York, or null when it is not held */
const timesOf = (config, date, sederId) => {
  const s = slotsBetween(config, date, date).find(x => x.sederId === sederId);
  return s ? [localTime(s.startsAt), localTime(s.endsAt)] : null;
};

test('Rosh Chodesh (the 1st, and the 30th of a full month) and winter / summer by New York time at noon', () => {
  for (const d of [RC_TEVET_1, RC_TEVET_2, RC_KISLEV_1, RC_KISLEV_2, '2027-01-09']) assert.equal(isRoshChodesh(d), true, d);
  for (const d of ['2026-12-09', '2027-01-08', MON, SUN]) assert.equal(isRoshChodesh(d), false, `${d} (29 Tevet: Tevet is short, no 30th)`);
  for (const d of ['2026-11-01', MON, '2027-03-13']) assert.equal(seasonOf(d), 'winter', d);
  for (const d of ['2026-10-31', '2027-03-14', SUMMER_MON]) assert.equal(seasonOf(d), 'summer', d);
});

test('when a rule applies: every condition chosen (and), inside the days one weekday or Rosh Chodesh (or)', () => {
  const r = (x = {}) => ({ id: 1, seder_id: 'nb', weekdays: [], rosh_chodesh: false, season: 'all', is_active: true, ...x });
  const monThuRc = r({ weekdays: [1, 4], rosh_chodesh: true });
  for (const d of [MON, '2026-12-03', RC_KISLEV_1, RC_TEVET_2]) assert.equal(ruleApplies(monThuRc, d), true, d);
  for (const d of [SUN, WED]) assert.equal(ruleApplies(monThuRc, d), false, d);
  assert.equal(ruleApplies(r({ rosh_chodesh: true }), RC_KISLEV_2), true, 'no days, Rosh Chodesh: Rosh Chodesh only');
  assert.equal(ruleApplies(r({ rosh_chodesh: true }), MON), false);
  assert.equal(ruleApplies(r(), SUN), true, 'no days and no Rosh Chodesh: every day');
  assert.equal(ruleApplies(r({ weekdays: [1], season: 'winter' }), MON), true);
  assert.equal(ruleApplies(r({ weekdays: [1], season: 'winter' }), SUMMER_MON), false, 'Monday, but summer time');
  const december = r({ from_date: '2026-12-01', until_date: '2026-12-31' });
  assert.deepEqual([MON, '2026-12-01', '2026-12-31', '2027-01-01'].map(d => ruleApplies(december, d)), [false, true, true, false]);
  assert.equal(ruleApplies(r({ is_active: false }), MON), false, 'a rule that is off');
  assert.equal(ruleWhenText({ weekdays: [1, 4], roshChodesh: true }), 'בימי שני וחמישי, ובראש חודש');
  assert.equal(ruleWhenText({ roshChodesh: true, season: 'winter' }), 'רק בראש חודש · בשעון חורף');
});

test('the two live rules, built through the screen\'s route, on real dates: Monday, Rosh Chodesh, a plain Sunday, summer time', async () => {
  const t = await setup();
  try {
    const { winter, morning } = await liveRules(t);
    assert.equal(winter.text, 'נגלה אחה"צ: מסתיים ב־18:45, כל הימים · בשעון חורף');
    assert.equal(morning.text, 'נגלה בוקר: מתחיל ב־11:15, בימי שני וחמישי, ובראש חודש');
    const config = await loadScheduleConfig(t.db);
    // Monday 20 Kislev: both rules
    assert.deepEqual(timesOf(config, MON, 'nb'), ['11:15', '14:15']);
    assert.deepEqual(timesOf(config, MON, 'na'), ['15:30', '18:45']);
    // Rosh Chodesh Tevet: Thursday 30 Kislev (a Thursday anyway); Friday 1 Tevet has no נגלה בוקר, and a rule creates no seder
    assert.deepEqual(timesOf(config, RC_TEVET_1, 'nb'), ['11:15', '14:15']);
    assert.equal(timesOf(config, RC_TEVET_2, 'nb'), null, 'Friday, Rosh Chodesh: no נגלה בוקר on Friday, the rule does not make one');
    assert.deepEqual(timesOf(config, RC_TEVET_2, 'chb'), ['08:00', '09:00'], 'Friday\'s seder untouched');
    // Rosh Chodesh Kislev on a Tuesday and a Wednesday: the rule by Rosh Chodesh alone
    assert.deepEqual(timesOf(config, RC_KISLEV_1, 'nb'), ['11:15', '14:15']);
    assert.deepEqual(timesOf(config, RC_KISLEV_2, 'nb'), ['11:15', '14:15']);
    // a plain Sunday and Wednesday: the weekly table's start, the winter end
    assert.deepEqual(timesOf(config, SUN, 'nb'), ['11:00', '14:15']);
    assert.deepEqual(timesOf(config, SUN, 'na'), ['15:30', '18:45']);
    assert.deepEqual(timesOf(config, WED, 'nb'), ['11:00', '14:15']);
    // summer time: the Monday rule still, no winter end
    assert.deepEqual(timesOf(config, SUMMER_MON, 'nb'), ['11:15', '14:15']);
    assert.deepEqual(timesOf(config, SUMMER_MON, 'na'), ['15:30', '19:00']);
    assert.deepEqual(timesOf(config, SUMMER_SUN, 'nb'), ['11:00', '14:15']);
    assert.deepEqual(timesOf(config, SUMMER_SUN, 'na'), ['15:30', '19:00']);
    // the days the clock changes, by noon of that day
    assert.deepEqual(timesOf(config, '2026-11-01', 'na'), ['15:30', '18:45']);
    assert.deepEqual(timesOf(config, '2027-03-14', 'na'), ['15:30', '19:00']);
    // the slot's shape does not change (the Android contract)
    for (const s of slotsBetween(config, MON, MON)) assert.deepEqual(Object.keys(s), SLOT_KEYS);
    // a seder the rules do not touch is the same as without them
    assert.deepEqual(slotsBetween(config, SUN29, '2026-12-12').filter(s => s.sederId === 'che'), slotsBetween({ ...config, rules: [] }, SUN29, '2026-12-12').filter(s => s.sederId === 'che'));
    // the screen: the list, the sedarim with the weekly table, and the coming week with what a rule changed
    const view = (await t.call('GET', '/api/settings/seder-rules')).body;
    assert.equal(view.canEdit, true);
    assert.deepEqual(view.rules.map(r => r.id), [winter.id, morning.id]);
    assert.equal(view.week.from, SUN29);
    const monday = view.week.days.find(d => d.date === MON);
    const nb = monday.sedarim.find(x => x.sederId === 'nb'), na = monday.sedarim.find(x => x.sederId === 'na');
    assert.deepEqual([nb.startsAt, nb.baseStartsAt, nb.startRule, nb.endRule], ['11:15', '11:00', morning.id, null]);
    assert.deepEqual([na.endsAt, na.baseEndsAt, na.endRule, na.startRule], ['18:45', '19:00', winter.id, null]);
    const range = (await t.call('GET', `/api/settings/seder-times?from=${RC_TEVET_1}&to=${RC_TEVET_2}`)).body;
    assert.deepEqual(range.days.map(d => d.roshChodesh), [true, true]);
    assert.equal(range.days[0].sedarim.find(x => x.sederId === 'nb').startRule, morning.id);
    assert.ok(!range.days[1].sedarim.some(x => x.sederId === 'nb'));
    assert.deepEqual(range.rules.map(r => r.id).sort(), [winter.id, morning.id].sort());
    assert.equal((await t.call('GET', '/api/settings/seder-times?from=2026-12-01&to=2027-03-01')).status, 400, 'at most 62 days');
  } finally { await t.close(); }
});

test('several rules on one seder: each time on its own, the last rule in the list wins; the order can change', async () => {
  const t = await setup();
  try {
    const { morning } = await liveRules(t);
    const end = (await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', season: 'winter', endsAt: '14:00' })).body.rule;
    let config = await loadScheduleConfig(t.db);
    assert.deepEqual(timesOf(config, MON, 'nb'), ['11:15', '14:00'], 'the Monday start and the winter end together');
    const later = (await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', weekdays: [1], startsAt: '11:20', note: 'בדיקה' })).body.rule;
    config = await loadScheduleConfig(t.db);
    assert.deepEqual(timesOf(config, MON, 'nb'), ['11:20', '14:00'], 'the last rule in the list sets the start');
    const ids = (await t.call('GET', '/api/settings/seder-rules')).body.rules.map(r => r.id);
    const order = [later.id, ...ids.filter(id => id !== later.id)];
    assert.equal((await t.call('POST', '/api/settings/seder-rules/order', { ids: order })).status, 200);
    config = await loadScheduleConfig(t.db);
    assert.deepEqual(timesOf(config, MON, 'nb'), ['11:15', '14:00'], 'moved to the top: the Monday / Rosh Chodesh rule wins again');
    assert.equal((await t.call('POST', '/api/settings/seder-rules/order', { ids: order.slice(1) })).status, 409, 'every rule, once');
    // a change keeps what was not sent; off = not applied
    const off = await t.call('POST', '/api/settings/seder-rules/save', { id: morning.id, isActive: false });
    assert.equal(off.status, 200);
    assert.deepEqual([off.body.rule.weekdays, off.body.rule.roshChodesh, off.body.rule.startsAt, off.body.rule.isActive], [[1, 4], true, '11:15', false]);
    config = await loadScheduleConfig(t.db);
    assert.deepEqual(timesOf(config, MON, 'nb'), ['11:20', '14:00']);
    assert.equal((await t.call('POST', '/api/settings/seder-rules/delete', { id: end.id })).status, 200);
    config = await loadScheduleConfig(t.db);
    assert.deepEqual(timesOf(config, MON, 'nb'), ['11:20', '14:15']);
    const log = (await t.db.query("SELECT action FROM audit_log WHERE entity = 'seder_rule' ORDER BY id")).rows.map(r => r.action);
    assert.deepEqual(log, ['seder_rule.create', 'seder_rule.create', 'seder_rule.create', 'seder_rule.create', 'seder_rule.order', 'seder_rule.update', 'seder_rule.delete']);
  } finally { await t.close(); }
});

test('a save that would make a seder start at or after it ends is refused, and nothing is saved (rules, the weekly table, a delete)', async () => {
  const t = await setup();
  try {
    await liveRules(t);
    const count = async () => Number((await t.db.query('SELECT count(*)::int AS n FROM seder_rules')).rows[0].n);
    // a start after the winter end of another rule
    const late = await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'na', weekdays: [1], startsAt: '18:50' });
    assert.equal(late.status, 400);
    assert.match(late.body.error ?? late.body.message ?? JSON.stringify(late.body), /הכלל לא נשמר: אחרי הכללים, נגלה אחה"צ ב.*יום שני.*18:50.*18:45/);
    assert.equal(await count(), 2);
    // the same rule alone, with its own times wrong
    assert.equal((await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', startsAt: '15:00', endsAt: '14:00' })).status, 400);
    assert.equal((await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', weekdays: [1] })).status, 400, 'at least one time');
    assert.equal((await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', weekdays: [7], startsAt: '11:30' })).status, 400);
    assert.equal((await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nope', startsAt: '11:30' })).status, 400);
    assert.equal((await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'nb', startsAt: '11:30', fromDate: '2026-12-10', untilDate: '2026-12-01' })).status, 400);
    // the weekly table: נגלה אחה"צ to start at 18:50 on Mondays clashes with the winter end
    const table = await t.call('POST', '/api/settings/save', { schedules: [{ seder_id: 'na', weekday: 1, starts_at: '18:50', ends_at: '19:00' }] });
    assert.equal(table.status, 400);
    assert.equal(String((await t.db.query("SELECT starts_at FROM seder_schedules WHERE seder_id = 'na' AND weekday = 1")).rows[0].starts_at).slice(0, 5), '15:30', 'the table did not change');
    // a delete that leaves a clash: a start rule that only fits because another rule moved the end later
    const endLater = (await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'che', weekdays: [2], endsAt: '23:00' })).body.rule;
    assert.equal((await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'che', weekdays: [2], startsAt: '22:00' })).status, 200);
    const del = await t.call('POST', '/api/settings/seder-rules/delete', { id: endLater.id });
    assert.equal(del.status, 400);
    assert.ok((await t.db.query('SELECT 1 FROM seder_rules WHERE id = $1', [endLater.id])).rows.length, 'not deleted');
    // a dry run checks and saves nothing
    const dry = await t.call('POST', '/api/settings/seder-rules/save', { sederId: 'chb', startsAt: '07:45', dryRun: true });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.dryRun, true);
    assert.equal(await count(), 4);
  } finally { await t.close(); }
});

test('only settings.manage changes the rules; the staff read them (no edit buttons for them: canEdit false); a registrar has the roster', async () => {
  const t = await setup();
  try {
    const { morning } = await liveRules(t);
    await t.login('viewer');
    await t.login('registrar');
    const view = await t.call('GET', '/api/settings/seder-rules', null, 'viewer');
    assert.equal(view.status, 200);
    assert.equal(view.body.canEdit, false);
    assert.equal(view.body.rules.length, 2);
    assert.equal((await t.call('GET', `/api/settings/seder-times?from=${MON}&to=${MON}`, null, 'viewer')).status, 200);
    for (const who of ['viewer', 'registrar']) {
      for (const [path, body] of [['/api/settings/seder-rules/save', { sederId: 'nb', startsAt: '11:30' }], ['/api/settings/seder-rules/delete', { id: morning.id }],
        ['/api/settings/seder-rules/order', { ids: [morning.id] }], ['/api/settings/seder-active', { sederId: 'nm', season: 'winter' }]]) {
        assert.equal((await t.call('POST', path, body, who)).status, 403, `${who} ${path}`);
      }
    }
    assert.equal((await t.call('GET', '/api/settings/seder-rules', null, 'registrar')).status, 403, 'a registrar: the times come in his roster');
    assert.equal((await t.call('GET', '/api/settings/seder-rules', null, 'nobody')).status, 401);
    // 2026-11-25: a mashgiach (groups.settings) sees the tab "סדרים ולוח שנה" to read only: every read is open to him, every save refused
    await t.db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ('u-mash-r23', 'משגיח (בדיקה)', 'mashgiach-r23@example.test', 'mashgiach', $1)", [await hashPassword('mashgiach-r23-pass')]);
    await t.db.query("INSERT INTO user_scopes VALUES ('u-mash-r23', 'group', 'friedman')");
    assert.equal((await t.call('POST', '/api/login/password', { email: 'mashgiach-r23@example.test', password: 'mashgiach-r23-pass' }, 'mashgiach')).status, 200);
    const settings = await t.call('GET', '/api/settings', null, 'mashgiach');
    assert.deepEqual([settings.status, settings.body.canEdit], [200, false], 'the weekly table: read, no editing');
    assert.ok(settings.body.sedarim.length && settings.body.schedules.length);
    const mashView = await t.call('GET', '/api/settings/seder-rules', null, 'mashgiach');
    assert.deepEqual([mashView.status, mashView.body.canEdit, mashView.body.rules.length], [200, false, 2], 'the rules and the week: read, no editing');
    assert.equal((await t.call('GET', `/api/settings/seder-times?from=${MON}&to=${MON}`, null, 'mashgiach')).status, 200);
    for (const [path, body] of [['/api/settings/seder-rules/save', { sederId: 'nb', startsAt: '11:30' }], ['/api/settings/seder-rules/delete', { id: morning.id }],
      ['/api/settings/seder-rules/order', { ids: [morning.id] }], ['/api/settings/seder-active', { sederId: 'nm', season: 'winter' }],
      ['/api/settings/save', { schedules: [{ seder_id: 'nb', weekday: 0, starts_at: '11:30', ends_at: '14:15' }] }],
      ['/api/settings/save', { newSeder: { name: 'סדר של משגיח', short_name: 'ס', schedule: [] } }]]) {
      assert.equal((await t.call('POST', path, body, 'mashgiach')).status, 403, `mashgiach ${path}`);
    }
    assert.equal((await loadScheduleConfig(t.db)).rules.length, 2, 'nothing changed');
    // the assistant and MCP, by the same permissions: he reads the sedarim and their times, and changes nothing
    const mashMe = await loadPrincipal(t.db, 'u-mash-r23');
    const routes = sederRulesRoutes({ db: t.db, now: () => t.clock.at });
    assert.deepEqual(sederRuleAiTools({ me: mashMe, propose: async () => ({}), routes }).map(x => x.name), ['seder_rules', 'seder_times'], 'the assistant: reading only');
    const token = (await t.call('POST', '/api/mcp/token', { name: 'mashgiach-r23' }, 'mashgiach')).body.token;
    const rpc = async (method, params) => (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
    const names = (await rpc('tools/list')).result.tools.map(x => x.name);
    for (const n of ['settings_get', 'seder_rules_list', 'seder_times']) assert.ok(names.includes(n), `MCP ${n}`);
    for (const n of ['settings_save', 'seder_add', 'seder_rule_save', 'seder_rule_delete', 'seder_rules_order_set', 'seder_active_set']) assert.ok(!names.includes(n), `MCP no ${n}`);
    const got = await rpc('tools/call', { name: 'settings_get', arguments: {} });
    assert.ok(!got.result.isError && got.result.structuredContent.sedarim.length, 'MCP settings_get for him');
    // the guide: the chapter is for staff who see students or manage the settings; its editing sections only for settings.manage
    const chapter = role => guideFor(hasFor(p => can({ role, overrides: new Map() }, p), role)).find(c => c.id === 'r23-seder-rules');
    assert.ok(GUIDE.some(c => c.id === 'r23-seder-rules'));
    assert.equal(chapter('registrar'), undefined);
    assert.ok(chapter('admin').text.includes('## הוספה, עריכה ומחיקה'));
    // a mashgiach reads where the times are seen (to read only) and the coming week, not how to change them
    const mash = chapter('mashgiach').text;
    for (const h of ['## זמני הסדרים יכולים להשתנות לפי כללים', '## איפה רואים את זמני הסדרים', '## השבוע הקרוב לפי הכללים']) assert.ok(mash.includes(h), h);
    assert.match(mash, /ניהול והגדרות ← \*\*סדרים ולוח שנה\*\*/);
    assert.match(mash, /משגיח רואה את הלשונית לקריאה בלבד/);
    for (const h of ['## מה זה כלל', '## הוספה, עריכה ומחיקה', '## סדר שמתקיים רק בחורף', '### שינוי כללים דרך העוזר']) assert.ok(!mash.includes(h), h);
    // a read-only user (students.view_full, no groups.settings) does not see the tab, so reads nothing about the screen
    const viewer = chapter('readonly').text;
    assert.ok(viewer.includes('## זמני הסדרים יכולים להשתנות לפי כללים'));
    for (const h of ['## איפה רואים את זמני הסדרים', '## השבוע הקרוב לפי הכללים', '## מה זה כלל']) assert.ok(!viewer.includes(h), h);
    assert.ok(!/ניהול ← סדרים ולוח שנה|ניהול והגדרות ← \*\*סדרים ולוח שנה/.test(viewer));
  } finally { await t.close(); }
});

test('a seder\'s own season: נגלה מוצ"ש only in winter time, instead of fixed dates (in this test only; the demo and the live site keep theirs)', async () => {
  const t = await setup();
  try {
    let config = await loadScheduleConfig(t.db);
    assert.equal(timesOf(config, '2026-11-07', 'nm'), null, 'the demo: from 21 November only');
    const r = await t.call('POST', '/api/settings/seder-active', { sederId: 'nm', season: 'winter', activeFrom: null, activeUntil: null });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.seder.text, 'רק בשעון חורף');
    config = await loadScheduleConfig(t.db);
    assert.deepEqual(timesOf(config, '2026-11-07', 'nm'), ['19:30', '21:30'], 'the first Saturday night of winter time');
    assert.deepEqual(timesOf(config, '2027-03-13', 'nm'), ['19:30', '21:30'], 'the last one');
    assert.equal(timesOf(config, '2027-03-20', 'nm'), null, 'summer time');
    assert.equal(timesOf(config, '2026-10-31', 'nm'), null);
    assert.deepEqual(heldWeekdays(config, '2027-04-01', '2027-04-30').get('nm'), [6], 'out of season it keeps the weekly table\'s days');
    // the settings screen's own save keeps it, and takes it
    const settings = (await t.call('GET', '/api/settings')).body;
    assert.equal(settings.sedarim.find(s => s.id === 'nm').active_season, 'winter');
    assert.deepEqual(settings.sederDays.nm, [6]);
    assert.equal((await t.call('POST', '/api/settings/seder-active', { sederId: 'nm', season: 'spring' })).status, 400);
    assert.equal((await t.call('POST', '/api/settings/seder-active', { sederId: 'nm', activeFrom: '2027-01-01', activeUntil: '2026-12-01' })).status, 400);
    // a full-day approval on a Saturday night ends with it; a weekday still ends with חסידות ערב
    assert.equal(daySederIn(config, '2026-11-07', 'last').id, 'nm');
    assert.equal(daySederIn(config, MON, 'last').id, 'che');
  } finally { await t.close(); }
});

test('every part of the system gets the rule times: roster slots[], mesh windows, dashboard, registration window, bots, portal card', async () => {
  const t = await setup();
  try {
    await liveRules(t);
    // roster (the tablets and phones; late is counted on the device from slot.startsAt): Sunday, the coming week
    const roster = (await t.call('GET', '/api/roster')).body;
    const slot = (date, id) => roster.slots.find(s => s.date === date && s.sederId === id);
    assert.equal(slot(MON, 'nb').startsAt, ny(MON, '11:15').toISOString());
    assert.equal(slot(MON, 'na').endsAt, ny(MON, '18:45').toISOString());
    assert.equal(slot('2026-12-02', 'nb').startsAt, ny('2026-12-02', '11:00').toISOString(), 'Wednesday: the table');
    for (const s of roster.slots) assert.deepEqual(Object.keys(s), ROSTER_SLOT_KEYS);
    // mesh windows: 15 minutes before each seder; Monday's second window opens at 11:00 (11:15 - 15), Wednesday's at 10:45
    const keys = (await t.call('GET', '/api/mesh/keys')).body;
    assert.ok(keys.windows.some(w => w.from === ny(MON, '11:00').toISOString()), JSON.stringify(keys.windows));
    assert.ok(!keys.windows.some(w => w.from === ny(MON, '10:45').toISOString()));
    assert.ok(keys.windows.some(w => w.from === ny('2026-12-02', '10:45').toISOString()));
    for (const w of keys.windows) assert.deepEqual(Object.keys(w), ['from', 'to']);
    // dashboard: Monday 11:05, נגלה בוקר has not started yet (11:15); at 11:20 it has
    t.clock.at = ny(MON, '11:05');
    let dash = (await t.call('GET', '/api/dashboard')).body;
    assert.deepEqual([dash.current.sederId, dash.current.open, new Date(dash.current.startsAt).toISOString()], ['nb', false, ny(MON, '11:15').toISOString()]);
    t.clock.at = ny(MON, '11:20');
    dash = (await t.call('GET', '/api/dashboard')).body;
    assert.deepEqual([dash.current.sederId, dash.current.open], ['nb', true]);
    // the bots: "the sedarim today" of the staff channel and the students' data
    assert.match(await sedarimToday(t.db, ny(MON, '11:20')), /נגלה בוקר: 11:15–14:15 \(עכשיו\)/);
    assert.match(await sedarimToday(t.db, ny(MON, '11:20')), /נגלה אחה"צ: 15:30–18:45/);
    const student = (await t.db.query("SELECT * FROM students WHERE id = 's001'")).rows[0];
    const data = await studentsChannel({ db: t.db, ai: null, now: () => ny(MON, '11:20') }).dataFor(student, cleanBotConfig({ students: { enabled: true } }), { forRequests: true });
    assert.match(data.text, /הסדרים היום: [^\n]*נגלה בוקר 11:15–14:15[^\n]*נגלה אחה"צ 15:30–18:45/);
    // the registration window on the server: נגלה אחה"צ ends at 18:45 in winter, so it closes at 18:55 (not 19:10)
    t.clock.at = ny(MON, '19:00');
    const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
    const enroll = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט', publicKey: jwk });
    assert.equal(enroll.status, 200);
    await t.db.query("UPDATE devices SET enrolled_at = enrolled_at - interval '2 days' WHERE id = $1", [enroll.body.deviceId]);
    const sessionId = await t.login('registrar', enroll.body.deviceId);
    await t.db.query("UPDATE sessions SET created_at = created_at - interval '12 hours' WHERE id = $1", [sessionId]);
    const mark = async (studentId, hhmm) => {
      const e = { id: randomUUID(), date: MON, sederId: 'na', status: 'present', deviceTime: ny(MON, hhmm).toISOString(), clockOffsetMs: 0,
        deviceId: enroll.body.deviceId, userId: 'u-registrar', sessionId, studentId };
      e.signature = Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(signingPayload(e)))).toString('base64');
      return (await t.call('POST', '/api/marks', { events: [e] })).body.results[0];
    };
    assert.equal((await mark('s001', '18:50')).result, 'applied', 'inside the window');
    const out = await mark('s004', '18:58');
    assert.deepEqual([out.result, out.reason], ['rejected', 'outside-registration-window'], 'after 18:55: outside the window (by the table it would be inside)');
    // the parents' portal card (/api/v1/portal/card): at 18:52 נגלה אחה"צ is still open for registration, at 18:58 it is not
    await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ open: 'open', show: { publishHour: 0 } })]);
    const card = async () => {
      const who = { viewer: DEMO_USERS.admin.email, role: 'staff' };
      const r = await fetch(`${t.base}/api/v1/portal/card?${new URLSearchParams({ id: 's007', ...who })}`, { headers: { authorization: `Bearer ${PORTAL_TOKEN}`, 'x-portal-viewer': encodeURIComponent(who.viewer), 'x-portal-role': who.role } });
      assert.equal(r.status, 200);
      return (await r.json()).attendance.days.find(d => d.date === MON).sessions.find(x => x.sederId === 'na');
    };
    t.clock.at = ny(MON, '18:52');
    assert.equal((await card()).status, 'open');
    t.clock.at = ny(MON, '18:58');
    assert.notEqual((await card()).status, 'open', 'closed at 18:55 by the winter rule');
  } finally { await t.close(); }
});

test('the assistant and MCP: the same routes and permissions; a change is a card, checked before it is shown', async () => {
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 6 });
    const routes = sederRulesRoutes({ db, now: () => ny(SUN29, '12:00') });
    const admin = await loadPrincipal(db, 'u-admin'), registrar = await loadPrincipal(db, 'u-registrar');
    let made = null;
    const propose = async (kind, exec, card) => { made = { kind, exec, card }; return { waiting_for_user: true }; };
    const tools = sederRuleAiTools({ me: admin, propose, routes });
    assert.deepEqual(tools.map(x => x.name), ['seder_rules', 'seder_times', 'propose_seder_rule', 'propose_seder_rule_delete', 'propose_seder_rules_order', 'propose_seder_active', 'propose_seder_update']);
    assert.deepEqual(sederRuleAiTools({ me: registrar, propose, routes }).map(x => x.name), [], 'a registrar: none');
    const tool = name => tools.find(x => x.name === name);
    await tool('propose_seder_rule').run({ seder: 'נגלה אחה״צ', season: 'winter', ends_at: '18:45' });
    assert.equal(made.exec.route, 'POST /api/settings/seder-rules/save');
    assert.deepEqual(made.exec.body, { sederId: 'na', season: 'winter', endsAt: '18:45' });
    assert.equal(made.card.alwaysConfirm, true);
    assert.equal(made.card.fields.find(f => f[0] === 'מתי')[1], 'כל הימים · בשעון חורף');
    assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM seder_rules')).rows[0].n), 0, 'nothing saved before the card is approved');
    // approving the card runs the route
    await routes[made.exec.route]({ me: admin, body: made.exec.body });
    await assert.rejects(tool('propose_seder_rule').run({ seder: 'נגלה אחה"צ', weekdays: [1], starts_at: '18:50' }), /18:50.*18:45/, 'a clash is found before the card');
    const times = await tool('seder_times').run({ from: MON, to: MON, seder: 'נגלה אחה"צ' });
    assert.equal(times.days[0].sedarim[0].time, '15:30–18:45');
    assert.match(times.days[0].sedarim[0].note, /סיום לפי כלל \d+ \(בטבלה 19:00\)/);
    await tool('propose_seder_active').run({ seder: 'נגלה מוצ"ש', season: 'winter' });
    assert.deepEqual(made.exec, { route: 'POST /api/settings/seder-active', body: { sederId: 'nm', season: 'winter' } });
    // the internal assistant's whole toolset has them (with routes), and the MCP tools go through the same routes
    const all = assistantToolset({ db, cipher: null, me: admin, touched: new Set(), routes, propose });
    for (const name of ['seder_rules', 'seder_times', 'propose_seder_rule']) assert.ok(all.some(x => x.name === name), name);
    const mcp = new Map(sederRuleMcpTools().map(x => [x.name, x]));
    assert.deepEqual([...mcp.keys()], ['seder_rules_list', 'seder_times', 'seder_rule_save', 'seder_rule_delete', 'seder_rules_order_set', 'seder_active_set', 'seder_update']);
    assert.ok(['seder_rule_save', 'seder_rule_delete', 'seder_rules_order_set', 'seder_active_set', 'seder_update'].every(n => mcp.get(n).perm === 'settings.manage' && mcp.get(n).write));
    for (const n of ['seder_rules_list', 'seder_times']) assert.deepEqual(mcp.get(n).perm, ['students.view_full', 'settings.manage'], `${n}: as the route and the assistant`);
    const api = me => ({ call: (key, { body = {}, query = {} } = {}) => { const url = new URL(`http://local${key.split(' ')[1]}`); for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, v); return routes[key]({ me, url, body }); } });
    const saved = await mcp.get('seder_rule_save').run({ sederId: 'nb', weekdays: [1, 4], roshChodesh: true, startsAt: '11:15' }, api(admin));
    assert.equal(saved.rule.text, 'נגלה בוקר: מתחיל ב־11:15, בימי שני וחמישי, ובראש חודש');
    await assert.rejects(mcp.get('seder_rule_delete').run({ id: saved.rule.id }, api(registrar)), e => e.status === 403);
    const list = await mcp.get('seder_rules_list').run({}, api(admin));
    assert.equal(list.rules.length, 2);
    const ef = effectiveTimes(await loadScheduleConfig(db), MON, MON).find(x => x.sederId === 'nb');
    assert.deepEqual([ef.startsAt, ef.baseStartsAt, ef.startRule], ['11:15', '11:30', saved.rule.id], 'the demo table (11:30) under the Monday rule');
  } finally { await db.close(); }
});
