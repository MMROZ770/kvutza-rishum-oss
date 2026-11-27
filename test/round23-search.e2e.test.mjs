// Round 23, the screens search, stage 1 (the proposal of 25.11, 8.1), and a phone's top bar (4.14), in a real browser against the
// demo server:
//  1. A user without a screen does not see it in the search (a mashgiach: not "הבוט" or "קבלת תלמידים"; read-only: not "מייל",
//     "הודעות", "רושמים"), and the search's screens are exactly his menu's, on a computer and on a phone. An action ("אישור לכהן")
//     only for whoever may do it.
//  2. The window opens before the students' list is in: "טוען תלמידים…" in their place, and the students join when it comes.
//  3. The search button in the middle of the top bar: a field with its words on a computer, its icon first after the title on a
//     phone; Ctrl+K opens it.
//  4. 4.14: a registrar in the phone app at 349 to 412px, with marks waiting: the screen's title is cut at a word (or not shown),
//     not inside one, and the folded seder line shows the seder's name ("סיימתי לרשום" is its icon there, its name kept).
//  5. The reviews of 4.14: the date gives way first (its short form, then not shown), and only then the title loses words. The whole
//     title wherever it fits (staff from 360px in the app and in a browser, a registrar in a browser from 360px), never a word left
//     out that fits, never the date beside a shortened title, never the date cut, the date back in the bar where it fits, and no
//     button squeezed for them (the menu button 44px; on a phone every icon button at the bar's end at least 40px).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, login, startServer, waitFor } from './helpers.mjs';
import { hashPassword } from '../src/security.mjs';

