// The dashboard's day ("the last day") in one function, shared by the dashboard ("לא נכחו באף סדר") and the student mini-card:
// before the cutoff (21:30 New York, the setting dashboard_day_cutoff) it is yesterday, from the cutoff on it is today,
// and Friday and Shabbat fall back to Thursday. The mini-card reads it from GET /api/dashboard/day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { zonedTime } from '../src/schedule.mjs';
import { dashboardDay } from '../src/dashboard.mjs';

// one week in December 2026 (standard time, UTC-5): Sunday the 6th to Shabbat the 12th, and the Sunday after
const PREV_THU = '2026-12-03', SUN = '2026-12-06', MON = '2026-12-07', TUE = '2026-12-08', WED = '2026-12-09', THU = '2026-12-10', FRI = '2026-12-11', SAT = '2026-12-12', SUN2 = '2026-12-13', MON2 = '2026-12-14';
/** a moment by the New York clock */
const ny = (iso, hhmm) => zonedTime(iso, hhmm);

test('dashboardDay: Sunday to Thursday the day changes at 21:30 (New York); before that it is yesterday', () => {
  assert.equal(dashboardDay(ny(WED, '10:00')), TUE, 'Wednesday 10:00 → Tuesday');
  assert.equal(dashboardDay(ny(WED, '00:00')), TUE);
  assert.equal(dashboardDay(ny(WED, '21:29')), TUE);
  assert.equal(dashboardDay(ny(WED, '21:30')), WED, 'Wednesday 21:30 → Wednesday');
  // 21:30 in New York is already the next day in UTC: the rule goes by the New York clock
  assert.equal(dashboardDay(ny(WED, '23:59')), WED);
  assert.equal(dashboardDay(ny(THU, '00:00')), WED);
  assert.equal(dashboardDay(ny(THU, '21:29')), WED, 'Thursday 21:29 → Wednesday');
  assert.equal(dashboardDay(ny(THU, '21:30')), THU, 'Thursday 21:30 → Thursday');
  assert.equal(dashboardDay(ny(MON, '21:30')), MON);
  assert.equal(dashboardDay(ny(TUE, '08:00')), MON);
});

test('dashboardDay: from Thursday 21:30 until Sunday 21:30 it is Thursday', () => {
  for (const day of [FRI, SAT]) {
    for (const t of ['00:00', '06:00', '12:00', '21:29', '21:30', '23:59']) assert.equal(dashboardDay(ny(day, t)), THU, `${day} ${t} → Thursday`);
  }
  assert.equal(dashboardDay(ny(SUN2, '00:00')), THU);
  assert.equal(dashboardDay(ny(SUN2, '12:00')), THU);
  assert.equal(dashboardDay(ny(SUN2, '21:29')), THU, 'Sunday 21:29 → Thursday');
  assert.equal(dashboardDay(ny(SUN2, '21:30')), SUN2, 'Sunday 21:30 → Sunday');
  assert.equal(dashboardDay(ny(MON2, '09:00')), SUN2);
  assert.equal(dashboardDay(ny(SUN, '21:29')), PREV_THU);
});

test('dashboardDay: another cutoff from the setting, and the summer clock', () => {
  assert.equal(dashboardDay(ny(WED, '19:59'), '20:00'), TUE);
  assert.equal(dashboardDay(ny(WED, '20:00'), '20:00'), WED);
  assert.equal(dashboardDay(ny(WED, '21:29'), '20:00'), WED);
  assert.equal(dashboardDay(ny(WED, '22:59'), '23:00'), TUE);
  assert.equal(dashboardDay(ny(WED, '23:00'), '23:00'), WED);
  assert.equal(dashboardDay(ny(WED, '00:00'), '00:00'), WED, 'a cutoff at midnight: always today');
  assert.equal(dashboardDay(ny(THU, '20:00'), '20:00'), THU);
  assert.equal(dashboardDay(ny(SUN2, '20:00'), '20:00'), SUN2);
  assert.equal(dashboardDay(ny(SUN2, '19:59'), '20:00'), THU);
  // daylight saving time (UTC-4): Wednesday 16 June 2027
  assert.equal(dashboardDay(ny('2027-06-16', '21:29')), '2027-06-15');
  assert.equal(dashboardDay(ny('2027-06-16', '21:30')), '2027-06-16');
});

async function setup(at) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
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
  return { db, call, login, setNow: d => { clock = d; }, close: async () => { server.close(); await db.close(); } };
}

test('GET /api/dashboard/day: the same day as the dashboard\'s "לא נכחו באף סדר", the cutoff from the settings, and who may ask', async () => {
  const t = await setup(ny(WED, '10:00'));
  try {
    assert.equal((await t.call('GET', '/api/dashboard/day')).status, 401);
    await t.login('admin'); await t.login('registrar');
    assert.equal((await t.call('GET', '/api/dashboard/day', null, 'registrar')).status, 403, 'a registrar does not open the mini-card');

    const cases = [[WED, '10:00', TUE], [WED, '21:30', WED], [THU, '21:29', WED], [THU, '21:30', THU], [FRI, '12:00', THU], [SAT, '23:00', THU], [SUN2, '21:29', THU], [SUN2, '21:30', SUN2]];
    for (const [d, hm, want] of cases) {
      t.setNow(ny(d, hm));
      const r = await t.call('GET', '/api/dashboard/day', null, 'admin');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.day, want, `${d} ${hm}`);
      assert.equal(r.body.today, d);
      assert.equal(r.body.cutoff, '21:30');
      const dash = await t.call('GET', '/api/dashboard', null, 'admin');
      assert.equal(dash.status, 200, JSON.stringify(dash.body));
      assert.equal(dash.body.absentAllDay.date, r.body.day, `the dashboard shows the same day (${d} ${hm})`);
    }

    // until when the answer may be kept: the next cutoff
    t.setNow(ny(WED, '21:00'));
    assert.equal((await t.call('GET', '/api/dashboard/day', null, 'admin')).body.changesIn, 30 * 60_000);
    t.setNow(ny(WED, '21:30'));
    assert.equal((await t.call('GET', '/api/dashboard/day', null, 'admin')).body.changesIn, 24 * 3_600_000);

    // another cutoff, saved in the settings screen
    const saved = await t.call('POST', '/api/settings/save', { dashboardDayCutoff: '20:00' }, 'admin');
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    t.setNow(ny(WED, '20:15'));
    const r = await t.call('GET', '/api/dashboard/day', null, 'admin');
    assert.deepEqual([r.body.day, r.body.cutoff], [WED, '20:00']);
    assert.equal((await t.call('GET', '/api/dashboard', null, 'admin')).body.absentAllDay.date, WED);
    t.setNow(ny(WED, '19:45'));
    assert.equal((await t.call('GET', '/api/dashboard/day', null, 'admin')).body.day, TUE);
  } finally { await t.close(); }
});
