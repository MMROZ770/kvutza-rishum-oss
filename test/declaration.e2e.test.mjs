// הצהרת הרושם, בדפדפן אמיתי: הכפתור נפתח רק אחרי הסף, חותמים באצבע, והרישומים נספרים לרושם שחתם.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, enroll, login, waitFor } from './helpers.mjs';

const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };

test('סיימתי לרשום: נפתח אחרי הסף, חתימה, ושם הרושם מופיע בספירה ובחתימות', async t => {
  const srv = await startServer({ students: 36 });
  const browser = await chromium.launch();
  try {
    // the admin sets the threshold; the declaration itself exists only on a registrar's tablet (round 8)
    const adminPage = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, locale: 'he-IL' })).newPage();
    await login(adminPage, srv.base, 'admin');
    await adminPage.evaluate(() => fetch('/api/settings/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ defaultThreshold: { kind: 'count', value: 2 } }) }));
    await adminPage.goto(`${srv.base}/register`);
    await adminPage.locator('.scard, .empty, button').first().waitFor();
    assert.equal(await adminPage.getByRole('button', { name: /סיימתי לרשום/ }).count(), 0, 'staff register without a declaration');
    // this test checks the name list and typing, so it turns on "the registrar may change the name" (off by default since round 13)
    const cur = (await srv.db.query("SELECT value FROM settings WHERE key = 'declaration'")).rows[0]?.value ?? {};
    await srv.db.query("INSERT INTO settings (key, value) VALUES ('declaration', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...cur, nameEditable: true })]);
    // the test runs at any hour. Round 15: a registrar never marks outside the seder (no exception), so the registration window
    // is made very long instead; before today's first seder there is nothing open to mark, and the test is skipped.
    await srv.db.query("INSERT INTO settings (key, value) VALUES ('registration_window', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ mode: 'after_end', minutes: 4320 })]);
    const open = await adminPage.evaluate(async () => { const r = await (await fetch('/api/roster')).json(); return (r.slots ?? []).some(x => x.date === r.today && Date.parse(x.startsAt) <= Date.now()); });
    if (!open) { t.skip('no seder has started yet today'); return; }
    const page = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, locale: 'he-IL' })).newPage();
    await enroll(page, srv.base, 'registrar');
    await page.reload();
    await page.locator('.scard').first().waitFor();
    const done = page.getByRole('button', { name: /סיימתי לרשום/ });
    await done.waitFor();
    assert.equal(await done.isDisabled(), true, 'לפני הסף אי אפשר להצהיר');
    for (let i = 0; i < 4; i++) await page.locator('.scard:not(.present):not(.late):not(.absent)').first().click();
    await waitFor(async () => !(await done.isDisabled()));
    await page.getByText('סדר בלי הצהרה לא נספר').waitFor();
    await shot(page, 'register-ready');
    await done.click();
    const dlg = page.getByRole('dialog');
    await dlg.getByText('אני מצהיר שסיימתי לעבור').waitFor();
    await dlg.getByRole('group', { name: 'קבוצת הרישום' }).waitFor();      // the registration group the declaration is for
    // שם הרושם מוצע מראש (השם של החשבון שלו). בלי שם ובלי חתימה אי אפשר לשמור
    const nameBox = dlg.getByLabel('שם הרושם');
    await nameBox.fill('');
    await dlg.getByRole('button', { name: 'שמירה' }).click();
    await dlg.getByText('צריך לבחור או להקליד את שם הרושם.').waitFor();
    await dlg.getByRole('button', { name: 'משה קסטל' }).click();
    await dlg.getByRole('button', { name: 'שמירה' }).click();
    await dlg.getByText(/חסרה חתימה/).waitFor();
    const box = await dlg.locator('canvas.sign-pad').boundingBox();
    await page.mouse.move(box.x + 60, box.y + box.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 60 + i * 25, box.y + box.height / 2 + (i % 2 ? -30 : 30), { steps: 3 });
    await page.mouse.up();
    await shot(page, 'declaration-dialog');
    await dlg.getByRole('button', { name: 'שמירה' }).click();
    await page.getByText('ההצהרה נשמרה. תודה!').waitFor();
    await page.getByRole('button', { name: 'הוצהר: משה קסטל' }).waitFor();
    assert.equal(await page.getByText('סדר בלי הצהרה לא נספר').isVisible(), false, 'אחרי החתימה התזכורת נעלמת');
    // אפשר להמשיך לרשום גם אחרי החתימה
    await page.locator('.scard:not(.present):not(.late):not(.absent)').first().click();
    await shot(page, 'register-signed');

    // מסך הרושמים: הספירה לפי השם שבהצהרה, והחתימה עצמה
    await waitFor(async () => (await srv.db.query("SELECT count(*)::int AS n FROM attendance_events WHERE outcome = 'applied'")).rows[0].n >= 5);
    await adminPage.goto(`${srv.base}/registrars`);
    await adminPage.getByRole('rowheader', { name: 'משה קסטל' }).waitFor();
    await shot(adminPage, 'registrars-stats');
    await adminPage.getByRole('tab', { name: 'חתימות' }).click();
    await adminPage.getByAltText('החתימה של משה קסטל').waitFor();
    await shot(adminPage, 'registrars-signatures');
    await adminPage.getByRole('tab', { name: 'הגדרות ההצהרה' }).click();
    await adminPage.getByText('נוסח ההצהרה').waitFor();
    await shot(adminPage, 'registrars-settings');
    const row = (await srv.db.query('SELECT registrar, marks_count, group_id, length(signature) AS size FROM seder_declarations')).rows[0];
    assert.equal(row.registrar, 'משה קסטל');
    assert.ok(row.group_id, 'the declaration is for one registration group');
    assert.ok(row.marks_count >= 2 && row.marks_count <= 4, `marks of that group (${row.marks_count})`);
    assert.ok(row.size > 1000 && row.size < 120_000, `החתימה נשמרת כתמונה קטנה (${row.size})`);
  } finally { await browser.close(); await srv.close(); }
});
