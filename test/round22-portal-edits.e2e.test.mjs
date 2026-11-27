// The screen "האזור האישי", tab "עריכות פרטים", in a real browser (the user, 2026-11-23): it opens on "הכל", there is no
// "ממתינות" choice, an old edit that still waits shows in "הכל" with its approve and reject buttons, and an old link with
// ?status=pending opens "הכל" too. At a computer's width and at a phone's width. The data is invented (seedDemo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, login, startServer } from './helpers.mjs';

const FILTERS = ['הכל', 'הוחלו', 'נדחו', 'שוחזרו'];

test('portal edits tab: opens on "all", no "waiting" filter, old waiting edits in "all", at computer and phone width', { timeout: 240_000 }, async () => {
  const s = await startServer({ students: 12 });
  // one edit of each kind: an old one from the old portal that still waits, one applied, one rejected
  const edit = (student, viewer, kind, changes, status) => s.db.query('INSERT INTO portal_edits (student_id, viewer, viewer_kind, relation, changes, status, flags) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [student, viewer, kind, 'parent', JSON.stringify(changes), status, status === 'pending' ? ['legacy-unreviewed'] : []]);
  await edit('s002', 'האזור האישי הישן', 'legacy', { city: { from: null, to: 'מונסי' } }, 'pending');
  await edit('s003', 'parent2@example.test', 'email', { country: { from: null, to: 'ארה"ב' } }, 'applied');
  await edit('s004', 'parent3@example.test', 'email', { address: { from: null, to: 'רחוב הדוגמה 1' } }, 'rejected');
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      const phone = viewport.width < 600;
      const context = await browser.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await login(page, s.base);
      const where = phone ? 'phone' : 'computer';
      const seg = page.getByRole('group', { name: 'אילו עריכות להציג' });
      const check = async (path, current, rows) => {
        await page.goto(s.base + path);
        await seg.waitFor({ timeout: 15_000 });
        assert.deepEqual((await seg.locator('a').allInnerTexts()).map(x => x.trim()), FILTERS, `${where} ${path}: the filters`);
        assert.equal((await seg.locator('a[aria-current="true"]').innerText()).trim(), current, `${where} ${path}: opens on ${current}`);
        await page.waitForFunction(n => document.querySelectorAll('.pt-list .pt-row').length === n, rows, { timeout: 15_000 });
        const text = await page.locator('main').innerText();
        assert.ok(!/\bnull\b|undefined/.test(text), `${where} ${path}: no "null" on the screen`);
        assert.ok(!text.includes('ממתינות'), `${where} ${path}: no "ממתינות" choice`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${where} ${path}: no sideways scroll`);
      };
      await check('/portal/edits', 'הכל', 3);
      // the old edit that waits is in "all", with its buttons; the applied one can be restored
      const waiting = page.locator('.pt-row', { hasText: 'מונסי' });
      assert.equal(await waiting.getByRole('button', { name: 'אישור' }).count(), 1, `${where}: approve`);
      assert.equal(await waiting.getByRole('button', { name: 'דחייה' }).count(), 1, `${where}: reject`);
      assert.equal(await page.locator('.pt-row', { hasText: 'ארה"ב' }).getByRole('button', { name: 'שחזור' }).count(), 1, `${where}: restore`);
      // a filter is an address of its own; an old link to "pending" opens "all"
      await seg.getByRole('link', { name: 'הוחלו' }).click();
      await page.waitForURL(/status=applied/);
      await page.waitForFunction(() => document.querySelectorAll('.pt-list .pt-row').length === 1, null, { timeout: 15_000 });
      await check('/portal/edits?status=rejected', 'נדחו', 1);
      await check('/portal/edits?status=pending', 'הכל', 3);
      await check('/portal/edits?status=all', 'הכל', 3);
      assert.deepEqual(errors, [], `${where}: no errors on the page`);
      await context.close();
    }
  } finally {
    await browser.close();
    await s.close();
  }
});
