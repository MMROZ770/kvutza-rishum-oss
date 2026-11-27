// The phone app (the user, 24.11): "חזרה למסך הקוד בטלפון", a setting of its own (phone_idle, default 12 hours, 0 = only on
// "יציאה"). The server sends it to a phone as each account's idleMinutes, in the list (provision) and in every report, instead of
// the role's rule: the installed apps (1.6.1, 1.6.2) use it with no new APK. Tablets and the site keep the role's idleMinutes.
// And the bug it came with: "שמירה" in the card sent the registrars idleMinutes: 0 and reset a value the card does not show.
// The user's decision (24.11): every session of the phone app, also a one-time code or a passkey (app 1.7.0), goes by it: the phone
// hears the value for the device too, and the server binds its sessions by a signed report (test/phone-session.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { provisionText, phoneIdleMinutes, PHONE_IDLE_DEFAULT } from '../src/tablet-signin.mjs';
import { androidMcpTools, androidAiTools } from '../src/android-tools.mjs';
import { phoneIdleOptions, phoneIdleLabel, minutesText, screenOffOptions } from '../public/idle-text.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { can } from '../src/permissions.mjs';
import { setup, device } from './mesh-helpers.mjs';

const provision = async (t, dev, have = []) => {
  const ts = (t.clock.t += 1);
  return t.call('POST', '/api/tablet/provision', { deviceId: dev.deviceId, ts, signature: await dev.key.signText(provisionText(dev.deviceId, ts)), have });
};

/** a registrar with a personal code, a trusted phone of his and an approved managed tablet, each holding his account */
async function phoneAndTablet(t) {
  await t.login('admin');
  await t.login('registrar');
  assert.equal((await t.call('POST', '/api/tablet-code', { code: '2468' }, 'registrar')).status, 200);
  const phone = await device(t, { label: 'טלפון', who: 'registrar', kind: 'phone' });
  assert.equal((await t.call('POST', '/api/devices/trusted', { deviceId: phone.deviceId, trusted: true }, 'admin')).status, 200);
  const tablet = await device(t, { label: 'טאבלט' });
  const account = async dev => {
    const list = await provision(t, dev);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    return list.body.accounts.find(a => a.userId === 'u-registrar');
  };
  const onPhone = await account(phone);
  const onTablet = await account(tablet);
  // the idle time the device hears in its report (Signin.onStates)
  const reported = async (dev, login) => (await dev.report({ logins: [login.loginId] })).logins.find(l => l.id === login.loginId)?.idleMinutes;
  return { phone, tablet, onPhone, onTablet, reported };
}

test('default: a phone holds every account with 12 hours (not the role\'s rule), in the list and in each report; a tablet keeps the role\'s', async () => {
  const t = await setup();
  try {
    const { phone, tablet, onPhone, onTablet, reported } = await phoneAndTablet(t);
    assert.equal(PHONE_IDLE_DEFAULT, 720);
    assert.equal((await t.call('GET', '/api/signin-policy', null, 'admin')).body.phoneIdleMinutes, 720, 'nothing saved yet: the default');
    assert.equal(onPhone.idleMinutes, 720);
    assert.equal(onTablet.idleMinutes, 0, 'no rule for registrars: the tablet does not go back by itself');
    assert.equal(await reported(phone, onPhone), 720);
    assert.equal(await reported(tablet, onTablet), 0);
    // a stored value out of range (or not a number) falls back to the default
    assert.deepEqual([phoneIdleMinutes(null), phoneIdleMinutes({ minutes: 5000 }), phoneIdleMinutes({ minutes: 'x' }), phoneIdleMinutes({ minutes: 0 }), phoneIdleMinutes({ minutes: 45 })], [720, 720, 720, 0, 45]);
  } finally { await t.close(); }
});

