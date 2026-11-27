// Round 22: the page side of the Bluetooth mesh in a real browser. Without the app the site works exactly as before (a mark
// goes to /api/marks, now with the cell version it saw, and nothing touches the mesh). With an app that carries marks
// (window.RishumNative.meshOffer), the page hands it the waiting marks encrypted to the server, and takes back the server's
// receipts: a mark leaves the queue only after its receipt's signature checked out. And the tablets screen shows a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { browserPerFile, startServer, enroll, waitFor, login as uiLogin } from './helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { device } from './mesh-helpers.mjs';

const browserFor = browserPerFile();

/** the API with a cookie jar, on the real clock (as the browser) */
function apiOf(srv) {
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(srv.base + path, { method, headers: { 'content-type': 'application/json', origin: srv.base, ...(who && jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const t = { call, db: srv.db, clock: { get t() { return Date.now(); }, set t(v) { /* the real clock */ } } };
  t.signIn = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return t;
}

test('without the app: a mark goes to /api/marks as before, with the version it saw, and nothing about the mesh runs', { timeout: 120_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 24, t: ctx });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const mesh = [];
    const posted = [];
    page.on('request', r => { if (r.url().includes('/api/mesh/')) mesh.push(r.url()); if (r.url().endsWith('/api/marks') && r.method() === 'POST') posted.push(JSON.parse(r.postData())); });
    await enroll(page, srv.base);
    await page.locator('.scard:not([disabled])').first().click();
    await waitFor(() => posted.length > 0);
    const e = posted[0].events[0];
    assert.ok(Object.hasOwn(e, 'baseVersion') && e.versionSignature, 'the mark carries the version of the cell it saw, with its own signature');
    // rollback safety: the page's mark passes the signature check of the version before this round (eleven fields)
    const OLD_FIELDS = ['id', 'deviceId', 'userId', 'sessionId', 'studentId', 'sederId', 'date', 'status', 'lateMinutes', 'deviceTime', 'clockOffsetMs'];
    const jwk = (await srv.db.query('SELECT public_key FROM devices WHERE id = $1', [e.deviceId])).rows[0].public_key;
    const key = await webcrypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(e.signature, 'base64'), new TextEncoder().encode(JSON.stringify(OLD_FIELDS.map(f => e[f] ?? null)))), true);
    await waitFor(async () => (await srv.db.query('SELECT count(*)::int AS n FROM attendance_events WHERE id = $1 AND outcome = $2', [e.id, 'applied'])).rows[0].n === 1);
    assert.deepEqual(await page.evaluate(async () => [typeof window.RishumNative, await (await import('/native.mjs')).meshOfferToApp()]), ['undefined', false]);
    assert.deepEqual(mesh, []);
    await waitFor(async () => (await page.evaluate(async () => (await import('/offline.mjs')).allQueued())).length === 0);
  } finally { await browser.close(); await srv.close(); }
});

