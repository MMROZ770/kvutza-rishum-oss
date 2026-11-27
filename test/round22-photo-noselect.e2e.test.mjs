// Round 22 (the user, the register tablet): a long press on a register card shows the enlarged card (the photo with present / late /
// absent), but the same touch went on: it selected the student's name under the finger (the blue selection) or the words of the dialog
// that had just opened under it, opened the image menu, and when the finger was lifted it tapped whatever was under it (on the backdrop
// it closed the dialog, on "נוכח" it marked the student).
// Now, by touch only: the register card selects nothing and opens no callout, the enlarged photo opens no image menu and does not drag,
// and the dialog ignores the finger that opened it (selecting, menu, dragging while held; its tap when lifted). A computer (a mouse) is
// exactly as before: the browser's menu and dragging on photos, the card's text, a second click on a dialog that just opened.
// The tests wait only for events, never for a period of time, and whatever a test opened is closed when it ends, also when it fails or
// times out, so the file's process always exits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { browserPerFile, enroll, marked, waitFor } from './helpers.mjs';
import { openSeededDb } from './seeded-db.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#3f5a48"/><circle cx="100" cy="78" r="38" fill="#ffffff55"/></svg>';
const TABLET = { viewport: { width: 800, height: 1280 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-X200; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Safari/537.36' };

/**
 * What a test opens (the database, the server, the browser) is closed when the test ends, in reverse order, also when it fails or times
 * out: the test's signal aborts at the timeout and t.after runs in any case, so a call that never settles cannot keep the file's process
 * alive. Each step is bounded, so one that hangs does not hold the others.
 */
function closer(t) {
  const steps = [];
  let closing = null;
  const close = () => (closing ??= (async () => {
    for (const step of steps.reverse()) {
      await Promise.race([Promise.resolve().then(step), new Promise(r => setTimeout(r, 10_000).unref())]).catch(() => {});
    }
  })());
  t.signal.addEventListener('abort', close, { once: true });
  t.after(close);
  return step => { steps.push(step); };
}
/** the demo server, with a photo for every student (seedDemo alone has none); closing it also ends its open connections */
async function serverWithPhotos(onClose) {
  const db = await openSeededDb({ students: 12 });
  onClose(() => db.close());
  for (const { id } of (await db.query('SELECT id FROM students')).rows) {
    await db.query('INSERT INTO student_photos (student_id, mime, bytes, thumb) VALUES ($1,$2,$3,$3)', [id, 'image/svg+xml', Buffer.from(SVG, 'utf8')]);
  }
  const server = createApp({ db, demo: true, cipher: internalCipher('cd'.repeat(32)), transports: demoTransports() });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onClose(() => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { db, base: `http://127.0.0.1:${server.address().port}` };
}
/** the file's browser (one for all its tests); what this test opens in it is closed with the test */
const browserFor = browserPerFile();
async function launch(t, onClose) {
  const browser = browserFor(t);
  onClose(() => browser.close());
  return browser;
}

const selection = page => page.evaluate(() => getSelection().toString());
const center = async locator => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
/** an event the browser sends during a gesture, on an element: was its default action (select, menu, drag) cancelled? */
const cancelled = (locator, type) => locator.evaluate((node, t) => {
  const e = t === 'contextmenu' ? new MouseEvent(t, { bubbles: true, cancelable: true, button: 2 }) : new Event(t, { bubbles: true, cancelable: true });
  node.firstChild?.nodeType === 3 ? node.firstChild.dispatchEvent(e) : node.dispatchEvent(e);
  return e.defaultPrevented;
}, type);
const userSelect = locator => locator.evaluate(n => getComputedStyle(n).webkitUserSelect || getComputedStyle(n).userSelect);
const coarse = page => page.evaluate(() => matchMedia('(pointer: coarse)').matches);
const noNull = page => page.evaluate(() => !/\bnull\b|\bundefined\b/.test(document.body.innerText));
const sideScroll = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the CSS: by touch only (pointer: coarse), the register card and the enlarged photo select nothing and open no callout; nothing for a mouse', async () => {
  const css = (await readFile(new URL('../public/app.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  // the "@media (pointer: coarse)" blocks, and the rest of the file without them
  const touchBlocks = [];
  let rest = css;
  for (let i; (i = rest.indexOf('@media (pointer: coarse)')) >= 0;) {
    let j = rest.indexOf('{', i) + 1, depth = 1;
    for (; depth; j++) depth += rest[j] === '{' ? 1 : rest[j] === '}' ? -1 : 0;
    touchBlocks.push(rest.slice(rest.indexOf('{', i) + 1, j - 1));
    rest = rest.slice(0, i) + rest.slice(j);
  }
  const rule = (text, selector) => text.split('}').find(r => r.split('{')[0].split(',').map(s => s.trim()).includes(selector) && /user-select:\s*none/.test(r));
  for (const selector of ['.scell', '.mark-photo']) {
    const r = touchBlocks.map(b => rule(b, selector)).find(Boolean);
    assert.ok(r, `${selector}: user-select none, by touch`);
    assert.match(r, /-webkit-user-select:\s*none/, `${selector}: -webkit-user-select (the tablet's WebView)`);
    assert.match(r, /-webkit-touch-callout:\s*none/, `${selector}: no touch callout`);
  }
  // for a mouse: nothing changed (no such rule outside the touch blocks), and nothing on the photos elsewhere or the dialog's text
  for (const selector of ['.scell', '.scard', '.sname', '.mark-photo', '.avatar', '.photo-large', '.page-title', '.dialog', '.mark-dialog', 'body']) {
    assert.equal(rule(rest, selector), undefined, `${selector}: no user-select none for a mouse`);
  }
  assert.doesNotMatch(rest, /\.(avatar|photo-large|mark-photo)[^{]*\{[^}]*-webkit-user-drag:\s*none/, 'photos still drag with a mouse');
});

test('computer (mouse): exactly as before: the browser menu and dragging on photos, the card\'s text, and a quick second click on a dialog that just opened', { timeout: 150_000 }, async t => {
  const onClose = closer(t);
  const srv = await serverWithPhotos(onClose);
  const browser = await launch(t, onClose);
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await enroll(page, srv.base);
  assert.equal(await coarse(page), false, 'a mouse is not (pointer: coarse)');
  const cells = page.locator('.scell:has(img.avatar-img)');
  await cells.first().waitFor();
  const id = await cells.first().getAttribute('data-id');
  assert.notEqual(await userSelect(cells.first().locator('.sname')), 'none', "the card's name is selectable as before");
  // what the page did with the browser's own events, seen after all its handlers
  await page.evaluate(() => { window.__ev = {}; for (const t of ['contextmenu', 'dragstart']) addEventListener(t, e => { window.__ev[t] = e.defaultPrevented; }); });

  // the marking dialog (right click): its photo keeps the browser's menu and drags
  await cells.first().locator('.scard').click({ button: 'right' });
  const dlg = page.locator('dialog[open]');
  const photo = dlg.locator('.mark-photo');
  await photo.waitFor();
  assert.notEqual(await userSelect(photo), 'none');
  assert.equal(await photo.evaluate(n => getComputedStyle(n).webkitUserDrag), 'auto');
  await photo.click({ button: 'right' });
  assert.equal(await page.evaluate(() => window.__ev.contextmenu), false, 'right click on the photo: the browser menu is not cancelled');
  const at = await center(photo);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y + 40, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.__ev.dragstart), false, 'the photo drags with a mouse (dragstart fired, not cancelled)');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });

  // the mouse button held on a card: the dialog opens under it, with no guard (as before)
  const name = await center(cells.nth(1).locator('.sname'));
  await page.mouse.move(name.x, name.y);
  await page.mouse.down();
  await photo.waitFor();
  assert.equal(await cancelled(dlg.locator('strong').first(), 'selectstart'), false, 'a held mouse button selects as before');
  assert.equal(await cancelled(dlg.locator('.dialog-head h2'), 'contextmenu'), false);
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });

  // the student card: a quick second click right after the photo opened behaves as before (on the backdrop it closes the photo, on the
  // title it selects a word)
  await page.goto(`${srv.base}/student/${encodeURIComponent(id)}`);
  const avatar = page.locator('.hero-photo .avatar-zoom');
  await avatar.waitFor();
  const a = await center(avatar);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ clickCount: 1 }); await page.mouse.up({ clickCount: 1 });
  await dlg.locator('.photo-large').waitFor();
  await page.mouse.down({ clickCount: 2 }); await page.mouse.up({ clickCount: 2 });
  await dlg.waitFor({ state: 'detached' });
  await page.mouse.down({ clickCount: 1 }); await page.mouse.up({ clickCount: 1 });
  const title = await center(dlg.locator('.dialog-head h2'));
  await page.mouse.move(title.x, title.y);
  await page.mouse.down({ clickCount: 2 }); await page.mouse.up({ clickCount: 2 });
  assert.match(await selection(page), /\S/, 'the second click selects a word in the title, as before');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });

  // the student's name on the card is selectable
  await page.locator('h1.page-title').click({ clickCount: 3 });
  assert.match(await selection(page), /\S/);
  assert.equal(await noNull(page), true);
  assert.deepEqual(errors, []);
});

