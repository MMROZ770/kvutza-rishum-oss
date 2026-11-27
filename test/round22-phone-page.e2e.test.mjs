// APK 1.6.2, from the test of the phone app on a Galaxy S24 and a Jelly Star (both 360px wide). The page's part, in a real browser
// against the demo server:
//  1. "Back" in the app (window.rishumApp.back, public/native.mjs): what is open on top closes first (the side menu, the general
//     search, a dialog); false when nothing is open, and then the app goes back in the history. Before, back left the app with the
//     side menu open, and with the search open it went back in the history behind it.
//  2. The number of updates waiting, on the connection icon: whole, inside the pill, in the app's top bar at 320 to 412px (it was cut
//     in half at 360px: the pill was the only item there that could shrink). No sideways scroll.
//  3. The side menu scrolled to its end no longer scrolls the page behind it.
//  4. A student's details with the keyboard up (a short window): the save bar stays under the form instead of covering the field.
//  5. The register screen's floating "לנרשמים (N)" shows once the cards are on the screen (not over the group chips above them),
//     and the end of the screen has room under it.
//  6. A registrar (no side menu) in the phone app under 400px: the top bar hides the Hebrew date, so the register screen shows it
//     under "שלום" (and only where the top bar hides it); no button of the top bar is cut, 320 to 412px.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, enroll, login, startServer, waitFor } from './helpers.mjs';

