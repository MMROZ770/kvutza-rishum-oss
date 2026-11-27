// Real browser: the service worker must not answer the public pages (privacy policy, data deletion) with the cached app.
// Google Play and Meta review these pages, and so does anyone who already opened the system (or the Android app's WebView).
// The app's own screens keep opening from the cache with no network, as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, login, waitFor } from './helpers.mjs';

// index.html's title; once a screen renders, the app makes it "<screen> · מערכת הרישום"
const APP_TITLE = /מערכת הרישום$/;
// The pages' wording is owned elsewhere and will change: check only that what shows is the page the server serves, not the app.
const PAGES = ['/privacy.html', '/data-deletion.html'];

async function check(browser, base, viewport) {
  const context = await browser.newContext({ viewport });
  try {
    const page = await context.newPage();
    await login(page, base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await waitFor(() => page.evaluate(() => !!navigator.serviceWorker.controller));

    for (const path of PAGES) {
      const res = await page.goto(base + path);
      assert.equal(res.status(), 200, `${path} (${viewport.width})`);
      assert.equal(res.fromServiceWorker(), false, `${path} must come from the server (${viewport.width})`);
      assert.equal(await page.locator('#app').count(), 0, `${path} shows the app (${viewport.width})`);
      assert.equal(await page.locator('script[src="/app.mjs"]').count(), 0, `${path} shows the app (${viewport.width})`);
      // the server's own copy (APIRequestContext does not go through the service worker) is what the browser shows
      const served = await (await context.request.get(base + path)).text();
      assert.doesNotMatch(served, /\/app\.mjs/, `${path}: the server sends the app (${viewport.width})`);
      const servedTitle = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html').title, served);
      assert.equal(await page.title(), servedTitle, `${path} (${viewport.width})`);
    }

    // back in the app, then no network: the app and an inner screen still open from the cache
    await page.goto(base + '/');
    await page.locator('.topbar').waitFor();
    await context.setOffline(true);
    for (const path of ['/', '/register', '/students']) {
      const res = await page.goto(base + path);
      assert.ok(res.fromServiceWorker(), `${path} offline from the cache (${viewport.width})`);
      assert.equal(res.status(), 200, `${path} offline (${viewport.width})`);
      await page.locator('.topbar').waitFor();
      assert.match(await page.title(), APP_TITLE, `${path} offline (${viewport.width})`);
    }
    // a public page with no network is not replaced by the app either (the browser shows its own offline error)
    const offline = await page.goto(base + '/privacy.html').catch(() => null);
    assert.ok(!offline?.fromServiceWorker(), `/privacy.html offline must not be the cached app (${viewport.width})`);
  } finally {
    await context.close().catch(() => {});
  }
}

test('Service Worker: מדיניות הפרטיות ומחיקת המידע נטענות מהשרת, ומסכי האפליקציה עובדים בלי רשת (מחשב וטלפון)', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    await check(browser, srv.base, { width: 1280, height: 900 });
    await check(browser, srv.base, { width: 390, height: 844 });
  } finally {
    await browser.close().catch(() => {});
    await srv.close();
  }
});
