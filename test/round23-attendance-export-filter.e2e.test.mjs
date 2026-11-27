// Round 23 (25.11.2026), in a real browser: the attendance table's export holds exactly the rows on the table. Found on a locked tablet:
// the table filtered to a test group showed 2 students, and the export dialog said "595 שורות". The export took every loaded student
// and ignored the group, yeshiva, search and percent filters (and the sort), so the Excel and PDF files held the whole yeshiva.
// Checked here at desktop and phone width: a test group picked in the filter, a name search, and a group sorted by percent;
// each time the dialog's count, the table's count and the rows of the Excel file that downloads are the same. Everything is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, startServer, login } from './helpers.mjs';
import { readXlsx } from '../src/xlsx-read.mjs';

/** the number of students in the table's footer line */
const tableCount = async page => Number((await page.locator('.table-foot span').first().textContent()).match(/^(\d+)/)[1]);
/** the names drawn on the table, top to bottom (the table draws only the rows near the screen) */
const screenNames = page => page.locator('table.att a.name-cell').evaluateAll(els => els.map(e => e.title));

/** export to Excel: the count the dialog shows, and the names in the file that downloads (the rows up to the first empty one) */
async function exportXlsx(page) {
  await page.getByRole('button', { name: 'ייצוא לקובץ' }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'שורות' });
  const said = Number((await dialog.textContent()).match(/([\d,]+) שורות/)[1].replace(/,/g, ''));
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: /קובץ אקסל/ }).click()]);
  const { rows } = readXlsx(await readFile(await download.path()));
  assert.equal(rows[0][0], 'שם לתצוגה', 'the name column comes first');
  const body = rows.slice(1);
  const end = body.findIndex(r => !String(r[0] ?? '').trim());
  return { said, names: (end < 0 ? body : body.slice(0, end)).map(r => String(r[0])) };
}

async function sameAsTable(page, what) {
  const shown = await tableCount(page);
  const drawn = await screenNames(page);
  const file = await exportXlsx(page);
  assert.equal(file.said, shown, `${what}: the dialog counts the rows on the table`);
  assert.equal(file.names.length, shown, `${what}: the file has the rows on the table`);
  assert.ok(drawn.length >= Math.min(shown, 5), `${what}: rows drawn on the table`);
  assert.deepEqual(file.names.slice(0, drawn.length), drawn, `${what}: the same students in the same order`);
  return shown;
}

test('attendance export: the file and the dialog hold the filtered and sorted rows of the table, at desktop and phone width', { timeout: 240_000 }, async () => {
  const srv = await startServer({ students: 40 });
  // a test group (round 22): its students come only while it is picked in the filter, together with everyone else's in the answer
  await srv.db.query("UPDATE registration_groups SET is_test = true WHERE id = 'bogrim'");
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 390]) {
      const phone = width < 700;
      const context = await browser.newContext(phone ? { viewport: { width, height: 800 }, isMobile: true, hasTouch: true } : { viewport: { width, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await login(page, srv.base);
      await page.goto(`${srv.base}/attendance?preset=lastweek`);
      await page.locator('table.att').waitFor();
      const everyone = await tableCount(page);

      // 1. a test group picked in the filter (the case found on the tablet)
      const groupSel = page.locator('select[aria-label="קבוצה"]');
      if (!(await groupSel.isVisible())) await page.getByRole('button', { name: 'סינון', exact: true }).click();
      await groupSel.selectOption('bogrim');
      await page.waitForURL(/group=bogrim/);
      await page.locator('table.att').waitFor();
      const inGroup = await sameAsTable(page, `${width}px test group`);
      assert.ok(inGroup > 0 && inGroup < everyone, `${inGroup} of ${everyone} in the test group`);

      // 2. a name search, with no group
      await groupSel.selectOption('');
      await page.getByLabel('חיפוש תלמיד').fill('כהן');
      await page.waitForURL(/q=/);
      const found = await sameAsTable(page, `${width}px search`);
      assert.ok(found > 0 && found < everyone, `${found} found by the search`);

      // 3. a regular group sorted by the overall percent, high to low: the file keeps the table's order
      await page.goto(`${srv.base}/attendance?preset=lastweek&group=arshinov&sort=overall&dir=desc`);
      await page.locator('table.att').waitFor();
      await sameAsTable(page, `${width}px sorted group`);

      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser.close();
    await srv.close();
  }
});