/** window.RishumNative as the phone app gives it (public/native.mjs): Wi-Fi button, kind 'phone', no list of people */
function fakePhoneApp() {
  window.RishumNative = {
    info: () => JSON.stringify({ app: '1.6.2', versionCode: 35, kiosk: false, locked: false, deviceOwner: false, online: navigator.onLine, kind: 'phone' }),
    setStatus: () => {}, setDevice: () => {}, setUser: () => {}, setAccount: () => {}, openWifi: () => {},
    signinState: () => JSON.stringify({ enabled: true, saved: false, count: 0 }), nativeKeyBound: () => true,
  };
}
const back = page => page.evaluate(() => window.rishumApp.back());
/** sign in and open the register screen; the phone app may have enrolled the device by itself after the sign-in (enrollPhone) */
async function enrollAny(page, base, who = 'admin') {
  await login(page, base, who);
  await page.goto(base + '/register');
  await page.locator('.scard, button:has-text("רישום המכשיר")').first().waitFor();
  // the app's own enrollment may draw the screen again under the click (the button detached): then the cards come by themselves
  for (let i = 0; i < 3 && !(await page.locator('.scard').count()); i++) {
    const btn = page.getByRole('button', { name: 'רישום המכשיר' });
    if (await btn.count()) await btn.click({ timeout: 5_000 }).catch(() => {});
    await page.locator('.scard').first().waitFor({ timeout: 5_000 }).catch(() => {});
  }
  await page.locator('.scard').first().waitFor();
}
const sideScroll = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('"back" closes what is open on top first: the side menu, the search, a dialog; nothing open: false. The open menu keeps its scroll to itself', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 60 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await login(page, srv.base);
    await page.goto(srv.base + '/students');
    await page.locator('.topbar').waitFor();
    assert.equal(await back(page), false, 'nothing open: the app goes back in the history');

    // the side menu
    const menu = page.locator('.topbar .menu-btn');
    await menu.click();
    await page.locator('.sidebar.open').waitFor();
    assert.equal(await back(page), true);
    await waitFor(async () => (await page.locator('.sidebar.open').count()) === 0);
    assert.equal(await page.locator('.drawer-backdrop.open').count(), 0);
    assert.equal(await back(page), false);

    // the general search: closed by back, and the history behind it stays where it was. The students screen adds ?view=tiles by
    // itself once its data is in (history.replaceState, public/screens/students.mjs): wait for the tiles first, so that is not a change
    await page.locator('.stiles').first().waitFor();
    const url = page.url();
    await page.getByRole('button', { name: 'חיפוש: תלמיד, מסך או פעולה (Ctrl+K)' }).click();
    await page.locator('.gs-overlay').waitFor();
    assert.equal(await back(page), true);
    await waitFor(async () => (await page.locator('.gs-overlay').count()) === 0);
    assert.equal(page.url(), url);

    // a dialog over the open side menu: the dialog first, then the menu
    await menu.click();
    await page.locator('.sidebar.open').waitFor();
    await page.evaluate(async () => { (await import('/ui.mjs')).dialog({ title: 'בדיקה', body: 'חלון' }); });
    await page.locator('dialog[open]').waitFor();
    assert.equal(await back(page), true);
    await waitFor(async () => (await page.locator('dialog').count()) === 0);
    assert.equal(await page.locator('.sidebar.open').count(), 1, 'the menu under it is still open');
    assert.equal(await back(page), true);
    await waitFor(async () => (await page.locator('.sidebar.open').count()) === 0);

    // the open menu scrolled to its end: the page behind it does not move (at 320 and 390)
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 640 });
      await page.waitForTimeout(1_000);              // the list lays itself out again for the new width first
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.waitForTimeout(300);
      const before = await page.evaluate(() => window.scrollY);
      assert.ok(before > 0, 'the page can scroll');
      await menu.click();
      await page.locator('.sidebar.open').waitFor();
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.sidebar')).overscrollBehaviorY), 'contain');
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden', 'the page is held while the menu is open');
      const box = await page.locator('.sidebar').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 600); await page.waitForTimeout(60); }
      // and a swipe on the dark backdrop beside it
      await page.mouse.move(5, 300);
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => window.scrollY), before, `the page behind the menu stayed put at ${width}px`);
      assert.equal(await back(page), true);
      await waitFor(async () => (await page.locator('.sidebar.open').count()) === 0);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'visible', 'the page scrolls again once the menu closes');
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the app\'s top bar on a phone: the waiting number on the connection icon is whole and inside the pill, 320 to 412px, no sideways scroll', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 40 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(fakePhoneApp);
    const page = await context.newPage();
    await enrollAny(page, srv.base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.scard').first().waitFor();
    assert.equal(await page.locator('.topbar.topbar-app').count(), 1, 'the app\'s top bar (with its Wi-Fi button)');
    await context.setOffline(true);
    const cards = page.locator('.scard:not([disabled])');
    for (let i = 0; i < 2; i++) await cards.nth(i).click();
    const badge = page.locator('#conn .conn-badge');
    await waitFor(async () => (await badge.count()) === 1 && (await badge.innerText()) === '2');
    for (const width of [320, 340, 360, 384, 390, 412]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(200);
      const [b, ic, pill] = await Promise.all([badge.boundingBox(), page.locator('#conn .conn-ic').boundingBox(), page.locator('#conn').boundingBox()]);
      assert.ok(b.x >= pill.x - 0.5 && b.x + b.width <= pill.x + pill.width + 0.5 && b.y >= pill.y - 0.5 && b.y + b.height <= pill.y + pill.height + 0.5,
        `the number inside the pill at ${width}px (pill ${JSON.stringify(pill)}, number ${JSON.stringify(b)})`);
      assert.ok(ic.x >= pill.x - 0.5 && ic.x + ic.width <= pill.x + pill.width + 0.5, `the icon whole at ${width}px`);
      assert.equal(await sideScroll(page), 0, `no sideways scroll at ${width}px`);
    }
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('a student\'s details in a short window (a phone with its keyboard up): the save bar stays under the form', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 12 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const page = await context.newPage();
    await login(page, srv.base);
    const id = (await srv.db.query('SELECT id FROM students ORDER BY id LIMIT 1')).rows[0].id;
    await page.goto(`${srv.base}/student/${encodeURIComponent(id)}/details`);
    const bar = page.locator('.sticky-actions');
    await bar.waitFor();
    const position = () => bar.evaluate(e => getComputedStyle(e).position);
    assert.equal(await position(), 'sticky', 'a full window: the save bar stays in reach');
    // the keyboard takes most of the screen: a field near the bottom is not covered by the bar
    await page.setViewportSize({ width: 390, height: 400 });
    assert.equal(await position(), 'static');
    const field = page.locator('form.page input.input, form.page input:not([type=hidden])').last();
    await field.focus();
    await field.scrollIntoViewIfNeeded();
    const [f, s] = await Promise.all([field.boundingBox(), bar.boundingBox()]);
    assert.ok(f.y + f.height <= s.y + 0.5 || f.y >= s.y + s.height - 0.5, 'the bar is not over the field');
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('register screen: the floating "לנרשמים" shows once the cards are on the screen, not over the filters above them; room under the end', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 60 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await enroll(page, srv.base);
    if (await page.locator('#reg.folded').count()) await page.locator('.fold-btn').click();
    await page.getByRole('button', { name: 'נרשמו למטה' }).click();
    const cards = page.locator('.scard:not([disabled])');
    for (let i = 0; i < 3; i++) await cards.nth(i).click();
    const jump = page.locator('#reg-jump');
    await waitFor(async () => (await jump.count()) === 1, 15_000);
    const shown = () => jump.evaluate(e => getComputedStyle(e).visibility === 'visible' && Number(getComputedStyle(e).opacity) > 0.5);
    // the top of the screen: the cards start below the fold (the seder, the search, the group chips): no button over the chips
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    const cardsTop = await page.evaluate(() => document.getElementById('cards').getBoundingClientRect().top);
    if (cardsTop > 844 - 96) assert.equal(await shown(), false, 'hidden while only the filters are on the screen');
    // the cards come up: the button is there
    await page.evaluate(() => window.scrollTo(0, window.scrollY + document.getElementById('cards').getBoundingClientRect().top - 400));
    await waitFor(shown, 5_000);
    // the very end: the last row (the hint and "סמן את כל הנותרים כחסרים") clear of the button
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    assert.equal(await shown(), true);
    const [j, foot] = await Promise.all([jump.boundingBox(), page.locator('.reg-foot').boundingBox()]);
    assert.ok(foot.y + foot.height <= j.y + 0.5, `the end of the screen is above the button (foot ${JSON.stringify(foot)}, button ${JSON.stringify(j)})`);
    assert.equal(await sideScroll(page), 0);
    // a wide screen: no change there either
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(300);
    assert.equal(await sideScroll(page), 0);
  } finally {
    await browser.close();
    await srv.close();
  }
});

