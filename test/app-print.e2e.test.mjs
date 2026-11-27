// APK 1.7.0: printing and files inside the Android app. The page's part, in a real browser against the demo server, with the app's
// own script (android/app/src/main/assets/rishum-shim.js, which the app runs in the site's page: Shim.kt) and a stand-in for the bridge
// that records what it gets:
//  1. print() of the page (the booklet's "הדפסה") goes to RishumNative.printPage, with the script's token.
//  2. print() of an iframe (public/print.mjs, the PDF on the letterhead) hands the app a copy of the iframe's document only: its CSS
//     inlined with the rules added in code (@page size), the letterhead and the fonts as data: addresses, no script; the paper hint;
//     and the page's title is put back (afterprint), as in a browser.
//  3. A blob: link (in the page, off the page, window.open of a data: address) is read and handed over in parts, with its name; the
//     page's own exports (ui.mjs downloadCsv -> native.mjs appSaveBlob) go the same way. The script runs once per page.
//  4. In a regular browser (1280 and 390 wide) nothing changes: the script does nothing without the bridge, the booklet's "הדפסה" calls
//     window.print, a CSV export downloads, and the PDF export opens the browser's print of its iframe.
//  5. The booklet in print: nothing of the page past the sheet's edges (the skip link hid 10,000px to its right and halved the page).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, login, startServer, waitFor } from './helpers.mjs';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SHIM = readFileSync(new URL('../android/app/src/main/assets/rishum-shim.js', import.meta.url), 'utf8').replace('__RISHUM_TOKEN__', TOKEN);

/** window.RishumNative as the app gives it, recording the handovers (parts joined) and the prints; a wrong token is refused */
function fakeApp(token) {
  const open = new Map();
  let n = 0;
  window.__got = { prints: [], files: [], refused: 0 };
  window.RishumNative = {
    info: () => JSON.stringify({ app: '1.7.0', versionCode: 36, kiosk: false, locked: false, deviceOwner: false, online: navigator.onLine, kind: 'phone' }),
    setStatus: () => {}, setDevice: () => {}, setUser: () => {}, setAccount: () => {}, openWifi: () => {},
    signinState: () => JSON.stringify({ enabled: true, saved: false, count: 0 }), nativeKeyBound: () => true,
    saveFile: () => { window.__got.oldSave = (window.__got.oldSave ?? 0) + 1; return true; },
    printPage: (t, meta) => { if (t !== token) { window.__got.refused++; return false; } window.__got.prints.push(JSON.parse(meta)); return true; },
    fileBegin: (t, meta) => { if (t !== token) { window.__got.refused++; return ''; } const id = `t${++n}`; open.set(id, { meta: JSON.parse(meta), parts: [] }); return id; },
    fileChunk: (t, id, b64) => { const f = t === token && open.get(id); if (!f) return false; f.parts.push(b64); return true; },
    fileEnd: (t, id) => {
      const f = t === token && open.get(id);
      if (!f) return false;
      open.delete(id);
      const bytes = Uint8Array.from(f.parts.map(p => atob(p)).join(''), c => c.charCodeAt(0));
      window.__got.files.push({ meta: f.meta, size: bytes.length, text: new TextDecoder().decode(bytes), parts: f.parts.length });
      return true;
    },
    fileAbort: (t, id) => { open.delete(id); },
  };
}

const got = page => page.evaluate(() => window.__got);
/** what the app does when a page of the site is shown (WebHost: onPageCommitVisible and onPageFinished) */
const inject = page => page.evaluate(src => { (0, eval)(src); (0, eval)(src); }, SHIM);

