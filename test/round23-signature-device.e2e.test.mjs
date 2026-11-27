// Round 23 (#61, the signature rule): the device's part, in a real browser at any hour (the server's clock and the page's clock are
// both set to a weekday at noon in New York, inside נגלה בוקר, as round11-registrar does for the server).
// - A registrar marked online, his marks reached the server and left the queue, the saved list is older (it knows nothing of his
//   marks), and he opens the screen again without a connection: "סיימתי לרשום" is open, he signs, the declaration waits on the device
//   marked queued, and reaches the server when the connection is back.
// - Online with his marks still waiting in the queue: the declaration goes as queued, the server keeps it (below the threshold it is
//   threshold_pending) and it holds once the marks arrive.
// - A declaration saved on the device by the version before (no queued flag) is sent as queued, so the server does not refuse it.
// Everything is invented; nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, enroll, waitFor } from './helpers.mjs';
import { openSeededDb } from './seeded-db.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { createSession } from '../src/store.mjs';
import { zonedTime, addDays, localDate } from '../src/schedule.mjs';

/** a recent Monday to Thursday, so נגלה בוקר takes place */
function recentWeekday() {
  let d = addDays(localDate(), -1);
  while (![1, 2, 3, 4].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDays(d, -1);
  return d;
}
const draw = async (page, dlg) => {
  const box = await dlg.locator('canvas.sign-pad').boundingBox();
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 40 + i * Math.min(25, (box.width - 80) / 12), box.y + box.height / 2 + (i % 2 ? -25 : 25), { steps: 3 });
  await page.mouse.up();
};