/** the top bar's buttons (and the connection pill) that are shown: each whole on the screen, none over another */
const topbarCut = page => page.evaluate(() => {
  const items = [...document.querySelectorAll('.topbar .menu-btn, .topbar-end > *')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const boxes = items.map(e => ({ name: e.getAttribute('aria-label') || e.title || e.textContent.trim(), r: e.getBoundingClientRect(), inner: e.scrollWidth - e.clientWidth }));
  const out = [];
  for (const b of boxes) {
    if (b.r.left < -0.5 || b.r.right > innerWidth + 0.5) out.push(`${b.name}: off the screen`);
    if (b.inner > 1) out.push(`${b.name}: its content cut`);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i].r, c = boxes[j].r;
    if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 0.5 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 0.5) out.push(`${boxes[i].name} over ${boxes[j].name}`);
  }
  return out;
});

/**
 * APK 1.7.0 (the 1.6.2 review): the top bar from 421 to 600px. The date kept its whole width and the pill and the buttons shrank
 * instead: the pill cut in half, "יציאה" or "הגדרות תצוגה" pushed off the screen, the pill's text cut mid-word in a browser.
 * Every item of the top bar whole and on the screen, none over another, the pill a whole circle (36px and more) with its icon in it;
 * the date shortens (or is hidden), and never covers the title or the buttons. No sideways scroll.
 * APK 1.7.0 (the second review): on a tablet (768 to 1024) a registrar's title and date were left a letter or two wide, and staff's
 * date was cut. What the bar shows is readable: the title and the date each hidden, whole, or at least READABLE_PX wide.
 * APK 1.7.0 (the third review): the tablet rules were meant for staff's side menu and hid a registrar's status and labels too: the
 * locked tablet on its side (962 to 1005px) showed 300px and more of nothing, and a send error only as "!". A registrar has the
 * status in words and the labels from 901px; on wide screens (1100 to 1440, the menu open, folded or a drawer) nothing changed.
 */