test('with an app that carries marks: the page offers them encrypted, and only a receipt that checks out takes one off the queue', { timeout: 120_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 24, t: ctx });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => {
      window.__offers = []; window.__applied = [];
      window.RishumNative = { info: () => JSON.stringify({ app: '1.7.0', versionCode: 35, deviceOwner: false }),
        meshOffer: json => window.__offers.push(JSON.parse(json)), meshApplied: json => window.__applied.push(JSON.parse(json)) };
    });
    const page = await context.newPage();
    await enroll(page, srv.base);
    const deviceId = await page.evaluate(async () => (await (await import('/offline.mjs')).getDevice()).deviceId);
    // this browser stands for a managed tablet approved for the registrars (its app key bound): a member of the mesh
    await srv.db.query(`UPDATE devices SET native_key = '{"kty":"EC","crv":"P-256","x":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","y":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
      native_info = '{"deviceOwner":true}', registrars_approved = true, registrars_key = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' WHERE id = $1`, [deviceId]);
    await page.evaluate(async () => (await import('/native.mjs')).meshKeys({ refresh: true }));
    await context.setOffline(true);
    await page.locator('.scard:not([disabled])').first().click();
    const offer = await waitFor(async () => (await page.evaluate(() => window.__offers.at(-1)))?.items?.length ? page.evaluate(() => window.__offers.at(-1)) : null);
    assert.equal(offer.deviceId, deviceId);
    assert.equal(offer.items.length, 1);
    const item = offer.items[0];
    assert.deepEqual(Object.keys(item).sort(), ['at', 'ct', 'deviceId', 'epk', 'id', 'iv', 'kid', 'v']);
    assert.equal(JSON.stringify(item).includes('u-admin'), false);              // the carrier sees no names and no statuses
    // the same mark is offered as the same copy every time
    const count = await page.evaluate(() => window.__offers.length);
    await page.evaluate(async () => (await import('/native.mjs')).meshOfferToApp({ force: true }));
    assert.equal(await page.evaluate(() => window.__offers.length), count + 1);
    assert.deepEqual((await page.evaluate(() => window.__offers.at(-1))).items[0], item);

    // another tablet, online, delivers it
    const t = apiOf(srv);
    await t.signIn('admin');
    const relay = await device(t, { label: 'טאבלט מעביר' });
    const r = await relay.relay(offer.items);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.receipts.map(x => x.result), ['accepted']);
    assert.equal((await srv.db.query('SELECT via_device_id FROM attendance_events WHERE id = $1', [item.id])).rows[0].via_device_id, relay.deviceId);
    // a receipt changed on the way is not believed: the mark stays
    const forged = { ...r.body.receipts[0], at: new Date(Date.now() + 1000).toISOString() };
    const bad = await page.evaluate(json => window.rishumApp.meshReceipts(json), JSON.stringify([forged]));
    assert.deepEqual([bad.deleted, bad.invalid], [[], 1]);
    assert.equal((await page.evaluate(async () => (await import('/offline.mjs')).allQueued())).length, 1);
    // the real one: the mark leaves the queue (still offline), and the app hears which
    const ok = await page.evaluate(json => window.rishumApp.meshReceipts(json), JSON.stringify({ receipts: r.body.receipts }));
    assert.deepEqual(ok.deleted, [item.id]);
    assert.equal((await page.evaluate(async () => (await import('/offline.mjs')).allQueued())).length, 0);
    assert.deepEqual((await page.evaluate(() => window.__applied.at(-1))).deleted, [item.id]);
    assert.equal((await page.evaluate(() => window.__offers.at(-1))).items.length, 0);
    // the card still shows the mark
    assert.ok(await page.locator('.scard.present, .scard.late, .scard.absent').count() >= 1);
  } finally { await browser.close(); await srv.close(); }
});

test('the tablets screen: a phone, the battery, the mesh, and "trusted device", on a computer and on a phone', { timeout: 120_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 12, t: ctx });
  try {
    const t = apiOf(srv);
    await t.signIn('admin');
    await t.signIn('registrar');
    const phone = await device(t, { label: 'טלפון בדיקה', who: 'registrar', kind: 'phone' });
    await phone.report({ info: { app: '1.7.0', versionCode: 35, kind: 'phone', deviceOwner: false, battery: 12, charging: false, bluetooth: false, meshHeld: 4 } });
    const tablet = await device(t, { label: 'טאבלט רישום' });
    await tablet.report({ info: { app: '1.7.0', versionCode: 35, deviceOwner: true, kiosk: true, locked: true, battery: 88, charging: true, bluetooth: true, meshPeers: [phone.deviceId] } });
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      const page = await browser.newPage({ viewport });
      await uiLogin(page, srv.base, 'admin');
      await page.goto(srv.base + '/admin/devices');
      const rowOf = label => page.locator('tr').filter({ has: page.locator('th', { hasText: label }) });
      const phoneRow = rowOf('טלפון בדיקה');
      await phoneRow.getByText('טלפון', { exact: true }).waitFor();
      const text = await phoneRow.innerText();
      for (const want of ['סוללה 12%', 'בלוטוס כבוי', 'מחזיק 4 בשביל אחרים', 'קוד אישי סגור', 'Play Integrity: לא נבדק']) assert.ok(text.includes(want), `${viewport.width}: ${want}`);
      const tabText = await rowOf('טאבלט רישום').innerText();
      for (const want of ['סוללה 88% · בטעינה', 'בלוטוס דלוק', 'נראו לאחרונה: טלפון בדיקה', 'חבר ברשת']) assert.ok(tabText.includes(want), `${viewport.width}: ${want}`);
      // no page-wide horizontal scroll on a phone
      if (viewport.width < 500) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      if (viewport.width > 500) {
        page.on('dialog', d => d.accept());
        await phoneRow.getByRole('button', { name: 'סימון כמכשיר מהימן' }).click();
        await page.getByRole('button', { name: 'סימון כמהימן' }).click();
        await rowOf('טלפון בדיקה').getByText('קוד אישי פתוח').waitFor();
        assert.equal((await srv.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'device.trusted'")).rows[0].n, 1);
      }
      await page.close();
    }
  } finally { await browser.close(); await srv.close(); }
});
