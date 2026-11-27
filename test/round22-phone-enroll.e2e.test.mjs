// Round 22 (the reviewer on PR #11): "רישום המכשיר" by hand in the phone app. The phone app enrolls the phone by itself after the
// first sign-in (public/app.mjs, enrollPhone: kind 'phone', and the app key bound right after, which approves it in the mesh).
// When that failed (no network) and the user enrolled by hand, the manual button sent no kind: the phone stayed a plain device,
// out of the mesh and without personal codes. Now both go through the same enrollment (ctx.enrollDevice). A browser and the
// managed tablet's app enroll exactly as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { browserPerFile, startServer, login, waitFor } from './helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { nativeKeyText } from '../src/android.mjs';
import { setup, device, pageKey } from './mesh-helpers.mjs';

const browserFor = browserPerFile();

/** window.RishumNative as the Android app gives it (public/native.mjs): kind 'phone' for the phone app, none for the tablet */
function fakeApp({ kind, key }) {
  window.__app = { devices: [], bound: 0 };
  window.RishumNative = {
    info: () => JSON.stringify(kind ? { app: '1.7.0', versionCode: 35, kind, model: 'Pixel Test', deviceOwner: false }
      : { app: '1.7.0', versionCode: 35, deviceOwner: true, kiosk: true, locked: true }),
    nativeKey: () => JSON.stringify(key),
    nativeKeyBound: () => false,
    keyBound: () => { window.__app.bound += 1; },
    setDevice: (deviceId, label) => { window.__app.devices.push({ deviceId, label }); },
  };
}

/** the app's own public key (the Keystore), a real P-256 point: the server checks it */
const appPublicKey = () => { const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }); return { x, y }; };

