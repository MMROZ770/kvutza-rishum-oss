// Round 23, stage ת1 of the plan "נתונים בלי רשת ותזכורת לרושם" (24.11.2026), in a real browser: a registrar marks on a tablet without a
// connection, another user takes the tablet, and the registrar comes back the next day. What the device knows for his reminder
// (public/reminder-data.mjs) is right at once, offline: the seder and group he marked and did not sign, his signature saved here,
// and the reminders shown to him. A "reminder shown" goes to the server only once the server's /api/roster shows it knows the
// reminder; that server is played here by the test (its route is the site manager's, still to come). Everything is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, startServer, enroll, login, waitFor } from './helpers.mjs';

const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = iso => new Date(`${iso}T12:00:00Z`).getUTCDay();
const SHOWN = '/api/declaration/reminders/shown';

/** a tablet the admin registered, with the registrar signed in on the register screen (routes: what the test's server adds) */
async function tablet(browser, srv, routes = async () => {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await routes(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const kv = key => page.evaluate(async k => (await import('/offline.mjs')).kvGet(k), key);
  await enroll(page, srv.base);                                                   // the admin registers the tablet; his list is saved
  await page.evaluate(() => navigator.serviceWorker.ready);
  const adminRoster = await waitFor(() => kv('roster:u-admin'));
  const adminMe = await kv('me');
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }));
  await login(page, srv.base, 'registrar');
  await page.goto(srv.base + '/register');
  await page.locator('.scard').first().waitFor();
  const saved = await waitFor(() => kv('roster:u-registrar'));
  // the sign-out dropped the admin's saved list; the Android app keeps one for every account on the tablet (storeRoster)
  await page.evaluate(async r => (await import('/offline.mjs')).kvSet('roster:u-admin', r), adminRoster);
  return { context, page, errors, kv, adminMe, registrarMe: await kv('me'), saved,
    facts: userId => page.evaluate(async u => (await import('/reminder-data.mjs')).reminderFacts(u), userId),
    flush: () => page.evaluate(async () => (await import('/offline.mjs')).flushReminderShown()),
    shownRows: async () => Object.values((await kv('reminderShown'))?.rows ?? {}) };
}

