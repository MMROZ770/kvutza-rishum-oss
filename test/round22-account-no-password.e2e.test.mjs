// Round 22: "החשבון שלי" has no password section, for anyone (docs/decisions.md, "כניסה וקוד אישי": nobody has a password;
// the one exception, the Google Play reviewer account, gets its password only from the admin in the users screen).
// A real browser against the demo server, at a computer's width and at a phone's width:
//  - the admin, who has a password in the demo (before: "הסיסמה הנוכחית" and "החלפת סיסמה");
//  - a registrar the admin blocked from changing his password, as the reviewer account is (before: "only the admin changes it").
// The rest of the window stays: the details, connected devices and the other sections.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPerFile, login, startServer } from './helpers.mjs';

const browserFor = browserPerFile();

const VIEWPORTS = [['computer', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]];

/** opens "החשבון שלי" the way the user would: the name at the bottom of the menu (staff) or at the top (a registrar) */
async function openAccount(page) {
  const menu = page.locator('.topbar .menu-btn');
  if (await menu.isVisible()) await menu.click();      // a phone: the menu (and the name at its bottom) is a drawer
  await page.getByRole('button', { name: /^החשבון שלי:/ }).click();
  const dialog = page.getByRole('dialog', { name: 'החשבון שלי' });
  await dialog.waitFor();
  await dialog.locator('legend', { hasText: 'מכשירים מחוברים' }).waitFor({ timeout: 15_000 });   // the sections below, loaded
  return dialog;
}

for (const [label, viewport] of VIEWPORTS) {
  test(`${label} width: "החשבון שלי" shows no password section, to the admin or to a user blocked from changing it`, { timeout: 120_000 }, async t => {
    const browser = browserFor(t);
    const srv = await startServer({ students: 12, t });
    await srv.db.query("UPDATE users SET can_change_password = false WHERE id = 'u-registrar'");
    try {
      for (const who of ['admin', 'registrar']) {
        const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...(label === 'phone' ? { isMobile: true, hasTouch: true } : {}) });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await login(page, srv.base, who);
        const dialog = await openAccount(page);

        // (the personal tablet code is masked too, but it is a code, not a password: autocomplete="off")
        assert.equal(await dialog.locator('input[autocomplete="current-password"], input[autocomplete="new-password"]').count(), 0, `${who}: no password field`);
        assert.equal(await dialog.locator('legend').filter({ hasText: /^סיסמה$/ }).count(), 0, `${who}: no "סיסמה" section`);
        const text = await dialog.innerText();
        for (const gone of ['הסיסמה הנוכחית', 'החלפת סיסמה', 'קביעת סיסמה', 'עדיין אין סיסמה', 'החלפת הסיסמה בחשבון הזה']) {
          assert.ok(!text.includes(gone), `${who}: "${gone}" is gone`);
        }
        // nor anywhere else in the window (the passkeys hint said "במקום סיסמה ... הסיסמה והקוד נשארים כגיבוי"); the one
        // allowed is "נכנס עם סיסמה" under connected devices: how a session really signed in (the demo's password form)
        const left = text.split('\n').filter(l => /סיסמ/.test(l) && !/נכנס עם סיסמה/.test(l));
        assert.deepEqual(left, [], `${who}: no other "סיסמה" in the window`);
        // the rest of the window stays as it was
        assert.match(text, /שם/);
        assert.match(text, /תפקיד/);
        assert.ok(!/\bnull\b|undefined/.test(text), `${who}: no "null" or "undefined" on the screen`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${who}: no sideways scroll`);
        // the user button's tooltip no longer promises a password
        const title = await page.getByRole('button', { name: /^החשבון שלי:/ }).getAttribute('title');
        assert.ok(!String(title).includes('סיסמה'), `${who}: the button's tooltip has no "סיסמה" (${title})`);

        await dialog.locator('.dialog-foot').getByRole('button', { name: 'סגירה' }).click();
        await dialog.waitFor({ state: 'hidden' });
        assert.deepEqual(errors, [], `${who}: no page errors`);
        await context.close();
      }
    } finally { await browser.close(); await srv.close(); }
  });
}
