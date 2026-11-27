// Round 22: "Reviewer sign-in" in a real browser, against the server in production mode (demo: false: no password form, the
// password refused to everyone but the Google Play reviewer account, the real ALTCHA check and the __Host- cookie). The data
// is invented in the test (a memory database), as in the demo. At a computer's width and at a phone's width.
// Also the guard for removing the passwords (task 7): the reviewer must still get in through the link on the sign-in page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { browserPerFile } from './helpers.mjs';
import { openSeededDb } from './seeded-db.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';

const browserFor = browserPerFile();

/** the server as in production (demo off), with the reviewer account set up; closed after the test t, also when it fails or times out */
async function startProduction(t) {
  const db = await openSeededDb({ students: 12 });
  await db.query("INSERT INTO registration_groups (id, name, sort_order) VALUES ('play-test', 'Play test group', 9)");
  for (const [id, last] of [['t-play-1', 'Tester1'], ['t-play-2', 'Tester2']]) {
    await db.query("INSERT INTO students (id, last_name, first_name, group_id, enrolled_on) VALUES ($1, $2, 'Sample', 'play-test', '2026-10-12')", [id, last]);
    await db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'active', '2026-10-12')", [id]);
  }
  // the reviewer account as the admin leaves it on the screen: a read-only user (saved with "all students", which does not count),
  // its username, a password of its own (invented here) and the account on
  const password = `T-${randomBytes(18).toString('base64url')}`;
  await db.query("INSERT INTO users (id, display_name, role, scope_all, username, password_hash, can_change_password) VALUES ('u-play', 'Google Play review', 'readonly', true, 'play.reviewer', $1, false)", [await hashPassword(password)]);
  await db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-play', 'students.edit', true), ('u-play', 'notes.add', true), ('u-play', 'ai.use', true)");
  await db.query("INSERT INTO settings (key, value) VALUES ('play_reviewer', $1)", [JSON.stringify({ enabled: true, userId: 'u-play', groupId: 'play-test', passwordAt: new Date().toISOString() })]);
  const server = createApp({ db, demo: false, cipher: internalCipher('5c'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  let closing = null;
  const close = () => (closing ??= (async () => { server.closeAllConnections(); server.close(); await db.close(); })());
  t.after(close);
  return { db, password, base: `http://127.0.0.1:${server.address().port}`, close };
}

async function reviewerSignIn(page, base, username, password) {
  await page.goto(base);
  await page.getByRole('button', { name: 'כניסת בודקים · Reviewer sign-in' }).click();
  await page.getByLabel('Username · שם משתמש').fill(username);
  await page.getByLabel('Password · סיסמה').fill(password);
  await page.getByRole('button', { name: 'Sign in · כניסה' }).click();
}

for (const [label, viewport] of [['computer', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
  test(`production, ${label} width: the reviewer gets in through "Reviewer sign-in", sees only the test students, and cannot change anything; anyone else is refused`, async t => {
    const browser = browserFor(t);
    const s = await startProduction(t);
    try {
      const context = await browser.newContext({ viewport, ...(label === 'phone' ? { isMobile: true, hasTouch: true } : {}) });
      const page = await context.newPage();

      // anyone else with a password: refused with the usual message, in English as well
      await reviewerSignIn(page, s.base, DEMO_USERS.manager.email, DEMO_USERS.manager.password);
      const error = page.locator('.reviewer-error');
      await error.getByText('This sign-in is only for the Google Play review account.').waitFor({ timeout: 15_000 });
      assert.match(await error.innerText(), /הכניסה בסיסמה בוטלה/);
      assert.equal(await page.locator('.topbar').count(), 0);
      // no password form for anyone (production), and the page does not scroll sideways with the reviewer's form open
      assert.equal(await page.getByRole('button', { name: 'כניסה בסיסמה', exact: true }).isVisible(), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll');

      // the reviewer account
      await reviewerSignIn(page, s.base, 'play.reviewer', s.password);
      await page.locator('.topbar').waitFor({ timeout: 20_000 });
      // the menu offers only the screens open to it (the server refuses it the rest), and another screen's address goes home
      const links = await page.locator('.sidebar .nav-link').evaluateAll(els => els.map(e => e.textContent.trim()));
      for (const shown of ['לוח בקרה', 'מסד תלמידים', 'טבלת נוכחות', 'הדרכה']) assert.ok(links.includes(shown), shown);
      for (const hidden of ['אישורים', 'חברותות', 'יומן ומשימות', 'רשימות מעקב', 'גיליונות Google']) assert.ok(!links.includes(hidden), hidden);
      await page.goto(`${s.base}/approvals`);
      await page.locator('.nav-link[data-key="dashboard"][aria-current="page"]').waitFor({ state: 'attached', timeout: 15_000 });
      await page.goto(`${s.base}/attendance`);
      await page.locator('#main').getByText('Tester1').first().waitFor({ timeout: 15_000 });
      assert.equal(await page.locator('#main .field-error, #main .error-state').count(), 0, 'the attendance table opens');
      await page.goto(`${s.base}/students`);
      await page.locator('#main').getByText('Tester1').first().waitFor({ timeout: 15_000 });
      const text = await page.locator('#main').innerText();
      assert.match(text, /Tester2/);
      const real = (await s.db.query("SELECT last_name || ' ' || first_name AS name FROM students WHERE group_id <> 'play-test'")).rows.map(r => r.name);
      assert.deepEqual(real.filter(n => text.includes(n)), [], 'no real student on the screen');

      // the student card: no editing, no note, no status change, no assistant
      await page.goto(`${s.base}/student/t-play-1`);
      await page.locator('#main').getByText('Tester1').first().waitFor({ timeout: 15_000 });
      for (const name of ['עריכה', 'הערה חדשה', 'שינוי סטטוס']) assert.equal(await page.getByText(name, { exact: true }).count(), 0, name);
      assert.equal(await page.locator('[aria-label*="עוזר"], .ai-fab').count(), 0, 'no AI assistant button');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll on the card');

      // a change sent anyway (as an old page or a script would): refused by the server
      const refused = await page.evaluate(async () => {
        const r = await fetch('/api/student/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 't-play-1', text: 'x' }) });
        return { status: r.status, body: await r.json() };
      });
      assert.equal(refused.status, 403);
      assert.match(refused.body.error, /read-only/);
      // a real student asked by address: not found
      await page.goto(`${s.base}/student/s001`);
      await page.waitForTimeout(800);
      assert.equal(await page.getByText(real[0], { exact: false }).count(), 0);
      await context.close();
    } finally { await browser.close(); await s.close(); }
  });
}

test('production, the admin\'s part in the users screen: choose the user, the group and the username, set a password, on and off', async t => {
  const browser = browserFor(t);
  const s = await startProduction(t);
  // start from nothing: the account is not set up yet (the user exists, as the admin would make it)
  await s.db.query("DELETE FROM settings WHERE key = 'play_reviewer'");
  await s.db.query("UPDATE users SET username = NULL, password_hash = NULL WHERE id = 'u-play'");
  const { createSession } = await import('../src/store.mjs');
  try {
    for (const [label, viewport] of [['computer', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
      const context = await browser.newContext({ viewport, ...(label === 'phone' ? { isMobile: true, hasTouch: true } : {}) });
      const page = await context.newPage();
      // the admin, as after a one-time code (the cookie the server would have set)
      const key = (await createSession(s.db, 'u-admin', null, { method: 'code' })).key;
      await page.goto(`${s.base}/privacy.html`);
      await page.evaluate(k => { document.cookie = `__Host-rishum=${k}; path=/; secure; samesite=strict`; }, key);
      await page.goto(`${s.base}/admin/users`);
      const panel = page.locator('.reviewer-panel');
      await panel.getByRole('heading', { name: 'חשבון הבודקים של Google Play' }).waitFor({ timeout: 20_000 });
      if (label === 'computer') {
        await panel.getByLabel('המשתמש של החשבון').selectOption('u-play');
        await panel.getByLabel('קבוצת הבדיקה').selectOption('play-test');
        await panel.getByLabel('שם משתמש לכניסה').fill('play.reviewer');
        await panel.getByRole('button', { name: 'שמירה' }).click();
        await page.getByText('נשמר', { exact: true }).waitFor();
        // on before a password: refused, with the reason
        await panel.getByRole('button', { name: 'הדלקה' }).click();
        await panel.getByText(/אי אפשר להדליק לפני שנקבעו: סיסמה/).waitFor();
        const pw = `T-${randomBytes(18).toString('base64url')}`;
        await panel.getByLabel('סיסמה חדשה (לפחות 16 תווים)').fill(pw);
        await panel.getByLabel('שוב, לאימות').fill(pw);
        await panel.getByRole('button', { name: 'קביעת סיסמה' }).click();
        await panel.getByText(/סיסמה נקבעה:/).waitFor();
        await panel.getByRole('button', { name: 'הדלקה' }).click();
        await panel.getByText('דלוק', { exact: true }).waitFor();
        s.password = pw;
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `no sideways scroll (${label})`);
      await context.close();
    }
    // the reviewer gets in with the password the admin just set
    const rc = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const rp = await rc.newPage();
    await reviewerSignIn(rp, s.base, 'play.reviewer', s.password);
    await rp.locator('.topbar').waitFor({ timeout: 20_000 });
    await rc.close();
    // off, with a confirmation: the link is gone from the sign-in page
    const ac = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ap = await ac.newPage();
    const key = (await createSession(s.db, 'u-admin', null, { method: 'code' })).key;
    await ap.goto(`${s.base}/privacy.html`);
    await ap.evaluate(k => { document.cookie = `__Host-rishum=${k}; path=/; secure; samesite=strict`; }, key);
    await ap.goto(`${s.base}/admin/users`);
    const panel = ap.locator('.reviewer-panel');
    await panel.getByRole('button', { name: 'כיבוי' }).click();
    await ap.getByRole('dialog').getByRole('button', { name: 'כיבוי' }).click();
    await panel.getByText('כבוי', { exact: true }).waitFor();
    assert.equal((await s.db.query("SELECT count(*)::int AS n FROM sessions WHERE user_id = 'u-play' AND revoked_at IS NULL AND ended_at IS NULL")).rows[0].n, 0, 'its sessions ended');
    const out = await browser.newContext();
    const op = await out.newPage();
    await op.goto(s.base);
    await op.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor();
    await op.waitForTimeout(600);
    assert.equal(await op.getByRole('button', { name: 'כניסת בודקים · Reviewer sign-in' }).count(), 0);
  } finally { await browser.close(); await s.close(); }
});