for (const [label, viewport] of [['desktop', { width: 1280, height: 860 }], ['phone', { width: 390, height: 844 }]]) {
  test(`the device signs a seder it marked in, without a connection and with marks still in the queue (${label})`, { timeout: 180_000 }, async () => {
    const D = recentWeekday();
    const T = zonedTime(D, '12:00');
    const start = Date.now();
    const db = await openSeededDb({ students: 36, day: D });
    const server = createApp({ db, demo: true, cipher: internalCipher('cd'.repeat(32)), transports: demoTransports(), now: () => new Date(T.getTime() + (Date.now() - start)) }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    try {
      await db.query("INSERT INTO settings (key, value) VALUES ('declaration', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        [JSON.stringify({ mode: 'required', from: addDays(D, -10), backDays: 0, text: 'אני מצהיר שסיימתי לעבור בכל רחבי 770 ורשמתי את הנוכחות של כל התלמידים שראיתי.', names: [], nameEditable: false })]);
      await db.query("INSERT INTO settings (key, value) VALUES ('default_threshold', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ kind: 'count', value: 2 })]);
      const context = await browser.newContext({ viewport, locale: 'he-IL' });
      await context.clock.setFixedTime(T);                     // before any page (set on an open page it reads 1970 for a moment)
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await enroll(page, base, 'registrar');
      await page.evaluate(() => navigator.serviceWorker.ready);
      // the database dates the sign-in by its own (real) clock; the server and the page live at noon of D, so the sign-in is dated
      // before it (a mark made before the sign-in is refused, src/marks.mjs)
      await db.query("UPDATE sessions SET created_at = $1 WHERE user_id = 'u-registrar'", [new Date(T.getTime() - 3_600_000)]);
      const url = group => `${base}/register?seder=${encodeURIComponent(`${D}|nb`)}&group=${group}`;
      const queue = () => page.evaluate(async () => (await (await import('/offline.mjs')).allQueued()).map(e => e.state));
      const done = page.locator('.done-btn');
      const dlg = page.getByRole('dialog');
      const rows = async where => (await db.query(`SELECT group_id, threshold_pending FROM seder_declarations WHERE user_id = 'u-registrar' AND ${where}`)).rows;

      // ===== online marks that left the queue, an older saved list, the screen again without a connection =====
      await page.goto(url('friedman'));
      await page.locator('.scard').first().waitFor();
      for (let i = 0; i < 3; i++) await page.locator('.scard:not(.present):not(.late):not(.absent)').first().click();
      await waitFor(async () => (await db.query("SELECT count(*)::int AS n FROM attendance_events WHERE user_id = 'u-registrar' AND outcome = 'applied'")).rows[0].n >= 3, 30_000);
      // the second step of the sync (the server confirms they are stored, and they leave the queue); the page waits a quiet moment
      // for it, which a fixed clock never brings, so it is asked for here
      await waitFor(async () => { await page.evaluate(async () => (await import('/offline.mjs')).syncNow().catch(() => {})); return (await queue()).length === 0; }, 30_000);
      await page.evaluate(async () => { const o = await import('/offline.mjs'); const r = await o.kvGet('roster:u-registrar'); await o.kvSet('roster:u-registrar', { ...r, myMarked: [] }); });
      await context.setOffline(true);
      await page.goto('about:blank');
      await page.goto(url('friedman'));
      await page.locator('.scard').first().waitFor();
      await waitFor(async () => !(await done.isDisabled()), 10_000);
      assert.equal(await done.isDisabled(), false, 'he marked in this seder: he may sign, without a connection too');
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth + 1), true, 'no sideways scroll');
      await done.click();
      await dlg.getByText('אני מצהיר שסיימתי לעבור').waitFor();
      await draw(page, dlg);
      await dlg.getByRole('button', { name: 'שמירה' }).click();
      await page.getByText(/ההצהרה נשמרה במכשיר/).waitFor();
      const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('rishum:pendingDeclarations') ?? '[]'));
      assert.deepEqual(pending.map(p => [p.groupId, p.queued]), [['friedman', true]], 'kept on the device, marked queued');
      await context.setOffline(false);
      await waitFor(async () => (await rows("group_id = 'friedman'")).length === 1, 40_000);
      assert.deepEqual(await rows("group_id = 'friedman'"), [{ group_id: 'friedman', threshold_pending: false }], 'on the server; the threshold was met when it arrived');

      // ===== online, his marks still waiting in the queue (the page's sends refused for a moment) =====
      await context.route('**/api/marks', route => route.abort());
      await page.goto(url('arshinov'));
      await page.locator('.scard').first().waitFor();
      for (let i = 0; i < 3; i++) await page.locator('.scard:not(.present):not(.late):not(.absent)').first().click();
      await waitFor(async () => (await queue()).filter(s => s === 'pending').length >= 3, 10_000);
      await waitFor(async () => !(await done.isDisabled()), 10_000);
      await done.click();
      await dlg.getByText('אני מצהיר שסיימתי לעבור').waitFor();
      const chips = dlg.getByRole('group', { name: 'קבוצת הרישום' });
      if (await chips.getByRole('button', { name: /ארשינוב/ }).count()) await chips.getByRole('button', { name: /ארשינוב/ }).click();
      await draw(page, dlg);
      await dlg.getByRole('button', { name: 'שמירה' }).click();
      await page.getByText('ההצהרה נשמרה. תודה!').waitFor();
      assert.deepEqual(await rows("group_id = 'arshinov'"), [{ group_id: 'arshinov', threshold_pending: true }], 'kept, though his marks have not arrived yet (below the threshold)');
      await context.unroute('**/api/marks');
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await waitFor(async () => (await db.query(`SELECT count(*)::int AS n FROM attendance_events e JOIN students s ON s.id = e.student_id
        WHERE e.user_id = 'u-registrar' AND s.group_id = 'arshinov' AND e.outcome = 'applied'`)).rows[0].n >= 3, 40_000);
      const admin = `rishum=${(await createSession(db, 'u-admin', null, { method: 'password' })).key}`;
      const day = await (await fetch(`${base}/api/declarations?date=${D}`, { headers: { cookie: admin } })).json();
      assert.deepEqual(day.declarations.map(d => [d.groupId, d.valid]).sort(), [['arshinov', true], ['friedman', true]], 'both hold once the marks are there');
      assert.deepEqual(day.missing, []);

      // ===== a declaration the version before saved on the device (no queued flag), for a seder he has no marks in on the server =====
      await page.evaluate(([d]) => localStorage.setItem('rishum:pendingDeclarations', JSON.stringify([{ sederId: 'na', date: d, registrar: 'x', groupId: 'friedman',
        signature: `data:image/png;base64,${'A'.repeat(800)}`, clientKey: 'k-older-version-1', note: null }])), [D]);
      await page.goto(url('friedman'));
      await page.locator('.scard').first().waitFor();
      await waitFor(async () => (await db.query("SELECT count(*)::int AS n FROM seder_declarations WHERE client_key = 'k-older-version-1'")).rows[0].n === 1, 40_000);
      assert.equal(await page.evaluate(() => localStorage.getItem('rishum:pendingDeclarations')), '[]', 'sent, not refused');
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      server.close();
      await db.close();
    }
  });
}
