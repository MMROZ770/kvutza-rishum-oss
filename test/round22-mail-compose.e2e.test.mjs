// Round 22, writing mail in the browser: the subject across the whole composer, the formatting toolbar (mouse, keys, touch), right to left,
// paste cleaned, a link, a font size; what is sent is cleaned HTML plus a text part; a Gmail draft comes back formatted. Desktop and phone.
// Mail goes only to the demo mailbox (an in-memory transport) and to made-up addresses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, login } from './helpers.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { createDemoMailService } from '../src/integrations/mail-service.mjs';

const SHOTS = process.env.RISHUM_SHOTS ?? null;            // a folder for screenshots, when someone wants to look

async function noProblems(page, where) {
  const problems = await page.evaluate(() => {
    const out = [];
    const W = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth - W > 1) out.push(`horizontal scroll ${document.documentElement.scrollWidth - W}px`);
    for (const e of document.querySelectorAll('dialog button, dialog input:not([type=hidden]), dialog select, dialog [contenteditable]')) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const labelled = e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.textContent;
      const name = e.getAttribute('aria-label') || labelled || e.labels?.[0]?.textContent || e.textContent || e.getAttribute('title') || e.getAttribute('placeholder');
      if (!name?.trim()) out.push(`no name: ${e.outerHTML.slice(0, 90)}`);
      if (r.right > W + 1 || r.left < -1) out.push(`outside the screen: ${e.outerHTML.slice(0, 60)}`);
    }
    return out;
  });
  assert.deepEqual(problems, [], `${where}: ${problems.join(' | ')}`);
}

