// Round 22 (docs/decisions.md): no requests for approval, in the portal and in the bot. In a real browser, at a computer's width
// and at a phone's width: the screen "האזור האישי" has no tab "בקשות לאישור" and no tile for them; an old link to that tab opens
// the screen's first tab under its own address, without a message; a saved block of the removed mode "request" is not listed,
// and the dialog "חסימה חדשה" offers only entry and details; the approvals screen has no panel of requests from the bot; the
// account dialog has no section "בקשות מהבוט"; the bot's screen counts no requests to the mashgiach. The data is invented (seedDemo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPerFile, login, startServer } from './helpers.mjs';

const browser = browserPerFile();

test('no requests for approval on the screens: portal tabs, an old link, blocks, approvals, my account, the bot, at computer and phone width', { timeout: 240_000 }, async t => {
  const s = await startServer({ students: 12, t });
  // what an old database still holds: a block of the removed mode, and an open request of a student from before
  await s.db.query("INSERT INTO portal_blocks (student_id, viewer, mode, note, created_by) VALUES ('s002', '', 'request', 'חסימה ישנה', 'u-admin')");
  await s.db.query(`INSERT INTO bot_requests (origin, channel, who, student_id, action, summary, code, recipients, expires_at)
    VALUES ('student', 'sms', 'student', 's002', '{"type":"approval"}', 'אישור ישן', '777', ARRAY['u-admin'], now() + interval '2 days')`);
  const b = browser(t);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const phone = viewport.width < 600;
    const where = phone ? 'phone' : 'computer';
    const context = await b.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await login(page, s.base);
    const clean = async what => {
      const text = await page.locator('main').innerText();
      assert.ok(!/\bnull\b|undefined/.test(text), `${where} ${what}: no "null" on the screen`);
      assert.ok(!/בקשות לאישור|בקשת אישורים|בקשות מהבוט/.test(text), `${where} ${what}: no requests for approval`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${where} ${what}: no sideways scroll`);
    };
    const tabs = page.getByRole('navigation', { name: 'לשוניות האזור האישי' });

    // the portal's screen: no tab and no tile of requests
    await page.goto(s.base + '/portal');
    await tabs.waitFor({ timeout: 15_000 });
    await page.locator('.pt-tiles').waitFor({ timeout: 15_000 });
    const labels = (await tabs.locator('a').evaluateAll(as => as.map(a => a.getAttribute('title')))).filter(Boolean);
    assert.ok(labels.includes('סקירה') && labels.includes('חסימות'), `${where}: the tabs are there (${labels.join(', ')})`);
    assert.ok(!labels.includes('בקשות לאישור'), `${where}: no tab "בקשות לאישור"`);
    await clean('/portal');

    // an old link to the tab: the first tab, under its own address, without a message
    await page.goto(s.base + '/portal/requests');
    await tabs.waitFor({ timeout: 15_000 });
    await page.locator('.pt-tiles').waitFor({ timeout: 15_000 });
    assert.equal(new URL(page.url()).pathname, '/portal', `${where}: the address is the first tab's`);
    assert.equal(await tabs.locator('a[aria-current="page"]').getAttribute('title'), 'סקירה');
    assert.equal(await page.locator('.toast').count(), 0, `${where}: no message`);
    await clean('/portal/requests');

    // blocks: the old block of the removed mode is not listed; the dialog offers only entry and details
    await page.goto(s.base + '/portal/blocks');
    await page.getByRole('button', { name: 'חסימה חדשה' }).waitFor({ timeout: 15_000 });
    await page.getByText('אין חסימות').waitFor({ timeout: 15_000 });
    await clean('/portal/blocks');
    await page.getByRole('button', { name: 'חסימה חדשה' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const modes = await dialog.locator('select').first().locator('option').allInnerTexts();
    assert.deepEqual(modes.map(x => x.trim()), ['כניסה לאזור האישי', 'עריכת פרטים'], `${where}: what to block`);
    await dialog.getByRole('button', { name: 'ביטול' }).click();

    // the approvals screen: no panel of requests from the bot (even with an old open one in the table)
    await page.goto(s.base + '/approvals');
    await page.getByRole('heading', { name: 'אישורים', level: 1 }).waitFor({ timeout: 15_000 });
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('[aria-label="בקשות מהבוט שממתינות לאישור"]').count(), 0, `${where}: no panel`);
    await clean('/approvals');

    // my account: no section "בקשות מהבוט"
    await page.locator('button[aria-label^="החשבון שלי"]').first().dispatchEvent('click');   // on a phone the button is in the closed drawer
    const account = page.getByRole('dialog');
    await account.waitFor();
    await account.getByText('תפקיד').first().waitFor();
    await page.waitForTimeout(300);
    assert.ok(!/בקשות מהבוט/.test(await account.innerText()), `${where}: no request channels in my account`);
    await page.keyboard.press('Escape');
    await account.waitFor({ state: 'hidden' });

    // the bot's screen: no "requests to the mashgiach", and the waiting line is about the staff's proposals (not a link to approvals)
    await page.goto(s.base + '/bot');
    await page.locator('.bt-strip').waitFor({ timeout: 15_000 });
    const bot = await page.locator('main').innerText();
    assert.ok(!/בקשות למשגיח|בקשות ממתינות לקוד/.test(bot), `${where}: no requests on the bot's screen`);
    assert.match(bot, /אין הצעות שממתינות לקוד/);
    assert.equal(await page.locator('.bt-strip a[href="/approvals"]').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${where} /bot: no sideways scroll`);

    assert.deepEqual(errors, [], `${where}: no errors on the page`);
    await context.close();
  }
});