test('Android tablet (touch): a long press on a register card opens the enlarged card; held, it selects nothing; lifted, its tap neither closes the dialog nor marks; phone width', { timeout: 150_000 }, async t => {
  const onClose = closer(t);
  const srv = await serverWithPhotos(onClose);
  const browser = await launch(t, onClose);
  const context = await browser.newContext(TABLET);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await enroll(page, srv.base);
  assert.equal(await coarse(page), true, 'the touch tablet is (pointer: coarse)');
  const cells = page.locator('.scell:has(img.avatar-img)');
  await cells.first().waitFor();
  const id = await cells.first().getAttribute('data-id');
  assert.equal(await userSelect(cells.first().locator('.sname')), 'none', "the card's name is not selectable by touch");
  const dlg = page.locator('dialog[open]');
  const cdp = await context.newCDPSession(page);
  // every click that reaches the page (counted before the dialog sees it)
  await page.evaluate(() => { window.__clicks = 0; addEventListener('click', () => { window.__clicks += 1; }, true); });

  // where the marking dialog appears, and where its "נוכח" button is (opened once by a right click, the same dialog for every student)
  await cells.first().locator('.scard').click({ button: 'right' });
  await dlg.locator('.mark-photo').waitFor();
  const box = await dlg.boundingBox();
  const present = await center(dlg.locator('.choice.present'));
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  // two points on register cards: one that will be under the dialog's backdrop, and one that will be under "נוכח"
  const points = await page.evaluate(({ box, present }) => {
    const cardAt = (x, y) => document.elementFromPoint(x, y)?.closest('.scell')?.dataset.id;
    let backdrop = null;
    for (const cell of document.querySelectorAll('.scell')) {
      const r = cell.getBoundingClientRect();
      for (const x of [r.left + 10, r.right - 10]) {
        const y = r.top + r.height / 2;
        const outside = x < box.x - 10 || x > box.x + box.width + 10 || y < box.y - 10 || y > box.y + box.height + 10;
        if (!backdrop && outside && y > 0 && y < innerHeight && cardAt(x, y)) backdrop = { x, y, id: cardAt(x, y) };
      }
    }
    return { backdrop, present: cardAt(present.x, present.y) ? { ...present, id: cardAt(present.x, present.y) } : null };
  }, { box, present });
  assert.ok(points.backdrop && points.present, 'found a card under the backdrop and a card under "נוכח"');

  /** the finger stays on the card until the dialog opens, then it is lifted: Chromium (like a WebView that did not take it as a long press) taps there */
  const longPress = async ({ x, y }, whileHeld = async () => {}) => {
    const before = await page.evaluate(() => window.__clicks);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await dlg.locator('.mark-photo').waitFor();
    await whileHeld();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => page.evaluate(n => window.__clicks > n, before));   // the lifted finger's tap has arrived
  };

  // the finger lands on what becomes the backdrop
  await longPress(points.backdrop, async () => {
    // what the WebView does when the press goes on: select the word under the finger, open the menu, drag the image. All cancelled.
    assert.equal(await cancelled(dlg.locator('strong').first(), 'selectstart'), true, 'no selection in the dialog under the finger');
    assert.equal(await cancelled(dlg.locator('.dialog-head h2'), 'selectstart'), true);
    assert.equal(await cancelled(dlg.locator('.mark-photo'), 'contextmenu'), true, 'no "save image" menu');
    assert.equal(await cancelled(dlg.locator('.mark-photo'), 'dragstart'), true);
  });
  assert.equal(await dlg.count(), 1, "the lifted finger's tap on the backdrop does not close the dialog");
  assert.equal(await selection(page), '');
  assert.equal(await userSelect(dlg.locator('.mark-photo')), 'none');
  assert.equal(await cancelled(dlg.locator('strong').first(), 'selectstart'), false, 'after the finger is lifted the text is selectable');
  assert.equal(await cancelled(dlg.locator('.mark-photo'), 'contextmenu'), true, 'the enlarged photo opens no image menu by touch');
  await dlg.locator('.dialog-head .icon-btn').tap();
  await dlg.waitFor({ state: 'detached' });

  // the finger lands on what becomes "נוכח"
  await longPress(points.present);
  assert.equal(await dlg.count(), 1, 'the dialog stays open');
  assert.equal(await marked(page).count(), 0, "the lifted finger's tap on \"נוכח\" marks no one");
  await dlg.locator('.dialog-head .icon-btn').tap();
  await dlg.waitFor({ state: 'detached' });

  // a tap still marks, and a tap in the dialog still works
  await page.locator(`.scell[data-id="${points.present.id}"] .scard`).tap();
  await waitFor(async () => (await marked(page).count()) === 1);

  // the student card: a tap on the photo opens it, as before
  await page.goto(`${srv.base}/student/${encodeURIComponent(id)}`);
  await page.locator('.hero-photo .avatar-zoom').tap();
  await dlg.locator('.photo-large').waitFor();
  assert.equal(await selection(page), '');
  assert.equal(await sideScroll(page), 0);
  assert.equal(await noNull(page), true);

  // phone width
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await sideScroll(page), 0, 'no sideways scroll at phone width');
  const photo = await dlg.locator('.photo-large').boundingBox();
  assert.ok(photo.width > 0 && photo.x >= 0 && photo.x + photo.width <= 390, 'the enlarged photo fits the phone');
  assert.deepEqual(errors, []);
});
