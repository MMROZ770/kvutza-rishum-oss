// Round 22 (the user, 24.11): one switch, "קודי אימות גם בוואטסאפ" (src/wa-codes.mjs), for the three places a code goes to a phone:
// the sign-in here, the admission form (talmidim) and the parents' portal (POST /api/v1/portal/code). Off (the default):
// no WhatsApp anywhere, as before. On: SMS and WhatsApp together for an Israeli or American number, WhatsApp only for any other
// number, each channel on its own. The numbers, the codes and the portal key here are invented, inside the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { integrationRoutes } from '../src/integration.mjs';
import { resolveViewer, phoneKey, parseViewerValues, comparablePhone, phonesIn } from '../src/portal-core.mjs';
import { waCodesMcpTools, waCodesAiTools, waCodesRoutes, codeChannels, sendEach } from '../src/wa-codes.mjs';
import { smsReach } from '../src/phones.mjs';
import { smsReach as smsReachPage } from '../public/phones.mjs';
import { mustConfirm } from '../src/ai.mjs';
import { admApp } from './adm-helpers.mjs';
import { cleanDefinition, phoneAllowed } from '../public/adm-form-core.mjs';

const cipher = internalCipher('5c'.repeat(32));
const PORTAL_KEY = 'test-portal-key-wa-codes-' + 'w'.repeat(30);   // a test key only
const US = '+19295550161', IL = '+972501234567', UK = '+447700900123';
const waitFor = async (check, ms = 5000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); } };