test('בלי רשת: "רשם בסדר", "חתם" ו"הוצגה תזכורת" נשמרים לכל משתמש, שורדים החלפת משתמש, ונכונים למחרת', { timeout: 180_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const browser = await chromium.launch();
  try {
    // the settings as /api/roster will send them: with the date the declaration is required from (the demo's server does not
    // send it yet; without it the device decides nothing, as checked below)
    const { context, page, errors, kv, adminMe, registrarMe, saved, facts, flush, shownRows } = await tablet(browser, srv, async context => {
      await context.route('**/api/roster', async route => {
        const res = await route.fetch();
        const body = await res.json();
        body.declaration = { ...body.declaration, from: addDays(body.today, -30) };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });
    });
    const shownRequests = [];
    context.on('request', r => { if (r.url().includes(SHOWN)) shownRequests.push(r.url()); });
    const pending = async () => (await page.evaluate(async () => (await import('/offline.mjs')).queueCounts())).pending;
    /** the Android app's "who is registering" switch (window.rishumApp.useAccount), also offline */
    const switchTo = async me => {
      await Promise.all([page.waitForNavigation(), page.evaluate(m => { window.rishumApp.useAccount(m); }, me)]);
      await waitFor(async () => (await kv('me'))?.id === me.id);
    };
    const nothing = f => f.unsigned.length === 0 && f.shown.length === 0 && f.sources.length === 0;
    assert.equal(registrarMe.id, 'u-registrar');
    assert.equal(registrarMe.role, 'registrar');
    assert.equal(Object.hasOwn(saved, 'declarationReminder'), false, 'the server does not know the reminder yet');
    for (const g of ['friedman', 'arshinov']) assert.equal(saved.declaration.required[g], true, `a declaration is required in ${g} (the demo's settings)`);

    // a coming day of the saved week with נגלה בוקר, during the seder, without a connection
    let day = addDays(saved.today, 1);
    while (weekday(day) > 4) day = addDays(day, 1);
    const next = addDays(day, 1);
    // the clock is set on an empty page, then the screen opens again: set on the open screen, Playwright's clock reads 1970 for a
    // moment while it installs, and a late /api/me (verifyMe) kept "session:until" by it, so the next start showed the sign-in page.
    // The later changes of the clock (the next day, 8 days later) find it installed already: they move it at once.
    await context.setOffline(true);
    await page.goto('about:blank');
    await page.clock.setFixedTime(new Date(`${day}T17:00:00Z`));
    await page.goto(srv.base + '/register');
    await page.locator('.scard').first().waitFor();
    const cards = page.locator('.scard:not([disabled])');
    const ids = [];
    for (let i = 0; i < 3; i++) { ids.push(await cards.nth(i).getAttribute('data-id')); await cards.nth(i).click(); }
    await waitFor(async () => (await pending()) === 3);
    // one more student marked present by mistake and cleared: he does not count
    const extra = saved.students.find(s => !ids.includes(s.id) && ['friedman', 'arshinov'].includes(s.groupId));
    for (const status of ['present', 'clear']) {
      await page.evaluate(async m => (await import('/offline.mjs')).recordMark(m), { userId: 'u-registrar', sessionId: registrarMe.sessionId, studentId: extra.id, sederId: 'nb', date: day, status });
    }
    await waitFor(async () => (await pending()) === 5);
    const groupOf = new Map(saved.students.map(s => [s.id, s.groupId]));
    const expected = {};
    for (const id of ids) expected[groupOf.get(id)] = (expected[groupOf.get(id)] ?? 0) + 1;
    const groupsMarked = new Set([...Object.keys(expected), extra.groupId]);
    // one small value for the user and the day (a tap rewrites only its own)
    const activity = await waitFor(async () => {
      const a = await kv(`regActivity:u-registrar:${day}`);
      return Object.keys(a?.rows ?? {}).length === groupsMarked.size && a.rows[`nb|${extra.groupId}`]?.students[extra.id]?.status === 'clear' && a;
    });
    for (const row of Object.values(activity.rows)) {
      assert.equal(row.userId, 'u-registrar');
      assert.equal(row.date, day);
      assert.equal(row.sederId, 'nb');
      assert.equal(row.marks, expected[row.groupId] ?? 0);
      assert.equal(Object.hasOwn(row, 'required'), false, 'the requirement is worked out when read, from the latest settings');
      assert.ok(row.firstAt <= row.lastAt && row.lastAt.startsWith(day));
    }

    // another user takes the tablet, offline, and marks one student
    await switchTo(adminMe);
    await page.locator('.scard').first().waitFor();
    await page.locator('.scard:not([disabled]):not(.present):not(.late):not(.absent)').first().click();
    await waitFor(async () => (await pending()) === 6);
    await waitFor(async () => Object.values((await kv(`regActivity:u-admin:${day}`))?.rows ?? {}).reduce((n, r) => n + r.marks, 0) === 1);

    // the next day: the registrar comes back, still offline. His facts are there at once, and nobody else's are his.
    await page.clock.setFixedTime(new Date(`${next}T14:00:00Z`));
    await switchTo(registrarMe);
    const mine = await facts('u-registrar');
    assert.equal(mine.today, next);
    assert.deepEqual(mine.unsigned.map(r => [r.userId, r.date, r.sederId, r.groupId, r.marks, r.source]).sort(),
      Object.entries(expected).map(([g, n]) => ['u-registrar', day, 'nb', g, n, 'device']).sort());
    assert.deepEqual(mine.shown, []);
    assert.deepEqual(mine.counts, { today: false, week: 0, weekStart: addDays(next, -weekday(next)) });
    assert.deepEqual(mine.sources, ['device']);
    // the admin's mark stays his own, and nobody gets another user's facts (he is not signed in, and not a registrar either)
    assert.ok(nothing(await facts('u-admin')));
    // without the date the declaration is required from (what /api/roster sends today), the device does not decide
    const withDate = await kv('roster:u-registrar');
    const { from, ...noDate } = withDate.declaration;
    await page.evaluate(async r => (await import('/offline.mjs')).kvSet('roster:u-registrar', r), { ...withDate, declaration: noDate });
    assert.deepEqual((await facts('u-registrar')).unsigned, []);
    await page.evaluate(async r => (await import('/offline.mjs')).kvSet('roster:u-registrar', r), withDate);

    // the reminder is shown to him: kept here at once, offline
    const shown = await page.evaluate(async () => (await import('/reminder-data.mjs')).recordReminderShown('u-registrar'));
    assert.equal(shown.date, next);
    assert.equal(shown.userId, 'u-registrar');
    assert.match(shown.id, /^[0-9a-f-]{36}$/);
    assert.ok(shown.deviceId, 'the tablet\'s id');
    const afterShown = await facts('u-registrar');
    assert.deepEqual(afterShown.shown.map(x => x.id), [shown.id]);
    assert.deepEqual([afterShown.counts.today, afterShown.counts.week], [true, 1]);

    // he signs one group, offline (the call the declaration screen makes before sending): that group is no longer "unsigned"
    const [firstGroup] = Object.keys(expected);
    await page.evaluate(async ([d, g]) => (await import('/reminder-data.mjs')).recordSigned('u-registrar', { sederId: 'nb', date: d, groupId: g, clientKey: 'k-test-1', registrar: 'x', signature: 'data:image/png;base64,AAAA' }), [day, firstGroup]);
    const signedRows = Object.values((await kv('regSigned')).rows);
    assert.equal(signedRows.length, 1);
    assert.deepEqual(Object.keys(signedRows[0]).sort(), ['clientKey', 'date', 'deviceId', 'groupId', 'sederId', 'signedAt', 'userId'], 'the signature\'s image is not kept here');
    assert.deepEqual((await facts('u-registrar')).unsigned.map(r => r.groupId).sort(), Object.keys(expected).slice(1).sort());

    // the admin takes the tablet again: the registrar's facts are not given to him (nor are any to a non-registrar), and they stay
    await switchTo(adminMe);
    assert.ok(nothing(await facts('u-registrar')));
    assert.ok(nothing(await facts('u-admin')));
    await switchTo(registrarMe);
    const back = await facts('u-registrar');
    assert.deepEqual(back.shown.map(x => x.id), [shown.id]);
    assert.equal(back.unsigned.length, Object.keys(expected).length - 1);

    // 8 days later nothing of it counts, and the next write drops it from the device
    await page.clock.setFixedTime(new Date(`${addDays(next, 8)}T14:00:00Z`));
    const late = await facts('u-registrar');
    assert.deepEqual([late.unsigned, late.shown], [[], []]);
    const fresh = await page.evaluate(async () => (await import('/reminder-data.mjs')).recordReminderShown('u-registrar'));
    assert.deepEqual((await shownRows()).map(r => r.id), [fresh.id]);
    // the first mark of a new day drops the days past the 8, of every user (once a day, not on every tap)
    await page.evaluate(async m => (await import('/offline.mjs')).recordMark(m), { userId: 'u-registrar', sessionId: registrarMe.sessionId, studentId: ids[0], sederId: 'nb', date: addDays(next, 8), status: 'present' });
    await waitFor(async () => (await kv(`regActivity:u-registrar:${addDays(next, 8)}`)) && !(await kv(`regActivity:u-registrar:${day}`)) && !(await kv(`regActivity:u-admin:${day}`)));
    assert.deepEqual(errors, []);

    // back online, with a server that does not know the reminder: nothing is sent, the showing waits
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    assert.equal(await flush(), 0);
    await new Promise(r => setTimeout(r, 1500));
    assert.deepEqual(shownRequests, []);
    assert.equal((await shownRows())[0].sent, false);
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('שרת שמכיר את התזכורת: "הוצגה" נשלחת פעם אחת, של המשתמש המחובר בלבד, והעובדות מהשרת מצטרפות', { timeout: 180_000 }, async () => {
  const srv = await startServer({ students: 24 });
  const browser = await chromium.launch();
  try {
    // the server to come: /api/roster carries declarationReminder, and the route takes the showings (404 first: a server that
    // has the field but not the route yet)
    let answer = 404;
    const posted = [];
    const { page, errors, kv, saved, facts, flush, shownRows } = await tablet(browser, srv, async context => {
      await context.route('**/api/roster', async route => {
        const res = await route.fetch();
        const body = await res.json();
        const yesterday = addDays(body.today, -1);
        body.declarationReminder = {
          unsigned: [{ userId: 'u-registrar', date: yesterday, sederId: 'nb', groupId: 'friedman', marks: 5 }, { userId: 'u-registrar', date: yesterday, sederId: 'na', groupId: 'arshinov', marks: 2 }],
          shown: [{ id: 'srv-shown-1', userId: 'u-registrar', date: yesterday, at: `${yesterday}T15:00:00.000Z`, deviceId: 'another-tablet' }],
        };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });
      await context.route(`**${SHOWN}`, async route => {
        posted.push(route.request().postDataJSON());
        await route.fulfill({ status: answer, contentType: 'application/json', body: answer === 200 ? '{"ok":true}' : '{"error":"x"}' });
      });
    });
    const roster = await waitFor(async () => { const r = await kv('roster:u-registrar'); return r?.declarationReminder && r; });
    const yesterday = addDays(saved.today, -1);
    assert.equal(roster.today, saved.today);

    // the server's facts, before anything happened on this device
    const first = await facts('u-registrar');
    assert.deepEqual(first.sources, ['device', 'server']);
    assert.deepEqual(first.unsigned.map(r => [r.date, r.sederId, r.groupId, r.marks, r.source]), [[yesterday, 'na', 'arshinov', 2, 'server'], [yesterday, 'nb', 'friedman', 5, 'server']]);
    assert.deepEqual(first.shown.map(x => x.id), ['srv-shown-1']);
    assert.deepEqual([first.counts.today, first.counts.week], [false, weekday(first.today) === 0 ? 0 : 1]);

    // a declaration signed here and not sent yet beats the server's "unsigned" for it
    await page.evaluate(async d => (await import('/reminder-data.mjs')).recordSigned('u-registrar', { sederId: 'nb', date: d, groupId: 'friedman' }), yesterday);
    assert.deepEqual((await facts('u-registrar')).unsigned.map(r => r.sederId), ['na']);

    // shown now: kept, and tried at once. The server answers 404: nothing more is tried for a while.
    const shown = await page.evaluate(async () => (await import('/reminder-data.mjs')).recordReminderShown('u-registrar'));
    await waitFor(async () => (await kv('reminderShownRetryAt')) > Date.now());
    assert.equal(posted.length, 1);
    assert.equal(await flush(), 0);
    assert.equal(posted.length, 1);
    assert.equal((await shownRows())[0].sent, false);

    // another user's showing waits for his own sign-in (the cookie is the registrar's); the route is there now
    await page.evaluate(async () => (await import('/offline.mjs')).addReminderShown('u-admin'));
    await page.evaluate(async () => (await import('/offline.mjs')).kvDel('reminderShownRetryAt'));
    answer = 200;
    await flush();                  // (the screen's own sync may have sent it a moment before: the same single request)
    await waitFor(() => posted.length === 2);
    assert.deepEqual(posted[1].items, [{ id: shown.id, userId: 'u-registrar', date: shown.date, at: shown.at, deviceId: shown.deviceId }]);
    const rows = await shownRows();
    assert.equal(rows.find(r => r.id === shown.id).sent, true);
    assert.equal(rows.find(r => r.userId === 'u-admin').sent, false);
    assert.equal(await flush(), 0, 'sent once');
    assert.equal(posted.length, 2);
    const joined = await facts('u-registrar');
    assert.deepEqual(joined.shown.map(x => x.id), ['srv-shown-1', shown.id]);
    assert.deepEqual([joined.counts.today, joined.counts.week], [true, weekday(joined.today) === 0 ? 1 : 2]);

    // a showing the server refuses (another 4xx) stays here, counted, and is not sent again
    answer = 400;
    const refused = await page.evaluate(async () => (await import('/offline.mjs')).addReminderShown('u-registrar'));
    assert.equal(await flush(), 0);
    assert.equal(posted.length, 3);
    assert.equal((await shownRows()).find(r => r.id === refused.id).refused, true);
    assert.equal(await flush(), 0);
    assert.equal(posted.length, 3);
    assert.ok((await facts('u-registrar')).shown.some(x => x.id === refused.id));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});
