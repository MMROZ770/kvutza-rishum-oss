// The phone app with a list of personal codes (1.7.0), the page's part, in a real browser against the demo server:
//  1. The user (24.11): every session of the phone app goes by the phone's setting (12 hours by default), also a one-time code.
//     Right after the sign-in the session is not bound yet (the site's hour, 60); the app's signed report binds it and calls
//     rishumApp.refreshMe, and the page takes the phone's time from /api/me at once. After it the page signs out and tells the app
//     (setUser(null)), which shows its code screen (Signin.onSignedOut). The binding itself: test/phone-session.test.mjs. With a
//     fake clock: the demo gives no idle time (/api/me idleMinutes: null), so the test hands the page the production values.
//  2. The review: the app's lockDown while the page was still loading reloaded it instead of the page's showLogin, so the saved user
//     stayed, and offline he came back behind the code screen. The app now says signedIn: false (signinState), and the page drops
//     the saved user as it loads (public/app.mjs, appSaysNobodyIn).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, login, startServer, waitFor } from './helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';

/**
 * window.RishumNative as the phone app gives it, with a list of `count` people. What the page tells it (setUser) is kept in
 * localStorage ('fake:user', and each setUser(null) counted in 'fake:nulls'). signinState().signedIn follows it as in the real app
 * (Bridge.setUser keeps "user"; Signin.anyoneIn), unless a test sets 'fake:signedIn' (the app's lockDown: 'false').
 */
function fakePhoneApp({ count, version = '1.7.0' }) {
  const v170 = version === '1.7.0';
  const signedIn = () => {
    const forced = localStorage.getItem('fake:signedIn');
    if (forced) return forced !== 'false';
    const user = localStorage.getItem('fake:user');
    return !!user && user !== 'null';
  };
  window.RishumNative = {
    info: () => JSON.stringify({ app: version, versionCode: v170 ? 36 : 35, kiosk: false, locked: false, deviceOwner: false, online: navigator.onLine, kind: 'phone' }),
    setStatus: () => {}, setDevice: () => {}, setAccount: () => {}, openWifi: () => {}, lock: () => {},
    setUser: json => {
      try {
        localStorage.setItem('fake:user', json);
        if (json === 'null') localStorage.setItem('fake:nulls', String(Number(localStorage.getItem('fake:nulls') || 0) + 1));
      } catch { /* none */ }
    },
    signinState: () => JSON.stringify({ enabled: true, saved: false, count, ...(v170 && count > 0 ? { signedIn: signedIn() } : {}) }),
    nativeKeyBound: () => true,
  };
}

/**
 * signs in (as a one-time code in production: /api/me idleMinutes 60); bound: the app's report bound the session and the server
 * now says the phone's 720 (refreshMe). Then `minutes` pass with no touch. Returns whether the page signed out, and what the app
 * was told last (setUser).
 */
