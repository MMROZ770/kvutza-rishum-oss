// בדיקת דפדפן אמיתית: רישום בלי אינטרנט, סגירת הדפדפן, יציאה מהחשבון, ואז חזרת החיבור.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, startServer, enroll, waitFor, marked } from './helpers.mjs';

test('רישומים שנעשו אופליין שורדים סגירת דפדפן ויציאה מהחשבון, ונשלחים כשהחיבור חוזר', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const profile = await mkdtemp(path.join(tmpdir(), 'rishum-e2e-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1280, height: 900 } });
    let page = context.pages()[0] ?? await context.newPage();
    await enroll(page, srv.base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.scard').first().waitFor();

    await context.setOffline(true);
    const cards = page.locator('.scard:not([disabled])');
    for (let i = 0; i < 3; i++) await cards.nth(i).click();
    // round 16: no count, "אופליין · יש עדכונים שממתינים לשליחה"
    await waitFor(async () => (await page.locator('#conn').innerText()).includes('אופליין · יש עדכונים שממתינים לשליחה'));
    // round 22: the browser is closed only once all three are saved on the device (the text above is true after the first one, and
    // closing a few milliseconds after the third tap could drop its write)
    await waitFor(async () => (await page.evaluate(async () => (await import('/offline.mjs')).queueCounts())).pending === 3);

    await context.close();
    context = await chromium.launchPersistentContext(profile, { viewport: { width: 1280, height: 900 }, offline: true });
    page = context.pages()[0] ?? await context.newPage();
    await page.goto(srv.base + '/register');
    await marked(page).first().waitFor();
    assert.equal(await marked(page).count(), 3);

    await page.getByRole('button', { name: 'יציאה' }).click();
    await page.getByRole('button', { name: 'קבלת קוד אימות' }).waitFor();      // round 16: offline the sign-in page shows its one field and the code button
    const queued = await page.evaluate(async () => (await import('/offline.mjs')).queueCounts());
    assert.equal(queued.pending, 3);
    assert.equal((await srv.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n, 0);

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await waitFor(async () => (await srv.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n === 3);
    await waitFor(async () => (await page.evaluate(async () => (await import('/offline.mjs')).allQueued())).length === 0);
  } finally {
    await context?.close().catch(() => {});
    await srv.close();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
});