test('mail composer: formatting toolbar, right to left, a wide subject, paste cleaned, link and size; sent as cleaned HTML + text; draft keeps formatting', { timeout: 240_000 }, async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const mail = createDemoMailService([]);
  const server = createApp({ db, demo: true, cipher: internalCipher('ab'.repeat(32)), transports: demoTransports(), mail }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      const phone = viewport.width < 600;
      const context = await browser.newContext({ viewport, ...(phone ? { hasTouch: true } : {}) });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      // (During a paste, Chrome's own paste command tries to add inline styles; the site's CSP blocks them, which is the point.
      // Only then is that warning expected: anywhere else, and any other CSP block, is an error.)
      let pasting = false;
      page.on('console', m => { if (m.type() === 'error' && /Content Security Policy|Refused/.test(m.text()) && !(pasting && /Applying inline style/.test(m.text()))) errors.push(m.text()); });
      const paste = async (html, plain) => {
        pasting = true;
        const ms = await page.evaluate(([h, p]) => {
          const area = document.querySelector('.me-area');
          area.focus();
          const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(area); r.collapse(false); sel.removeAllRanges(); sel.addRange(r);
          const dt = new DataTransfer();
          dt.setData('text/html', h);
          dt.setData('text/plain', p);
          const start = performance.now();
          area.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
          return performance.now() - start;
        }, [html, plain]);
        await page.waitForTimeout(300);           // the console messages of the paste arrive a moment later
        pasting = false;
        return ms;
      };
      const w = viewport.width;
      const press = async loc => (phone ? loc.tap() : loc.click());
      await login(page, base);
      await page.goto(`${base}/mail`);
      await page.locator('.mail-item').first().waitFor();
      await page.getByRole('button', { name: 'הודעה חדשה' }).click();
      const dlg = page.getByRole('dialog');
      const body = dlg.getByRole('textbox', { name: 'תוכן ההודעה' });
      await body.waitFor();
      await page.waitForFunction(() => [...document.styleSheets].some(s => s.href?.endsWith('/mail-editor.css')));

      // the subject takes the whole width of the composer; the body is right to left
      const widths = await page.evaluate(() => {
        const subject = document.querySelector('dialog input[maxlength="500"]').closest('.field').getBoundingClientRect();
        const grid = document.querySelector('dialog .form-grid').getBoundingClientRect();
        const area = document.querySelector('dialog .me-area');
        return { subject: subject.width, grid: grid.width, dir: area.getAttribute('dir'), direction: getComputedStyle(area).direction, align: getComputedStyle(area).textAlign };
      });
      assert.ok(widths.subject >= widths.grid - 1, `subject ${widths.subject} of ${widths.grid}`);
      assert.deepEqual([widths.dir, widths.direction], ['rtl', 'rtl']);
      assert.match(widths.align, /right|start/);
      assert.equal(await dlg.getByLabel('נושא').getAttribute('maxlength'), '500');

      await dlg.getByPlaceholder('name@example.com, ...').fill(`parent${w}@example.test`);
      await dlg.getByLabel('נושא').fill(`עדכון מעוצב ${w}`);

      // keys: Ctrl+B (by the physical key), and the buttons show the state at the cursor
      await press(body);
      await page.keyboard.type('שלום ');
      await page.keyboard.press('Control+b');
      await page.keyboard.type('מודגש');
      assert.equal(await dlg.getByRole('button', { name: 'מודגש' }).getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Control+b');
      await page.keyboard.type(' ו');
      await page.keyboard.press('Control+u');
      await page.keyboard.type('קו');
      await page.keyboard.press('Control+u');
      await page.keyboard.press('Enter');
      // a bulleted list from the toolbar (a tap on the phone keeps the focus in the text)
      await press(dlg.getByRole('button', { name: 'רשימה עם תבליטים' }));
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('me-area')), true, 'the focus stays in the text');
      await page.keyboard.type('פריט א');
      await page.keyboard.press('Enter');
      await page.keyboard.type('פריט ב');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');                // an empty item ends the list
      await press(dlg.getByRole('button', { name: 'רשימה ממוספרת' }));
      await page.keyboard.type('אחת');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      // a font size on a selected word
      await page.keyboard.type('גדול');
      await page.keyboard.down('Shift');
      for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');      // RTL: the logical previous characters (the word typed last)
      await page.keyboard.up('Shift');
      let picked = await page.evaluate(() => getSelection().toString());
      if (picked !== 'גדול') {
        // a visual-order caret on some systems: select the word directly
        await page.evaluate(() => { const area = document.querySelector('.me-area'); const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT); let n; while ((n = walker.nextNode())) if (n.textContent.includes('גדול')) { const r = document.createRange(); const i = n.textContent.indexOf('גדול'); r.setStart(n, i); r.setEnd(n, i + 4); getSelection().removeAllRanges(); getSelection().addRange(r); } });
        picked = await page.evaluate(() => getSelection().toString());
      }
      assert.equal(picked, 'גדול');
      await dlg.getByRole('combobox', { name: 'גודל גופן' }).selectOption('large');
      assert.ok(await page.evaluate(() => !!document.querySelector('.me-area font[size="4"]')), 'the editor shows the size');
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      // a link: no selection -> the address itself becomes the link
      await press(dlg.getByRole('button', { name: 'קישור' }));
      const linkBox = dlg.getByLabel('כתובת הקישור');
      await linkBox.fill('javascript:alert(1)');
      await dlg.getByRole('button', { name: 'הוספה' }).click();
      await dlg.getByText('כתובת לא תקינה').waitFor();
      await linkBox.fill('www.example.org');
      await dlg.getByRole('button', { name: 'הוספה' }).click();
      assert.equal(await page.evaluate(() => document.querySelector('.me-area a')?.getAttribute('href')), 'https://www.example.org/');
      // a paste from outside: only what the toolbar has stays (no image, no script, no colour)
      await paste('<p style="color:red" onclick="alert(1)">מודבק <i>נטוי</i><img src=x onerror="window.__xss=1"></p><script>window.__xss=2</script>', 'מודבק נטוי');
      const editorHtml = await body.innerHTML();
      assert.ok(editorHtml.includes('<i>נטוי</i>'), editorHtml);
      assert.ok(!/<img|<script|onclick|style=/.test(editorHtml), editorHtml);
      assert.equal(await page.evaluate(() => window.__xss), undefined);
      // a link that cannot be decoded does not make the paste disappear: the link goes, its text stays
      await paste('<a href="mailto:a@b%E0">כתבו אלינו</a>', 'כתבו אלינו');
      assert.ok((await body.innerText()).includes('כתבו אלינו'));
      assert.ok(!(await body.innerHTML()).includes('%E0'));
      // a huge adversarial paste: the cleaning in the browser is linear (as test/linear.mjs: under a second at 300K passes; slower,
      // the best of three after a warm-up against 75K must be under x10), and the paste itself ends, far from the minutes of before
      const ratio = await page.evaluate(async () => {
        const { sanitizeMailHtml } = await import('/mail-html.mjs');
        const time = (s, tries) => { let best = Infinity; for (let i = 0; i < tries; i++) { const t = performance.now(); sanitizeMailHtml(s, { mode: 'editor' }); best = Math.min(best, performance.now() - t); } return best; };
        const big = '<a x'.repeat(75_000), small = '<a x'.repeat(18_750);
        let full = time(big, 1);
        if (full < 1000) return { full, ratio: 0 };
        full = Math.min(full, time(big, 2));
        time(small, 1);                                 // warm-up, not counted
        return { full, ratio: full / Math.max(time(small, 3), 1) };
      });
      assert.ok(ratio.full < 10_000 && ratio.ratio < 10, `cleaning 300K in the browser: ${Math.round(ratio.full)}ms, x${ratio.ratio.toFixed(1)} against 75K`);
      const kept = await body.innerHTML();
      const pasteMs = await paste('<a x'.repeat(75_000), '');
      assert.ok(pasteMs < 15_000, `adversarial paste took ${Math.round(pasteMs)}ms`);
      await page.evaluate(h => { document.querySelector(".me-area").innerHTML = h; }, kept);

      await noProblems(page, `composer ${w}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/mail-compose-${w}.png`, fullPage: false });

      // send: the server gets the HTML, cleans it and makes the text part
      const before = mail.sent.length;
      await dlg.getByRole('button', { name: 'שליחה', exact: true }).click();
      await page.getByText('ההודעה נשלחה').waitFor();
      assert.equal(mail.sent.length, before + 1);
      const sent = mail.sent.at(-1);
      assert.deepEqual(sent.to, [`parent${w}@example.test`]);
      assert.match(sent.html, /^שלום <b>מודגש<\/b>(?: |&nbsp;)ו<u>קו<\/u>/);
      assert.ok(!/<(b|i|u|span)[^>]*><\/\1>/.test(sent.html), `no empty formatting tags: ${sent.html}`);
      assert.match(sent.html, /<ul><li>פריט א<\/li><li>פריט ב<\/li><\/ul>/);
      assert.match(sent.html, /<ol><li>אחת<\/li><\/ol>/);
      assert.match(sent.html, /<span style="font-size:18px">גדול<\/span>/);
      assert.match(sent.html, /<a href="https:\/\/www\.example\.org\/">www\.example\.org<\/a>/);
      assert.match(sent.html, /<i>נטוי<\/i>/);
      assert.ok(!/<img|<script|<font|style="(?!font-size)|on\w+=/.test(sent.html), sent.html);
      assert.match(sent.text, /^שלום מודגש וקו\n• פריט א\n• פריט ב\n1\. אחת\n/);
      assert.match(sent.text, /www\.example\.org/);

      // a draft in Gmail comes back with its formatting
      await page.getByRole('button', { name: 'הודעה חדשה' }).click();
      await dlg.getByPlaceholder('name@example.com, ...').fill(`draft${w}@example.test`);
      await dlg.getByLabel('נושא').fill(`טיוטה ${w}`);
      await press(dlg.getByRole('textbox', { name: 'תוכן ההודעה' }));
      await page.keyboard.press('Control+i');
      await page.keyboard.type('טיוטה נטויה');
      await dlg.getByRole('button', { name: 'שמירה כטיוטה' }).click();
      await page.getByText('נשמר בתיקיית הטיוטות').waitFor();
      await page.goto(`${base}/mail?label=DRAFT`);
      await page.locator('.mail-item', { hasText: `טיוטה ${w}` }).first().click();
      const again = page.getByRole('dialog').getByRole('textbox', { name: 'תוכן ההודעה' });
      await again.waitFor();
      await page.waitForFunction(() => document.querySelector('dialog .me-area i')?.textContent === 'טיוטה נטויה');
      await page.getByRole('dialog').getByRole('button', { name: 'סגירה' }).click();

      // a reply: the quote is below, the cursor above it
      await page.goto(`${base}/mail`);
      await page.locator('.mail-item').first().click();
      await page.locator('.mail-msg').first().waitFor();
      await page.getByRole('button', { name: 'השב', exact: true }).click();
      const reply = page.getByRole('dialog').getByRole('textbox', { name: 'תוכן ההודעה' });
      await reply.waitFor();
      assert.match(await reply.innerText(), /---[\s\S]*> /);
      assert.equal(await page.evaluate(() => { const s = getSelection(); return s.rangeCount && s.getRangeAt(0).startOffset === 0 && document.activeElement?.classList.contains('me-area'); }), true);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/mail-reply-${w}.png`, fullPage: false });
      await page.getByRole('dialog').getByRole('button', { name: 'מחיקת הטיוטה' }).click();
      const confirm = page.getByRole('dialog', { name: 'מחיקת הטיוטה' });
      if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: 'מחיקה' }).click();

      assert.deepEqual(errors, [], `page errors ${w}`);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
    await db.close();
  }
});