test('the phone\'s setting reaches only phones: a role rule stays on tablets and the site; 0 = only on "יציאה"; a short value for a test', async () => {
  const t = await setup();
  try {
    const { phone, tablet, onPhone, onTablet, reported } = await phoneAndTablet(t);
    // the registrars' rule on the tablets: 10 minutes
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { online: ['password', 'code', 'passkey'], idleMinutes: 10 } }, 'admin')).status, 200);
    assert.equal(await reported(tablet, onTablet), 10);
    assert.equal(await reported(phone, onPhone), 720, 'the phone keeps its own setting, not the role\'s');
    // only on "יציאה"
    const off = await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: 0 }, 'admin');
    assert.deepEqual([off.status, off.body.phoneIdleMinutes], [200, 0]);
    assert.equal(await reported(phone, onPhone), 0);
    assert.equal((await provision(t, phone, [onPhone.loginId])).body.accounts.find(a => a.userId === 'u-registrar').idleMinutes, 0);
    // a short value (by MCP or the assistant, for a test on a phone), then back
    assert.equal((await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: 2 }, 'admin')).status, 200);
    assert.equal(await reported(phone, onPhone), 2);
    assert.equal((await t.call('GET', '/api/signin-policy', null, 'admin')).body.phoneIdleMinutes, 2);
    // the tablets and the site: unchanged
    assert.equal(await reported(tablet, onTablet), 10);
    assert.equal((await provision(t, tablet, [onTablet.loginId])).body.accounts.find(a => a.userId === 'u-registrar').idleMinutes, 10);
    assert.deepEqual((await t.call('GET', '/api/signin-policy', null, 'registrar')).body, { mine: { online: ['password', 'code', 'passkey'], idleMinutes: 10 } });
    // the other settings of the tablets did not move
    const policy = (await t.call('GET', '/api/signin-policy', null, 'admin')).body;
    assert.deepEqual([policy.screenOffMinutes, policy.allCodes], [15, false]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'settings.tablet' AND after->>'phoneIdleMinutes' = '2'")).rows[0].n, 1);
  } finally { await t.close(); }
});

test('the manager\'s decision (24.11): the phone hears its setting for the device too (list and report), for whoever is in through the site; a tablet does not', async () => {
  const t = await setup();
  try {
    const { phone, tablet, onPhone, onTablet } = await phoneAndTablet(t);
    // the default, then a value set on the screen: in the list (Signin.apply) and in each report (Heartbeat.onPhoneAnswer)
    assert.equal((await provision(t, phone, [onPhone.loginId])).body.phoneIdleMinutes, 720);
    assert.equal((await phone.report({ logins: [onPhone.loginId] })).phoneIdleMinutes, 720);
    assert.equal((await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: 45 }, 'admin')).status, 200);
    assert.equal((await provision(t, phone, [onPhone.loginId])).body.phoneIdleMinutes, 45);
    const report = await phone.report({ logins: [onPhone.loginId] });
    assert.deepEqual([report.phoneIdleMinutes, report.logins[0].idleMinutes], [45, 45], 'the device and each account: the same value');
    // a phone that holds no account (the list is empty) still hears it, so the value is there once the list comes
    assert.equal((await phone.report({ logins: [] })).phoneIdleMinutes, 45);
    // a tablet: neither in its list nor in its report (it goes by the role's rule; the screen going off locks it)
    assert.equal('phoneIdleMinutes' in (await provision(t, tablet, [onTablet.loginId])).body, false);
    assert.equal('phoneIdleMinutes' in (await tablet.report({ logins: [onTablet.loginId] })), false);
  } finally { await t.close(); }
});

test('who may set it: as the tablets\' screen timeout (settings.manage); out of range refused', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: 30 }, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/api/signin-policy', null, 'registrar')).body.phoneIdleMinutes, undefined);
    for (const bad of [-1, 1441, 1.5, 'x', null]) assert.equal((await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: bad }, 'admin')).status, 400, String(bad));
    assert.equal((await t.call('GET', '/api/signin-policy', null, 'admin')).body.phoneIdleMinutes, 720);
    assert.equal((await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: 1440 }, 'admin')).status, 200);
    // a request with only the other settings leaves it as it was
    assert.equal((await t.call('POST', '/api/tablet/settings', { screenOffMinutes: 10 }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/signin-policy', null, 'admin')).body.phoneIdleMinutes, 1440);
  } finally { await t.close(); }
});

