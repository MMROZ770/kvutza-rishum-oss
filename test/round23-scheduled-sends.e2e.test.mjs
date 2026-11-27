// Task 4.13, stage 1, in the browser: the bot screen's "הודעות מתוזמנות" after the queue became the system's one (only what the bot
// scheduled, the new states, the name of who scheduled it, "גם בשבת"), and the help chapter on scheduling through the assistant.
// Desktop and phone width, no horizontal scroll, no page error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startServer, login, chromium } from './helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { nyStamp } from '../src/staff-messaging.mjs';

test('the bot screen lists what the bot scheduled with its state and who; the help chapter on scheduling through the assistant; desktop and phone', { timeout: 240_000 }, async t => {
  const srv = await startServer({ students: 12, t });
  const res = await fetch(`${srv.base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base }, body: JSON.stringify({ email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }) });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const api = async (path, body) => { const r = await fetch(srv.base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base, cookie }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const bot = (text, hours, sid) => api('/api/scheduled-sends', { route: 'POST /api/messages/send', body: { body: text, choices: { [sid]: { smsStudent: true } } },
    sendAt: new Date(Date.now() + hours * 3_600_000).toISOString(), summary: `סמס לתלמידים: ${text}`, idempotencyKey: randomUUID() });
  const one = await bot('כינוס בערב', 3, 's002');
  assert.equal(one.status, 200, JSON.stringify(one.body));
  const two = await bot('לא בזמן', 5, 's003');
  await srv.db.query("UPDATE scheduled_sends SET status = 'late', finished_at = now(), error = 'לא נשלחה בזמן: השרת לא פעל במועד' WHERE id = $1", [two.body.id]);
  // scheduled from a screen: not on the bot screen (it shows what the bot scheduled)
  assert.equal((await api('/api/sms/reply', { phone: '+12125550150', text: 'מהמסך', sendAt: nyStamp(new Date(Date.now() + 3 * 3_600_000)), idempotencyKey: randomUUID() })).status, 200);
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 390]) {
      const phone = width < 700;
      const context = await browser.newContext(phone ? { viewport: { width, height: 800 }, isMobile: true, hasTouch: true } : { viewport: { width, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await login(page, srv.base);
      const noScroll = async where => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, `${where} at ${width}: no horizontal scroll`);

      await page.goto(`${srv.base}/bot/staff`);
      const sched = page.locator('.bm-sched');
      const card = page.locator('section.bt-section', { has: sched });
      await card.waitFor({ state: 'attached' });
      // the section may be folded (the fold is remembered per user): open it
      if (!(await card.evaluate(el => el.classList.contains('bt-open') || !el.classList.contains('bt-fold')))) await page.getByRole('heading', { name: 'הודעות מתוזמנות', exact: true }).click();
      await sched.getByText('סמס לתלמידים: כינוס בערב').waitFor();
      const text = await sched.innerText();
      assert.ok(text.includes('ממתינה') && text.includes('לא נשלחה בזמן'), text);
      assert.ok(!text.includes('מהמסך'), 'only what the bot scheduled');
      assert.ok(text.includes('אדמין') && !text.includes('u-admin'), 'the name of who scheduled it, not his id');
      assert.match(await card.locator('.bt-section-hint').innerText(), /בדיוק במועד, גם בשבת או ביום טוב/);
      await noScroll('the bot screen');

      await page.goto(`${srv.base}/help/r23-schedule-ai`);
      const chapter = page.locator('#help-r23-schedule-ai');
      await chapter.getByText('לבקש מהעוזר לתזמן הודעה').first().waitFor();
      await chapter.getByText('בחיבור Claude או ChatGPT').first().waitFor();
      await noScroll('the help chapter');
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally { await browser.close(); }
});
