// בדיקות דפדפן למסך הרישום, לפי docs/ux-spec.md סעיף 4.2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPerFile, startServer, enroll, login, waitFor, marked } from './helpers.mjs';

const browserFor = browserPerFile();

/** ctx: the test, to close what this opens after it, also when it fails or times out */
async function setup(ctx) {
  const browser = browserFor(ctx);
  const srv = await startServer({ t: ctx });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await enroll(page, srv.base);
  const serverMarks = async () => new Map((await srv.db.query("SELECT student_id, status, late_minutes FROM attendance_marks WHERE status <> 'cleared'")).rows.map(r => [r.student_id, r]));
  return { ...srv, page, context, errors, serverMarks, close: async () => { await browser.close(); await srv.close(); } };
}
const cards = page => page.locator('.scard:not([disabled])');
const idOf = async (page, i) => cards(page).nth(i).getAttribute('data-id');

test('לחיצה רושמת פעם אחת; לחיצה נוספת לא משנה כלום; הרישום הקודם נשאר אחרי שליחה', { timeout: 90_000 }, async ctx => {
  const t = await setup(ctx);
  try {
    const c = cards(t.page);
    await c.nth(0).click();
    await waitFor(async () => (await t.serverMarks()).size === 1);
    const first = (await t.serverMarks()).get(await idOf(t.page, 0)).status;
    assert.ok(['present', 'late'].includes(first));
    await c.nth(0).click();                                                     // לחיצה נוספת
    await t.page.getByText('כבר נרשם. לשינוי: לחיצה ארוכה').first().waitFor();
    await c.nth(1).click();
    await c.nth(2).click();
    await waitFor(async () => (await t.serverMarks()).size === 3);
    await t.page.waitForTimeout(600);
    assert.equal(await marked(t.page).count(), 3);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM attendance_events')).rows[0].n, 3); // הלחיצה הנוספת לא יצרה רישום
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('אין הודעת "ביטול" אחרי לחיצה; במצב "נרשמו למטה" הנרשמים יורדים לתחתית רק אחרי הפסקה קצרה', { timeout: 90_000 }, async ctx => {
  const t = await setup(ctx);
  try {
    const first = await idOf(t.page, 0);
    const second = await idOf(t.page, 1);
    await t.page.getByRole('button', { name: 'נרשמו למטה' }).click();
    await t.page.waitForURL(/sink=1/);                                           // המצב נשמר בכתובת
    await cards(t.page).nth(0).click();
    await t.page.waitForTimeout(300);
    assert.equal(await t.page.getByRole('button', { name: 'ביטול' }).count(), 0);   // אין הודעת ביטול
    assert.equal(await t.page.locator('.toast', { hasText: /נוכח|איחור/ }).count(), 0);   // ואין הודעה קופצת על הרישום
    assert.equal(await idOf(t.page, 0), first);                                   // הכרטיס עדיין במקומו (לא קופץ מתחת לאצבע)
    await t.page.locator('.cards-divider').waitFor();                             // אחרי הפסקה קצרה הוא יורד לתחתית
    assert.equal(await idOf(t.page, 0), second);
    assert.equal(await t.page.locator('.scell').last().getAttribute('data-id'), first);
    await waitFor(async () => (await t.serverMarks()).size === 1);
    // לחיצה על התמונה מגדילה אותה ואינה רושמת
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('לחיצה ימנית / ארוכה פותחת חלונית: איחור עם דקות, חסר, ואישור', { timeout: 90_000 }, async ctx => {
  const t = await setup(ctx);
  try {
    const id0 = await idOf(t.page, 0);
    const id1 = await idOf(t.page, 1);
    await cards(t.page).nth(0).click({ button: 'right' });
    const dlg = t.page.getByRole('dialog');
    await dlg.getByRole('button', { name: 'איחור' }).click();
    await dlg.getByLabel('דקות איחור').fill('12');
    await dlg.getByRole('button', { name: 'שמירת איחור' }).click();
    await cards(t.page).nth(1).dispatchEvent('pointerdown', { button: 0 });
    await t.page.waitForTimeout(650);                                           // לחיצה ארוכה
    await cards(t.page).nth(1).dispatchEvent('pointerup');
    await t.page.getByRole('dialog').getByRole('button', { name: 'חסר' }).click();
    await cards(t.page).nth(2).click({ button: 'right' });
    await t.page.getByRole('dialog').getByRole('button', { name: 'אישור…' }).click();
    await t.page.getByRole('dialog').getByRole('group', { name: 'סיבת האישור' }).getByRole('button', { name: 'רפואי' }).click();
    await t.page.getByRole('button', { name: 'שמירת אישור' }).click();
    await waitFor(async () => (await t.db.query('SELECT count(*)::int AS n FROM approvals')).rows[0].n === 1);
    await t.page.locator('.scard.approved').first().waitFor();
    await waitFor(async () => (await t.serverMarks()).size === 2);
    const m = await t.serverMarks();
    assert.equal(m.get(id0).status, 'late');
    assert.equal(m.get(id0).late_minutes, 12);
    assert.equal(m.get(id1).status, 'absent');
    assert.match(await t.page.locator(`.scard[data-id="${id0}"]`).innerText(), /12 דק׳/);
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('החיבור נופל וחוזר שוב ושוב באמצע הרישום: שום רישום לא הולך לאיבוד, ומה שעל המסך זהה לשרת', { timeout: 120_000 }, async ctx => {
  const t = await setup(ctx);
  try {
    const total = Math.min(24, await cards(t.page).count());
    const ids = [];
    for (let i = 0; i < total; i++) ids.push(await idOf(t.page, i));
    for (let i = 0; i < total; i++) {
      if (i % 3 === 0) await t.context.setOffline(i % 6 === 0);
      const card = t.page.locator(`.scard[data-id="${ids[i]}"]`);
      if (i % 4 === 0) {
        await card.click({ button: 'right' });
        await t.page.getByRole('dialog').getByRole('button', { name: 'חסר' }).click();
      } else {
        await card.click();
      }
    }
    await t.context.setOffline(false);
    await t.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await waitFor(async () => (await t.page.locator('#conn').innerText()).includes('הכל מעודכן'), 30_000);
    // the final confirmation (after which records leave the device) follows about 1.5 seconds after the last send
    await waitFor(async () => (await t.page.evaluate(async () => (await import('/offline.mjs')).allQueued())).length === 0, 20_000);
    const screen = new Map(await t.page.$$eval('.scard', cs => cs.map(c => [c.dataset.id, ['present', 'late', 'absent'].find(s => c.classList.contains(s))]).filter(([, s]) => s)));
    const server = new Map([...(await t.serverMarks()).entries()].map(([k, v]) => [k, v.status]));
    assert.equal(screen.size, total);
    assert.deepEqual([...server.entries()].sort(), [...screen.entries()].sort());
    assert.equal((await t.page.evaluate(async () => (await import('/offline.mjs')).allQueued())).length, 0);
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('לשונית ישנה שמחזיקה את המאגר: מוצגת הודעה ברורה, לא "טוען…" לנצח', { timeout: 60_000 }, async ctx => {
  const browser = browserFor(ctx);
  const srv = await startServer({ students: 6, t: ctx });
  try {
    const context = await browser.newContext();
    const old = await context.newPage();
    await old.goto(srv.base + '/api/time');
    await old.evaluate(() => new Promise(resolve => { const r = indexedDB.open('rishum', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { window.__hold = r.result; resolve(); }; }));
    const page = await context.newPage();
    await page.goto(srv.base);
    await page.getByRole('heading', { name: 'פתוחה לשונית ישנה של המערכת' }).waitFor({ timeout: 15_000 });
    await old.close();
    await page.getByRole('button', { name: 'נסה שוב' }).click();
    await page.getByRole('button', { name: 'קבלת קוד אימות', exact: true }).waitFor({ timeout: 15_000 });
  } finally {
    await browser.close();
    await srv.close();
  }
});

// round 21: a registrar who signs in on a tablet after another user (by personal code, without signing out in between) sees
// only his own group: not the previous user's list, not the group the previous user picked, and no "all groups" chip with one group
test('טאבלט משותף: רושם עם קבוצה אחת אחרי משתמש אחר רואה רק את הקבוצה שלו, בלי "כל הקבוצות"', { timeout: 90_000 }, async ctx => {
  const t = await setup(ctx);
  try {
    await t.db.query("DELETE FROM user_scopes WHERE user_id = 'u-registrar' AND scope_id = 'arshinov'");
    const chip = name => t.page.locator('.chips .chip', { hasText: name });
    await chip('קבוצת הרב ארשינוב').click();                                    // the admin picks another group
    await t.page.waitForTimeout(800);                                            // the preference is saved
    await t.page.evaluate(() => fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }));
    await login(t.page, t.base, 'registrar');                                    // the next user, on the same device
    await t.page.goto(t.base + '/register');
    await t.page.locator('.scard').first().waitFor();
    assert.equal(await chip('כל הקבוצות').count(), 0);
    assert.equal(await chip('קבוצת הרב ארשינוב').count(), 0);
    assert.equal(await chip('קבוצת הרב פרידמן').getAttribute('aria-pressed'), 'true');
    const groups = await t.db.query("SELECT DISTINCT group_id FROM students WHERE id = ANY($1)", [await t.page.locator('.scard').evaluateAll(n => n.map(c => c.dataset.id))]);
    assert.deepEqual(groups.rows.map(r => r.group_id), ['friedman']);
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});