/** a server (demo, unless demo: false) with an admin signed in; call(method, path, body, who) */
async function app(options = {}) {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  if (options.demo === false) await db.query("INSERT INTO settings (key, value) VALUES ('features', $1)", [JSON.stringify({ bot_check: false })]);
  // a mashgiach (no settings.manage), with the demo manager's password
  await db.query(`INSERT INTO users (id, display_name, email, role, created_by, password_hash)
    SELECT 'u-mash', 'משגיח לבדיקה', 'mash@example.test', 'mashgiach', 'test', password_hash FROM users WHERE id = 'u-manager'`);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports(), ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, p, body, who = 'admin', headers = {}) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const creds = { ...DEMO_USERS, mashgiach: { email: 'mash@example.test', password: DEMO_USERS.manager.password } };
  const login = who => call('POST', '/api/login/password', { email: creds[who].email, password: creds[who].password }, who);
  return { db, base, call, login, close: async () => { server.close(); server.closeAllConnections?.(); await db.close(); } };
}
const switchTo = (db, on) => db.query("INSERT INTO settings (key, value) VALUES ('whatsapp_codes', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(on)]);

test('who SMS reaches, and the channels of one code: Israel and the US get SMS and WhatsApp, any other number WhatsApp only', async () => {
  for (const [v, yes] of [[US, true], ['929-555-0161', true], [IL, true], ['050-123-4567', true], [UK, false], ['+79161234567', false], ['', false], [null, false]]) {
    assert.equal(smsReach(v), yes, String(v));
    assert.equal(smsReachPage(v), yes, `the page's copy: ${v}`);
  }
  assert.deepEqual(codeChannels(US), ['sms', 'whatsapp']);
  assert.deepEqual(codeChannels(IL), ['sms', 'whatsapp']);
  assert.deepEqual(codeChannels(UK), ['whatsapp']);
  assert.deepEqual(codeChannels(IL, { sms: false }), ['whatsapp'], 'no Israeli SMS (or the cap): WhatsApp only, no error');
  // each channel on its own: one that fails, even by throwing at once, does not stop the other
  const faults = [];
  const went = await sendEach(['sms', 'whatsapp'], ch => { if (ch === 'whatsapp') throw new Error('meta down'); return 'ok'; }, (ch, e) => faults.push([ch, e.message]));
  assert.deepEqual(went, ['sms']);
  assert.deepEqual(faults, [['whatsapp', 'meta down']]);
});

test('the switch: off by default, only whoever manages the settings sees or changes it, and the sign-in page follows it', async () => {
  const t = await app();
  try {
    assert.equal((await t.call('GET', '/api/login/options', null, 'nobody')).body.whatsapp, false, 'off until someone switches it on');
    await t.login('admin');
    assert.deepEqual((await t.call('GET', '/api/settings/whatsapp-codes')).body, { on: false, ready: true, active: false });
    for (const who of ['registrar', 'mashgiach']) {
      await t.login(who);
      assert.equal((await t.call('GET', '/api/settings/whatsapp-codes', null, who)).status, 403, `${who} does not see it`);
      assert.equal((await t.call('POST', '/api/settings/whatsapp-codes', { on: true }, who)).status, 403, `${who} does not change it`);
    }
    assert.equal((await t.call('POST', '/api/settings/whatsapp-codes', { on: 'yes' })).status, 400);
    const on = await t.call('POST', '/api/settings/whatsapp-codes', { on: true });
    assert.deepEqual(on.body, { ok: true, on: true, ready: true, active: true });
    assert.equal((await t.call('GET', '/api/login/options', null, 'nobody')).body.whatsapp, true);
    const logged = (await t.db.query("SELECT user_id, after FROM audit_log WHERE action = 'settings.whatsapp_codes'")).rows;
    assert.deepEqual(logged.map(r => [r.user_id, (typeof r.after === 'string' ? JSON.parse(r.after) : r.after).on]), [['u-admin', true]]);
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/settings/whatsapp-codes', { on: false }, 'manager')).body.active, false, 'a manager has settings.manage too');
    assert.equal((await t.call('GET', '/api/login/options', null, 'nobody')).body.whatsapp, false);
  } finally { await t.close(); }
});

test('in production the switch counts only with the WhatsApp template: without it, "on" changes nothing', async () => {
  const t = await app({ demo: false, loginWhatsApp: false });
  try {
    await switchTo(t.db, true);
    assert.equal((await t.call('GET', '/api/login/options', null, 'nobody')).body.whatsapp, false);
    const routes = waCodesRoutes({ db: t.db, ready: () => false });
    const admin = await loadPrincipal(t.db, 'u-admin');
    assert.deepEqual(await routes['GET /api/settings/whatsapp-codes']({ me: admin }), { on: true, ready: false, active: false });
  } finally { await t.close(); }
});

test('the sign-in here, in production: off = SMS only; on = SMS and WhatsApp (abroad WhatsApp only); a failed WhatsApp is a fault, never an error', async () => {
  const sent = [];
  let failWhatsApp = false;
  // the Israeli SMS provider is set up here (without it, an Israeli number gets WhatsApp only: codeChannels(IL, { sms: false }))
  const t = await app({ demo: false, loginWhatsApp: true, transports: { ...demoTransports(), smsIsrael: true }, sendCode: async (user, channel) => {
    sent.push([channel, user.phone]);
    if (failWhatsApp && channel === 'whatsapp') throw new Error('meta did not take it');
  } });
  try {
    await t.db.query("UPDATE users SET phone = $1, extra_phones = $2 WHERE id = 'u-registrar'", [US, [IL, UK, '+447700900124']]);
    const ask = (phone, channel = 'sms') => t.call('POST', '/api/login/code/request', { phone, channel, purpose: 'login' }, `anon-${phone}-${channel}`);
    // off: SMS, as before; even an older page that asks for WhatsApp gets SMS
    assert.deepEqual((await ask(US)).body, { sent: true, via: ['sms'] });
    assert.deepEqual((await ask(UK, 'whatsapp')).body, { sent: true, via: ['sms'] });
    await waitFor(() => sent.length === 2);
    assert.deepEqual(sent.splice(0), [['sms', US], ['sms', UK]]);
    // on
    await switchTo(t.db, true);
    assert.deepEqual((await ask(IL)).body, { sent: true, via: ['sms', 'whatsapp'] });
    await waitFor(() => sent.length === 2);
    assert.deepEqual(sent.splice(0).sort(), [['sms', IL], ['whatsapp', IL]]);
    const row = (await t.db.query("SELECT channel FROM login_codes WHERE user_id = 'u-registrar' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.equal(row.channel, 'sms', 'one code for both channels');
    // a number SMS does not reach: WhatsApp only, and no error
    assert.deepEqual((await ask('+447700900124')).body, { sent: true, via: ['whatsapp'] });
    await waitFor(() => sent.length === 1);
    assert.deepEqual(sent.splice(0), [['whatsapp', '+447700900124']]);
    // the same answer for a number nobody has: nothing tells whether it is registered
    assert.deepEqual((await ask('+19295550199')).body, { sent: true, via: ['sms', 'whatsapp'] });
    assert.deepEqual((await ask('+447700900199')).body, { sent: true, via: ['whatsapp'] });
    // WhatsApp fails: the SMS still goes, the answer is the same, and the staff see a fault
    failWhatsApp = true;
    await t.db.query("UPDATE users SET phone = '+19295550162' WHERE id = 'u-registrar'");
    assert.deepEqual((await ask('+19295550162')).body, { sent: true, via: ['sms', 'whatsapp'] });
    await waitFor(async () => (await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'login-code'")).rows[0].n === 1);
    assert.deepEqual(sent.splice(0).sort(), [['sms', '+19295550162'], ['whatsapp', '+19295550162']]);
    const fault = (await t.db.query("SELECT summary, details FROM faults WHERE kind = 'login-code'")).rows[0];
    assert.equal(fault.summary, 'קוד כניסה בוואטסאפ לא נשלח');
    assert.deepEqual((typeof fault.details === 'string' ? JSON.parse(fault.details) : fault.details).also, ['sms']);
    // e-mail never changes
    assert.deepEqual((await t.call('POST', '/api/login/code/request', { email: DEMO_USERS.registrar.email, channel: 'email', purpose: 'login' }, 'anon-mail')).body, { sent: true });
    await waitFor(() => sent.length === 1);
    assert.equal(sent[0][0], 'email');
  } finally { await t.close(); }
});

test('the sign-in page in the demo: the answer says how the code went', async () => {
  const t = await app();
  try {
    const ask = (phone, who) => t.call('POST', '/api/login/code/request', { phone, channel: 'sms', purpose: 'login' }, who);
    assert.deepEqual((await ask(UK, 'a')).body.via, ['sms']);
    await switchTo(t.db, true);
    assert.deepEqual((await ask(US, 'b')).body.via, ['sms', 'whatsapp']);
    assert.deepEqual((await ask('+447700900124', 'c')).body.via, ['whatsapp']);
  } finally { await t.close(); }
});

const FORM = cleanDefinition({ intro: { title: 'טופס', text: '' }, done: { title: 'תודה', text: '' }, items: [{ id: 'first', type: 'text', label: 'שם פרטי', required: true, role: 'firstName' }] });
async function addForm(db) {
  await db.query("INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, is_open, settings) VALUES ('wa', 'applicant', 'wa', 'טופס', $1, $1, 1, true, $2)",
    [JSON.stringify(FORM), JSON.stringify({ verify: 'start', editAfter: 'missing' })]);
  await db.query("INSERT INTO adm_form_versions (form_id, version, definition) VALUES ('wa', 1, $1)", [JSON.stringify(FORM)]);
}

test('the admission form: off = no WhatsApp at all; on = SMS and WhatsApp with no choice, WhatsApp only abroad or past the SMS cap, each on its own', async () => {
  const sent = [];
  let failWhatsApp = false;
  const t = await admApp({ admissionCode: async (target, channel) => {
    sent.push([channel, target.phone ?? target.email]);
    if (failWhatsApp && channel === 'whatsapp') throw new Error('meta did not take it');
  } });
  try {
    await addForm(t.db);
    const ask = (value, extra = {}) => t.pub('POST', '/api/apply/code/request', { kind: 'phone', value, ...extra });
    const site = async () => (await t.pub('GET', '/api/apply/site')).body.channels;
    // off
    assert.equal((await site()).whatsapp, false);
    const offAnswer = await ask(US, { channel: 'sms' });
    assert.deepEqual([offAnswer.status, offAnswer.body.via], [200, ['sms']]);
    assert.equal((await ask('+19295550163', { channel: 'auto' })).body.via.join(), 'sms', 'the new page asks "auto": off, that is SMS');
    const old = await ask('+19295550164', { channel: 'whatsapp' });
    assert.equal(old.status, 400, 'an older page that asks for WhatsApp');
    await waitFor(() => sent.length === 2);
    assert.deepEqual(sent.splice(0), [['sms', US], ['sms', '+19295550163']]);
    // on
    await switchTo(t.db, true);
    assert.equal((await site()).whatsapp, true);
    for (const [value, via] of [['+19295550165', ['sms', 'whatsapp']], ['0501234568', ['sms', 'whatsapp']], [UK, ['whatsapp']]]) {
      const r = await ask(value, { channel: 'auto' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.via, via, value);
      assert.match(r.body.demoCode, /^\d{6}$/);
    }
    await waitFor(() => sent.length === 5);
    assert.deepEqual(sent.splice(0).sort(), [['sms', '+19295550165'], ['sms', '+972501234568'], ['whatsapp', '+19295550165'], ['whatsapp', '+447700900123'], ['whatsapp', '+972501234568']]);
    const rows = (await t.db.query("SELECT target, channel FROM adm_codes WHERE target IN ('+19295550165', '+447700900123')")).rows;
    assert.deepEqual(Object.fromEntries(rows.map(r => [r.target, r.channel])), { '+19295550165': 'sms', '+447700900123': 'whatsapp' }, 'the SMS cap counts the codes that went by SMS');
    // WhatsApp fails: the SMS still goes, the answer is the same, and a fault for the staff
    failWhatsApp = true;
    assert.deepEqual((await ask('+19295550166', { channel: 'auto' })).body.via, ['sms', 'whatsapp']);
    await waitFor(async () => (await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'admissions' AND summary LIKE '%בוואטסאפ%'")).rows[0].n === 1);
    assert.deepEqual(sent.splice(0).sort(), [['sms', '+19295550166'], ['whatsapp', '+19295550166']]);
    failWhatsApp = false;
    // past the daily SMS cap: on, the code still goes by WhatsApp, with no error; off, the cap says so without a word on WhatsApp
    await t.login('admin');
    await t.call('POST', '/api/admissions/settings', { settings: { smsDailyCap: 1 } });
    const capped = await ask('+19295550167', { channel: 'auto' });
    assert.deepEqual([capped.status, capped.body.via], [200, ['whatsapp']]);
    await switchTo(t.db, false);
    const cappedOff = await ask('+19295550168', { channel: 'sms' });
    assert.equal(cappedOff.status, 429);
    assert.doesNotMatch(cappedOff.body.error, /וואטסאפ/);
    // e-mail is the same in both
    assert.deepEqual(Object.keys((await t.pub('POST', '/api/apply/code/request', { kind: 'email', value: 'wa.test@example.test' })).body).sort(), ['demoCode', 'sent']);
  } finally { await t.close(); }
});

test('a form saved with WhatsApp and no SMS (before the one box for the phone) still allows a phone, and the code goes as the switch says', async () => {
  assert.equal(phoneAllowed(['whatsapp', 'email']), true);
  assert.equal(phoneAllowed(['sms']), true);
  assert.equal(phoneAllowed(['email']), false);
  assert.equal(phoneAllowed(undefined), false);
  const t = await admApp();
  try {
    await t.db.query("INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, is_open, settings) VALUES ('old', 'applicant', 'old', 'טופס ישן', $1, $1, 1, true, $2)",
      [JSON.stringify(FORM), JSON.stringify({ verify: 'start', channels: ['whatsapp', 'email'], editAfter: 'missing' })]);
    await t.db.query("INSERT INTO adm_form_versions (form_id, version, definition) VALUES ('old', 1, $1)", [JSON.stringify(FORM)]);
    const form = (await t.pub('GET', '/api/apply/form?slug=old')).body;
    assert.deepEqual(form.settings.channels, ['whatsapp', 'email'], 'what was saved stays');
    assert.equal(phoneAllowed(form.settings.channels), true, 'the site offers the phone');
    // the switch off: by SMS, as every phone
    const r = await t.pub('POST', '/api/apply/code/request', { kind: 'phone', value: '+19295550169', channel: 'sms' });
    assert.deepEqual([r.status, r.body.via], [200, ['sms']]);
  } finally { await t.close(); }
});

test('the portal: config says whether the switch is on; POST portal/code sends while on, only to a number that signs in: WhatsApp to all, SMS from here to an Israeli number only', async () => {
  process.env.RISHUM_PORTAL_TOKEN = PORTAL_KEY;
  const waSent = [], smsSent = [];
  let failWa = false, failSms = false;
  const t = await app({
    whatsappCode: async (phone, code) => { if (failWa) throw new Error('meta did not take it'); waSent.push([phone, code]); },
    transports: { ...demoTransports(), sms: async (phone, text) => { if (failSms) throw new Error('the provider did not take it'); smsSent.push([phone, text]); } },
  });
  try {
    await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true } })]);
    // one family: the father's number Israeli, the mother's American, the parents' extra number from abroad (all on an active student's card)
    const fam = (await t.db.query("SELECT sf.family_id FROM student_families sf JOIN students s ON s.id = sf.student_id WHERE s.deleted_at IS NULL ORDER BY s.id LIMIT 1")).rows[0];
    await t.db.query('UPDATE families SET father_phone = $2, mother_phone = $3, parents_phone_alt = $4 WHERE id = $1', [fam.family_id, IL, US, UK]);
    for (const n of [IL, US, UK]) assert.equal((await resolveViewer(t.db, { kind: 'phone', value: phoneKey(n), role: 'family' }, { as: 'code' })).role, 'family', `${n} signs in`);
    const portal = (method, p, body, key = PORTAL_KEY) => t.call(method, p, body, 'portal', { authorization: `Bearer ${key}` });
    const ask = body => portal('POST', '/api/v1/portal/code', body);
    // off: nothing goes
    assert.equal((await portal('GET', '/api/v1/portal/config')).body.whatsappCodes, false);
    assert.deepEqual((await ask({ phone: IL, code: '123456' })).body, { whatsapp: { sent: false, reason: 'off' }, sms: null });
    assert.deepEqual([waSent, smsSent], [[], []]);
    // on
    await switchTo(t.db, true);
    assert.equal((await portal('GET', '/api/v1/portal/config')).body.whatsappCodes, true);
    // an Israeli number: WhatsApp and SMS from here, in Hebrew, with the portal code's validity
    assert.deepEqual((await ask({ phone: '050-123-4567', code: '123456' })).body, { whatsapp: { sent: true }, sms: { sent: true } });
    assert.deepEqual(waSent.splice(0), [[IL, '123456']]);
    assert.deepEqual(smsSent.splice(0), [[IL, 'קוד הכניסה לאזור האישי של ישיבת תומכי תמימים 770: 123456\nהקוד תקף ל־30 דקות.']]);
    // an American number: WhatsApp only (its SMS stays the portal's own); a number from abroad: WhatsApp only
    assert.deepEqual((await ask({ phone: US, code: '222222' })).body, { whatsapp: { sent: true }, sms: null });
    assert.deepEqual((await ask({ phone: '+44 7700 900123', code: '333333' })).body, { whatsapp: { sent: true }, sms: null });
    assert.deepEqual([waSent.splice(0), smsSent], [[[US, '222222'], [UK, '333333']], []]);
    // a number nobody signs in with gets nothing
    assert.deepEqual((await ask({ phone: '+972501234599', code: '123456' })).body, { whatsapp: { sent: false, reason: 'unknown' }, sms: { sent: false, reason: 'unknown' } });
    assert.deepEqual((await ask({ phone: '+447700900999', code: '123456' })).body, { whatsapp: { sent: false, reason: 'unknown' }, sms: null });
    assert.deepEqual([waSent, smsSent], [[], []]);
    assert.equal((await ask({ phone: '12', code: '123456' })).status, 400);
    assert.equal((await ask({ phone: IL, code: 'abc' })).status, 400);
    assert.equal((await portal('POST', '/api/v1/portal/code', { phone: IL, code: '123456' }, 'x'.repeat(PORTAL_KEY.length))).status, 401);
    // WhatsApp fails: the SMS still goes, and the staff see a fault (the number masked)
    failWa = true;
    assert.deepEqual((await ask({ phone: IL, code: '444444' })).body, { whatsapp: { sent: false, reason: 'send-failed' }, sms: { sent: true } });
    failWa = false;
    const fault = (await t.db.query("SELECT summary, details FROM faults WHERE kind = 'portal'")).rows[0];
    assert.equal(fault.summary, 'האזור האישי: קוד אימות בוואטסאפ לא נשלח');
    assert.ok(!JSON.stringify(fault.details).includes(IL.slice(4)), 'the number is masked');
    // the daily SMS cap of the admission form counts these SMS too: past it, the SMS stops and WhatsApp still goes
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM portal_activity WHERE action = 'code-sms'")).rows[0].n, 2);
    assert.deepEqual((await t.db.query("SELECT DISTINCT role FROM portal_activity WHERE action = 'code-sms'")).rows.map(r => r.role), ['parent'], 'a role the log has a Hebrew label for');
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/admissions/settings', { settings: { smsDailyCap: 2 } })).status, 200);
    smsSent.splice(0); waSent.splice(0);
    assert.deepEqual((await ask({ phone: IL, code: '555555' })).body, { whatsapp: { sent: true }, sms: { sent: false, reason: 'cap' } });
    assert.deepEqual([waSent.length, smsSent.length], [1, 0]);
    // the SMS fails: WhatsApp still goes, and a fault
    await t.call('POST', '/api/admissions/settings', { settings: { smsDailyCap: 600 } });
    failSms = true;
    assert.deepEqual((await ask({ phone: IL, code: '666666' })).body, { whatsapp: { sent: true }, sms: { sent: false, reason: 'send-failed' } });
    failSms = false;
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'portal' AND summary = 'האזור האישי: קוד אימות ב־SMS לא נשלח'")).rows[0].n, 1);
    // at most 5 for a number in a quarter of an hour (the unknown numbers counted apart)
    for (let i = 0; i < 4; i++) assert.equal((await ask({ phone: UK, code: '111111' })).status, 200);
    const sixth = await ask({ phone: UK, code: '111111' });
    assert.equal(sixth.status, 429);
    assert.ok(sixth.body.retryAfter > 0);
    // no Israeli SMS set up: the SMS says so, WhatsApp still goes
    const routes = integrationRoutes({ db: t.db, codes: { active: async () => true, whatsapp: async () => {}, sms: { on: () => false, capReached: async () => false, send: async () => { throw new Error('not here'); } } } });
    const direct = await routes['POST /api/v1/portal/code']({ req: { headers: { authorization: `Bearer ${PORTAL_KEY}` } }, body: { phone: IL, code: '777777' } });
    assert.deepEqual(direct, { whatsapp: { sent: true }, sms: { sent: false, reason: 'no-provider' } });
  } finally { await t.close(); delete process.env.RISHUM_PORTAL_TOKEN; }
});

test('the portal finds a number on the card however either side wrote it: Israeli local or +972, American with or without 1, one of a few in a field', async () => {
  assert.equal(comparablePhone('058-123-4501'), comparablePhone('+972581234501'));
  assert.equal(comparablePhone('19295550161'), comparablePhone('929-555-0161'));
  assert.equal(comparablePhone('447700900123'), '+447700900123');
  assert.equal(comparablePhone('abc'), '');
  const t = await app();
  try {
    await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true } })]);
    const row = (await t.db.query("SELECT sf.family_id, sf.student_id FROM student_families sf JOIN students s ON s.id = sf.student_id WHERE s.deleted_at IS NULL ORDER BY s.id LIMIT 1")).rows[0];
    // what is saved on the card: local Israeli, +972, American without the 1, and a field with two numbers
    await t.db.query("UPDATE families SET father_phone = '058-123-4501', mother_phone = '+972501112233', parents_phone_alt = '929-555-0177' WHERE id = $1", [row.family_id]);
    await t.db.query("UPDATE students SET phone = '1-929-555-0178', phone_alt = '050-111-2222; 052-333-4444' WHERE id = $1", [row.student_id]);
    const finds = async typed => {
      const who = await resolveViewer(t.db, parseViewerValues(typed, 'family'), { as: 'code' });
      return who.role === 'family' && who.students.some(x => x.id === row.student_id);
    };
    for (const typed of ['+972581234501', '0581234501', '058-123-4501',          // saved local, typed either way
      '050-111-2233', '+972501112233',                                            // saved +972, typed local
      '+19295550177', '19295550177', '929-555-0177',                              // saved without the 1
      '9295550178', '+1 929 555 0178',                                            // saved with the 1
      '+972523334444', '052-333-4444', '0501112222']) {                           // one of the two in phone_alt
      assert.equal(await finds(typed), true, typed);
    }
    for (const typed of ['+972523334445', '929-555-0179', '+447700900123']) assert.equal(await finds(typed), false, `${typed} is nobody's`);
    // the code route goes by the same rule: a number saved local, asked as +972
    process.env.RISHUM_PORTAL_TOKEN = PORTAL_KEY;
    await switchTo(t.db, true);
    const r = await t.call('POST', '/api/v1/portal/code', { phone: '+972581234501', code: '123456' }, 'portal', { authorization: `Bearer ${PORTAL_KEY}` });
    assert.deepEqual(r.body.whatsapp, { sent: true });
  } finally { await t.close(); delete process.env.RISHUM_PORTAL_TOKEN; }
});

