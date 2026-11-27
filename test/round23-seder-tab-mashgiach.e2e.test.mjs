// Round 23 (25.11.2026), in a real browser: a mashgiach sees "ניהול והגדרות" ← "סדרים ולוח שנה" to read only. Until now the tab, and
// the whole settings screen, opened with settings.manage only. Now groups.settings opens it too (a mashgiach by default), and what he
// sees there follows the display rule (docs/decisions.md, "מה מוצג למשתמש"): no save, no "סדר חדש" or "כלל חדש", no edit, delete or
// order buttons on a rule, every field locked, no "no permission" line, and a window's address (?rule=new) opens nothing.
// The server refuses his save anyway. Checked at desktop and phone width. Everything is invented (test users and values only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer } from './helpers.mjs';
import { hashPassword } from '../src/security.mjs';

const MASH = { email: 'mashgiach-tab@example.test', password: 'mashgiach-tab-pass' };

/** a call to the server as the admin (a rule, so the rules list is not empty) */
async function adminCall(base, method, path, body) {
  const signIn = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: 'admin@example.test', password: 'demo-admin-pass' }) });
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function signInMashgiach(page, base) {
  await page.goto(base);
  await page.getByLabel('שם משתמש, מייל או טלפון', { exact: true }).fill(MASH.email);
  await page.getByLabel('סיסמה', { exact: true }).fill(MASH.password);
  await page.getByRole('button', { name: 'כניסה בסיסמה', exact: true }).click();
  await page.locator('.topbar').waitFor();
}

test('a mashgiach: the tab "סדרים ולוח שנה" to read only, no edit button or open field, and the server refuses his save; desktop and phone', { timeout: 240_000 }, async t => {
  const srv = await startServer({ students: 12, t });
  await srv.db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ('u-mash-tab', 'משגיח (בדיקה)', $1, 'mashgiach', $2)", [MASH.email, await hashPassword(MASH.password)]);
  await srv.db.query("INSERT INTO user_scopes VALUES ('u-mash-tab', 'group', 'friedman')");
  const rule = await adminCall(srv.base, 'POST', '/api/settings/seder-rules/save', { sederId: 'na', season: 'winter', endsAt: '18:45' });
  assert.equal(rule.status, 200, JSON.stringify(rule.body));
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 390]) {
      const phone = width < 700;
      const context = await browser.newContext(phone ? { viewport: { width, height: 800 }, isMobile: true, hasTouch: true } : { viewport: { width, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await signInMashgiach(page, srv.base);

      // the menu has "ניהול והגדרות" now (on a phone, in the drawer)
      if (phone) await page.getByRole('button', { name: 'פתיחת התפריט' }).click();
      await page.locator('a.nav-link[data-key="admin"]').click();
      await page.waitForURL(/\/admin/);
      const tab = page.getByRole('tab', { name: 'סדרים ולוח שנה' });
      await tab.click();
      await page.waitForURL(/\/admin\/sedarim/);
      const panel = page.locator('.page[role=tabpanel]');
      await panel.getByRole('heading', { name: 'זמני הסדרים', exact: true }).waitFor();
      await panel.getByRole('heading', { name: 'כללים לזמני הסדרים' }).waitFor();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      // the tabs he has: his users, and the seder times; not the yeshiva's settings
      const tabNames = await page.getByRole('tab').allTextContents();
      assert.ok(!tabNames.includes('הגדרות רישום כלליות') && !tabNames.includes('חיבורים ו־AI') && !tabNames.includes('יומנים ותקלות'), tabNames.join(', '));

      // everything is there to read: the weekly table with its times, the rule in words, the coming week
      assert.ok(await panel.locator('table.data tbody tr').count() > 0, 'the weekly table');
      assert.ok(await panel.locator('input[type=time]').evaluateAll(els => els.some(e => e.value)), 'times in the table');
      await panel.locator('.sr-rule').first().waitFor();
      assert.match(await panel.locator('.sr-rule').first().textContent(), /18:45/);
      await panel.getByRole('heading', { name: 'השבוע הקרוב לפי הכללים' }).waitFor();

      // and nothing to change: no save, add, edit, delete or order button, every field locked, no "no permission" line
      for (const name of ['שמירת סדרים', 'סדר חדש', 'כלל חדש']) assert.equal(await page.getByRole('button', { name }).count(), 0, `${width}px: ${name}`);
      assert.equal(await panel.locator('.sr-rule-actions, button[aria-label^="עריכת הכלל"], button[aria-label^="מחיקת הכלל"], button[aria-label^="למעלה"], button[aria-label^="למטה"]').count(), 0, 'no buttons on a rule');
      const open = await panel.locator('input, select, textarea, button.date-trigger').evaluateAll(els => els.filter(e => !e.disabled).map(e => e.getAttribute('aria-label') || e.outerHTML.slice(0, 80)));
      assert.deepEqual(open, [], `${width}px: open fields`);
      assert.equal(await panel.locator('button.date-trigger[aria-label*="לחץ לשינוי"]').count(), 0, 'a locked date is not "click to change"');
      assert.ok(!/אין הרשאה|אינך מורשה/.test(await page.locator('#main').textContent()));

      // a window's address opens nothing for him, and drops out of the address
      await page.goto(`${srv.base}/admin/sedarim?rule=new`);
      await panel.getByRole('heading', { name: 'כללים לזמני הסדרים' }).waitFor();
      await page.waitForFunction(() => !location.search.includes('rule='));
      assert.equal(await page.getByRole('dialog').count(), 0, 'no editor window');

      // the server: his save is refused, and the weekly table stays as it was
      const tried = await page.evaluate(async () => {
        const res = await fetch('/api/settings/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ schedules: [{ seder_id: 'nb', weekday: 0, starts_at: '05:00', ends_at: '06:00' }] }) });
        return res.status;
      });
      assert.equal(tried, 403);

      // the phone: the page itself does not scroll sideways (the wide table scrolls inside its own frame)
      if (phone) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways page scroll');
      assert.deepEqual(errors, []);
      await context.close();
    }
    const after = await adminCall(srv.base, 'GET', '/api/settings');
    assert.ok(!after.body.schedules.some(s => s.seder_id === 'nb' && String(s.starts_at).startsWith('05:00')), 'nothing saved');
  } finally {
    await browser.close();
  }
});

// The same round, a small fix found on the way: public/letterhead.jpg (the PDF's letterhead) was served as application/octet-stream
test('static files: a .jpg is served as image/jpeg', async t => {
  const srv = await startServer({ students: 4, t });
  const res = await fetch(`${srv.base}/letterhead.jpg`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
});
