// Round 22, the dashboard's "הודעה להם" in "לא נכחו באף סדר": it goes to the students the card shows at the moment of the click,
// after any switch of group (all groups → a group, a group → all groups, a group → another group), not to the group chosen when
// the card was drawn. The messages screen then holds exactly those students, with nothing left from an earlier visit, and no
// saved view that was never used adds its groups. Before sending, the confirmation names every student, in the table's order.
// Desktop and phone. Nothing is sent: the confirmation is cancelled (and the demo has no real SMS or mail provider anyway).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, login } from './helpers.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { dashboardDay } from '../src/dashboard.mjs';
import { zonedTime } from '../src/schedule.mjs';

const SHOTS = process.env.RISHUM_SHOTS ?? null;            // a folder for screenshots, when someone wants to look

// The server's clock is fixed (as in round22-dashboard-day): Wednesday 18 November 2026, 10:00 in New York. The dashboard's day
// is then Tuesday the 17th, whatever the time the test runs (21:30 and midnight in New York change nothing).
const FIXED = zonedTime('2026-11-18', '10:00');
// absent from every seder of the dashboard's day, in three groups (seedDemo: student i is in group i % 3)
const ABSENT = { friedman: ['s001', 's004', 's007'], arshinov: ['s002'], bogrim: ['s003', 's009'] };
const ALL_ABSENT = Object.values(ABSENT).flat();

async function setup({ students: count = 36 } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: count });
  const day = dashboardDay(FIXED);
  assert.equal(day, '2026-11-17');
  // 12 students in a group: a seder counts once half of them are marked (the demo's 15 is for its larger groups)
  await db.query(`UPDATE settings SET value = '{"kind":"percent","value":50}' WHERE key = 'default_threshold'`);
  const students = (await db.query('SELECT id FROM students ORDER BY id')).rows.map(r => r.id);
  const times = { chb: '12:30', nb: '16:30', na: '20:30', che: '23:00' };
  for (const id of students) {
    for (const [seder, at] of Object.entries(times)) {
      await db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1,$2,$3,$4,$5,gen_random_uuid())',
        [id, seder, day, ALL_ABSENT.includes(id) ? 'absent' : 'present', `${day}T${at}:00Z`]);
    }
  }
  const server = createApp({ db, demo: true, cipher: internalCipher('ab'.repeat(32)), transports: demoTransports(), now: () => FIXED }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { db, base: `http://127.0.0.1:${server.address().port}`, close: async () => { server.close(); await db.close(); } };
}

const idFromHref = h => decodeURIComponent(String(h).split('/')[2] ?? '');

