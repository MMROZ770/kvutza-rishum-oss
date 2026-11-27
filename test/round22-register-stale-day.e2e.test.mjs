// Round 22 (live incident, 23.11.2026): a tablet that was offline overnight opened the register screen with the list it had saved the
// day before. The screen took the saved list's day as "today", showed that day's last seder and "הרישום לסדר הזה נסגר. אפשר לצפות
// בלבד." in the middle of today's seder, and a registrar (no fix-past permission) could not mark anyone until the server's copy came in.
// The saved list already holds the slots of the coming week; the screen now works on the device's own date when it is later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, enroll, login, waitFor } from './helpers.mjs';

const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = iso => new Date(`${iso}T12:00:00Z`).getUTCDay();

test('רשימה שנשמרה ביום קודם: המסך עובד על היום של המכשיר, והסדר הפתוח זמין לרושם גם בלי חיבור', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await enroll(page, srv.base);                                                 // the admin registers the tablet
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.evaluate(() => fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }));
    await login(page, srv.base, 'registrar');                                     // a registrar: no fix-past permission
    await page.goto(srv.base + '/register');
    await page.locator('.scard').first().waitFor();
    const saved = await waitFor(() => page.evaluate(async () => (await import('/offline.mjs')).kvGet('roster:u-registrar')));

    // the next day (within the saved week) that has נגלה בוקר (11:30-14:15 in the demo, Sunday to Thursday)
    let day = addDays(saved.today, 1);
    while (weekday(day) > 4) day = addDays(day, 1);
    assert.ok(saved.slots.some(s => s.date === day && s.sederId === 'nb'), 'the saved list holds the coming days');

    // The clock is set on an empty page, and the screen opens again without a connection. Set on the open screen, Playwright's clock
    // reads 1970 for a moment while it installs; a late /api/me of the screen's background check (verifyMe) then kept "session:until"
    // as 30 days after 1970, and the next start took the session as ended: the sign-in page, no cards (CI, 25.11.2026).
    await context.setOffline(true);
    await page.goto('about:blank');
    await page.clock.setFixedTime(new Date(`${day}T17:00:00Z`));                // 12:00 or 13:00 in New York: inside נגלה בוקר
    await page.goto(srv.base + '/register');
    await page.locator('.scard').first().waitFor();

    assert.equal(await page.getByText('הרישום לסדר הזה נסגר').count(), 0);
    assert.equal(await page.locator(`#seder-select option[value="${day}|nb"]`).count(), 1);
    assert.ok(await page.locator('.scard:not([disabled])').count() > 0, 'the open seder can be marked');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});
