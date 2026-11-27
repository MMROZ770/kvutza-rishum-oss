// Tasks 4.7 and 6.10 (2026-11-25) in a real browser, at a computer's width and at a phone's width: the tab "עריכות פרטים" shows who
// made every edit (by the card) and when, for an edit from the old portal also who made it there, when and the decision there, and
// filters by who (?who=); a parent's detail that is the student's own is marked there, on the card, in the card's form and in the
// students list ("פרטים חסרים"). The data is invented (seedDemo, example.test, 555), and so are the old portal's tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPerFile, login, startServer } from './helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';

const browser = browserPerFile();

async function seed(s) {
  await s.db.exec(`CREATE TABLE public.portal_changes (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, student TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL, fields JSONB NOT NULL, photo BYTEA, approved TEXT, sent TEXT, actor TEXT, previous JSONB);
    CREATE TABLE public.portal_change_decisions (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, change_id BIGINT NOT NULL, decision TEXT NOT NULL, actor TEXT NOT NULL, created TIMESTAMPTZ NOT NULL DEFAULT now());`);
  for (const [student, actor, created, fields] of [['s002', 'parent1@example.test', '2026-01-05T15:30:00.000Z', { motherEmail: 'new-mother@example.test' }],
    ['s002', 'sms:+19295551001:s002', '2026-01-07T12:00:00.000Z', { parentsExtraPhone: '929-555-1001' }], ['s006', null, '2026-01-09T09:00:00.000Z', { usPhone: '929-555-0177' }]]) {
    await s.db.query("INSERT INTO public.portal_changes (student, name, created, fields, actor) VALUES ($1, 'x', $2, $3, $4)", [student, created, JSON.stringify(fields), actor]);
  }
  await s.db.query("INSERT INTO public.portal_change_decisions (change_id, decision, actor, created) VALUES (1, 'keep', 'admin@example.test', '2026-01-06T10:00:00Z')");
  // an edit made in the portal now: the mother wrote the student's own phone as hers
  await s.db.query("UPDATE families SET mother_phone = '+1 (929) 555-1007' WHERE id = 'fam-s008'");
  await s.db.query(`INSERT INTO portal_edits (student_id, family_id, viewer, viewer_kind, relation, changes, status, actor_roles) VALUES ('s008', 'fam-s008', '3475551007', 'phone', 'parent', $1, 'applied', '{mother}')`,
    [JSON.stringify({ motherPhone: { from: null, to: '+1 (929) 555-1007' } })]);
  const res = await fetch(`${s.base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base }, body: JSON.stringify({ email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }) });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const imported = await (await fetch(`${s.base}/api/portal/legacy/import-edits`, { method: 'POST', headers: { 'content-type': 'application/json', origin: s.base, cookie }, body: '{}' })).json();
  assert.equal(imported.added, 3);
}

test('the edits tab: who and when, the old portal\'s decision, the filter by who; a parent\'s detail that is the student\'s own, at computer and phone width', { timeout: 240_000 }, async t => {
  const s = await startServer({ students: 14, t });
  await seed(s);
  const b = browser(t);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const phone = viewport.width < 600;
    const where = phone ? 'phone' : 'computer';
    const context = await b.newContext({ viewport, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await login(page, s.base);
    const rows = n => page.waitForFunction(k => document.querySelectorAll('.pt-list .pt-row').length === k, n, { timeout: 15_000 });
    const clean = async label => {
      const text = await page.locator('main').innerText();
      assert.ok(!/\bnull\b|undefined/.test(text), `${where} ${label}: no "null" on the screen`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${where} ${label}: no sideways scroll`);
      return text;
    };
    await page.goto(`${s.base}/portal/edits`);
    await rows(4);
    const text = await clean('edits');
    for (const words of ['נערכה באזור האישי הישן', 'ההחלטה באזור האישי הישן: הצוות השאיר אותה באזור האישי הישן', 'באזור האישי הישן לא הוחלט עליה', 'זהה לטלפון של התלמיד', 'parent1@example.test'])
      assert.ok(text.includes(words), `${where}: "${words}"`);
    const kept = page.locator('.pt-row', { hasText: 'new-mother@example.test' });
    assert.match(await kept.innerText(), /אב/, `${where}: who, by the card`);
    assert.match(await page.locator('.pt-row', { hasText: '+1 (929) 555-1007' }).innerText(), /אם[\s\S]*3475551007/, `${where}: the mother, and her phone`);
    // the filter by who is an address of its own, and the status links keep it
    const pick = page.getByRole('combobox', { name: 'מי ערך' });
    await pick.selectOption('student');
    await page.waitForURL(/who=student/);
    await rows(1);
    assert.match(await page.locator('.pt-row').innerText(), /תלמיד/);
    assert.match(await page.getByRole('link', { name: 'הוחלו' }).getAttribute('href'), /who=student/);
    await page.goto(`${s.base}/portal/edits?who=unknown`);
    await rows(1);
    assert.equal(await page.getByRole('combobox', { name: 'מי ערך' }).inputValue(), 'unknown');
    await clean('who=unknown');
    // the card: next to the mother's phone, and under the field in the form (also while typing)
    await page.goto(`${s.base}/student/s008`);
    await page.getByText('זהה לטלפון של התלמיד').first().waitFor({ timeout: 15_000 });
    await clean('card');
    await page.goto(`${s.base}/student/s008/details`);
    const mark = page.locator('.field', { has: page.getByLabel('טלפון האם', { exact: true }) }).getByText('זהה לטלפון של התלמיד');
    await mark.waitFor({ timeout: 15_000 });
    assert.equal(await page.locator('.field', { has: page.getByLabel('טלפון האב', { exact: true }) }).getByText('זהה לטלפון של התלמיד').count(), 0);
    await clean('form');
    // the students list: "פרטים חסרים" ← "פרטי הורה זהים לשל התלמיד" shows only that card
    await page.goto(`${s.base}/students?missing=same`);
    await page.waitForFunction(() => document.querySelectorAll('main a[href^="/student/"]').length > 0, null, { timeout: 15_000 });
    const linked = await page.evaluate(() => [...new Set([...document.querySelectorAll('main a[href^="/student/"]')].map(a => a.getAttribute('href').split('/')[2]))]);
    assert.deepEqual(linked, ['s008'], `${where}: only the card to fix`);
    assert.deepEqual(errors, [], `${where}: no errors on the page`);
    await context.close();
  }
  // the pages first, then the server (a page that still polls would meet a closed database)
  await b.close();
  await s.close();
});