test('the bug: "שמירה" in the card does not reset the registrars\' idleMinutes it does not show (nor any field not sent)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const rule = async () => (await t.call('GET', '/api/signin-policy', null, 'admin')).body.policy.roles.registrar;
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { online: ['code', 'passkey'], idleMinutes: 25 } }, 'admin')).status, 200);
    // what the card sends now: the methods it shows, then the tablets' and the phones' settings
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { online: ['code'] } }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/tablet/settings', { screenOffMinutes: 15, phoneIdleMinutes: 720, allCodes: false }, 'admin')).status, 200);
    assert.deepEqual(await rule(), { online: ['code'], idleMinutes: 25 });
    // idleMinutes alone (the assistant or MCP) keeps the methods; an explicit 0 is still a value
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { idleMinutes: 5 } }, 'admin')).status, 200);
    assert.deepEqual(await rule(), { online: ['code'], idleMinutes: 5 });
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'registrar', rule: { online: ['code'], idleMinutes: 0 } }, 'admin')).status, 200);
    assert.deepEqual(await rule(), { online: ['code'], idleMinutes: 0 });
    // a role without a rule yet: what is not sent takes the default
    assert.equal((await t.call('POST', '/api/signin-policy', { role: 'mashgiach', rule: { online: ['code'] } }, 'admin')).status, 200);
    assert.deepEqual((await t.call('GET', '/api/signin-policy', null, 'admin')).body.policy.roles.mashgiach, { online: ['code'], idleMinutes: 0 });
    // the card itself sends no idleMinutes any more (public/screens/admin.mjs)
    const src = await readFile(new URL('../public/screens/admin.mjs', import.meta.url), 'utf8');
    const panel = src.slice(src.indexOf('function signinPolicyPanel'), src.indexOf('async function tabletRegistrarsDialog'));
    assert.doesNotMatch(panel, /idleMinutes:\s*0/);
    assert.match(panel, /rule: \{ online: methods \}/);
    assert.match(panel, /phoneIdleMinutes: Number\(phoneIdle\.value\)/);
  } finally { await t.close(); }
});

test('the screen\'s choices: 30 minutes to 24 hours and "only on יציאה"; a value set elsewhere is shown, so saving keeps it', () => {
  assert.deepEqual(phoneIdleOptions(720).map(o => o[1]), ['אחרי 30 דקות', 'אחרי שעה', 'אחרי שעתיים', 'אחרי 4 שעות', 'אחרי 8 שעות', 'אחרי 12 שעות', 'אחרי 24 שעות', 'רק בלחיצה על "יציאה"']);
  assert.deepEqual(phoneIdleOptions(2).map(o => o[0]), [2, 30, 60, 120, 240, 480, 720, 1440, 0]);
  assert.deepEqual(phoneIdleOptions(90).map(o => o[0]), [30, 60, 90, 120, 240, 480, 720, 1440, 0]);
  assert.equal(phoneIdleOptions(undefined).length, 8);
  assert.deepEqual([minutesText(1), minutesText(2), minutesText(90), minutesText(60), phoneIdleLabel(0)], ['דקה', '2 דקות', '90 דקות', 'שעה', 'רק בלחיצה על "יציאה"']);
});