test('blocks hold however the number is written, one number of a field can be blocked alone, and a foreign number never reads as American', async () => {
  assert.deepEqual(phonesIn('02/1234567'), ['02/1234567'], 'a slash is not a separator');
  assert.deepEqual(phonesIn('050-111-2222; 052-333-4444'), ['050-111-2222', '052-333-4444']);
  const waSent = [];
  const t = await app({ whatsappCode: async (phone, code) => { waSent.push([phone, code]); } });
  try {
    await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true } })]);
    const kids = (await t.db.query("SELECT sf.family_id, sf.student_id FROM student_families sf JOIN students s ON s.id = sf.student_id WHERE s.deleted_at IS NULL ORDER BY s.id LIMIT 2")).rows;
    const [a, b] = kids;
    // family A: the father +972, the mother saved local; the student of A has two numbers in one field
    await t.db.query("UPDATE families SET father_phone = '+972581234501', mother_phone = '052-765-4321', parents_phone_alt = NULL WHERE id = $1", [a.family_id]);
    await t.db.query("UPDATE students SET phone = NULL, phone_alt = '050-111-2222; 052-333-4444' WHERE id = $1", [a.student_id]);
    // family B: American numbers that a Norwegian and a Singaporean number look like, without their +
    await t.db.query("UPDATE families SET father_phone = '+1-479-223-4567', mother_phone = '+1-659-234-5678', parents_phone_alt = NULL WHERE id = $1", [b.family_id]);
    const sees = async (typed, id) => (await resolveViewer(t.db, parseViewerValues(typed, 'family'), { as: 'code' })).students.some(x => x.id === id);
    for (const typed of ['058-123-4501', '+972581234501', '0527654321', '+972527654321', '050-111-2222', '+972523334444']) assert.equal(await sees(typed, a.student_id), true, `${typed} before the blocks`);
    // the blocks, as the screen saves them (viewerKey): the father typed local, the mother typed +972, one number of the field
    await t.login('admin');
    for (const viewer of ['058-123-4501', '+972527654321', '052-333-4444']) {
      const r = await t.call('POST', '/api/portal/blocks', { studentId: a.student_id, viewer, mode: 'access' });
      assert.equal(r.status, 200, `${viewer}: ${JSON.stringify(r.body)}`);
    }
    for (const typed of ['058-123-4501', '+972581234501', '972581234501', '0581234501', '0527654321', '+972527654321', '052-765-4321', '+972523334444', '0523334444']) {
      assert.equal(await sees(typed, a.student_id), false, `${typed} is blocked, however it is written`);
    }
    assert.equal(await sees('050-111-2222', a.student_id), true, 'the other number of the field is not blocked');
    assert.equal(await sees('+972501112222', a.student_id), true);
    // the student card lists the two numbers of the field apart, and only one is blocked
    const card = (await t.call('GET', `/api/portal/student?id=${a.student_id}`)).body;
    const alt = card.accounts.filter(x => x.who === 'student' && x.kind === 'phone');
    assert.deepEqual(alt.map(x => [x.text, x.blocked.includes('access')]), [['+972-50-111-2222', false], ['+972-52-333-4444', true]]);
    assert.ok(alt.every(x => x.keys === undefined && x.e164 === undefined), 'the inner keys are not in the answer');
    // a foreign number counts only by its full E.164: Norway and Singapore are not the American cards, and get no code
    for (const typed of ['+47 922 34 567', '+4792234567', '+65 9234 5678', '0065 9234 5678']) assert.equal(await sees(typed, b.student_id), false, typed);
    assert.equal(await sees('479-223-4567', b.student_id), true, 'the American number typed locally');
    assert.equal(await sees('+1 659 234 5678', b.student_id), true);
    process.env.RISHUM_PORTAL_TOKEN = PORTAL_KEY;
    await switchTo(t.db, true);
    for (const phone of ['+47 922 34 567', '+65 9234 5678']) {
      const r = await t.call('POST', '/api/v1/portal/code', { phone, code: '123456' }, 'portal', { authorization: `Bearer ${PORTAL_KEY}` });
      assert.deepEqual(r.body, { whatsapp: { sent: false, reason: 'unknown' }, sms: null }, phone);
    }
    assert.deepEqual(waSent, []);
  } finally { await t.close(); delete process.env.RISHUM_PORTAL_TOKEN; }
});

