// סבב 9: PDF בדפדפן אמיתי, דרך המסך. ייצוא טבלת הנוכחות ל־PDF: כל דף בגודל A4, הבלאנק ביחס המקורי, שום טבלה לא חורגת מהדף,
// מספר הדפים בקובץ שיוצא שווה למספר הדפים שחושבו (הדפדפן לא שבר דף בעצמו), ואין חסימה של מדיניות האבטחה (CSP).
// לפני התיקון העיצוב של ההדפסה היה כתוב בתוך המסמך, ה־CSP חסם אותו, והדף יצא בלי עיצוב: הבלאנק ברוחב 1700px והטבלה חתוכה.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium, login } from './helpers.mjs';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, seedShowcase } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { todayIso, addDays } from '../public/hebrew.mjs';

/** בודק את דפי ההדפסה שבמסגרת הנסתרת */
async function checkPrint(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('iframe[title="הדפסה"]')].at(-1)?.contentDocument?.querySelector('section.page'), null, { timeout: 60_000 });
  return page.evaluate(() => {
    const doc = [...document.querySelectorAll('iframe[title="הדפסה"]')].at(-1).contentDocument;
    const mm = px => px * 25.4 / 96;
    const pages = [...doc.querySelectorAll('section.page')];
    const problems = [];
    pages.forEach((p, n) => {
      const r = p.getBoundingClientRect();
      const [w, h] = [mm(r.width), mm(r.height)].map(x => Math.round(x));
      if (![[210, 297], [216, 279]].some(([a, b]) => (w === a && h === b) || (w === b && h === a))) problems.push(`דף ${n + 1}: ${w}x${h} מ"מ`);
      const body = p.querySelector('.pbody').getBoundingClientRect(), t = p.querySelector('table.pt').getBoundingClientRect();
      if (t.bottom > body.bottom + 0.5 || t.width > body.width + 0.5) problems.push(`דף ${n + 1}: הטבלה חורגת`);
      const lh = p.querySelector('.lh'), lr = lh.getBoundingClientRect();
      if (!lh.naturalWidth || Math.abs(lr.height / lr.width - lh.naturalHeight / lh.naturalWidth) > 0.003) problems.push(`דף ${n + 1}: הבלאנק לא ביחס המקורי`);
      for (const c of p.querySelectorAll('td, th')) if (c.scrollWidth > c.clientWidth + 1) { problems.push(`דף ${n + 1}: תא חורג "${c.textContent}"`); break; }
    });
    return { count: pages.length, problems, dayHeads: doc.querySelectorAll('th.day').length, first: pages[0]?.querySelector('.pn')?.textContent, rows: doc.querySelectorAll('tbody tr').length };
  });
}

/** מעביר את מסמך ההדפסה לדף עצמו ומפיק PDF אמיתי (אותו מנוע כמו "שמירה כ־PDF"). מחזיר את מספר הדפים בקובץ. */
async function pdfPages(page) {
  await page.evaluate(async () => {
    const doc = [...document.querySelectorAll('iframe[title="הדפסה"]')].at(-1).contentDocument;
    document.replaceChild(document.adoptNode(doc.documentElement), document.documentElement);
    await new Promise(r => setTimeout(r, 300));
    await document.fonts.ready;
  });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  return (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
}

test('PDF של טבלת הנוכחות: שבוע בדפי A4 תקינים, ותקופה ארוכה עם בחירה בין סיכום לשבוע־שבוע', { timeout: 240_000 }, async () => {
  const db = await openMemoryDb();
  const cipher = internalCipher('cd'.repeat(32));
  await seedDemo(db, { students: 40 });
  await seedShowcase(db, cipher);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const blocked = [];
    page.on('console', m => { if (/Content Security Policy/i.test(m.text())) blocked.push(m.text()); });
    page.on('pageerror', e => blocked.push(e.message));
    await login(page, base);

    // שבוע: טבלה אחת ברוחב הדף, שורות לפי הסדר, מספרי עמודים
    await page.goto(`${base}/attendance?preset=lastweek`);
    await page.locator('table.att').waitFor();
    await page.getByRole('button', { name: 'ייצוא לקובץ' }).click();
    await page.getByRole('button', { name: /^PDF/ }).click();
    const week = await checkPrint(page);
    assert.deepEqual(week.problems, []);
    assert.ok(week.count >= 2, `${week.count} דפים`);
    assert.equal(week.first, `עמוד 1 מתוך ${week.count}`);
    assert.ok(week.dayHeads > 0, 'כותרת יום מעל הסדרים');
    assert.equal(week.rows, 40);
    assert.equal(await pdfPages(page), week.count, 'הדפדפן לא הוסיף דפים משלו');

    // יותר מחודש: שואלים מה להדפיס; סיכום = בלי עמודות הסדרים
    // Both ends on Sunday to Thursday, the days that always have sedarim in the demo data. The dialog counts the days from the first
    // day with a seder to the last (longPeriod), so a Friday or Shabbat at either end changed the number (every Tuesday failed).
    const weekday = d => new Date(`${d}T12:00:00Z`).getUTCDay();
    let to = todayIso();
    while (weekday(to) > 4) to = addDays(to, -1);
    let from = addDays(to, -59);
    while (weekday(from) !== 0) from = addDays(from, -1);
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    await page.goto(`${base}/attendance?from=${from}&to=${to}`);
    await page.locator('table.att').waitFor();
    await page.getByRole('button', { name: 'ייצוא לקובץ' }).click();
    await page.getByRole('button', { name: /^PDF/ }).click();
    const summary = page.locator('.export-choice', { hasText: 'סיכום' });
    await summary.waitFor();
    assert.match(await page.locator('dialog').innerText(), new RegExp(`\\(${days} ימים,[\\s\\S]*סדר־סדר[\\s\\S]*עמודים`));
    await summary.click();
    const sum = await checkPrint(page);
    assert.deepEqual(sum.problems, []);
    assert.equal(sum.dayHeads, 0);
    assert.equal(await pdfPages(page), sum.count);
    assert.deepEqual(blocked, []);
  } finally {
    await browser.close();
    server.close();
    await db.close();
  }
});