const WIDEST_DATE = 'יום שלישי, כ״א אדר ב׳';
const READABLE_PX = 34;          // three Hebrew letters and the "…": less than this, cut, is a leftover (the review saw 9 to 29px)
const topbarState = page => page.evaluate(readablePx => {
  const vis = e => e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  const pill = document.querySelector('#conn');
  const ic = pill?.querySelector('.conn-ic');
  const date = document.querySelector('.topbar-date');
  const title = document.querySelector('.topbar-title');
  const rect = e => e.getBoundingClientRect();
  const out = [];
  const p = rect(pill), i = rect(ic);
  if (p.width < 35.5) out.push(`the pill is ${p.width.toFixed(1)}px wide`);
  if (i.left < p.left - 0.5 || i.right > p.right + 0.5) out.push('the icon is out of the pill');
  if (pill.scrollWidth - pill.clientWidth > 1) out.push(`the pill's content is cut (${pill.innerText.trim()})`);
  if (vis(date)) {
    const d = rect(date);
    if (d.left < -0.5 || d.right > innerWidth + 0.5) out.push('the date is off the screen');
    for (const other of [title, document.querySelector('.topbar-end')]) {
      const o = rect(other);
      if (o.width && Math.min(d.right, o.right) - Math.max(d.left, o.left) > 0.5) out.push(`the date is over ${other.className}`);
    }
  }
  // the title and the date: hidden, whole, or cut with enough of them left to read (not "ר" and "'.")
  for (const [name, e] of [['title', title], ['date', date]]) {
    if (!e || getComputedStyle(e).display === 'none' || !e.textContent.trim()) continue;
    const cut = e.scrollWidth - e.clientWidth > 1;
    if (cut && e.clientWidth < readablePx) out.push(`only ${e.clientWidth}px of the ${name} (${e.textContent.trim()})`);
  }
  // what the bar shows in words: the pill's status text, and each button's label
  const text = pill.querySelector('.conn-text');
  const labels = [...document.querySelectorAll('.topbar-end .btn-label')];
  return { out, pill: Math.round(p.width), title: Math.round(rect(title).width), date: vis(date) ? Math.round(rect(date).width) : 0, dateText: vis(date) ? date.textContent : '', dateCut: vis(date) && date.scrollWidth - date.clientWidth > 1,
    statusText: vis(text) && text.getBoundingClientRect().width > 0 ? text.innerText.trim() : '', labelsShown: labels.length > 0 && labels.every(l => vis(l) && l.getBoundingClientRect().width > 0) };
}, READABLE_PX);
/** a staff side menu's states on a wide screen: open, folded to its icons, or a drawer by the user's display choice */
const menuState = (page, state) => page.evaluate(s => {
  document.querySelector('.layout').classList.toggle('sidebar-folded', s === 'folded');
  document.documentElement.classList.toggle('no-sidebar-user', s === 'drawer');
}, state);