test('the tablets\' screen timeout beside it: the same choices as before; a value set elsewhere in its place by size (the review: it went before "לפי אנדרואיד" only)', () => {
  assert.deepEqual(screenOffOptions(15), [[5, 'אחרי 5 דקות'], [10, 'אחרי 10 דקות'], [15, 'אחרי 15 דקות'], [30, 'אחרי 30 דקות'], [60, 'אחרי שעה'], [0, 'לפי הגדרת אנדרואיד בטאבלט']]);
  assert.deepEqual(screenOffOptions(20).map(o => o[0]), [5, 10, 15, 20, 30, 60, 0], '20 between 15 and 30, not after an hour');
  assert.deepEqual(screenOffOptions(3).map(o => o[0]), [3, 5, 10, 15, 30, 60, 0]);
  assert.deepEqual(screenOffOptions(120).map(o => o[0]), [5, 10, 15, 30, 60, 120, 0]);
  assert.deepEqual(screenOffOptions(20)[3], [20, 'אחרי 20 דקות']);
  assert.deepEqual(screenOffOptions(120)[5], [120, 'אחרי שעתיים']);
  assert.equal(screenOffOptions(0).length, 6);
  assert.equal(screenOffOptions(undefined).length, 6);
  // the card uses it (public/screens/admin.mjs)
  return readFile(new URL('../public/screens/admin.mjs', import.meta.url), 'utf8').then(src => assert.match(src, /select\(screenOffOptions\(screenOffMinutes\)/));
});

test('the texts say it as it is (the user, 24.11): every session of the phone app, also a one-time code or a passkey, from 1.7.0', async () => {
  const read = p => readFile(new URL(p, import.meta.url), 'utf8');
  const [admin, r10, r11, tools] = await Promise.all(['../public/screens/admin.mjs', '../public/screens/help-r10-android.mjs', '../public/screens/help-r11-android.mjs', '../src/android-tools.mjs'].map(read));
  assert.ok(admin.includes('כל מי שמחובר באפליקציה בטלפון, גם בקוד חד־פעמי או במפתח גישה, חוזר למסך הקוד (או לדף הכניסה, בטלפון בלי רשימת קודים אישיים) אחרי הזמן הזה בלי נגיעה (מגרסה 1.7.0).'));
  assert.match(r10, /מגרסה 1\.7\.0 זה חל על כל מי שמחובר באפליקציה בטלפון\*\*, גם בקוד חד־פעמי או במפתח גישה/);
  assert.match(r11, /כל מי שמחובר באפליקציה בטלפון חוזר למסך הקוד \(או לדף הכניסה, בטלפון בלי רשימת קודים אישיים\)/);
  assert.match(r11, /גם מי שנכנס בקוד חד־פעמי או במפתח גישה\*\*, מגרסה 1\.7\.0/);
  // the assistant and MCP: the same, and no more "every account on the phone" alone
  assert.equal((tools.match(/גם בקוד חד־פעמי או במפתח גישה/g) ?? []).length, 3);
  assert.doesNotMatch(tools, /לכל החשבונות בטלפון|חל על כל החשבונות בטלפון/);
  // the old wording is gone everywhere
  for (const src of [admin, r10, r11]) assert.doesNotMatch(src, /אחרי שעה בלי שימוש, או אחרי הזמן/);
});

test('the assistant and MCP: the same setting with the same permission (settings.manage)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    // MCP: tablet_settings_set takes phoneIdleMinutes, and sends only what was given
    const mcp = androidMcpTools().find(x => x.name === 'tablet_settings_set');
    assert.equal(mcp.perm, 'settings.manage');
    assert.deepEqual(mcp.input.properties.phoneIdleMinutes, { type: 'integer', minimum: 0, maximum: 1440 });
    const calls = [];
    await mcp.run({ phoneIdleMinutes: 240 }, { call: async (route, opts) => { calls.push([route, opts.body]); return {}; } });
    assert.deepEqual(calls, [['POST /api/tablet/settings', { screenOffMinutes: undefined, phoneIdleMinutes: 240, allCodes: undefined }]]);
    // the internal assistant: a card for whoever manages the settings; it reads the value too
    const admin = await loadPrincipal(t.db, 'u-admin');
    const cards = [];
    const tools = androidAiTools({ db: t.db, me: admin, propose: async (kind, exec, card) => { cards.push(card); return { kind, exec }; }, can });
    const r = await tools.find(x => x.name === 'propose_device_settings').run({ phoneIdleMinutes: 240 });
    assert.deepEqual(r, { kind: 'device_settings', exec: { route: 'POST /api/tablet/settings', body: { phoneIdleMinutes: 240 } } });
    assert.deepEqual(cards.at(-1).fields, [['חזרה למסך הקוד בטלפון', 'אחרי 4 שעות בלי נגיעה']]);
    assert.deepEqual((await tools.find(x => x.name === 'propose_device_settings').run({ phoneIdleMinutes: 0 })).exec.body, { phoneIdleMinutes: 0 });
    assert.deepEqual(cards.at(-1).fields, [['חזרה למסך הקוד בטלפון', 'רק בלחיצה על "יציאה"']]);
    await assert.rejects(tools.find(x => x.name === 'propose_device_settings').run({ phoneIdleMinutes: 5000 }));
    await assert.rejects(tools.find(x => x.name === 'propose_device_settings').run({}));
    assert.equal((await tools.find(x => x.name === 'signin_overview').run({})).devices.phoneIdleMinutes, 720);
    // the route the card runs refuses whoever may not (the same check as the screen)
    assert.equal((await t.call('POST', '/api/tablet/settings', { phoneIdleMinutes: 240 }, 'admin')).status, 200);
    assert.equal((await tools.find(x => x.name === 'signin_overview').run({})).devices.phoneIdleMinutes, 240);
    // without settings.manage: no card, and the overview does not show it
    for (const who of ['u-registrar']) {
      const p = await loadPrincipal(t.db, who);
      const theirs = androidAiTools({ db: t.db, me: p, propose: async () => ({}), can });
      assert.equal(can(p, 'settings.manage'), false, who);
      assert.equal(theirs.some(x => x.name === 'propose_device_settings'), false, who);
      const overview = theirs.find(x => x.name === 'signin_overview');
      if (overview) assert.equal((await overview.run({})).devices, undefined, who);
    }
  } finally { await t.close(); }
});