test('a foreign number is blocked and released from the screen, and digits typed without + never match a number the card holds as foreign', async () => {
  const t = await app();
  try {
    await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true } })]);
    const [a, b] = (await t.db.query("SELECT sf.family_id, sf.student_id FROM student_families sf JOIN students s ON s.id = sf.student_id WHERE s.deleted_at IS NULL ORDER BY s.id LIMIT 2")).rows;
    await t.db.query("UPDATE families SET father_phone = '+44 7700 900123', mother_phone = NULL, parents_phone_alt = NULL WHERE id = $1", [a.family_id]);
    await t.db.query("UPDATE families SET father_phone = '+47 922 34 567', mother_phone = NULL, parents_phone_alt = NULL WHERE id = $1", [b.family_id]);
    const sees = async (typed, id) => (await resolveViewer(t.db, parseViewerValues(typed, 'family'), { as: 'code' })).students.some(x => x.id === id);
    await t.login('admin');
    // from the student card (it sends the account's digits, without +), and from the typing window (+44…); released from the list
    const card = (await t.call('GET', `/api/portal/student?id=${a.student_id}`)).body;
    const uk = card.accounts.find(x => x.kind === 'phone' && x.who === 'father');
    assert.equal(uk.viewer, '447700900123');
    for (const viewer of [uk.viewer, '+44 7700 900123']) {
      const on = await t.call('POST', '/api/portal/blocks', { studentId: a.student_id, viewer, mode: 'access' });
      assert.equal(on.status, 200, `${viewer}: ${JSON.stringify(on.body)}`);
      assert.equal(await sees('+44 7700 900123', a.student_id), false, 'blocked');
      assert.deepEqual((await t.call('GET', `/api/portal/student?id=${a.student_id}`)).body.accounts.find(x => x.viewer === uk.viewer).blocked, ['access']);
      const listed = (await t.call('GET', '/api/portal/blocks')).body.blocks.find(x => x.studentId === a.student_id);
      const off = await t.call('POST', '/api/portal/blocks', { studentId: a.student_id, viewer: listed.viewer, mode: 'access', blocked: false });
      assert.equal(off.status, 200, JSON.stringify(off.body));
      assert.equal(await sees('+44 7700 900123', a.student_id), true, 'released');
    }
    // the card holds a Norwegian number: the American digits typed without + are not it; with its + it is
    assert.equal(await sees('479-223-4567', b.student_id), false);
    assert.equal(await sees('4792234567', b.student_id), false);
    assert.equal(await sees('+47 922 34 567', b.student_id), true);
  } finally { await t.close(); }
});