test('the top bar at 360 to 1440px (phones, tablets, wide screens with the menu open, folded or a drawer), staff and registrar, in the app and in a browser: every button whole, the pill a whole circle, the date gives way, what shows is readable', { timeout: 300_000 }, async () => {
  const srv = await startServer({ students: 30 });
  const browser = await chromium.launch();
  try {
    const problems = [];
    for (const inApp of [true, false]) {
      for (const who of ['admin', 'registrar']) {
        const context = await browser.newContext({ viewport: { width: 600, height: 800 } });
        if (inApp) await context.addInitScript(fakePhoneApp);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await enrollAny(page, srv.base, who);
        assert.equal(await page.locator('.topbar.topbar-app').count(), inApp ? 1 : 0);
        // the widest Hebrew date there is (the bar draws it again only when the day changes)
        await page.evaluate(d => { document.querySelector('.topbar-date').textContent = d; }, WIDEST_DATE);
        const where = `${who}, ${inApp ? 'app' : 'browser'}`;
        // every width is checked, and what is wrong at each is listed together (all four cases, at the end)
        // staff: also the side menu folded, or a drawer by choice, on the wide screens (1100 to 1440)
        const states = who === 'admin' ? ['open', 'folded', 'drawer'] : ['open'];
        for (const state of states) {
          await menuState(page, state);
          const widths = state === 'open' ? [360, 412, 421, 440, 460, 480, 520, 560, 600, 768, 800, 900, 962, 1005, 1024, 1100, 1200, 1280, 1440] : [1100, 1200, 1280, 1440];
          for (const width of widths) {
            await page.setViewportSize({ width, height: 800 });
            await page.waitForTimeout(150);
            const s = await topbarState(page);
            const wrong = [...await topbarCut(page), ...s.out];
            if (await sideScroll(page)) wrong.push('sideways scroll');
            if (width >= 1280 && (s.dateText !== WIDEST_DATE || s.dateCut)) wrong.push('the date is not whole on a wide screen');
            // a tablet up to 900px (and staff's drawer up to 1024): the widest date whole, beside the title
            if (width >= 768 && (width <= 900 || (who === 'admin' && width <= 1024)) && s.dateCut) wrong.push('the date is cut on a tablet');
            // round 3 of the review: a registrar (no side menu) has the status in words and the buttons' labels from 901px (the locked
            // tablet on its side is 962 to 1005px); everyone has them from 1100px, as before 1.7.0, whatever the menu's state.
            // Only staff in the app keep the circle up to 1099px, beside their menu (and its own Wi-Fi button)
            const wordsDue = who === 'registrar' ? width > 900 : width >= 1100 || (!inApp && width >= 1024);
            if (wordsDue && !/מחובר/.test(s.statusText)) wrong.push(`the status is not in words (${JSON.stringify(s.statusText)})`);
            if (wordsDue && !s.labelsShown) wrong.push('the buttons\' labels are hidden');
            if (wrong.length) problems.push(`${width}px (${where}, menu ${state}): ${wrong.join('; ')} ${JSON.stringify({ pill: s.pill, title: s.title, date: s.date })}`);
          }
        }
        await menuState(page, 'open');
        assert.deepEqual(errors, []);
        await context.close();
      }
    }
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('a registrar in the phone app (no side menu): the Hebrew date at the top of the register screen where the top bar hides it; no top bar button cut, 320 to 412px', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 30 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
    await context.addInitScript(fakePhoneApp);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await enrollAny(page, srv.base, 'registrar');
    assert.equal(await page.locator('.topbar.topbar-app').count(), 1, 'the app\'s top bar (with its Wi-Fi button)');
    assert.equal(await page.locator('#sidebar').count(), 0, 'a registrar has no side menu');
    const today = await page.evaluate(async () => {
      const [{ hebrewDate }, { todayIso }] = await Promise.all([import('/ui.mjs'), import('/hebrew.mjs')]);
      return hebrewDate(todayIso(), { weekday: true });
    });
    const regDate = page.locator('#reg .reg-date');
    const topDate = page.locator('.topbar-date');
    for (const folded of [true, false]) {
      if ((await page.locator('#reg.folded').count() > 0) !== folded) await page.locator('.fold-btn').click();
      for (const width of [320, 340, 360, 384, 399, 400, 412]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(150);
        const [onReg, onTop] = [await regDate.isVisible(), await topDate.isVisible()];
        // the date is on the screen once: in the top bar where it has room beside the whole title, else on the register screen; under
        // 400px the app's top bar never has room (25.11, the review of 4.14: the date gives way before the title)
        assert.equal(Number(onReg) + Number(onTop), 1, `the date once at ${width}px (folded: ${folded}): register screen ${onReg}, top bar ${onTop}`);
        if (width < 400) assert.equal(onReg, true, `the date on the register screen at ${width}px (folded: ${folded})`);
        if (onReg) {
          assert.equal(await regDate.innerText(), today);
          const [hello, date] = await Promise.all([page.locator('#reg .reg-hello').boundingBox(), regDate.boundingBox()]);
          assert.ok(date.y >= hello.y + hello.height - 0.5, 'under "שלום"');
          assert.ok(date.x >= -0.5 && date.x + date.width <= width + 0.5, `the date whole at ${width}px`);
        }
        assert.deepEqual(await topbarCut(page), [], `top bar at ${width}px`);
        assert.equal(await sideScroll(page), 0, `no sideways scroll at ${width}px`);
      }
    }
    // a wide screen: the top bar has it, the register screen does not
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(150);
    assert.deepEqual([await regDate.isVisible(), await topDate.isVisible()], [false, true]);
    assert.deepEqual(errors, []);

    // staff (a side menu, with the date at its top): nothing added to the register screen
    const staff = await browser.newContext({ viewport: { width: 360, height: 800 } });
    await staff.addInitScript(fakePhoneApp);
    const staffPage = await staff.newPage();
    await enrollAny(staffPage, srv.base);
    assert.equal(await staffPage.locator('#reg .reg-date').count(), 0);
  } finally {
    await browser.close();
    await srv.close();
  }
});