async function withoutATouch(browser, base, { app = null, bound = false, minutes }) {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
  if (app) await context.addInitScript(fakePhoneApp, app);
  const served = { idle: 60 };
  // the service worker leaves /api/ to the network (public/sw.js), so every /api/me passes this route
  await context.route(/\/api\/me(\?|$)/, async route => {
    const res = await route.fetch();
    if (res.status() !== 200) return route.fulfill({ response: res });
    return route.fulfill({ response: res, json: { ...(await res.json()), idleMinutes: served.idle } });
  });
  const page = await context.newPage();
  await page.clock.install();
  await login(page, base, 'registrar');
  if (bound) {
    served.idle = 720;
    await page.evaluate(() => window.rishumApp.refreshMe());
    assert.equal(await page.evaluate(async () => (await (await import('/offline.mjs')).kvGet('me')).idleMinutes), 720, 'kept for the next start');
  }
  await page.clock.fastForward(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`);
  // the check also runs as the app comes back to the screen (focus), not only every half minute. The half-minute check fires once in
  // the jump (fastForward) too, and may be signing out already: then the page is leaving for the sign-in page, and the focus had
  // nothing left to do ("Execution context was destroyed" in CI, 25.11.2026). Whether he is out, and what the app heard, is below.
  await page.evaluate(() => dispatchEvent(new Event('focus'))).catch(error => {
    if (!/Execution context was destroyed|navigat/i.test(error.message)) throw error;
  });
  const out = await page.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor({ timeout: 8_000 }).then(() => true, () => false);
  const result = { out, told: await page.evaluate(() => localStorage.getItem('fake:user')), topbar: await page.locator('.topbar').count() };
  await context.close();
  return result;
}

test('the phone app: the session bound to the phone goes by its 12 hours, also a one-time code; then the app hears the sign-out', { timeout: 300_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    const app = { count: 3 };
    const stillIn = await withoutATouch(browser, srv.base, { app, bound: true, minutes: 61 });
    assert.deepEqual([stillIn.out, stillIn.topbar], [false, 1], 'bound: past the site\'s hour, still in');
    const late = await withoutATouch(browser, srv.base, { app, bound: true, minutes: 721 });
    assert.deepEqual([late.out, late.told], [true, 'null'], 'after 12 hours: signed out, and the app heard it (its code screen)');
    // not bound (the seconds before the report, an older app, a browser): the site's hour
    const unbound = await withoutATouch(browser, srv.base, { app, minutes: 61 });
    assert.deepEqual([unbound.out, unbound.told], [true, 'null']);
    assert.equal((await withoutATouch(browser, srv.base, { minutes: 61 })).out, true, 'a browser: the site\'s hour');
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the review: after the app\'s lockDown (signedIn: false) the saved user is not shown when the page loads, also offline', { timeout: 180_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    const open = async version => {
      const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
      await context.addInitScript(fakePhoneApp, { count: 3, version });
      const page = await context.newPage();
      await login(page, srv.base, 'registrar');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();                                   // under the service worker, so the page opens offline
      await page.locator('.topbar').waitFor();
      await context.setOffline(true);
      return { context, page };
    };
    const savedMe = page => page.evaluate(async () => !!(await (await import('/offline.mjs')).kvGet('me')));

    // the app still has him in: offline, the page opens as him from what it saved
    const a = await open('1.7.0');
    await a.page.reload();
    await a.page.locator('.topbar').waitFor();
    assert.equal(await savedMe(a.page), true);
    // the app's lockDown while the page was loading: it says nobody is in, and reloads the page (not showLogin)
    await a.page.evaluate(() => localStorage.setItem('fake:signedIn', 'false'));
    await a.page.reload();
    await a.page.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor({ timeout: 15_000 });
    assert.equal(await a.page.locator('.topbar').count(), 0, 'the saved user does not come back behind the code screen');
    assert.equal(await savedMe(a.page), false, 'and it is gone');
    assert.equal(await a.page.evaluate(() => localStorage.getItem('fake:user')), 'null', 'the app hears nobody is in');
    await a.context.close();

    // an older app does not say signedIn: as before
    const b = await open('1.6.2');
    await b.page.evaluate(() => localStorage.setItem('fake:signedIn', 'false'));
    await b.page.reload();
    await b.page.locator('.topbar').waitFor();
    await b.context.close();
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the review: a slow /api/me right after a sign-in (8 seconds) does not loop: he stays in, and the app is not told "nobody"', { timeout: 180_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
    await context.addInitScript(fakePhoneApp, { count: 3 });
    const slow = { on: false };
    await context.route(/\/api\/me(\?|$)/, async route => {
      if (slow.on) await new Promise(r => setTimeout(r, 8_000));
      await route.continue().catch(() => {});          // the page may have moved on (a reload): nothing to answer
    });
    const page = await context.newPage();
    await page.goto(srv.base);
    await page.getByLabel('שם משתמש, מייל או טלפון', { exact: true }).fill(DEMO_USERS.registrar.email);
    await page.getByLabel('סיסמה', { exact: true }).fill(DEMO_USERS.registrar.password);
    assert.equal(await page.evaluate(() => localStorage.getItem('fake:user')), 'null', 'the sign-in page told the app: nobody is in');
    // from here every /api/me takes 8 seconds: more than the 6 the page waits before it shows the sign-in page
    slow.on = true;
    await page.evaluate(() => localStorage.setItem('fake:nulls', '0'));
    let loads = 0;
    page.on('load', () => { loads += 1; });
    await page.getByRole('button', { name: 'כניסה בסיסמה', exact: true }).click();
    // the late answer comes in: the page tells the app who is in, then reloads, and the reload keeps him
    await page.locator('.topbar').waitFor({ timeout: 40_000 });
    const settled = loads;
    await page.waitForTimeout(12_000);                   // the check in the background (verifyMe) is slow too: no reload after it
    assert.equal(loads, settled, 'no more reloads (before the fix: the reload dropped him, and it went round)');
    assert.equal(await page.locator('.topbar').count(), 1);
    assert.notEqual(await page.evaluate(() => localStorage.getItem('fake:user')), 'null', 'the app knows who is in');
    assert.equal(await page.evaluate(() => localStorage.getItem('fake:nulls')), '0', 'a slow server is not "nobody is in"');
    await context.close();
  } finally {
    await browser.close();
    await srv.close();
  }
});
test('the review: "יציאה" with a slow (8 seconds) or failing /api/me tells the app (its code screen); a late 401 does too', { timeout: 240_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    const appTold = page => page.evaluate(() => localStorage.getItem('fake:user'));
    const signIn = async mode => {
      const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
      await context.addInitScript(fakePhoneApp, { count: 3 });
      const state = { on: false };
      await context.route(/\/api\/me(\?|$)/, async route => {
        if (state.on && mode === 'abort') return route.abort('internetdisconnected').catch(() => {});
        if (state.on) await new Promise(r => setTimeout(r, 8_000));
        await route.continue().catch(() => {});        // the page may have moved on: nothing to answer
      });
      const page = await context.newPage();
      await login(page, srv.base, 'registrar');
      assert.notEqual(await appTold(page), 'null', 'the app knows who is in');
      state.on = true;
      return { context, page };
    };
    for (const mode of ['slow', 'abort']) {
      const { context, page } = await signIn(mode);
      // the account menu's "יציאה" (in the DOM, as the review's probe clicks it)
      assert.equal(await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'יציאה'); b?.click(); return !!b; }), true);
      // the app hears it at once, without waiting for the next page's /api/me (slow, or not answering)
      await waitFor(async () => (await appTold(page).catch(() => null)) === 'null', 15_000);
      await page.waitForTimeout(mode === 'slow' ? 9_000 : 1_000);   // the next page's slow answer (a 401) comes and goes
      assert.equal(await appTold(page), 'null', `${mode}: the app still knows nobody is in (its code screen)`);
      await context.close();
    }
    // no "יציאה": the app still thinks he is in, the page has no saved user, and the server's 401 comes late (8 seconds)
    const { context, page } = await signIn('slow');
    await page.evaluate(async () => { await (await import('/offline.mjs')).kvDel('me'); });
    await page.context().clearCookies();
    await page.reload();
    await waitFor(async () => (await appTold(page).catch(() => null)) === 'null', 20_000);
    await context.close();
  } finally {
    await browser.close();
    await srv.close();
  }
});