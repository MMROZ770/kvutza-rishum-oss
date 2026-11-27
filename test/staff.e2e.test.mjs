// מעבר על כל מסכי הצוות בדפדפן אמיתי בשלושה רוחבים: בלי שגיאות, בלי גלילה אופקית, וכל פקד עם שם נגיש.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, login, waitFor } from './helpers.mjs';

async function a11yCheck(page, where) {
  const problems = await page.evaluate(() => {
    const out = [];
    const W = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth - W > 1) out.push(`גלילה אופקית ${document.documentElement.scrollWidth - W}px`);
    for (const e of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue;
      const name = e.getAttribute('aria-label') || e.labels?.[0]?.textContent || e.textContent || e.getAttribute('title') || e.getAttribute('placeholder');
      if (!name?.trim()) out.push(`פקד בלי שם: ${e.outerHTML.slice(0, 90)}`);
    }
    return out;
  });
  assert.deepEqual(problems, [], `${where}: ${problems.join(' | ')}`);
}

test('כל מסכי הצוות: לוח בקרה, תלמידים, כרטיס, נוכחות, אישורים, סמס, מייל, מכשירים, ניהול ועוזר AI', { timeout: 420_000 }, async () => {
  const srv = await startServer({ students: 30 });
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
      const page = await (await browser.newContext({ viewport })).newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const w = viewport.width;
      const go = async (path, heading) => { await page.goto(`${srv.base}/${path}`); await page.getByRole('heading', { name: heading, exact: false }).first().waitFor(); await page.waitForTimeout(300); };
      await login(page, srv.base);
      await page.getByRole('heading', { name: /שלום/ }).waitFor();
      await a11yCheck(page, `לוח בקרה ${w}`);

      // מסד התלמידים: אריחים, ואז תצוגת פרטים (טבלה), חיפוש ומעבר לכרטיס
      await go('students', 'מסד תלמידים');
      await page.getByRole('button', { name: 'אריחים', exact: true }).click();     // ההעדפה מהריצה הקודמת נשמרה למשתמש, ולכן בוחרים במפורש
      await page.locator('.stile').first().waitFor();
      await a11yCheck(page, `תלמידים-אריחים ${w}`);
      await page.getByRole('button', { name: 'רשימה', exact: true }).click();
      await page.locator('.slist li').first().waitFor();
      await a11yCheck(page, `תלמידים-רשימה ${w}`);
      await page.getByRole('button', { name: 'פרטים', exact: true }).click();
      await page.locator('table.data tbody tr').first().waitFor();
      await a11yCheck(page, `תלמידים-פרטים ${w}`);
      assert.match(page.url(), /view=details/, 'התצוגה נשמרת בכתובת');
      await page.getByLabel('חיפוש תלמיד').fill('כהן');
      await page.locator('table.data tbody tr th a').first().click();

      // כרטיס תלמיד: עריכה עם בדיקת פורמט, הערות, ושאר הלשוניות
      await page.getByRole('tab', { name: 'פרטים' }).click();
      await page.getByLabel('פלאפון אמריקאי').fill('12345');
      await page.getByLabel('חדר / יחידה').fill(`חדר ${w}`);
      await page.getByRole('button', { name: 'שמירת שינויים' }).click();
      await page.getByText('צריך 10 ספרות אחרי').waitFor();                      // מספר לא תקין לא נשמר
      await page.getByLabel('פלאפון אמריקאי').fill('9295550142');
      await page.getByLabel('שנת קבוצה').selectOption('תשפ״ז');
      await page.getByRole('button', { name: 'שמירת שינויים' }).click();
      await page.getByText('הפרטים נשמרו').waitFor();
      await a11yCheck(page, `כרטיס-פרטים ${w}`);
      await page.getByRole('tab', { name: 'סקירה' }).click();
      await page.getByRole('link', { name: '+1-929-555-0142' }).waitFor();         // תצוגה בינלאומית, כקישור לחיוג
      await a11yCheck(page, `כרטיס-סקירה ${w}`);
      await page.getByRole('tab', { name: /הערות/ }).click();
      await page.getByLabel('ההערה').fill(`הערת בדיקה ${w}`);
      await page.getByRole('button', { name: 'הוספת הערה' }).click();
      await page.getByText(`הערת בדיקה ${w}`).waitFor();
      for (const [tab, wait] of [['נוכחות', 'סיכום מתחילת השנה'], ['מסמכים', 'העלאת מסמך'], ['התכתבות', 'ערוץ'], ['מכשיר חכם', 'בדיקות טכניות'], ['סטטוס והיסטוריה', 'היסטוריית סטטוס']]) {
        await page.getByRole('tab', { name: tab }).click();
        await (tab === 'התכתבות' ? page.getByRole('group', { name: wait }) : page.getByText(wait).first()).waitFor();
        await page.waitForTimeout(250);
        await a11yCheck(page, `כרטיס-${tab} ${w}`);
        if (tab === 'נוכחות') {
          // הרישום היומי מוצג כטבלה כברירת מחדל (שורה לכל יום, עמודה לכל סדר), ואפשר לעבור לכרטיסים ובחזרה
          await page.locator('table.daytable tbody tr').first().waitFor();
          await page.getByRole('button', { name: 'תצוגת כרטיסים' }).click();
          await page.locator('.day-card').first().waitFor();
          await a11yCheck(page, `כרטיס-נוכחות-כרטיסים ${w}`);
          await page.getByRole('button', { name: 'תצוגת טבלה' }).click();
          await page.locator('table.daytable').waitFor();
        }
        if (tab === 'מכשיר חכם') assert.equal(await page.locator('.score-card').count(), 3, 'הסבר נפרד לכל אחד משלושת הדירוגים');
      }
      // התמונה המוגדלת: ההורדה נמצאת בחלונית התמונה, לא בכרטיס
      assert.equal(await page.locator('.student-hero a[download]').count(), 0);

      await go('attendance', 'טבלת נוכחות');
      await page.locator('table.att').waitFor();
      await a11yCheck(page, `נוכחות ${w}`);
      await page.getByRole('button', { name: 'טווח מותאם' }).click();
      await page.locator('.range-row').waitFor();
      const [fromBox, toBox] = await Promise.all([page.locator('.range-field').nth(0).boundingBox(), page.locator('.range-field').nth(1).boundingBox()]);
      if (w >= 768) assert.ok(Math.abs(fromBox.y - toBox.y) < 4, '"מתאריך" ו"עד תאריך" באותה שורה');
      // גם תקופה ארוכה מוצגת סדר־סדר (בלי הגבלת ימים), כי מצוירים רק השורות והימים שעל המסך
      await page.getByRole('button', { name: 'מתחילת השנה' }).click();
      await page.locator('table.att.vt .cellmark').first().waitFor();
      assert.equal(await page.getByText(/לתצוגת סדר־סדר בחר תקופה/).count(), 0);
      // the year table replaces the week table when its data arrives: wait for it before measuring anything
      await page.waitForURL(/preset=year/);
      await waitFor(async () => (await page.locator('.table-foot').textContent().catch(() => '')).length > 0 && (await page.locator('.skeleton').count()) === 0);
      const rowHeight = () => page.locator('table.att.vt tbody tr:not(.vt-space)').first().evaluate(e => e.getBoundingClientRect().height);
      const tableState = () => page.evaluate(() => JSON.stringify({ tables: document.querySelectorAll('table.att').length, cls: document.querySelector('table.att')?.className,
        pressed: [...document.querySelectorAll('button.chip')].find(b => b.textContent.includes('צפופה'))?.getAttribute('aria-pressed'),
        rows: [...document.querySelectorAll('table.att tbody tr:not(.vt-space)')].slice(0, 3).map(r => Math.round(r.getBoundingClientRect().height)),
        rowVar: document.querySelector('table.att')?.style.getPropertyValue('--row'), foot: document.querySelector('.table-foot')?.textContent.length, pill: !!document.querySelector('.fresh-pill') }));
      const normal = await rowHeight();
      const stateBefore = await tableState();
      await page.getByRole('button', { name: 'תצוגה צפופה' }).click();
      await page.locator('table.att.vt.dense').waitFor();
      // the table redraws on the next frame after the class changes, so wait for the new height instead of reading it at once
      await waitFor(async () => (await rowHeight()) < normal - 8, 8000).catch(() => {});
      assert.ok((await rowHeight()) < normal - 8, `dense rows must be clearly smaller. normal=${normal} before=${stateBefore} after=${await tableState()}`);
      await a11yCheck(page, `נוכחות-צפופה ${w}`);
      await page.getByRole('button', { name: 'תצוגה צפופה' }).click();
      await page.locator('table.att.vt:not(.dense)').waitFor();
      await page.waitForTimeout(800);                  // ההעדפה נשמרת בשרת אחרי רגע (בדפדפן רגיל היא נשמרת גם בסגירת הדף)

      // אישורים: בחירה, "בחר את כל המוצגים", "נקה בחירה"
      await go('approvals', 'אישורים');
      await page.getByRole('button', { name: 'אישור חדש' }).click();
      const dlg = page.getByRole('dialog');
      await dlg.getByLabel('חיפוש תלמיד').fill('לוי');
      await dlg.getByRole('button', { name: 'בחר את כל המוצגים' }).click();
      await dlg.getByText(/^נבחרו \d+$/).waitFor();
      await dlg.getByRole('button', { name: 'נקה בחירה' }).click();
      await dlg.getByText('לא נבחרו תלמידים').waitFor();
      await dlg.locator('.picklist input[type=checkbox]').first().check();
      await a11yCheck(page, `טופס אישור ${w}`);
      // the reason is optional; choosing one still works
      await dlg.getByRole('group', { name: 'סיבת האישור' }).getByRole('button', { name: 'רפואי' }).click();
      await dlg.getByRole('button', { name: 'שמירת אישור' }).click();
      await page.getByText(/האישור נשמר/).waitFor();

      // סמס: בחירת קבוצה לבדה מביאה את הנמענים (בלי לבחור תלמיד), ואפשר לנקות ולבחור הכל
      await go('sms?tab=send', 'הודעות');
      await page.getByRole('button', { name: 'קבוצת הרב פרידמן' }).click();
      await page.getByText(/נבחרו \d+ מתוך \d+/).waitFor();
      await page.getByRole('button', { name: 'נקה בחירה' }).click();
      await page.getByText(/^\d+ ברשימה$/).waitFor();
      await page.getByRole('button', { name: 'בחר הכל' }).click();
      await page.getByText(/נבחרו \d+ מתוך \d+/).waitFor();
      assert.equal(await page.getByLabel(/^סמס להורים עבור/).first().isDisabled(), true, 'סמס להורים כבוי עד שיופעל');
      await a11yCheck(page, `סמס-שליחה ${w}`);
      await page.getByLabel('נוסח ההודעה').fill('שלום {שם פרטי}, נא לגשת למשגיח.');
      await page.getByRole('button', { name: /^שליחה ל־/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: /^שליחה ל־/ }).click();
      await page.getByRole('dialog').getByText(/נשלחה לכל|לא נשלחו/).waitFor({ timeout: 30_000 });
      await a11yCheck(page, `סמס-פרטי הודעה ${w}`);

      await go('sms?tab=inbox', 'הודעות');
      await page.locator('.conv-item').first().click();
      await page.locator('.bubble').first().waitFor();
      await a11yCheck(page, `סמס-שיחות ${w}`);

      // מייל: קריאה, ושליחת הודעה חדשה
      await go('mail', 'מייל');
      await page.locator('.mail-item').first().click();
      await page.locator('.mail-msg').first().waitFor();
      await a11yCheck(page, `מייל ${w}`);
      if (w <= 900) {
        // phone / tablet: the open message takes the whole screen; "back to the list" (and the browser's Back) returns to the list
        assert.equal(await page.locator('.mail-side').isVisible(), false);
        await page.getByRole('button', { name: 'חזרה לרשימה' }).click();
        await page.locator('.mail-item').first().waitFor();
        assert.equal(await page.locator('.mail-main').isVisible(), false);
        await page.locator('.mail-item').first().click();
        await page.locator('.mail-msg').first().waitFor();
        await page.goBack();
        await page.locator('.mail-item').first().waitFor();
      }
      await page.getByRole('button', { name: 'הודעה חדשה' }).click();
      const mail = page.getByRole('dialog');
      await mail.getByPlaceholder('name@example.com, ...').fill('not-an-address');
      await mail.getByLabel('נושא').fill(`בדיקה ${w}`);
      await mail.getByLabel('תוכן ההודעה').fill('שלום וברכה, זו הודעת בדיקה.');
      await mail.getByRole('button', { name: 'שליחה', exact: true }).click();
      await mail.getByText(/כתובת לא תקינה/).waitFor();
      await mail.getByPlaceholder('name@example.com, ...').fill(`parent${w}@example.test`);
      await a11yCheck(page, `מייל-כתיבה ${w}`);
      await mail.getByRole('button', { name: 'שליחה', exact: true }).click();
      await page.getByText('ההודעה נשלחה').waitFor();

      await go('smart', 'מכשירים חכמים');
      await page.locator('.stage-tile').first().waitFor();
      await page.getByText('איך לקרוא את שלושת הדירוגים').click();
      await page.getByText(/לפי בדיקות טכניות/).first().waitFor();
      await a11yCheck(page, `מכשירים ${w}`);
      // עריכה: לכל דירוג הסבר משלו, והדגם נבחר מרשימה שמשלימה תוך כדי הקלדה
      await page.getByRole('button', { name: 'עריכה' }).first().click();
      const smartDlg = page.getByRole('dialog');
      await smartDlg.locator('.score-card').nth(2).waitFor();
      assert.equal(await smartDlg.getByLabel('דגם').getAttribute('list'), 'smart-models');
      assert.ok((await smartDlg.locator('#smart-models option').count()) > 100, 'רשימת דגמים נפוצים');
      await a11yCheck(page, `מכשירים-עריכה ${w}`);
      await smartDlg.getByRole('button', { name: 'סגירה' }).click();

      // חוברת ההדרכה: פרקים לפי התפקיד, חיפוש, וכל הפרקים
      await go('help', 'הדרכה');
      const mineCount = await page.locator('.help-chapter').count();
      assert.ok(mineCount >= 15, 'לאדמין מוצגים כל הפרקים');
      await page.getByLabel('חיפוש בהדרכה').fill('קוד שגיאה E500');
      await page.locator('#help-errors').waitFor();
      assert.ok((await page.locator('.help-chapter').count()) < mineCount);
      await page.getByLabel('חיפוש בהדרכה').fill('');
      await a11yCheck(page, `הדרכה ${w}`);

      // ניהול
      await go('admin/overview', 'ניהול והגדרות');
      await page.getByText('תלמידים פעילים').waitFor();
      await a11yCheck(page, `ניהול-סקירה ${w}`);
      await go('admin/users', 'ניהול והגדרות');
      await page.getByRole('button', { name: 'משתמש חדש' }).click();
      // טופס המשתמש: שגיאה מוצגת בתוך החלונית עצמה, ההרשאות גלויות, ואפשר להגביל כל תפקיד לקבוצות שנבחרו
      const userDlg = page.getByRole('dialog');
      await userDlg.getByRole('button', { name: 'שמירה' }).click();
      await userDlg.getByText('צריך למלא שם.').waitFor();
      await userDlg.getByRole('textbox').first().fill(`רושם ${w}`);
      await userDlg.getByLabel('מייל', { exact: true }).first().fill(`r${w}@example.test`);
      await userDlg.getByRole('button', { name: 'מייל נוסף' }).click();
      await userDlg.getByLabel('מייל', { exact: true }).nth(1).fill(`r${w}b@example.test`);
      await userDlg.getByLabel('סיסמה ראשונית').fill('123');
      await userDlg.getByRole('button', { name: 'שמירה' }).click();
      await userDlg.getByText('הסיסמה צריכה לכלול לפחות 8 תווים').waitFor();
      await userDlg.getByLabel('סיסמה ראשונית').fill('');
      await userDlg.getByLabel('תפקיד').selectOption('mashgiach');
      assert.equal(await userDlg.getByLabel('כל התלמידים').isChecked(), false, 'round 22: a new mashgiach opens limited to the chosen groups');
      await userDlg.getByLabel(/רק הקבוצות והכיתות שנבחרו/).check();
      await userDlg.getByRole('button', { name: 'בחר הכל' }).click();
      assert.equal(await userDlg.getByRole('checkbox', { name: 'שליחת מייל', exact: true }).isChecked(), false);          // משגיח: בלי שליחת מייל כברירת מחדל
      await userDlg.getByRole('checkbox', { name: 'שליחת מייל', exact: true }).check();
      await userDlg.getByText('חריג').first().waitFor();
      await a11yCheck(page, `משתמש-חדש ${w}`);
      await userDlg.getByRole('button', { name: 'שמירה' }).click();
      await page.getByText('המשתמש נוסף').waitFor();
      const userRow = page.locator('tr', { hasText: `רושם ${w}` });
      await userRow.getByText(`r${w}b@example.test`).waitFor();
      // מחיקה
      await userRow.getByRole('button', { name: 'מחיקה' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'מחיקה' }).click();
      await page.getByText('המשתמש נמחק').waitFor();
      await waitFor(async () => (await page.locator('tr', { hasText: `רושם ${w}` }).count()) === 0);
      await go('admin/sedarim', 'ניהול והגדרות');
      await page.getByRole('heading', { name: 'זמני הסדרים', exact: true }).waitFor();   // round 23: "כללים לזמני הסדרים" is on the same tab
      await page.getByRole('heading', { name: 'כללים לזמני הסדרים', exact: true }).waitFor();
      await a11yCheck(page, `סדרים ${w}`);
      await go('admin/registration', 'ניהול והגדרות');
      await page.getByRole('button', { name: 'שמירת הגדרות' }).click();
      await page.getByText('ההגדרות נשמרו').waitFor();
      await go('admin/lists', 'ניהול והגדרות');
      await page.getByRole('heading', { name: 'פנימיות' }).waitFor();
      await a11yCheck(page, `רשימות ${w}`);
      await go('admin/connections', 'ניהול והגדרות');
      await page.getByRole('heading', { name: 'עוזר AI' }).waitFor();
      await a11yCheck(page, `חיבורים ${w}`);
      for (const type of ['faults', 'audit', 'logins', 'marks', 'messages']) {
        await go(`admin/logs?type=${type}`, 'ניהול והגדרות');
        await page.locator('.log-table, .empty').first().waitFor();
        await a11yCheck(page, `יומן-${type} ${w}`);
      }

      // עוזר ה־AI (מדומה בבדיקות): שאלה, תשובה מוזרמת, סגירה
      await go('students', 'מסד תלמידים');
      await page.getByRole('button', { name: 'עוזר AI' }).click();
      await page.getByLabel('הודעה לעוזר').fill('מי נוכח הכי מעט?');
      await page.getByLabel('הודעה לעוזר').press('Enter');
      await page.locator('.ai-bot').getByText(/תשובת הדגמה/).waitFor();
      await page.getByRole('button', { name: 'העתקה' }).waitFor();
      assert.ok((await page.locator('.ai-bot .rich-link').count()) > 0, 'שמות התלמידים בתשובה הם קישורים לכרטיס');
      await a11yCheck(page, `עוזר ${w}`);
      // סגירה לא מוחקת ולא עוצרת את השיחה: אחרי טעינה מחדש של הדף היא עדיין שם
      await page.getByRole('button', { name: /סגירת העוזר/ }).click();
      await page.reload();
      await page.locator('.topbar').waitFor();
      await page.getByRole('button', { name: 'עוזר AI' }).click();
      await page.locator('.ai-user').getByText('מי נוכח הכי מעט?').waitFor();
      await page.locator('.ai-bot').getByText(/תשובת הדגמה/).waitFor();
      await page.getByRole('button', { name: /סגירת העוזר/ }).click();
      assert.deepEqual(errors, [], `שגיאות JavaScript ברוחב ${w}`);
    }
    assert.equal((await srv.db.query('SELECT count(*)::int AS n FROM approvals')).rows[0].n, 3);
    const sms = srv.transports.log.filter(m => m.channel === 'sms');
    assert.ok(sms.length > 0, 'ההודעות "נשלחו" (מדומה)');
    assert.equal((await srv.db.query("SELECT count(*)::int AS n FROM message_recipients WHERE audience = 'parents' AND channel = 'sms'")).rows[0].n, 0, 'לא נשלח סמס להורים');
    assert.equal((await srv.db.query("SELECT count(*)::int AS n FROM mail_outbox WHERE status = 'sent'")).rows[0].n, 3);
    assert.equal((await srv.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'ai.ask'")).rows[0].n, 3);
  } finally {
    await browser.close();
    await srv.close();
  }
});