test('dashboard "הודעה להם": the students shown at the click, after every switch of group; the messages screen holds exactly them; the confirmation names them all', { timeout: 280_000 }, async () => {
  const t = await setup();
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 375, height: 812 }]) {
      const phone = viewport.width < 600;
      const context = await browser.newContext({ viewport, ...(phone ? { hasTouch: true } : {}) });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const where = what => `${phone ? 'phone' : 'desktop'}: ${what}`;
      await login(page, t.base);
      const setPref = (key, value) => page.evaluate(async ([k, v]) => { const m = await import('/ui.mjs'); m.savePref(k, v); }, [key, value]);
      const getPref = key => page.evaluate(async k => { const m = await import('/ui.mjs'); return m.loadPref(k, null); }, key);
      await setPref('dashAbsentGroup', '');

      const absentCard = page.locator('section.card').filter({ has: page.locator('h2', { hasText: 'לא נכחו באף סדר' }) });
      const openDashboard = async () => {
        await page.goto(`${t.base}/`);
        await absentCard.locator('.absent-grid').waitFor();
      };
      const shownIds = () => absentCard.locator('.absent-grid a.absent-item').evaluateAll(as => as.map(a => a.getAttribute('href')))
        .then(hs => hs.map(idFromHref));
      const chip = label => absentCard.locator('.chips button', { hasText: label });
      const pick = async label => {
        await chip(label).click();
        await page.waitForFunction(([l]) => [...document.querySelectorAll('.chips button')].some(b => b.textContent.startsWith(l) && b.getAttribute('aria-pressed') === 'true'), [label]);
      };
      const tableIds = () => page.locator('.recipients-table tbody a.name-cell').evaluateAll(as => as.map(a => a.getAttribute('href'))).then(hs => hs.map(idFromHref));
      /** clicks "הודעה להם" and checks the address and the recipients table: exactly the students the card showed, in its order */
      const messageThem = async what => {
        const want = await shownIds();
        assert.ok(want.length, where(`${what}: the card shows students`));
        await absentCard.getByRole('button', { name: 'הודעה להם' }).click();
        await page.waitForURL(/\/sms\?/);
        const url = new URL(page.url());
        assert.equal(url.searchParams.get('tab'), 'send', where(what));
        assert.deepEqual(url.searchParams.get('students')?.split(','), want, where(`${what}: the address names the students shown at the click`));
        await page.waitForFunction(n => document.querySelectorAll('.recipients-table tbody a.name-cell').length === n
          && !document.querySelector('[aria-busy="true"]'), want.length, { timeout: 15_000 }).catch(() => {});
        assert.deepEqual(await tableIds(), want, where(`${what}: the recipients table holds exactly them`));
        assert.equal(await page.locator('.recipients-table tbody tr.row-muted').count(), 0, where(`${what}: nobody left out from an earlier visit`));
        assert.equal(await page.locator('textarea[aria-label="נוסח ההודעה"]').inputValue(), '', where(`${what}: no text from an earlier visit`));
        assert.equal(await page.locator('.chips[aria-label="קבוצות"] button[aria-pressed="true"]').count(), 0, where(`${what}: no group chosen besides the students`));
        return want;
      };

      // all groups → one group
      await openDashboard();
      assert.deepEqual((await shownIds()).sort(), [...ALL_ABSENT].sort(), where('all groups at first'));
      await pick('קבוצת הרב ארשינוב');
      assert.deepEqual(await messageThem('all groups → arshinov'), ABSENT.arshinov);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/sms-from-dashboard-${viewport.width}.png`, fullPage: true });
      // something left on the messages screen: a student left out and a text typed. The next visit must not keep it.
      await page.locator('.recipients-table tbody input[type=checkbox][aria-label^="הכללת"]').first().uncheck();
      await page.locator('textarea[aria-label="נוסח ההודעה"]').fill('טיוטה שנשארה');

      // one group (remembered) → all groups
      await openDashboard();
      assert.equal(await chip('קבוצת הרב ארשינוב').getAttribute('aria-pressed'), 'true', where('the dashboard remembers the group'));
      await pick('כל הקבוצות');
      const all = await messageThem('arshinov → all groups');
      assert.deepEqual([...all].sort(), [...ALL_ABSENT].sort(), where('all groups: everybody absent'));

      // the confirmation before sending: the number and every student's name, in the table's order (only who gets a message)
      await page.locator('textarea[aria-label="נוסח ההודעה"]').fill('בדיקה: לא נשלח');
      const rows = await page.locator('.recipients-table tbody tr:not(.dest-row)').evaluateAll(trs => trs.map(tr => ({
        name: tr.querySelector('a.name-cell')?.textContent.trim(),
        gets: [...tr.querySelectorAll('td.chan-col input[type=checkbox]')].some(c => c.checked && !c.disabled),
      })));
      const getting = rows.filter(r => r.gets).map(r => r.name);
      assert.ok(getting.length >= 2 && getting.length < rows.length, where(`some students get the message and some have no channel (${getting.length}/${rows.length})`));
      await page.locator('.send-bar').getByRole('button', { name: /^שליחה ל־/ }).click();
      const confirm = page.getByRole('dialog', { name: 'שליחת ההודעה' });
      await confirm.waitFor();
      assert.match(await confirm.locator('.confirm-text').textContent(), new RegExp(`\\(${getting.length} תלמידים\\)`), where('the number of students'));
      assert.deepEqual(await confirm.locator('.confirm-names li').allTextContents(), getting, where('every name, in the table order'));
      const box = await confirm.locator('.confirm-names').evaluate(n => ({ overflowY: getComputedStyle(n).overflowY, scrollW: document.documentElement.scrollWidth, w: document.documentElement.clientWidth }));
      assert.equal(box.overflowY, 'auto', where('a long list scrolls inside the dialog'));
      assert.ok(box.scrollW <= box.w + 1, where('no horizontal scroll with the dialog open'));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/confirm-names-${viewport.width}.png` });
      await confirm.getByRole('button', { name: 'ביטול' }).click();
      await confirm.waitFor({ state: 'detached' });

      // one group → another group
      await openDashboard();
      await pick('קבוצת הרב פרידמן');
      await pick('בוגרי קבוצה');
      assert.deepEqual((await messageThem('friedman → bogrim')).sort(), [...ABSENT.bogrim].sort());       // (the card's order is by name)

      // a saved view chosen on the messages screen that was never used (it led elsewhere) does not add its groups to the
      // dashboard's students, also after a reload of the page; it waits in this browser tab only, and is gone once read
      const PENDING = 'sms-pending-view';
      await openDashboard();
      await page.evaluate(k => sessionStorage.setItem(k, JSON.stringify({ filters: { groups: ['friedman'] }, search: '' })), PENDING);
      await page.reload();
      await absentCard.locator('.absent-grid').waitFor();
      await pick('קבוצת הרב ארשינוב');
      assert.deepEqual(await messageThem('a saved view left unused in this tab, after a reload'), ABSENT.arshinov);
      assert.equal(await page.evaluate(k => sessionStorage.getItem(k), PENDING), null, where('the unused view is gone once read'));
      // its old place, a preference the server keeps (other devices, later sessions): no longer read, and cleared
      await openDashboard();
      await setPref('smsPendingView', { filters: { groups: ['friedman'] }, search: '?tab=send&students=s002', at: Date.now() });
      await pick('קבוצת הרב ארשינוב');
      assert.deepEqual(await messageThem('the old preference'), ABSENT.arshinov);
      assert.equal(await getPref('smsPendingView'), null, where('the old preference is cleared'));

      // and a saved view chosen on the messages screen still brings its groups
      const groupChip = name => page.locator('.chips[aria-label="קבוצות"] button', { hasText: name });
      const blankSend = async () => { await page.goto(`${t.base}/sms?tab=send`); await page.locator('.empty').filter({ hasText: 'עדיין לא נבחרו נמענים' }).waitFor(); };
      const saveView = async name => {
        await page.getByRole('button', { name: 'רשימות שמורות' }).click();
        await page.getByRole('menuitem', { name: 'שמירת התצוגה הנוכחית…' }).click();
        await page.getByRole('dialog').getByLabel('שם התצוגה').fill(name);
        await page.getByRole('dialog').getByRole('button', { name: 'שמירה' }).click();
        await page.getByRole('dialog').waitFor({ state: 'detached' });
      };
      const chooseView = async name => {
        await page.getByRole('button', { name: 'רשימות שמורות' }).click();
        await page.getByRole('menuitem', { name }).click();
        await page.waitForFunction(() => [...document.querySelectorAll('.chips[aria-label="קבוצות"] button')].some(b => b.textContent.includes('בוגרי קבוצה') && b.getAttribute('aria-pressed') === 'true'));
        await page.locator('.recipients-table tbody a.name-cell').first().waitFor();
      };
      await blankSend();
      await groupChip('בוגרי קבוצה').click();
      await page.locator('.recipients-table tbody a.name-cell').first().waitFor();
      await saveView(`בוגרים ${viewport.width}`);
      await blankSend();
      await chooseView(`בוגרים ${viewport.width}`);
      assert.equal(await groupChip('בוגרי קבוצה').getAttribute('aria-pressed'), 'true', where('the saved view brought its group'));

      // a saved view with a filter that is not in the address (a yeshiva, besides the group). If the view slipped, only the group
      // in the address would stay: a wider list. It must hold through a slow load, and through a redraw when fresh data comes late.
      await blankSend();
      await groupChip('בוגרי קבוצה').click();
      await page.locator('details.filters summary').click();
      await page.getByRole('combobox', { name: 'ישיבה' }).selectOption({ label: 'קרית גת' });
      await page.waitForFunction(() => document.querySelectorAll('.recipients-table tbody a.name-cell').length === 2);
      const narrow = (await tableIds()).sort();
      assert.deepEqual(narrow, ['s003', 's033'], where('bogrim of one yeshiva'));
      const viewName = `בוגרים קרית גת ${viewport.width}`;
      await saveView(viewName);
      const settled = async what => {
        await page.waitForTimeout(1800);              // past the 1.5 seconds a redraw waits after a click
        await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
        assert.deepEqual((await tableIds()).sort(), narrow, where(`${what}: the view's yeshiva holds, not every student of the group`));
      };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      // (1) a slow load before the screen is drawn: no data kept on the device, and the lookups answer late
      await blankSend();
      await page.evaluate(async () => { const m = await import('/ui.mjs'); await m.clearDataCache(); });
      await page.route('**/api/lookups*', async route => { await sleep(2500); await route.continue(); });
      await chooseView(viewName);
      await settled('a slow load');
      await page.unroute('**/api/lookups*');
      // (2) fresh data that arrives late redraws the screen (a template added meanwhile by someone else, the check after 5 seconds,
      // answered late)
      await blankSend();
      await page.waitForLoadState('networkidle');      // the check of the data kept on the device, made when the page opened, is over
      const tpl = `תבנית לבדיקה ${viewport.width}`;
      await t.db.query("INSERT INTO message_templates (id, name, body, created_by) VALUES ($1, $2, 'נוסח לבדיקה', 'u-manager')", [`tpl-${viewport.width}`, tpl]);
      await page.waitForTimeout(5300);
      await page.route('**/api/message-templates*', async route => { await sleep(2500); await route.continue(); });
      await chooseView(viewName);
      await page.evaluate(() => { document.querySelector('#main > *').dataset.beforeRedraw = '1'; });
      assert.equal(await page.locator('select[aria-label="תבנית"] option', { hasText: tpl }).count(), 0, where('drawn first with the data kept on the device'));
      await page.waitForFunction(() => !document.querySelector('#main [data-before-redraw]'), null, { timeout: 20_000 });
      await page.locator('select[aria-label="תבנית"] option', { hasText: tpl }).waitFor({ state: 'attached' });
      await settled('a redraw with fresh data');
      await page.unroute('**/api/message-templates*');

      // the dashboard itself: no horizontal scroll, and the button only where the card shows students
      await openDashboard();
      assert.equal(await absentCard.getByRole('button', { name: 'הודעה להם' }).count(), 1, where('one button'));
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(scroll <= 1, where(`no horizontal scroll on the dashboard (${scroll}px)`));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/dashboard-absent-${viewport.width}.png`, fullPage: true });
      assert.deepEqual(errors, [], where('no page errors'));
      await context.close();
    }
  } finally {
    await browser.close();
    await t.close();
  }
});

test('dashboard lists by a filter with more than the 200 names they carry: "הודעה להם" reaches all of them (the tile, its "הצגת כל", a rule under "דורש טיפול")', { timeout: 280_000 }, async () => {
  const t = await setup({ students: 210 });
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 375, height: 812 }]) {
      const phone = viewport.width < 600;
      const context = await browser.newContext({ viewport, ...(phone ? { hasTouch: true } : {}) });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const where = what => `${phone ? 'phone' : 'desktop'}: ${what}`;
      await login(page, t.base);
      // a list tile and a rule, both by one filter that matches every student
      const filter = { op: 'and', rules: [{ field: 'group', cmp: 'in', values: ['friedman', 'arshinov', 'bogrim'] }] };
      await page.evaluate(async layout => { const m = await import('/ui.mjs'); await m.api('POST', '/api/dashboard/layout', { layout }); },
        { widgets: [{ id: 'big', type: 'list', title: 'כל שלוש הקבוצות', filter, limit: 6 }, { id: 'att', type: 'attention', rules: [{ id: 'wide', title: 'כלל רחב', filter }] }] });

      const listCard = page.locator('section.card').filter({ has: page.locator('h2', { hasText: 'כל שלוש הקבוצות' }) });
      const openDashboard = async () => { await page.goto(`${t.base}/`); await listCard.locator('.absent-grid').waitFor(); };
      await openDashboard();
      const count = Number((await listCard.locator('h2').textContent()).match(/\((\d+)\)/)?.[1]);
      assert.ok(count > 200, where(`the tile counts more than 200 (${count})`));
      const rowsOnSms = async what => {
        await page.waitForURL(/\/sms\?/);
        const url = new URL(page.url());
        assert.ok(url.searchParams.get('preset') && !url.searchParams.get('students'), where(`${what}: the filter goes over, not 200 names`));
        await page.waitForFunction(n => document.querySelectorAll('.recipients-table tbody a.name-cell').length >= n, count, { timeout: 30_000 }).catch(() => {});
        assert.equal(await page.locator('.recipients-table tbody a.name-cell').count(), count, where(`${what}: all ${count} students, not the first 200`));
        assert.ok(await page.getByRole('button', { name: 'סינון מתקדם' }).evaluate(b => b.classList.contains('chip-on')), where(`${what}: the list's filter shows as the advanced filter`));
      };

      // the tile's own button
      await listCard.getByRole('button', { name: 'הודעה להם' }).click();
      await rowsOnSms('the tile');
      // the confirmation lists every one of them, in a list that scrolls inside the dialog, which stays on the screen
      await page.locator('textarea[aria-label="נוסח ההודעה"]').fill('בדיקה: לא נשלח');
      await page.locator('.send-bar').getByRole('button', { name: /^שליחה ל־/ }).click();
      const confirm = page.getByRole('dialog', { name: 'שליחת ההודעה' });
      await confirm.waitFor();
      const students = Number((await confirm.locator('.confirm-text').textContent()).match(/\((\d+) תלמידים\)/)?.[1]);
      assert.equal(await confirm.locator('.confirm-names li').count(), students, where('a name for every student the message goes to'));
      const fit = await confirm.evaluate(d => {
        const r = d.getBoundingClientRect(); const list = d.querySelector('.confirm-names');
        return { top: r.top, h: innerHeight, scrolls: list.scrollHeight > list.clientHeight, primary: d.querySelector('.dialog-foot .btn-primary').getBoundingClientRect().bottom };
      });
      assert.ok(fit.scrolls, where('the long list scrolls'));
      assert.ok(fit.top >= 0 && fit.primary <= fit.h, where(`the dialog and its send button stay on the screen (${JSON.stringify(fit)})`));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/confirm-many-${viewport.width}.png` });
      await confirm.getByRole('button', { name: 'ביטול' }).click();

      // "הצגת כל": says it shows the first 200, and its button reaches all of them
      await openDashboard();
      await listCard.getByRole('button', { name: `הצגת כל ${count}` }).click();
      const all = page.getByRole('dialog', { name: 'כל שלוש הקבוצות' });
      await all.waitFor();
      assert.match(await all.textContent(), new RegExp(`מוצגים כאן 200 הראשונים מתוך ${count}`), where('the dialog says it shows the first 200'));
      await all.getByRole('button', { name: 'הודעה להם' }).click();
      await rowsOnSms('"הצגת כל"');

      // a rule under "דורש טיפול"
      await openDashboard();
      await page.getByRole('button', { name: new RegExp(`כלל רחב: ${count} תלמידים`) }).click();
      const rule = page.getByRole('dialog', { name: 'כלל רחב' });
      await rule.waitFor();
      await rule.getByRole('button', { name: 'הודעה להם' }).click();
      await rowsOnSms('the rule');
      assert.deepEqual(errors, [], where('no page errors'));
      await context.close();
    }
  } finally {
    await browser.close();
    await t.close();
  }
});
