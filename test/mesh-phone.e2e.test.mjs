// APK 1.7.0: the Bluetooth mesh's indicator on a phone (public/native.mjs, renderMeshPill), in a real browser against the demo server.
// The phone app's bridge has meshState (android/.../mesh/MeshText.kt, MeshState.toJson) and meshOpen; the page draws a pill right
// after the connection pill: searching / connected to N / carrying N / Bluetooth off; a tap opens the app's details window. The app
// pushes changes (window.rishumApp.meshState), and the page looks every few seconds. In a browser and on a tablet (no meshState)
// nothing is drawn. Desktop and phone widths, no sideways scroll. A registrar's top bar with it, 320 to 480px: every button whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, login, startServer, waitFor } from './helpers.mjs';

/** the phone app's bridge with the mesh; window.__mesh is the state it reports, window.__opened counts taps on the indicator */
function fakePhoneWithMesh() {
  window.__mesh = { on: true, bluetooth: 'on', searching: true, scanning: true, until: Date.now() + 3_600_000, next: null, paused: false,
    nearby: 0, connected: 0, holding: 0, origins: 0, own: 0, internet: false, member: true, alarms: true, lastSent: null };
  window.__opened = 0;
  window.__offers = [];
  window.RishumNative = {
    info: () => JSON.stringify({ app: '1.7.0', versionCode: 36, kiosk: false, locked: false, deviceOwner: false, online: navigator.onLine, kind: 'phone' }),
    setStatus: () => {}, setDevice: () => {}, setUser: () => {}, setAccount: () => {}, openWifi: () => {},
    signinState: () => JSON.stringify({ enabled: true, saved: false, count: 0 }), nativeKeyBound: () => true,
    meshOffer: json => window.__offers.push(JSON.parse(json)), meshApplied: () => {},
    meshState: () => JSON.stringify(window.__mesh), meshOpen: () => { window.__opened++; },
  };
}
/** the tablet's bridge (no mesh): the same page, no indicator */
function fakeTablet() {
  window.RishumNative = {
    info: () => JSON.stringify({ app: '1.7.0', versionCode: 36, kiosk: true, locked: true, deviceOwner: true, online: navigator.onLine }),
    setStatus: () => {}, setDevice: () => {}, setUser: () => {}, setAccount: () => {}, openWifi: () => {},
    signinState: () => JSON.stringify({ enabled: true, saved: false, count: 0 }), nativeKeyBound: () => true,
  };
}
const pillText = page => page.evaluate(() => document.getElementById('conn-mesh')?.textContent ?? null);
const push = (page, patch) => page.evaluate(p => { Object.assign(window.__mesh, p); window.rishumApp.meshState(JSON.stringify(window.__mesh)); }, patch);

for (const [width, height] of [[1280, 900], [360, 780]]) {
  test(`the mesh's indicator on a phone at ${width}px: what goes on, a tap opens the details, gone when there is nothing to say`, { timeout: 120_000 }, async () => {
    const srv = await startServer({ students: 24 });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height } });
      await context.addInitScript(fakePhoneWithMesh);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await login(page, srv.base);
      await page.locator('#conn').waitFor();
      await waitFor(async () => (await pillText(page)) !== null);
      // right after the connection pill, with the Bluetooth icon
      assert.equal(await page.evaluate(() => document.getElementById('conn').nextElementSibling?.id), 'conn-mesh');
      assert.equal(await page.locator('#conn-mesh svg').count(), 1);
      assert.match(await page.locator('#conn-mesh').getAttribute('title'), /מחפש מכשירים בקרבת מקום עד \d\d:\d\d/);
      if (width > 600) assert.match(await page.locator('#conn-mesh .conn-text').innerText(), /^מחפש מכשירים$/);
      await push(page, { nearby: 2 });
      assert.match(await page.locator('#conn-mesh').getAttribute('title'), /2 מכשירים בקרבת מקום/);
      await push(page, { connected: 1 });
      assert.match(await pillText(page), /מחובר למכשיר אחד/);
      assert.equal(await page.locator('#conn-mesh').getAttribute('class'), 'conn conn-mesh');
      await push(page, { connected: 0, holding: 12, origins: 3 });
      assert.match(await pillText(page), /נושא 12 רישומים/);
      assert.match(await page.locator('#conn-mesh').getAttribute('title'), /מ־3 מכשירים\. יישלחו כשיהיה חיבור/);
      await push(page, { holding: 0, bluetooth: 'off', searching: false });
      assert.match(await pillText(page), /הבלוטוס כבוי/);
      assert.equal(await page.locator('#conn-mesh.off').count(), 1);
      // a tap, or Enter, opens the app's details window
      await page.locator('#conn-mesh').click();
      await page.locator('#conn-mesh').press('Enter');
      assert.equal(await page.evaluate(() => window.__opened), 2);
      // nothing to say (not searching, Bluetooth on, nothing carried): gone; and back when the app reports again (the page looks itself)
      await push(page, { bluetooth: 'on', searching: false, until: null });
      assert.equal(await pillText(page), null);
      await page.evaluate(() => { window.__mesh.searching = true; window.__mesh.until = null; });
      await waitFor(async () => /מחפש/.test((await pillText(page)) ?? ''), 10_000);
      // no sideways scroll at this width, with both pills in the top bar
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); await srv.close(); }
  });
}

