// Round 22, from the tablet test of APK 1.6.0 (the page only, no new APK): a real browser against the demo server.
//  1. The app's code screen and notification said "מחובר · הכל מעודכן" while the server did not answer: the sign-in page behind the
//     code screen has no #conn, and renderConn() returned before telling the app anything. Now the status goes to the app on every
//     change, both ways, and a moment of "connecting" (a reload, the network back) does not flash "offline".
//  2. The connection pill in portrait / on a phone, offline with updates waiting, looked exactly like offline with nothing waiting.
//     Now a number on the icon says how many wait, at every width.
//  3. The sign-in page scrolled sideways without end (the trap field 9999px to the left in a right-to-left page).
//  4. "כניסה עם קוד אישי" also in the app on a phone that holds a list of people (signinState().count); a browser has neither.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { browserPerFile, enroll, login, waitFor } from './helpers.mjs';
import { openSeededDb } from './seeded-db.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

const browserFor = browserPerFile();

/**
 * the demo server, with a switch that makes it stop answering (the Wi-Fi stays up; requests to the API just hang).
 * It is closed after the test t, also when the test fails or times out.
 */
async function startServer(t) {
  const db = await openSeededDb({ students: 24 });
  const server = createApp({ db, demo: true, cipher: internalCipher('cd'.repeat(32)), transports: demoTransports() });
  const [handler] = server.listeners('request');
  server.removeAllListeners('request');
  let silent = false;
  server.on('request', (req, res) => { if (silent && req.url.startsWith('/api/')) return; handler(req, res); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let closing = null;
  const close = () => (closing ??= (async () => { server.closeAllConnections(); server.close(); await db.close(); })());
  t.after(close);
  return {
    db, base: `http://127.0.0.1:${server.address().port}`,
    silence() { silent = true; server.closeAllConnections(); },      // the open live channel drops, and nothing answers any more
    answer() { silent = false; },
    close,
  };
}

/** window.RishumNative as the Android app gives it (public/native.mjs), recording what the page tells it */
function fakeApp({ deviceOwner, count, wifi }) {
  window.__statuses = [];
  window.__locked = 0;
  window.RishumNative = {
    info: () => JSON.stringify({ app: 'test', versionCode: 160, kiosk: deviceOwner, locked: deviceOwner, deviceOwner, online: navigator.onLine }),
    setStatus: json => { window.__statuses.push({ ...JSON.parse(json), at: Date.now() }); },
    signinState: () => JSON.stringify({ enabled: deviceOwner, saved: false, count }),
    lock: () => { window.__locked += 1; },
    ...(wifi ? { openWifi: () => {} } : {}),
  };
}

const signInPage = page => page.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor();
const lastStatus = page => page.evaluate(() => window.__statuses.at(-1) ?? null);
const statusesFrom = (page, n = 0) => page.evaluate(from => window.__statuses.slice(from).map(s => s.online), n);
/**
 * How many statuses the app got, once no more come for a second. The page reports one change more than once (going offline: the
 * browser's "offline" and the live channel's state each run renderConn), one after the other; on a busy machine the second came
 * after the test had counted, and looked like a status sent after the network came back (CI, 2026-11-24).
 */
const settledCount = async page => {
  for (let n = -1; ;) {
    const m = await page.evaluate(() => window.__statuses.length);
    if (m === n) return m;
    n = m;
    await page.waitForTimeout(1000);
  }
};
const noSideScroll = page => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));