test('in the app: the page prints itself, an iframe prints only its copy, and blob/data links are handed over in parts', { timeout: 180_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(fakeApp, TOKEN);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await login(page, srv.base);

    // 1. the booklet's "הדפסה": the page itself
    await page.goto(srv.base + '/help');
    await page.locator('.help-page').waitFor();
    await inject(page);
    assert.equal(await page.evaluate(() => window.__rishumShim), true);
    await page.getByRole('button', { name: 'הדפסה' }).click();
    await waitFor(async () => (await got(page)).prints.length === 1);
    const [p] = (await got(page)).prints;
    assert.equal(typeof p.title, 'string');
    assert.ok(p.title.length > 0);
    assert.equal((await got(page)).refused, 0);
    // a second tap right away opens one dialog only
    await page.getByRole('button', { name: 'הדפסה' }).click();
    await page.waitForTimeout(300);
    assert.equal((await got(page)).prints.length, 1);

    // 2. the PDF on the letterhead (print.mjs prints its iframe): only the iframe's document, complete, as a copy
    const appTitle = await page.title();
    await page.evaluate(async () => {
      const { printTable } = await import('/print.mjs');
      await printTable('בדיקת הדפסה', { sheetName: 'בדיקה', columns: [{ header: 'שם', width: 20 }, { header: 'כיתה', width: 10 }], rows: [['ישראל ישראלי', 'א'], ['משה כהן', 'ב']] });
    });
    await waitFor(async () => (await got(page)).files.some(f => f.meta.purpose === 'print'), 30_000);
    const copy = (await got(page)).files.find(f => f.meta.purpose === 'print');
    assert.equal(copy.meta.name, 'בדיקת הדפסה');
    assert.equal(copy.meta.mime, 'text/html');
    assert.equal(copy.size, copy.meta.size);
    assert.ok(copy.meta.base.startsWith(srv.base), copy.meta.base);
    assert.match(copy.meta.page, /^[\d.]+mm [\d.]+mm$/, 'the paper of the last @page rule (added by print.mjs in code)');
    const html = copy.text;
    assert.match(html, /^<!doctype html>/);
    assert.ok(html.includes('בדיקת הדפסה') && html.includes('ישראל ישראלי') && html.includes('משה כהן'));
    assert.ok(!/<script/i.test(html), 'nothing that runs');
    assert.ok(!/<link[^>]+stylesheet/i.test(html), 'the stylesheet is inlined');
    assert.ok(html.includes(`size: ${copy.meta.page}`), 'the @page rule added with insertRule is in the copy');
    const letterheads = html.match(/<img[^>]*class="lh"[^>]*>/g) ?? [];
    assert.ok(letterheads.length > 0 && letterheads.every(t => /src="data:image\//.test(t)), `the letterhead inlined: ${letterheads.map(t => t.slice(0, 120)).join(' | ')}`);
    assert.match(html, /url\("data:font\/woff2;base64,/, 'the fonts inlined');
    assert.ok(!html.includes('class="topbar"'), 'the page around the iframe is not in it');
    // the title the page set for "Save as PDF" is back (afterprint, as in a browser)
    await waitFor(async () => (await page.title()) === appTitle);

    // 3. downloads: a blob: link in the page, one off the page, and window.open of a data: address
    const before = (await got(page)).files.length;
    await page.evaluate(() => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['שלום, עולם'], { type: 'text/plain' }));
      a.download = 'קובץ בדיקה.txt';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 0);               // revoked right away, as ui.mjs does a moment later
      const b = document.createElement('a');
      b.href = URL.createObjectURL(new Blob([new Uint8Array(1_000_000).fill(65)], { type: 'application/octet-stream' }));
      b.download = 'גדול.bin';
      b.click();                                                      // never in the page
      window.open('data:text/csv;base64,' + btoa('a,b\r\n1,2'));
    });
    await waitFor(async () => (await got(page)).files.length === before + 3).catch(async e => {
      throw new Error(`${e.message}: ${JSON.stringify((await got(page)).files.slice(before).map(f => f.meta))}`);
    });
    const files = (await got(page)).files.slice(before);
    const byName = Object.fromEntries(files.map(f => [f.meta.name, f]));
    assert.equal(byName['קובץ בדיקה.txt'].text, 'שלום, עולם');
    assert.equal(byName['קובץ בדיקה.txt'].meta.mime, 'text/plain');
    assert.equal(byName['גדול.bin'].size, 1_000_000);
    assert.ok(byName['גדול.bin'].parts >= 3, 'in parts');
    const csv = files.find(f => f.meta.mime === 'text/csv');
    assert.equal(csv.text, 'a,b\r\n1,2');
    assert.ok(files.every(f => f.meta.purpose === 'download'));

    // the page's own export (ui.mjs downloadCsv -> native.mjs appSaveBlob): through the script, not the old one-piece call
    await page.evaluate(async () => { (await import('/ui.mjs')).downloadCsv('ייצוא.csv', [['שם', 'כיתה'], ['ישראל', 'א']]); });
    await waitFor(async () => (await got(page)).files.some(f => f.meta.name === 'ייצוא.csv'));
    const exp = (await got(page)).files.find(f => f.meta.name === 'ייצוא.csv');
    assert.ok(exp.text.includes('שם,כיתה') && exp.text.includes('ישראל,א'));
    assert.equal((await got(page)).oldSave, undefined);

    // a call without the token (another site's iframe sees the bridge too) is refused
    assert.equal(await page.evaluate(() => window.RishumNative.fileBegin('wrong', '{"purpose":"download","size":1}')), '');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

for (const width of [1280, 390]) {
  test(`in a regular browser (${width}px) printing and downloads work as before`, { timeout: 150_000 }, async () => {
    const srv = await startServer({ students: 24 });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height: 900 }, acceptDownloads: true });
      // count the browser's own print(), of the page and of iframes (it would open the print dialog)
      await context.addInitScript(() => {
        window.__prints = 0;
        const count = () => { window.top.__prints++; };
        window.print = count;
        const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { ...d, get() { const w = d.get.call(this); try { if (w) w.print = count; } catch { /* another site */ } return w; } });
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await login(page, srv.base);
      await page.goto(srv.base + '/help');
      await page.locator('.help-page').waitFor();
      // without the bridge the app's script does nothing (and a browser never gets it anyway)
      await inject(page);
      assert.equal(await page.evaluate(() => window.__rishumShim), undefined);
      assert.equal(await page.evaluate(() => typeof window.rishumFiles), 'undefined');

      await page.getByRole('button', { name: 'הדפסה' }).click();
      await waitFor(async () => (await page.evaluate(() => window.__prints)) === 1);

      // the PDF export prints its iframe in the browser
      await page.evaluate(async () => {
        const { printTable } = await import('/print.mjs');
        await printTable('בדיקה', { sheetName: 'בדיקה', columns: [{ header: 'שם', width: 20 }], rows: [['ישראל']] });
      });
      await waitFor(async () => (await page.evaluate(() => window.__prints)) === 2);

      // a CSV export downloads, with its name
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(async () => { (await import('/ui.mjs')).downloadCsv('ייצוא.csv', [['שם'], ['ישראל']]); }),
      ]);
      assert.equal(download.suggestedFilename(), 'ייצוא.csv');
      const sideScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideScroll <= 1, `no sideways scroll (${sideScroll})`);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await srv.close();
    }
  });
}

