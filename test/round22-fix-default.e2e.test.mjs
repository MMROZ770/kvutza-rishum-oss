// "תיקון רישום" from the student mini-card, in a real browser, with the server's and the browser's clocks set: it opens on the seder
// held now, otherwise on the last one that ended (yesterday's, with yesterday's date, before the first seder of the day), and nothing
// in it reads "null" (the native replaceChildren shows a missing part as that word). A seder of today that has not started shows the
// notice instead of the marking buttons, and when the rule cannot be read the dialog says so and lets the user pick. On a computer and at phone width.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, login } from './helpers.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { zonedTime } from '../src/schedule.mjs';
import { hebrewDate } from '../public/hebrew.mjs';

const MON = '2026-11-23', TUE = '2026-11-24';
const CASES = [
  ['inside a seder', TUE, '08:52', TUE, 'חסידות בוקר'],
  ['between sedarim', TUE, '10:00', TUE, 'חסידות בוקר'],
  ['before the first seder of the day', TUE, '06:00', MON, 'חסידות ערב'],
];

test('תיקון רישום opens on the seder held now or the last that ended, with its date, and shows no "null"', { timeout: 240_000 }, async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  let clock = zonedTime(TUE, '08:52');
  const server = createApp({ db, demo: true, cipher: internalCipher('cd'.repeat(32)), transports: demoTransports(), now: () => clock }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[1280, 900], [375, 812]]) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.clock.setFixedTime(clock);
      await login(page, base, 'admin');
      for (const [label, day, hm, wantDate, wantSeder] of CASES) {
        clock = zonedTime(day, hm);
        await page.clock.setFixedTime(clock);
        await page.goto(base + '/students');
        const name = page.locator('a[href^="/student/"]').first();
        await name.waitFor();
        await name.dispatchEvent('contextmenu', { button: 2 });
        await page.locator('.student-menu').getByRole('button', { name: 'תיקון רישום (כל סדר וכל יום)' }).click();
        const dlg = page.getByRole('dialog', { name: 'תיקון רישום' });
        await dlg.locator('.fix-body p').first().waitFor();
        const where = `${label} (${width}px)`;
        assert.equal(await dlg.getByRole('combobox', { name: 'סדר' }).locator('option:checked').textContent(), wantSeder, where);
        assert.equal(await dlg.locator('.date-text').textContent(), hebrewDate(wantDate), `${where}: the date of the seder`);
        assert.equal(await dlg.locator('.fix-body p').first().textContent(), `${wantSeder} · ${hebrewDate(wantDate, { weekday: true })}`, where);
        const text = await dlg.innerText();
        assert.doesNotMatch(text, /\bnull\b|\bundefined\b/, `${where}: ${text}`);
        assert.match(text, /הרישום עכשיו:/);
        // the page does not scroll sideways at phone width
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${where}: no sideways scroll`);
        if (hm === '08:52') {
          // the next seder of today has not started: the notice, and no marking buttons
          assert.equal(await dlg.locator('.choice').count(), 3);
          await dlg.getByRole('button', { name: 'הסדר הבא' }).click();
          await dlg.getByText('הסדר הזה עוד לא התחיל').waitFor();
          assert.equal(await dlg.getByRole('combobox', { name: 'סדר' }).locator('option:checked').textContent(), 'נגלה בוקר', where);
          assert.equal(await dlg.locator('.choice').count(), 0, `${where}: no marking before the seder starts`);
          assert.doesNotMatch(await dlg.innerText(), /\bnull\b/);
        }
        await page.keyboard.press('Escape');
        await dlg.waitFor({ state: 'detached' });
      }
      // the rule cannot be read (the route fails): no guess, a clear notice, and the user picks
      await page.route('**/api/attendance/fix-default*', r => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'תקלה', code: 'E500' }) }));
      await page.goto(base + '/students');
      await page.locator('a[href^="/student/"]').first().dispatchEvent('contextmenu', { button: 2 });
      await page.locator('.student-menu').getByRole('button', { name: 'תיקון רישום (כל סדר וכל יום)' }).click();
      const dlg = page.getByRole('dialog', { name: 'תיקון רישום' });
      await dlg.getByText('לא הצלחנו לברר איזה סדר מתקיים עכשיו').waitFor();
      assert.equal(await dlg.getByRole('combobox', { name: 'סדר' }).locator('option:checked').textContent(), 'בחירת סדר…');
      assert.equal(await dlg.locator('.choice').count(), 0);
      await dlg.getByRole('combobox', { name: 'סדר' }).selectOption({ label: 'נגלה אחה"צ' });
      await dlg.locator('.fix-body p', { hasText: 'נגלה אחה"צ' }).waitFor();
      await page.unroute('**/api/attendance/fix-default*');
      await page.keyboard.press('Escape');
      assert.deepEqual(errors.filter(e => !/E500/.test(e)), []);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
    await db.close();
  }
});