test('the sign-in page behind the tablet code screen tells the app: connected, offline when the server stops answering, connected again, without flashes', { timeout: 150_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 601, height: 960 }, serviceWorkers: 'block' });
    await context.addInitScript(fakeApp, { deviceOwner: true, count: 0, wifi: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(srv.base);
    await signInPage(page);
    assert.equal(await page.locator('#conn').count(), 0, 'the sign-in page has no connection indicator of its own');

    // the server answers: "connected" reaches the app (before: nothing at all was sent from this page)
    await waitFor(async () => (await lastStatus(page))?.online === true);
    assert.deepEqual((await statusesFrom(page)).filter(o => o === false), [], 'no "offline" while the channel was connecting');
    assert.equal((await lastStatus(page)).title, 'מחובר');

    // the server stops answering (Wi-Fi still up): "offline" within a few seconds
    srv.silence();
    await waitFor(async () => (await lastStatus(page))?.online === false, 25_000);
    assert.equal((await lastStatus(page)).title, 'אופליין');
    // ...and it answers again: "connected" comes back by itself (a new connection, the old one was left hanging)
    srv.answer();
    await waitFor(async () => (await lastStatus(page))?.online === true, 25_000);

    // the next registrar is chosen and the page opens again: no "offline" for the moment of connecting (measured 0.3s on the tablet)
    await page.reload();
    await signInPage(page);
    await waitFor(async () => (await lastStatus(page))?.online === true);
    await page.waitForTimeout(1500);
    assert.deepEqual(await statusesFrom(page), (await statusesFrom(page)).map(() => true), 'only "connected" after the reload');

    // the network drops and comes back: "offline", then "connected", with no "offline" again in between
    await context.setOffline(true);
    await waitFor(async () => (await lastStatus(page))?.online === false);
    const before = await settledCount(page);                // every report of the offline state is in
    const back = Date.now();
    await context.setOffline(false);
    await waitFor(async () => (await lastStatus(page))?.online === true, 25_000);
    // a flash comes after the first "connected" (0.3s on the tablet): the statuses are read once no more come for a second
    await settledCount(page);
    // (the message lists the statuses since the count, with their time from the network's return)
    const since = await page.evaluate(([n, t]) => window.__statuses.slice(n).map(s => `${s.online}@${s.at - t}ms`), [before, back]);
    assert.equal((await statusesFrom(page, before)).indexOf(false), -1, `no flash of "offline" while connecting again: ${since.join(', ')}`);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('offline with updates waiting: a number on the connection icon, at every width and outside the register screen', { timeout: 150_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await enroll(page, srv.base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.scard').first().waitFor();
    await context.setOffline(true);
    const cards = page.locator('.scard:not([disabled])');
    for (let i = 0; i < 3; i++) await cards.nth(i).click();
    await waitFor(async () => (await page.locator('#conn').innerText()).includes('אופליין · יש עדכונים שממתינים לשליחה'));
    // away from the register screen (from the side menu)
    await page.locator('.sidebar a.nav-link[href="/events"]').click();
    await page.waitForURL(/\/events$/);
    const badge = page.locator('#conn .conn-badge');
    for (const width of [1280, 601, 360, 280]) {
      await page.setViewportSize({ width, height: 900 });
      await waitFor(async () => (await badge.isVisible()) && (await badge.innerText()) === '3');
      // the number is inside the pill (which clips on narrow screens) and on the screen
      const [b, pill] = await Promise.all([badge.boundingBox(), page.locator('#conn').boundingBox()]);
      assert.ok(b.width >= 12 && b.height >= 12, `badge drawn at ${width}px`);
      assert.ok(b.y >= pill.y - 0.5 && b.y + b.height <= pill.y + pill.height + 0.5 && b.x >= pill.x - 0.5 && b.x + b.width <= pill.x + pill.width + 0.5, `badge inside the pill at ${width}px`);
      const s = await noSideScroll(page);
      assert.equal(s.scroll, s.width, `no sideways scroll at ${width}px`);
    }
    // back online: everything is sent and the number goes away
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await waitFor(async () => (await srv.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n === 3, 30_000);
    await waitFor(async () => (await badge.count()) === 0, 30_000);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the same number in the app on a tablet in portrait, where the pill is only the icon', { timeout: 150_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 601, height: 960 } });
    await context.addInitScript(fakeApp, { deviceOwner: false, count: 0, wifi: true });
    const page = await context.newPage();
    await enroll(page, srv.base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.scard').first().waitFor();
    assert.equal(await page.locator('.topbar-app').count(), 1);
    await context.setOffline(true);
    const cards = page.locator('.scard:not([disabled])');
    for (let i = 0; i < 2; i++) await cards.nth(i).click();
    await waitFor(async () => (await page.locator('#conn .conn-badge').innerText().catch(() => '')) === '2');
    // away from the register screen: the page opens again from the device, offline
    await page.goto(srv.base + '/events');
    await page.locator('#conn').waitFor();
    await waitFor(async () => (await page.locator('#conn .conn-badge').innerText().catch(() => '')) === '2');
    assert.equal(await page.locator('#conn .conn-text').isVisible(), false, 'in portrait the pill is the icon only');
    assert.ok(await page.locator('#conn .conn-badge').isVisible());
    // the app hears it too: offline, two waiting
    await waitFor(async () => { const s = await lastStatus(page); return s?.online === false && s.waiting === 2; });
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the sign-in page does not scroll sideways at any width, and the trap field still catches a bot', { timeout: 120_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 601, height: 960 } });
    const page = await context.newPage();
    await page.goto(srv.base);
    await signInPage(page);
    for (const width of [601, 1280, 360, 280]) {
      await page.setViewportSize({ width, height: 900 });
      const s = await noSideScroll(page);
      assert.equal(s.scroll, s.width, `sign-in page ${width}px wide scrolls to ${s.scroll}px`);
    }
    await page.setViewportSize({ width: 601, height: 960 });
    const trap = page.locator('input[name="hp_x7"]');
    assert.equal(await trap.count(), 1);
    const box = await trap.boundingBox();
    assert.ok(box.width <= 1 && box.height <= 1, 'a person does not see the trap field');
    assert.equal(await trap.evaluate(e => getComputedStyle(e).opacity), '0');
    // a bot fills every field: the usual answer, but no code is sent, and the attempt is in the log
    await page.getByLabel('טלפון או מייל', { exact: true }).fill(DEMO_USERS.registrar.email);
    await trap.fill('bot', { force: true });
    await page.getByRole('button', { name: 'קבלת קוד אימות' }).click();
    const info = page.locator('.notice-info');
    await info.waitFor();
    assert.match(await info.innerText(), /אם כתובת המייל רשומה אצלנו/);
    await waitFor(async () => (await srv.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.bot_failed' AND entity_id = 'honeypot'")).rows[0].n === 1);
    // a person (the trap empty): the code is sent (the demo shows it)
    await trap.fill('', { force: true });
    await page.getByRole('button', { name: 'קבלת קוד אימות' }).click();
    await waitFor(async () => /קוד ההדגמה/.test(await info.innerText()));
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('"כניסה עם קוד אישי": on a managed tablet, in the app on a phone with a list of people, not in a browser', { timeout: 120_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const cases = [
      [{ deviceOwner: true, count: 0 }, true],
      [{ deviceOwner: false, count: 2 }, true],
      [{ deviceOwner: false, count: 0 }, false],
      [null, false],
    ];
    for (const [app, shown] of cases) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      if (app) await context.addInitScript(fakeApp, { ...app, wifi: false });
      const page = await context.newPage();
      await page.goto(srv.base);
      await signInPage(page);
      const btn = page.getByRole('button', { name: 'כניסה עם קוד אישי' });
      assert.equal(await btn.count(), shown ? 1 : 0, JSON.stringify(app));
      if (shown) { await btn.click(); assert.equal(await page.evaluate(() => window.__locked), 1, 'back to the app\'s code screen'); }
      await context.close();
    }
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('a registrar is greeted at the top of the register screen with his full name, also offline; other roles are not', { timeout: 150_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 601, height: 960 } });
    const page = await context.newPage();
    await enroll(page, srv.base, 'registrar');
    const name = (await srv.db.query("SELECT display_name FROM users WHERE id = 'u-registrar'")).rows[0].display_name;
    const hello = page.locator('.reg-hello');
    await hello.waitFor();
    assert.equal(await hello.innerText(), `שלום, ${name}`);
    // portrait tablet, landscape tablet, phone: one line at the top, nothing pushed sideways, no "null"
    for (const [width, height] of [[601, 960], [1024, 600], [390, 844]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await hello.isVisible(), `greeting shown at ${width}px`);
      const s = await noSideScroll(page);
      assert.equal(s.scroll, s.width, `no sideways scroll at ${width}px`);
      assert.doesNotMatch(await page.locator('#main').innerText(), /\bnull\b|undefined/);
    }
    // offline, from the saved user
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    await page.reload();
    await hello.waitFor();
    assert.equal(await hello.innerText(), `שלום, ${name}`);
    await context.close();

    // an admin registers too, and has the dashboard's greeting instead: nothing here
    const admin = await browser.newContext({ viewport: { width: 601, height: 960 } });
    const adminPage = await admin.newPage();
    await enroll(adminPage, srv.base);
    await adminPage.locator('#reg').waitFor();
    assert.equal(await adminPage.locator('.reg-hello').count(), 0);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('after a send the app shows "הכל עודכן · 100%" for a moment, then "מחובר" with nothing waiting (it stayed at 100%)', { timeout: 150_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 601, height: 960 } });
    await context.addInitScript(fakeApp, { deviceOwner: false, count: 0, wifi: false });
    const page = await context.newPage();
    await enroll(page, srv.base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.scard').first().waitFor();
    await context.setOffline(true);
    const cards = page.locator('.scard:not([disabled])');
    for (let i = 0; i < 2; i++) await cards.nth(i).click();
    await waitFor(async () => { const s = await lastStatus(page); return s?.online === false && s.waiting === 2; });
    const from = await page.evaluate(() => window.__statuses.length);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    // sent, 100%...
    await waitFor(async () => page.evaluate(n => window.__statuses.slice(n).some(s => s.title === 'הכל עודכן'), from), 30_000);
    // ...and then the final state by itself, with nothing else happening
    await waitFor(async () => { const s = await lastStatus(page); return s?.title === 'מחובר' && s.waiting === 0 && s.online === true; }, 10_000);
    assert.equal((await srv.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n, 2);
    await page.waitForTimeout(4000);
    const last = await lastStatus(page);
    assert.equal(last.title, 'מחובר', 'it stays "connected"');
    assert.equal(last.body, 'הכל מעודכן.');
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('a screen that could not load without a connection loads by itself once the connection is back (students stayed on E000)', { timeout: 150_000 }, async t => {
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await login(page, srv.base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.topbar').waitFor();
    const { last_name: lastName } = (await srv.db.query('SELECT last_name FROM students ORDER BY last_name LIMIT 1')).rows[0];
    await context.setOffline(true);
    await page.locator('.sidebar a.nav-link[href="/students"]').click();
    // the students screen's own error: the dashboard may still have been loading when the network dropped, and then it shows the
    // same error first (CI, 24.11: the test went on with the dashboard's error, before the students screen had asked for anything)
    const error = page.locator('#main .page').filter({ has: page.locator('.page-title', { hasText: 'מסד תלמידים' }) }).locator('.empty-error');
    await error.waitFor();
    assert.match(await error.innerText(), /אין חיבור לאינטרנט/);
    assert.match(await error.innerText(), /E000/);
    let retries = 0;
    page.on('request', r => { if (r.url().includes('/api/students')) retries += 1; });
    await context.setOffline(false);
    // nobody presses "נסה שוב"
    await waitFor(async () => (await page.locator('#main .empty-error').count()) === 0 && (await page.locator('#main').innerText()).includes(lastName), 20_000);
    await page.waitForTimeout(3000);
    assert.ok(retries >= 1 && retries <= 4, `tried again once when the connection came back, not in a loop (${retries} requests)`);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('a screen tries again by itself only while it is the one the user is on: after moving to another, the old one is not drawn over it', { timeout: 120_000 }, async t => {
  // CI, 24.11: the dashboard could not load without a connection, the user went to the students screen, and while that one was still
  // loading (the dashboard's error still shown) the connection came back: the dashboard tried again and was drawn over the students.
  // errorState as a screen uses it (the app's own public/ui.mjs): an error of a server that did not answer while the device is online,
  // which tries again the moment the connection is back, and after 10 seconds. The retry counts itself and replaces the error, as a
  // screen drawn again does. A computer on the screen it stays on, a phone that moves on (the address changes, as a link in the menu
  // does before the new screen is drawn).
  const browser = browserFor(t);
  const srv = await startServer(t);
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const stay = await context.newPage();
    await login(stay, srv.base);
    const move = await context.newPage();
    await move.setViewportSize({ width: 390, height: 844 });
    await move.goto(srv.base);
    await move.locator('.topbar').waitFor();
    const show = (page, key) => page.evaluate(async key => {
      const { errorState } = await import('/ui.mjs');
      window.__tries ??= {};
      window.__tries[key] = 0;
      const node = errorState(Object.assign(new Error('השרת לא זמין כרגע'), { status: 0, offline: true }), () => { window.__tries[key] += 1; node.remove(); });
      node.dataset.key = key;
      document.body.append(node);           // not in #main: a redraw of the screen under it must not take it away
    }, key);
    const tries = (page, key) => page.evaluate(key => window.__tries[key], key);
    const online = page => page.evaluate(() => dispatchEvent(new Event('online')));

    // the screen it stays on: once when the connection is back...
    await show(stay, 'back');
    await online(stay);
    assert.equal(await tries(stay, 'back'), 1, 'tried again the moment the connection is back');
    // ...and, without that, after 10 seconds
    await show(stay, 'later');
    // moved to another screen, the error still shown: neither when the connection is back nor after 10 seconds
    await show(move, 'moved');
    const from = new URL(move.url()).pathname;
    await move.evaluate(() => history.pushState(null, '', '/events'));
    await online(move);
    await move.waitForTimeout(10_500);
    assert.equal(await tries(stay, 'later'), 1, 'tried again after 10 seconds');
    assert.equal(await tries(move, 'moved'), 0, `the screen of ${from} was not tried again over /events`);
    assert.equal(await move.locator('.empty-error[data-key="moved"]').count(), 1, 'the error is still there until the new screen is drawn');
  } finally {
    await browser.close();
    await srv.close();
  }
});