const PASS = 'demo-search-pass';
async function addUser(db, id, role) {
  await db.query('INSERT INTO users (id, display_name, email, role, password_hash, scope_all) VALUES ($1,$2,$3,$4,$5,true)', [id, `${role} (בדיקה)`, `${id}@example.test`, role, await hashPassword(PASS)]);
}
async function signIn(page, base, id) {
  await page.goto(base);
  await page.getByLabel('שם משתמש, מייל או טלפון', { exact: true }).fill(`${id}@example.test`);
  await page.getByLabel('סיסמה', { exact: true }).fill(PASS);
  await page.getByRole('button', { name: 'כניסה בסיסמה', exact: true }).click();
  await page.locator('.topbar').waitFor();
}
const openSearch = async page => {
  await page.getByRole('button', { name: 'חיפוש: תלמיד, מסך או פעולה (Ctrl+K)' }).click();
  await page.locator('.gs-overlay').waitFor();
};
/** the rows of the open search: { label, sub } */
const rows = page => page.locator('.gs-list li[role="option"]').evaluateAll(lis => lis.map(li => ({ label: li.querySelector('span')?.textContent ?? '', sub: li.querySelector('small')?.textContent ?? '' })));
const screensShown = async page => (await rows(page)).filter(r => r.sub === 'מסך').map(r => r.label);
const typeIn = async (page, text) => { await page.locator('.gs-box input').fill(text); await page.waitForTimeout(150); };
const sideScroll = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('a user without a screen does not see it in the search; the search\'s screens are exactly his menu\'s, on a computer and a phone', { timeout: 240_000 }, async () => {
  const srv = await startServer({ students: 30 });
  await addUser(srv.db, 'u-mash-search', 'mashgiach');
  await addUser(srv.db, 'u-ro-search', 'readonly');
  const browser = await chromium.launch();
  try {
    for (const width of [1440, 390]) {
      for (const who of ['admin', 'u-mash-search', 'u-ro-search']) {
        const context = await browser.newContext({ viewport: { width, height: width > 500 ? 900 : 844 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        if (who === 'admin') await login(page, srv.base); else await signIn(page, srv.base, who);
        const menu = await page.locator('#sidebar .nav-link[data-key] span').allTextContents();
        await openSearch(page);
        const where = `${who} at ${width}px`;
        assert.deepEqual(await screensShown(page), menu, `the search's screens are the menu's (${where})`);
        if (who === 'u-mash-search') {
          for (const hidden of ['הבוט', 'קבלת תלמידים']) assert.ok(!menu.includes(hidden), `${hidden} is not for a mashgiach (${where})`);
          for (const q of ['בוט', 'bot', 'מועמדים']) { await typeIn(page, q); assert.deepEqual(await screensShown(page), [], `"${q}" (${where})`); }
          // #56: groups.settings (a mashgiach's default) opens "ניהול והגדרות" for its "סדרים ולוח שנה": in his menu, so in the search
          await typeIn(page, 'הגדרות');
          assert.deepEqual(await screensShown(page), ['ניהול והגדרות'], `"הגדרות" (${where})`);
          await typeIn(page, 'סמס');
          assert.deepEqual(await screensShown(page), ['הודעות'], `a screen by another name (${where})`);
        }
        if (who === 'u-ro-search') {
          for (const hidden of ['מייל', 'הודעות', 'מכשירים חכמים', 'רושמים', 'ניהול והגדרות']) assert.ok(!menu.includes(hidden), `${hidden} is not for read-only (${where})`);
          assert.deepEqual(menu, ['לוח בקרה', 'מסד תלמידים', 'טבלת נוכחות', 'אישורים', 'חברותות', 'יומן ומשימות', 'רשימות מעקב', 'הדרכה']);
          for (const q of ['הגדרות', 'settings', 'סמס']) { await typeIn(page, q); assert.deepEqual(await screensShown(page), [], `"${q}" (${where})`); }
          // read-only gives no approvals: "אישור לכהן" shows the students, not the action, and no "אישור חדש"
          await typeIn(page, 'אישור לכהן');
          const found = await rows(page);
          assert.ok(!found.some(r => r.label.startsWith('אישור ·') || r.label === 'אישור חדש'), `no approval for read-only (${JSON.stringify(found)})`);
        }
        if (who === 'admin') {
          for (const shown of ['חברותות', 'קבלת תלמידים', 'האזור האישי', 'הבוט', 'ניהול והגדרות', 'הדרכה']) assert.ok(menu.includes(shown), `${shown} for the admin`);
          await typeIn(page, 'הורים');
          assert.deepEqual(await screensShown(page), ['האזור האישי']);
          // a click opens the screen
          await page.locator('.gs-list li[role="option"]', { hasText: 'האזור האישי' }).click();
          await waitFor(async () => new URL(page.url()).pathname === '/portal');
          assert.equal(await page.locator('.gs-overlay').count(), 0);
        }
        assert.equal(await sideScroll(page), 0, `no sideways scroll (${where})`);
        assert.deepEqual(errors, [], where);
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the window opens before the students\' list is in: "טוען תלמידים…" in their place, then the students', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 30 });
  const browser = await chromium.launch();
  try {
    // no service worker, so the list's request is the page's own and can be held here
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    let release;
    const held = new Promise(r => { release = r; });
    let asked = 0;
    await page.route(url => url.pathname === '/api/students' && url.searchParams.get('att') === '1', async route => { asked++; await held; await route.continue(); });
    await login(page, srv.base);
    await page.goto(srv.base + '/help');
    await page.locator('.topbar').waitFor();
    const last = (await srv.db.query('SELECT last_name FROM students ORDER BY id LIMIT 1')).rows[0].last_name;
    await page.keyboard.press('Control+k');
    await page.locator('.gs-overlay').waitFor({ timeout: 2_000 });
    await waitFor(async () => asked > 0, 5_000);
    assert.ok((await screensShown(page)).includes('לוח בקרה'), 'the screens are there at once');
    await typeIn(page, last);
    assert.equal(await page.locator('.gs-wait').innerText(), 'טוען תלמידים…');
    assert.equal(await page.locator('.gs-list li[data-student-id]').count(), 0);
    release();
    await waitFor(async () => (await page.locator('.gs-list li[data-student-id]').count()) > 0, 10_000);
    assert.equal(await page.locator('.gs-wait').count(), 0, 'said only while the list is on its way');
    // Ctrl+K again while it is open: the same window, not a second one
    await page.keyboard.press('Control+k');
    assert.equal(await page.locator('.gs-overlay').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('the search button in the middle of the top bar: a field on a computer, its icon first after the title on a phone; Ctrl+K opens it', { timeout: 120_000 }, async () => {
  const srv = await startServer({ students: 20 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await login(page, srv.base);
    await page.locator('.topbar-search').waitFor();
    const box = sel => page.locator(sel).first().boundingBox();
    for (const width of [1440, 1280, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(200);
      const [search, date, end] = await Promise.all([box('.topbar-search'), box('.topbar-date'), box('.topbar-end')]);
      assert.ok(await page.locator('.topbar-search .ts-label').isVisible(), `its words at ${width}px`);
      assert.ok(search.width >= 170, `a field at ${width}px (${search.width}px)`);
      // right to left: the title and the date, then the search, then the buttons
      assert.ok(search.x + search.width <= date.x + 0.5 && search.x >= end.x + end.width - 0.5, `between the date and the buttons at ${width}px`);
    }
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(200);
      const [search, end] = await Promise.all([box('.topbar-search'), box('.topbar-end')]);
      assert.equal(await page.locator('.topbar-search .ts-label').isVisible(), false, `the icon only at ${width}px`);
      assert.ok(search.width <= 44.5, `${search.width}px`);
      assert.ok(search.x >= end.x + end.width - 0.5 && search.x - (end.x + end.width) < 16, `first after the title, beside the buttons at ${width}px`);
      assert.equal(await sideScroll(page), 0);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.keyboard.press('Control+k');
    await page.locator('.gs-overlay').waitFor({ timeout: 2_000 });
    await page.keyboard.press('Escape');
    await waitFor(async () => (await page.locator('.gs-overlay').count()) === 0);
    await page.locator('.topbar-search').click();
    await page.locator('.gs-overlay').waitFor({ timeout: 2_000 });
  } finally {
    await browser.close();
    await srv.close();
  }
});

/** the phone app's bridge with the Bluetooth indicator (as test/mesh-phone.e2e.test.mjs) */
function fakePhoneWithMesh() {
  window.__mesh = { on: true, bluetooth: 'on', searching: true, scanning: true, until: Date.now() + 3_600_000, next: null, paused: false,
    nearby: 0, connected: 0, holding: 0, origins: 0, own: 0, internet: false, member: true, alarms: true, lastSent: null };
  window.RishumNative = {
    info: () => JSON.stringify({ app: '1.7.0', versionCode: 36, kiosk: false, locked: false, deviceOwner: false, online: navigator.onLine, kind: 'phone' }),
    setStatus: () => {}, setDevice: () => {}, setUser: () => {}, setAccount: () => {}, openWifi: () => {},
    signinState: () => JSON.stringify({ enabled: true, saved: false, count: 0 }), nativeKeyBound: () => true,
    meshOffer: () => {}, meshApplied: () => {}, meshState: () => JSON.stringify(window.__mesh), meshOpen: () => {},
  };
}

test('4.14: a registrar in the phone app with marks waiting, 349 to 412px: the title cut at a word or not shown, the seder\'s name readable in the folded line', { timeout: 150_000 }, async () => {
  const srv = await startServer({ students: 30 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 780 } });
    await context.addInitScript(fakePhoneWithMesh);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await login(page, srv.base, 'registrar');
    await page.goto(srv.base + '/register');
    await page.locator('.scard, button:has-text("רישום המכשיר")').first().waitFor();
    for (let i = 0; i < 3 && !(await page.locator('.scard').count()); i++) {
      const btn = page.getByRole('button', { name: 'רישום המכשיר' });
      if (await btn.count()) await btn.click({ timeout: 5_000 }).catch(() => {});
      await page.locator('.scard').first().waitFor({ timeout: 5_000 }).catch(() => {});
    }
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator('.scard').first().waitFor();
    // at any hour: a registrar marks only inside a seder, so the page's clock is set inside נגלה בוקר (11:30-14:15 in the demo, Sunday
    // to Thursday) of a coming day in the saved list, and the marks wait offline (as round22-register-stale-day.e2e)
    const saved = await waitFor(() => page.evaluate(async () => (await import('/offline.mjs')).kvGet('roster:u-registrar')));
    const day = saved.slots.find(s => s.sederId === 'nb' && s.date > saved.today)?.date;
    assert.ok(day, 'the saved list holds a coming נגלה בוקר');
    // The clock is set on an empty page, and the screen opens again without a connection (as round22-register-stale-day.e2e): set on
    // the open screen, Playwright's clock reads 1970 for a moment while it installs, a late background /api/me can keep the session's
    // end as 30 days after 1970, and the reload then shows the sign-in page with no cards (CI, 25.11.2026, on this test too).
    await context.setOffline(true);
    await page.goto('about:blank');
    await page.clock.setFixedTime(new Date(`${day}T17:00:00Z`));                // 12:00 or 13:00 in New York
    await page.goto(srv.base + '/register');
    await page.locator('.scard').first().waitFor();
    await page.locator('#conn-mesh').waitFor();
    if (!(await page.locator('#reg.folded').count())) await page.locator('.fold-btn').click();
    const cards = page.locator('.scard:not([disabled])');
    await waitFor(async () => (await cards.count()) > 1, 10_000);
    for (let i = 0; i < 2; i++) await cards.nth(i).click();
    await waitFor(async () => (await page.locator('#conn .conn-badge').count()) === 1 && (await page.locator('#conn .conn-badge').innerText()) === '2');
    const FULL = 'רישום נוכחות';
    for (const width of [349, 360, 384, 390, 412]) {
      await page.setViewportSize({ width, height: 780 });
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => {
        const t = document.querySelector('.topbar-title'), sel = document.getElementById('seder-select');
        const shown = getComputedStyle(t).display !== 'none';
        return { shown, text: t.textContent, cut: shown && t.scrollWidth > t.clientWidth, width: t.clientWidth, select: sel.clientWidth,
          selectCut: sel.scrollWidth - sel.clientWidth };
      });
      const where = `${width}px ${JSON.stringify(s)}`;
      if (width >= 360) {
        // whole words of the title, never a word cut in the middle
        assert.ok(s.shown && !s.cut && FULL.startsWith(s.text) && (s.text === FULL || FULL[s.text.length] === ' '), `the title at ${where}`);
      } else assert.ok(!s.shown || !s.cut || s.width >= 34, `the title hidden, whole, or readable at ${where}`);
      // the seder's name: room for "נגלה בוקר" (the select was 18 to 23px, its name one letter or only the arrow)
      assert.ok(s.select >= 110, `the seder picker at ${where}`);
      assert.equal(await sideScroll(page), 0, `no sideways scroll at ${where}`);
    }
    // the done button is its icon in the folded line on a phone, and keeps its name
    const done = page.getByRole('button', { name: 'סיימתי לרשום' });
    assert.equal(await done.count(), 1);
    assert.ok((await done.boundingBox()).width <= 44.5);
    // open (unfolded): the button with its words again
    await page.locator('.fold-btn').click();
    await page.waitForTimeout(200);
    assert.ok((await done.boundingBox()).width > 80, 'its words in the open bar');
    // a wide screen: the whole title
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.topbar-title').innerText(), FULL);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

/** the phone app's bridge without the mesh (as test/round22-phone-page.e2e.test.mjs) */
function fakePhoneApp() {
  window.RishumNative = {
    info: () => JSON.stringify({ app: '1.6.2', versionCode: 35, kiosk: false, locked: false, deviceOwner: false, online: navigator.onLine, kind: 'phone' }),
    setStatus: () => {}, setDevice: () => {}, setUser: () => {}, setAccount: () => {}, openWifi: () => {},
    signinState: () => JSON.stringify({ enabled: true, saved: false, count: 0 }), nativeKeyBound: () => true,
  };
}
/**
 * The title, the date and the buttons of the top bar, against the rule. Returns what is wrong, and { title, full, date }.
 * Each choice is checked by trying the next one: a shortened title with its next word back, a hidden or short date with more of
 * it; it must not fit (the bar's buttons would be pushed off its end). No button is squeezed for them.
 */
const titleRule = page => page.evaluate(() => {
  const t = document.querySelector('.topbar-title'), d = document.querySelector('.topbar-date'), menu = document.querySelector('.topbar .menu-btn');
  const bar = document.querySelector('.topbar'), end = document.querySelector('.topbar-end'), mid = document.querySelector('.topbar-mid');
  const shown = e => !!e && getComputedStyle(e).display !== 'none';
  const cut = e => shown(e) && e.scrollWidth > e.clientWidth;      // "…" shows from one pixel
  const full = t.title || t.textContent;
  const wrong = [];
  if (cut(d)) wrong.push(`the date is cut (${d.textContent})`);
  // no button squeezed: the menu button keeps its 44px, and on a phone every icon button at the end is at least 40px
  if (shown(menu) && menu.getBoundingClientRect().width < 43.5) wrong.push(`the menu button is ${menu.getBoundingClientRect().width.toFixed(1)}px`);
  if (innerWidth > 300 && innerWidth <= 420) for (const b of end.querySelectorAll(':scope > .icon-btn, :scope > .btn-quiet')) {
    if (shown(b) && b.getBoundingClientRect().width < 39.5) wrong.push(`${b.getAttribute('aria-label') || b.title || b.textContent.trim()} is ${b.getBoundingClientRect().width.toFixed(1)}px`);
  }
  const short = shown(t) && t.textContent !== full;
  if ((short || cut(t) || t.classList.contains('topbar-title-none')) && shown(d)) wrong.push(`the date (${d.textContent}) beside a title that gave way`);
  const words = full.split(/\s+/);
  const pushed = () => end.getBoundingClientRect().left < bar.getBoundingClientRect().left + parseFloat(getComputedStyle(bar).paddingLeft) - 0.01
    || (mid && mid.getBoundingClientRect().width < parseFloat(getComputedStyle(mid).minWidth) - 0.01);
  /** would the title fit with this text, at its own width */
  const fits = text => {
    const [before, had] = [t.textContent, t.classList.contains('topbar-title-fit')];
    t.textContent = text; t.classList.add('topbar-title-fit');
    const ok = !pushed();
    t.textContent = before; t.classList.toggle('topbar-title-fit', had);
    return ok;
  };
  /** would the date fit with this text beside the title as it is */
  const dateFits = text => {
    const [before, hidden, fit] = [d.textContent, d.classList.contains('topbar-date-none'), d.classList.contains('topbar-date-fit')];
    d.textContent = text; d.classList.remove('topbar-date-none'); d.classList.add('topbar-date-fit');
    const ok = shown(d) && !pushed();
    d.textContent = before; d.classList.toggle('topbar-date-none', hidden); d.classList.toggle('topbar-date-fit', fit);
    return ok;
  };
  if (short) {
    const n = t.textContent.split(/\s+/).length;
    if (!full.startsWith(t.textContent) || cut(t)) wrong.push(`the title is not whole words (${t.textContent})`);
    const next = words.slice(0, n + 1).join(' ').replace(/[\s,:·–-]+$/, '');
    if (fits(next)) wrong.push(`"${next}" fits, but the title is "${t.textContent}"`);
  } else if (cut(t)) {
    // cut with "…": only a first word that does not fit alone, and with three letters of it showing
    if (words.length > 1 && fits(words[0].replace(/[,:·–-]+$/, ''))) wrong.push(`the title is cut inside a word (${full}), though "${words[0]}" fits`);
    if (t.clientWidth < 34) wrong.push(`only ${t.clientWidth}px of the title`);
  } else if (shown(t)) {
    // the whole title: the date back in the bar where it has room, in its longest form that fits
    const long = d.dataset.short ? d.dataset.full : d.textContent, brief = long.includes(', ') ? long.slice(long.indexOf(', ') + 2) : long;
    if (d.classList.contains('topbar-date-none') && dateFits(brief)) wrong.push(`the date is hidden, but "${brief}" fits`);
    else if (shown(d) && d.textContent !== long && dateFits(long)) wrong.push(`the date is "${d.textContent}", but "${long}" fits`);
  }
  return { wrong, title: shown(t) ? t.textContent : '', full, date: shown(d) ? d.textContent : '' };
});

test('the review of 4.14: the date gives way first, then the title; the whole title wherever it fits, no word left out that fits, no button squeezed', { timeout: 240_000 }, async () => {
  const srv = await startServer({ students: 30 });
  const browser = await chromium.launch();
  const problems = [];
  try {
    // staff in the phone app (its bar has the Wi-Fi button) and in a browser, from 360px: the widths the reviews measured, and around
    for (const inApp of [true, false]) {
      const staff = await browser.newContext({ viewport: { width: 600, height: 800 } });
      if (inApp) await staff.addInitScript(fakePhoneApp);
      const page = await staff.newPage();
      await login(page, srv.base);
      for (const [path, full] of [['/students', 'מסד תלמידים'], ['/', 'לוח בקרה'], ['/attendance', 'טבלת נוכחות']]) {
        await page.goto(srv.base + path);
        await waitFor(async () => (await page.locator('.topbar-title').getAttribute('title') ?? await page.locator('.topbar-title').textContent()) === full);
        for (const width of [360, 390, 412, 421, 440, 480, 520, 560, 601, 700, 768, 900, 1024, 1100, 1280, 1440]) {
          await page.setViewportSize({ width, height: 800 });
          await page.waitForTimeout(250);
          const s = await titleRule(page);
          const where = `staff in ${inApp ? 'the app' : 'a browser'}, ${path} at ${width}px ${JSON.stringify({ title: s.title, date: s.date })}`;
          for (const w of s.wrong) problems.push(`${where}: ${w}`);
          // the reviews: "מסד" beside 53px of nothing at 560, "מסד" at 601, "לוח" and "טבלת" alone at 480 to 560 (the app); the title
          // hidden for the bell up to 420px while the date stayed, though "מסד תלמידים" fits at 390 (a browser)
          if ((width >= 480 || (!inApp && width >= 390)) && s.title !== full) problems.push(`${where}: not the whole title`);
          // the date comes back to the bar where there is room
          if (width >= 560 && !s.date) problems.push(`${where}: no date in the bar`);
        }
      }
      await staff.close();
    }

    // a registrar in a browser: "רישום נוכחות" whole at 360 (the date was given the room before), and the date back in the bar later
    const reg = await browser.newContext({ viewport: { width: 600, height: 800 } });
    const rp = await reg.newPage();
    await login(rp, srv.base, 'registrar');
    await rp.goto(srv.base + '/register');
    await rp.getByRole('button', { name: 'רישום המכשיר' }).click();
    await rp.locator('#reg .scard').first().waitFor();
    for (const width of [341, 349, 360, 390, 412, 480, 560, 600, 900, 1280]) {
      await rp.setViewportSize({ width, height: 800 });
      await rp.waitForTimeout(250);
      const s = await titleRule(rp);
      const where = `registrar in a browser at ${width}px ${JSON.stringify({ title: s.title, date: s.date })}`;
      for (const w of s.wrong) problems.push(`${where}: ${w}`);
      if (width >= 360 && s.title !== 'רישום נוכחות') problems.push(`${where}: not the whole title`);
      // the date once: in the top bar, or (where the bar gave it away) under "שלום" on the register screen
      const onReg = await rp.locator('#reg .reg-date').isVisible();
      if (Number(onReg) + Number(!!s.date) !== 1) problems.push(`${where}: the date is shown ${Number(onReg) + Number(!!s.date)} times`);
      if (width >= 560 && (!s.date || onReg)) problems.push(`${where}: the date is not back in the bar`);
    }
    await reg.close();
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});