/** the top bar's items that show: each whole on the screen and none over another (as in round22-phone-page) */
const topbarCut = page => page.evaluate(() => {
  const items = [...document.querySelectorAll('.topbar .menu-btn, .topbar-end > *')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const boxes = items.map(e => ({ name: e.id || e.getAttribute('aria-label') || e.title || e.textContent.trim(), r: e.getBoundingClientRect(), inner: e.scrollWidth - e.clientWidth }));
  const out = [];
  for (const b of boxes) {
    if (b.r.left < -0.5 || b.r.right > innerWidth + 0.5) out.push(`${b.name}: off the screen`);
    if (b.inner > 1) out.push(`${b.name}: its content cut`);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i].r, c = boxes[j].r;
    if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 0.5 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 0.5) out.push(`${boxes[i].name} over ${boxes[j].name}`);
  }
  return out;
});

// The 1.7.0 phone test (Galaxy S24 at 360px, Jelly Star at 349px): with the indicator (the icon and "…"), a registrar's top bar was
// wider than the screen: "יציאה" cut in half or off it, and the screen's title gone. Now the indicator is its icon (a number on it),
// and up to 420px the separate Wi-Fi button gives it its place (the connection pill opens the same panel).
test('a registrar in the phone app with the indicator, 320 to 480px: every top bar button whole, the title readable, the Wi-Fi button gives way only up to 420px', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 780 } });
    await context.addInitScript(fakePhoneWithMesh);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await login(page, srv.base, 'registrar');
    await page.goto(srv.base + '/register');
    await page.locator('#conn-mesh').waitFor();
    const wifiBtn = page.locator('.topbar-end > button.icon-btn[aria-label="חיבור לרשת Wi‑Fi"]');
    assert.equal(await wifiBtn.count(), 1, 'the app\'s Wi-Fi button is in the bar');
    const look = () => page.evaluate(() => {
      const r = e => e.getBoundingClientRect();
      const pill = document.getElementById('conn-mesh'), title = document.querySelector('.topbar-title');
      const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
      return { pill: Math.round(r(pill).width), text: shown(pill.querySelector('.conn-text')) && r(pill.querySelector('.conn-text')).width > 0,
        badge: pill.querySelector('.conn-badge')?.textContent ?? null, title: title.clientWidth, titleCut: title.scrollWidth - title.clientWidth > 1,
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    for (const state of [{}, { connected: 3 }, { connected: 0, holding: 120, origins: 2 }]) {
      await push(page, state);
      for (const width of [320, 340, 349, 360, 384, 412, 421, 480]) {
        await page.setViewportSize({ width, height: 780 });
        await page.waitForTimeout(150);
        const s = await look();
        const where = `${width}px ${JSON.stringify(state)}`;
        assert.deepEqual(await topbarCut(page), [], `top bar at ${where}`);
        assert.equal(s.sideways, 0, `no sideways scroll at ${where}`);
        assert.equal(await wifiBtn.isVisible(), width > 420, `the Wi-Fi button at ${where}`);
        // the icon in its pill, with the number on it (no "…"); no words on a phone
        assert.equal(s.text, false, `no words at ${where}`);
        assert.ok(s.pill <= 41, `the indicator is its icon at ${where} (${s.pill}px)`);
        assert.equal(s.badge, state.connected ? '3' : state.holding ? '99+' : null, `the number on the icon at ${where}`);
        // the screen's title: readable where the phones are (349px and up), as before 1.7.0
        if (width >= 349 && s.titleCut) assert.ok(s.title >= 34, `the title readable at ${where} (${s.title}px)`);
      }
    }
    // no indicator (nothing to say): the Wi-Fi button is back
    await push(page, { connected: 0, holding: 0, searching: false, until: null });
    await page.setViewportSize({ width: 360, height: 780 });
    await waitFor(async () => (await page.locator('#conn-mesh').count()) === 0);
    assert.equal(await wifiBtn.isVisible(), true, 'the Wi-Fi button without the indicator');
    assert.deepEqual(await topbarCut(page), []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await srv.close(); }
});

test('the tablet (no meshState) and a browser show no indicator', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const browser = await chromium.launch();
  try {
    for (const init of [fakeTablet, null]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      if (init) await context.addInitScript(init);
      const page = await context.newPage();
      await login(page, srv.base);
      await page.locator('#conn').waitFor();
      await page.waitForTimeout(1_000);
      assert.equal(await page.locator('#conn-mesh').count(), 0);
      assert.deepEqual(await page.evaluate(async () => { const n = await import('/native.mjs'); return [n.appMeshState(), n.meshPill(null)]; }), [null, null]);
      await context.close();
    }
  } finally { await browser.close(); await srv.close(); }
});