/** the API with a cookie jar (on the real clock, as the browser) */
function apiOf(srv) {
  const jar = {};
  return async (method, path, body, who) => {
    const res = await fetch(srv.base + path, { method, headers: { 'content-type': 'application/json', origin: srv.base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

/**
 * A page in a fresh context. The enrollment requests and the key bindings are recorded. The phone app's own enrollment after the
 * sign-in (its label, "טלפון: <name> (<model>)") goes to `own`, the manual ones to `enrolls`; `log` keeps the order of events.
 * auto: the app's own enrollment waits `delay` ms and then is cut off as if there were no network, or goes through (`pass`).
 * manualDelay: the manual enrollment waits that long on its way.
 */
async function openPage(browser, { viewport, app, auto = { delay: 0, pass: false }, manualDelay = 0 }) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  if (app) await context.addInitScript(fakeApp, app);
  const enrolls = [], binds = [], own = [], log = [];
  await context.route('**/api/devices/enroll', async route => {
    const body = JSON.parse(route.request().postData());
    const isOwn = String(body.label).startsWith('טלפון: ');
    (isOwn ? own : enrolls).push(body);
    log.push(isOwn ? 'own sent' : 'manual sent');
    const delay = isOwn ? auto.delay : manualDelay;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (isOwn && !auto.pass) { log.push('own cut'); return route.abort('internetdisconnected'); }
    log.push(isOwn ? 'own passed' : 'manual passed');
    return route.continue();
  });
  context.on('request', r => { if (r.url().endsWith('/api/devices/native-key')) binds.push(JSON.parse(r.postData())); });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  return { context, page, enrolls, binds, own, log, errors };
}

const rowOf = async (srv, id) => (await srv.db.query('SELECT label, kind, enrolled_by, revoked_at, mesh_user_id, mesh_key FROM devices WHERE id = $1', [id])).rows[0];
/** the registrar's phones that are registered (not revoked) */
const activePhones = async srv => (await srv.db.query("SELECT id, label FROM devices WHERE kind = 'phone' AND revoked_at IS NULL AND enrolled_by = 'u-registrar'")).rows;
/**
 * Signs in on `path` itself (/ as the Android app opens and a registrar's home, or /register): the page reloads there after the
 * sign-in and boots once, so the phone app's own enrollment starts exactly once (signing in at / and then going to /register
 * boots twice, and the first attempt dies with the page).
 */
async function signInAt(page, base, path, who = 'registrar') {
  await page.goto(base + path);
  await page.getByLabel('שם משתמש, מייל או טלפון', { exact: true }).fill(DEMO_USERS[who].email);
  await page.getByLabel('סיסמה', { exact: true }).fill(DEMO_USERS[who].password);
  await page.getByRole('button', { name: 'כניסה בסיסמה', exact: true }).click();
  await page.locator('.topbar').waitFor();
}
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test('the phone app, its own enrollment failed: "רישום המכשיר" by hand enrolls a phone and binds the app key, as its own enrollment does', { timeout: 150_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const key = appPublicKey();
    const { page, enrolls, binds, own, errors } = await openPage(browser, { viewport: { width: 390, height: 844 }, app: { kind: 'phone', key } });
    await login(page, srv.base, 'registrar');
    await page.goto(srv.base + '/register');
    const label = page.getByLabel('שם המכשיר');
    await label.waitFor();
    await waitFor(() => own.length > 0);                    // the app's own enrollment tried, and the network was gone
    assert.equal(own[0].kind, 'phone');
    const prefilled = await label.inputValue();
    const subtitle = await page.locator('.page-sub').innerText();
    assert.ok(await noSideScroll(page), 'no page-wide horizontal scroll on a phone');

    await label.fill('טלפון ידני');
    await page.getByRole('button', { name: 'רישום המכשיר' }).click();
    await page.locator('.scard').first().waitFor();
    assert.equal(enrolls.length, 1);
    assert.equal(enrolls[0].kind, 'phone', 'the manual enrollment says it is a phone');
    assert.equal(Object.hasOwn(enrolls[0], 'replaceDeviceId'), false);
    // the form spoke of a phone, with the name the phone's own enrollment gives
    const name = (await srv.db.query("SELECT display_name FROM users WHERE id = 'u-registrar'")).rows[0].display_name;
    assert.deepEqual([prefilled, subtitle], [`טלפון: ${name} (Pixel Test)`, 'פעם אחת לכל טלפון']);
    const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
    // ...and the app key is bound right after, with the user signed in: the phone is approved in the mesh, on his name
    await waitFor(async () => (await rowOf(srv, deviceId)).mesh_user_id === 'u-registrar');
    const row = await rowOf(srv, deviceId);
    assert.deepEqual([row.label, row.kind, row.enrolled_by, row.mesh_key], ['טלפון ידני', 'phone', 'u-registrar', key.x]);
    assert.deepEqual(binds.map(b => [b.deviceId, b.kind]), [[deviceId, 'phone']]);
    assert.deepEqual(await page.evaluate(() => [window.__app.bound, window.__app.devices.at(-1)]), [1, { deviceId, label: 'טלפון ידני' }]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('the phone app at / (its home): its own enrollment still on its way when the user taps "רישום המכשיר": one phone, and the form gives way to the list', { timeout: 150_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const key = appPublicKey();
    const { page, enrolls, own, log, errors } = await openPage(browser, { viewport: { width: 390, height: 844 }, app: { kind: 'phone', key }, auto: { delay: 2500, pass: true } });
    await signInAt(page, srv.base, '/');
    const label = page.getByLabel('שם המכשיר');
    await label.waitFor();
    await waitFor(() => own.length === 1);                  // the app's own enrollment is on its way (a slow network)
    await label.fill('טלפון ידני');
    await page.getByRole('button', { name: 'רישום המכשיר' }).click();
    await page.locator('.scard').first().waitFor();
    assert.equal(await page.getByRole('button', { name: 'רישום המכשיר' }).count(), 0, 'the form is gone');
    await page.getByText('נרשם. עכשיו אפשר לרשום.').waitFor();
    assert.deepEqual([enrolls.length, log], [0, ['own sent', 'own passed']], 'the tap waited for it and enrolled nothing more');
    const phones = await activePhones(srv);
    const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
    assert.deepEqual(phones.map(p => p.id), [deviceId], 'one phone, the one the page keeps');
    assert.ok(phones[0].label.startsWith('טלפון: '));
    await waitFor(async () => (await rowOf(srv, deviceId)).mesh_key === key.x);
    assert.equal(await page.evaluate(() => location.pathname), '/');
    assert.ok(await noSideScroll(page));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('the phone app: its own enrollment done while the form is open, at / and at /register: the list comes by itself, no tap needed', { timeout: 200_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    for (const [i, path] of ['/', '/register'].entries()) {
      const { context, page, own, errors } = await openPage(browser, { viewport: { width: 1280, height: 900 }, app: { kind: 'phone', key: appPublicKey() }, auto: { delay: 2000, pass: true } });
      await signInAt(page, srv.base, path);
      await page.getByLabel('שם המכשיר').waitFor();
      await waitFor(() => own.length === 1);
      await page.locator('.scard').first().waitFor();
      assert.equal(await page.getByRole('button', { name: 'רישום המכשיר' }).count(), 0, path);
      assert.equal(await page.evaluate(() => location.pathname), path);
      const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
      const phones = await activePhones(srv);
      assert.equal(phones.length, i + 1, path);
      assert.ok(phones.some(p => p.id === deviceId), path);
      assert.deepEqual(errors, [], path);
      await context.close();
    }
  } finally { await browser.close(); await srv.close(); }
});

test('the phone app at /: "רישום מחדש" chosen while its own enrollment is on its way: the phone is enrolled once, and the user is told the earlier one was not replaced', { timeout: 150_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const call = apiOf(srv);
    await call('POST', '/api/login/password', { email: DEMO_USERS.registrar.email, password: DEMO_USERS.registrar.password }, 'registrar');
    const earlier = await call('POST', '/api/devices/enroll', { label: 'הטלפון של הרושם', publicKey: (await pageKey()).jwk, kind: 'phone' }, 'registrar');
    assert.equal(earlier.status, 200);
    const { page, enrolls, own, log, errors } = await openPage(browser, { viewport: { width: 390, height: 844 }, app: { kind: 'phone', key: appPublicKey() }, auto: { delay: 3000, pass: true } });
    await signInAt(page, srv.base, '/');
    await page.locator('option', { hasText: 'רישום מחדש: הטלפון של הרושם' }).waitFor({ state: 'attached' });
    await waitFor(() => own.length === 1);
    await page.getByLabel('מכשיר קיים').selectOption(earlier.body.deviceId);
    await page.getByRole('button', { name: 'רישום המכשיר' }).click();
    await page.locator('.scard').first().waitFor();
    const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
    const ownLabel = (await rowOf(srv, deviceId)).label;
    await page.getByText(`המכשיר כבר נרשם בשם "${ownLabel}", ולכן "הטלפון של הרושם" לא הוחלף ונשאר רשום. מנהל יכול לבטל אותו במסך הטאבלטים.`).waitFor();
    assert.equal(await page.getByText('נרשם. עכשיו אפשר לרשום.').count(), 0, 'not the plain "enrolled" message');
    assert.deepEqual([enrolls.length, log], [0, ['own sent', 'own passed']], 'no replace request was sent');
    assert.equal((await rowOf(srv, earlier.body.deviceId)).revoked_at, null, 'nothing is revoked by itself');
    assert.deepEqual((await activePhones(srv)).map(p => p.id).sort(), [deviceId, earlier.body.deviceId].sort());
    assert.ok(await noSideScroll(page));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('moving to another screen while "רישום המכשיר" is on its way: the enrollment finishes, and that screen stays', { timeout: 150_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const { page, enrolls, errors } = await openPage(browser, { viewport: { width: 1280, height: 900 }, manualDelay: 3000 });
    await signInAt(page, srv.base, '/register', 'admin');
    await page.getByLabel('שם המכשיר').fill('טאבלט בדרך');
    await page.getByRole('button', { name: 'רישום המכשיר' }).click();
    await waitFor(() => enrolls.length === 1);
    await page.evaluate(async () => (await import('/nav.mjs')).go('/students'));
    await waitFor(() => page.evaluate(async () => !!(await (await import('/offline.mjs')).getDevice())));
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => location.pathname), '/students');
    assert.deepEqual([await page.locator('#reg').count(), await page.locator('#device-enroll').count()], [0, 0], 'the register screen did not come back over it');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('the phone app: its own enrollment fails while the tap waits: the tap enrolls after it; another call during the tap\'s enrollment adds nothing', { timeout: 150_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const { page, enrolls, own, log, errors } = await openPage(browser, { viewport: { width: 1280, height: 900 }, app: { kind: 'phone', key: appPublicKey() }, auto: { delay: 2000, pass: false }, manualDelay: 2000 });
    await signInAt(page, srv.base, '/register');
    const label = page.getByLabel('שם המכשיר');
    await label.waitFor();
    await waitFor(() => own.length === 1);
    await label.fill('טלפון ידני');
    await page.getByRole('button', { name: 'רישום המכשיר' }).click();
    await waitFor(() => enrolls.length === 1);                // the tap's own request, held on its way
    assert.deepEqual(log, ['own sent', 'own cut', 'manual sent'], 'the tap waited until the app\'s own enrollment failed');
    // the other direction: an enrollment asked for while the tap's is on its way (as the app's own would be) waits, adds nothing
    const second = await page.evaluate(async () => (await (await import('/ctx.mjs')).ctx.enrollDevice({ label: 'קריאה שנייה' })).deviceId);
    await page.locator('.scard').first().waitFor();
    const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
    assert.equal(second, deviceId);
    assert.equal(enrolls.length, 1);
    assert.deepEqual((await activePhones(srv)).map(p => [p.id, p.label]), [[deviceId, 'טלפון ידני']]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('the phone app: "רישום מחדש" of an earlier registration replaces it as a phone, in the mesh', { timeout: 150_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    // the registrar's earlier registration of this phone (before its page data was cleared)
    const call = apiOf(srv);
    await call('POST', '/api/login/password', { email: DEMO_USERS.registrar.email, password: DEMO_USERS.registrar.password }, 'registrar');
    const earlier = await call('POST', '/api/devices/enroll', { label: 'הטלפון של הרושם', publicKey: (await pageKey()).jwk }, 'registrar');
    assert.equal(earlier.status, 200);
    const key = appPublicKey();
    const { page, enrolls, errors } = await openPage(browser, { viewport: { width: 1280, height: 900 }, app: { kind: 'phone', key } });
    await login(page, srv.base, 'registrar');
    await page.goto(srv.base + '/register');
    await page.getByLabel('שם המכשיר').fill('טלפון ידני');
    const replace = page.getByLabel('מכשיר קיים');
    await page.locator('option', { hasText: 'רישום מחדש: הטלפון של הרושם' }).waitFor({ state: 'attached' });
    await replace.selectOption(earlier.body.deviceId);
    await page.getByRole('button', { name: 'רישום המכשיר' }).click();
    await page.locator('.scard').first().waitFor();
    assert.deepEqual([enrolls.length, enrolls[0].kind, enrolls[0].replaceDeviceId], [1, 'phone', earlier.body.deviceId]);
    const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
    await waitFor(async () => (await rowOf(srv, deviceId)).mesh_user_id === 'u-registrar');
    const row = await rowOf(srv, deviceId);
    assert.deepEqual([row.label, row.kind, row.mesh_key], ['הטלפון של הרושם', 'phone', key.x], 'the old name carries over, now a phone');
    assert.ok((await rowOf(srv, earlier.body.deviceId)).revoked_at, 'the earlier registration is revoked');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('a browser (on a computer and on a phone) and the managed tablet\'s app, at / (a registrar\'s home): "רישום המכשיר" as before, the list comes, no kind and no key binding', { timeout: 200_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const runs = [
      { what: 'browser, computer', viewport: { width: 1280, height: 900 } },
      { what: 'browser, phone', viewport: { width: 390, height: 844 } },
      { what: 'tablet app', viewport: { width: 800, height: 1280 }, app: { kind: null, key: appPublicKey() } },
    ];
    for (const run of runs) {
      const { context, page, enrolls, binds, own, errors } = await openPage(browser, run);
      await signInAt(page, srv.base, '/');
      const label = page.getByLabel('שם המכשיר');
      await label.waitFor();
      assert.equal(await label.inputValue(), 'טאבלט ', run.what);
      await page.getByText('פעם אחת לכל טאבלט').waitFor();
      await page.getByText('למשל "טאבלט חדר אוכל"').waitFor();
      if (run.viewport.width < 500) assert.ok(await noSideScroll(page), run.what);
      await label.fill(`טאבלט ${run.what}`);
      await page.getByRole('button', { name: 'רישום המכשיר' }).click();
      await page.locator('.scard').first().waitFor();
      assert.deepEqual([await page.evaluate(() => location.pathname), await page.locator('#device-enroll').count()], ['/', 0], run.what);
      assert.equal(enrolls.length, 1, run.what);
      assert.deepEqual(Object.keys(enrolls[0]).sort(), ['label', 'publicKey'], run.what);
      const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
      const row = await rowOf(srv, deviceId);
      assert.deepEqual([row.label, row.kind, row.enrolled_by, row.mesh_user_id], [`טאבלט ${run.what}`, null, 'u-registrar', null], run.what);
      if (run.app) assert.deepEqual(await page.evaluate(() => window.__app.devices.at(-1)), { deviceId, label: `טאבלט ${run.what}` }, run.what);
      // the tablet's key is bound when its app asks (its report, src/android.mjs), not right after the enrollment
      await page.waitForTimeout(1500);
      assert.deepEqual([binds, own], [[], []], run.what);
      assert.deepEqual(errors, [], run.what);
      await context.close();
    }
  } finally { await browser.close(); await srv.close(); }
});

test('the server: a phone enrolled again by hand (kind "phone", replacing its earlier registration) is a phone, and binding its key approves it in the mesh', async () => {
  const t = await setup();
  try {
    await t.login('registrar');
    const old = await device(t, { label: 'טלפון ישן', who: 'registrar', kind: 'phone' });
    const key = await pageKey();
    const r = await t.call('POST', '/api/devices/enroll', { label: 'טלפון ידני', publicKey: key.jwk, replaceDeviceId: old.deviceId, kind: 'phone' }, 'registrar');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.label, 'טלפון ישן');
    const ts = t.clock.t;
    // the same app key as before (the Keystore outlives the page's data), bound with the user signed in
    const bound = await t.call('POST', '/api/devices/native-key', { deviceId: r.body.deviceId, ts, key: { x: old.app.jwk.x, y: old.app.jwk.y },
      signature: await key.signText(nativeKeyText(r.body.deviceId, ts, old.app.jwk)), kind: 'phone' }, 'registrar');
    assert.deepEqual(bound.body, { bound: true, changed: true, mesh: true });
    const rows = (await t.db.query('SELECT id, kind, revoked_at, mesh_user_id, mesh_key FROM devices WHERE id = ANY($1)', [[old.deviceId, r.body.deviceId]])).rows;
    const fresh = rows.find(x => x.id === r.body.deviceId), gone = rows.find(x => x.id === old.deviceId);
    assert.deepEqual([fresh.kind, fresh.revoked_at, fresh.mesh_user_id, fresh.mesh_key], ['phone', null, 'u-registrar', old.app.jwk.x]);
    assert.ok(gone.revoked_at);
    // the same request without kind (a browser, the tablet's app): a plain device, as before
    const plain = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט', publicKey: (await pageKey()).jwk }, 'registrar');
    assert.equal((await t.db.query('SELECT kind FROM devices WHERE id = $1', [plain.body.deviceId])).rows[0].kind, null);
  } finally { await t.close(); }
});
