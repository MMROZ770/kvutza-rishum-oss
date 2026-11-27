// Round 23 (25.11.2026, the manager's decision): a tablet or a phone whose clock read a wrong date when /api/me answered (1970, after a
// restart before the network set the clock) kept "session:until" by that clock: 30 days after 1970. Once the clock was right again,
// the next start without a connection took the session as ended, dropped the saved user and showed the sign-in page instead of the
// register screen. Now such a time is not kept (the device's date is checked against /api/me's `today`), and one kept before by a
// wrong clock, or an "activity:last" kept by one, is not believed (public/app.mjs, rememberSession and sessionEnded). A sane time
// that ran out still ends the session, as before. Desktop / tablet width and phone width. Everything is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, enroll, login, waitFor } from './helpers.mjs';

const WRONG = new Date('1970-01-02T15:00:00Z');
const DAY = 86_400_000;

for (const [label, viewport] of [['tablet', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
  test(`a clock that read 1970 when the server answered: the next start offline still opens the register screen (${label})`, { timeout: 240_000 }, async () => {
    const srv = await startServer({ students: 12 });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const kv = key => page.evaluate(async k => (await import('/offline.mjs')).kvGet(k), key);
      const stored = key => page.evaluate(k => localStorage.getItem(k), key);
      // the device's clock reads 1970 from the start: the admin registers the device, the registrar signs in (his home is the
      // register screen) and his list is saved, all while the clock is wrong
      await page.clock.install({ time: WRONG });
      await enroll(page, srv.base);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.evaluate(() => fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }));
      await login(page, srv.base, 'registrar');
      await page.locator('.scard').first().waitFor();
      await waitFor(() => kv('roster:u-registrar'));
      assert.equal((await kv('me'))?.id, 'u-registrar');
      assert.equal(await stored('session:until'), null, 'a time by a clock that disagrees with the server\'s date is not kept');

      // the network set the clock, and the tablet opens again without a connection: the register screen, as the registrar
      await page.clock.setSystemTime(new Date());
      await context.setOffline(true);
      await page.reload();
      await page.locator('.scard').first().waitFor();
      assert.equal((await kv('me'))?.id, 'u-registrar', 'the saved user stays');

      // times kept by an older page while the clock read 1970 (the session's end, and the last touch of an idle session) are not
      // believed either
      await page.evaluate(async ([wrong, day]) => {
        localStorage.setItem('session:until', String(wrong + 30 * day));
        localStorage.setItem('activity:last', String(wrong));
        const off = await import('/offline.mjs');
        await off.kvSet('me', { ...(await off.kvGet('me')), idleMinutes: 60 });
      }, [WRONG.getTime(), DAY]);
      await page.reload();
      await page.locator('.scard').first().waitFor();
      assert.equal((await kv('me'))?.id, 'u-registrar');

      // a sane time that ran out still ends the session on this device, as before: the sign-in page, and the saved user is gone
      await page.evaluate(() => { localStorage.setItem('session:until', String(Date.now() - 60_000)); localStorage.removeItem('activity:last'); });
      await page.reload();
      await page.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor();
      assert.equal(await page.locator('.scard').count(), 0);
      assert.equal(await kv('me'), undefined);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await srv.close();
    }
  });
}

test('the idle watch (a one-time code, a phone): a last touch kept while the clock read 1970 is not an idle hour once the clock is set', { timeout: 180_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    // the demo gives no idle time (/api/me idleMinutes: null): the production value of a one-time code, as in test/phone-idle.e2e
    await context.route(/\/api\/me(\?|$)/, async route => {
      const res = await route.fetch();
      if (res.status() !== 200) return route.fulfill({ response: res });
      return route.fulfill({ response: res, json: { ...(await res.json()), idleMinutes: 60 } });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.install({ time: WRONG });
    await login(page, srv.base, 'registrar');
    // the network sets the clock while he is in: by the clock, 56 years passed since his last touch. The check (here on focus, as when
    // the phone comes back to the screen) starts the count again instead of signing him out (that empties the page at once).
    await page.clock.setSystemTime(new Date());
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    assert.equal(await page.locator('.topbar').count(), 1, 'still in');
    assert.equal(await page.evaluate(async () => (await (await import('/offline.mjs')).kvGet('me'))?.id), 'u-registrar');
    // a real idle hour from then still signs him out (the half-minute check fires once in the jump)
    await page.clock.fastForward('01:01:00');
    await page.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});