test('the assistant and MCP: the same switch, with the same permission as the screen; a change is always a card', async () => {
  const t = await app();
  try {
    const mcp = waCodesMcpTools();
    assert.deepEqual(mcp.map(x => x.name).sort(), ['whatsapp_codes', 'whatsapp_codes_set']);
    assert.ok(mcp.every(x => x.perm === 'settings.manage'));
    assert.equal(mustConfirm({ route: 'POST /api/settings/whatsapp-codes' }, {}), true, 'a settings change: always a card');
    // through the real MCP endpoint, with an admin's personal key
    await t.login('admin');
    const { token } = (await t.call('POST', '/api/mcp/token', { name: 'בדיקה' })).body;
    const rpc = async (method, params, key = token) => (await (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
    const names = (await rpc('tools/list')).result.tools.map(x => x.name);
    assert.ok(names.includes('whatsapp_codes') && names.includes('whatsapp_codes_set'));
    const set = await rpc('tools/call', { name: 'whatsapp_codes_set', arguments: { on: true } });
    assert.equal(set.result.structuredContent.active, true, JSON.stringify(set));
    assert.equal((await rpc('tools/call', { name: 'whatsapp_codes', arguments: {} })).result.structuredContent.on, true);
    // a mashgiach (no settings.manage) does not get the tools
    await t.login('mashgiach');
    const own = (await t.call('POST', '/api/mcp/token', { name: 'בדיקה' }, 'mashgiach')).body.token;
    assert.ok(!(await rpc('tools/list', undefined, own)).result.tools.some(x => x.name.startsWith('whatsapp_codes')));
    // the internal assistant: through the same route; nothing for a mashgiach
    const routes = waCodesRoutes({ db: t.db, ready: () => true });
    assert.deepEqual(waCodesAiTools({ me: await loadPrincipal(t.db, 'u-mash'), propose: async () => ({}), routes }), []);
    const tools = waCodesAiTools({ me: await loadPrincipal(t.db, 'u-admin'), propose: async (kind, exec, card) => ({ kind, exec, card }), routes });
    assert.deepEqual(tools.map(x => x.name).sort(), ['propose_whatsapp_codes', 'whatsapp_codes_status']);
    assert.equal((await tools.find(x => x.name === 'whatsapp_codes_status').run()).active, true);
    const card = await tools.find(x => x.name === 'propose_whatsapp_codes').run({ on: false });
    assert.deepEqual(card.exec, { route: 'POST /api/settings/whatsapp-codes', body: { on: false } });
    assert.equal((await t.call('GET', '/api/settings/whatsapp-codes')).body.on, true, 'a card changes nothing until approved');
  } finally { await t.close(); }
});