// The 1.7.0 device test (the phone app on a Jelly Star, and a locked tablet): the booklet's print preview had the text cut at the left
// edge and half of every A4 sheet empty, in a browser too. The skip link waits at inline-start -9999px, 10,000px to the right of the
// page in RTL; Chromium's print counted it in the page's width and shrank and shifted the page. In print it is hidden (public/shell.css):
// nothing of the page reaches past the sheet's edges, for a registrar and for staff, at a phone's width and a desktop's.
test('the booklet in print: nothing past the sheet\'s edges (the skip link hidden), registrar and staff, 360 and 1280 wide', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    for (const who of ['registrar', 'admin']) {
      for (const width of [360, 1280]) {
        const context = await browser.newContext({ viewport: { width, height: 800 } });
        const page = await context.newPage();
        await login(page, srv.base, who);
        await page.goto(srv.base + '/help');
        await page.locator('.help-chapter').first().waitFor();
        assert.equal(await page.locator('a.skip').count(), 1, 'the skip link is on the page');
        await page.emulateMedia({ media: 'print' });
        await page.setViewportSize({ width: 794, height: 1123 });          // an A4 sheet at 96 dpi, as the print lays it out
        await page.waitForTimeout(200);
        const past = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => {
          const b = e.getBoundingClientRect();
          return (b.width || b.height) && (b.left < -0.5 || b.right > innerWidth + 0.5);
        }).map(e => `${e.tagName.toLowerCase()}.${e.className}`));
        assert.deepEqual(past, [], `${who} at ${width}px`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await srv.close();
  }
});
