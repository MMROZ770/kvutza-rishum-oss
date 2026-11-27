// Round 12, admissions, part B: the public site (talmidim.school.example).
// The happy path (code → draft → upload → submit → an applicant exists), resume by a link, completion after sending, the second-form
// prevention, recommenders by invitation, and every security rule of the public host as a negative test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, solveBot } from './adm-helpers.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { ensureDefaultForms } from '../src/adm-default-forms.mjs';
import { cleanDefinition, inputItems, isVisible } from '../public/adm-form-core.mjs';
import { createApplicant } from '../src/adm-core.mjs';
import { sha256, newId } from '../src/security.mjs';

const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(80, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(80, 3)]);
const PDF = Buffer.from('%PDF-1.4\n% an invented file for the tests\n');
const dataUrl = (bytes, mime = 'image/jpeg') => `data:${mime};base64,${bytes.toString('base64')}`;

/** A small form of our own, so the rules are tested on known questions (the default forms belong to part A and change). */
const FORM = {
  intro: { title: 'טופס בדיקה', text: 'פתיחה' }, done: { title: 'התקבל', text: 'תודה רבה' },
  items: [
    { id: 's1', type: 'section', label: 'פרטים' },
    { id: 'first', type: 'text', label: 'שם פרטי', required: true, role: 'firstName' },
    { id: 'last', type: 'text', label: 'שם משפחה', required: true, role: 'lastName' },
    { id: 'birth', type: 'date', label: 'תאריך לידה', required: true, role: 'birthDate' },
    { id: 'phone', type: 'phone', label: 'טלפון', role: 'phone' },
    { id: 'dad', type: 'email', label: 'מייל של האב', role: 'fatherEmail' },
    { id: 's2', type: 'section', label: 'שאלות' },
    { id: 'smart', type: 'choice', label: 'סמרטפון?', required: true, options: [{ id: 'yes', label: 'כן' }, { id: 'no', label: 'לא' }] },
    { id: 'which', type: 'longtext', label: 'איזה', required: true, showIf: { item: 'smart', op: 'is', value: ['yes'] } },
    { id: 'city', type: 'text', label: 'עיר' },
    { id: 'pic', type: 'photo', label: 'תמונה', role: 'photo' },
    { id: 'docs', type: 'file', label: 'מסמכים', accept: 'pdf', maxFiles: 2 },
    { id: 'hidden', type: 'longtext', label: 'שאלה כבויה', off: true },
    { id: 'secret', type: 'longtext', label: 'שאלה רגישה', sensitive: true },
  ],
};
const GOOD = { first: 'מנחם', last: 'בדיקה', birth: '2008-03-14', phone: '(929) 555-0142', dad: 'abba@example.test', smart: 'no' };

async function addForm(db, { id = 'bdika', kind = 'applicant', slug = id, title = 'טופס בדיקה', definition = FORM, settings = { verify: 'start', editAfter: 'missing' }, open = true, publish = true } = {}) {
  const def = cleanDefinition(definition);
  await db.query('INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, is_open, settings) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [id, kind, slug, title, JSON.stringify(def), publish ? JSON.stringify(def) : null, publish ? 1 : 0, open, JSON.stringify(settings)]);
  if (publish) await db.query('INSERT INTO adm_form_versions (form_id, version, definition) VALUES ($1, 1, $2)', [id, JSON.stringify(def)]);
}

/** A visitor who verified a phone or an e-mail by code: returns his cookie jar */
async function visitor(t, kind, value, channel = kind === 'email' ? 'email' : 'sms') {
  const jar = t.pubJar();
  const sent = await t.pub('POST', '/api/apply/code/request', { kind, value, channel }, { jar });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.match(sent.body.demoCode, /^\d{6}$/);
  const ok = await t.pub('POST', '/api/apply/code/verify', { kind, value, code: sent.body.demoCode }, { jar });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(jar.cookie, 'a session cookie was set');
  return jar;
}

/** Valid answers for any definition, by item type (so the test keeps working when part A changes the default questions) */
function fill(def, overrides = {}) {
  const out = {};
  for (const item of inputItems(def)) {
    const first = list => list?.[0]?.id;
    out[item.id] = { text: 'בדיקה', longtext: 'תשובה ארוכה לבדיקה', number: item.min ?? 1, choice: first(item.options), select: first(item.options), multi: [first(item.options)],
      grid: Object.fromEntries((item.rows ?? []).map(r => [r.id, first(item.scale)])), date: item.role === 'birthDate' ? '2008-03-14' : '2026-01-01',
      phone: '+19295550177', email: 'someone@example.test', consent: true }[item.type];
  }
  Object.assign(out, overrides);
  for (const item of inputItems(def)) if (!isVisible(item, out, def)) delete out[item.id];
  return out;
}

/** The question ids of a definition by their role (so the tests do not depend on the ids part A chose) */
const roleIds = def => Object.fromEntries(def.items.filter(i => i.role).map(i => [i.role, i.id]));
const byRole = (def, values) => Object.fromEntries(Object.entries(values).filter(([role]) => roleIds(def)[role]).map(([role, v]) => [roleIds(def)[role], v]));

test('public host: only the site, its files and /api/apply answer there; nothing of it answers on the staff host', async () => {
  const t = await admApp();
  try {
    await ensureDefaultForms(t.db, { publish: true });
    for (const p of ['/', '/rishum', '/hamlatza', '/sheli', '/c']) {
      const r = await t.pub('GET', p);
      assert.equal(r.status, 200, p);
      assert.match(r.type, /text\/html/);
      assert.equal(r.headers['cache-control'], 'no-store', `the shell is never stored (${p})`);
      assert.match(r.body.toString('utf8'), /\/site\/app\.mjs/);
      assert.doesNotMatch(r.body.toString('utf8'), /style=|<script>(?!<)/, 'no inline style or script in the shell');
    }
    for (const p of ['/site/app.mjs', '/site/style.css', '/site/form-render.mjs', '/hebrew.mjs', '/phones.mjs', '/adm-form-core.mjs', '/logo-160.png', '/hebrew.woff2', '/latin.woff2', '/favicon.png']) {
      assert.equal((await t.pub('GET', p)).status, 200, p);
    }
    // nothing else: no staff shell, no staff files, no staff API, no connectors, no traversal out of the site folder
    for (const p of ['/app.mjs', '/sw.js', '/ui.mjs', '/index.html', '/app.css', '/admissions.css', '/manifest.webmanifest', '/screens/admissions.mjs', '/adm-shared.mjs', '/api/me', '/api/health', '/api/time',
      '/api/login/options', '/api/admissions/me', '/api/admissions/list', '/api/students', '/mcp', '/oauth/authorize', '/.well-known/oauth-authorization-server', '/api/wa/webhook',
      '/site/index.html', '/site/../../src/main.mjs', '/site/%2e%2e/%2e%2e/package.json', '/site/..%5c..%5cpackage.json', '/package.json', '/api/apply', '/api/apply/nothing', '/students', '/admissions/forms', '/nope']) {
      const r = await t.pub('GET', p);
      assert.equal(r.status, 404, `public host answered ${p} with ${r.status}`);
      if (r.type.includes('html')) assert.doesNotMatch(r.body.toString('utf8'), /app\.mjs"|sw\.js/, `${p} must not be an app shell`);
    }
    for (const [p, body] of [['/api/login/password', { username: 'admin@example.test', password: 'x' }], ['/api/login/code/request', { email: 'admin@example.test' }], ['/api/admissions/settings', { settings: {} }], ['/mcp', {}]]) {
      assert.equal((await t.pub('POST', p, body)).status, 404, `POST ${p}`);
    }
    const site = await t.pub('GET', '/api/apply/site');
    assert.equal(site.status, 200);
    assert.equal(site.headers['cache-control'], 'no-store');
    assert.deepEqual(site.body.forms.map(f => f.slug).sort(), ['hamlatza', 'rishum']);
    assert.equal(site.body.session, null);
    assert.equal(site.body.demo, true);
    assert.deepEqual(Object.keys(site.body.channels).sort(), ['email', 'sms', 'smsIsrael', 'whatsapp']);
    // the staff host knows none of this
    await t.login('admin');
    for (const p of ['/api/apply/site', '/api/apply/mine', '/api/apply/form?slug=rishum', '/site/app.mjs', '/site/style.css']) assert.equal((await t.call('GET', p)).status, 404, `staff host answered ${p}`);
    for (const p of ['/api/apply/code/request', '/api/apply/draft', '/api/apply/submit', '/api/apply/open']) assert.equal((await t.call('POST', p, { kind: 'email', value: 'a@example.test' })).status, 404, `staff host answered POST ${p}`);
    // a form that is switched off in the definition is not sent to the public, and the definition of an unpublished form is not served
    await addForm(t.db, { id: 'draft-only', publish: false });
    const unpublished = await t.pub('GET', '/api/apply/form?slug=draft-only');
    assert.equal(unpublished.status, 404);
    assert.equal(unpublished.body.notPublished, true);
    assert.equal(unpublished.body.definition, undefined);
    await addForm(t.db);
    const form = await t.pub('GET', '/api/apply/form?slug=bdika');
    assert.equal(form.status, 200);
    assert.ok(!form.body.definition.items.some(i => i.id === 'hidden'), 'a question that is switched off stays on the server');
    assert.ok(form.body.definition.items.every(i => i.sensitive === undefined && i.off === undefined));
    assert.deepEqual(form.body.settings, { verify: 'start', channels: ['sms', 'whatsapp', 'email'], editAfter: 'missing', closedText: '' });
    assert.equal((await t.pub('GET', '/api/apply/form?slug=no-such-form')).status, 404);
    assert.equal((await t.pub('GET', '/api/apply/form')).status, 404);
  } finally { await t.close(); }
});

test('happy path on the default applicant form: code → draft → autosave → photo → submit → an applicant exists; a second form is not opened', async () => {
  const t = await admApp();
  try {
    await ensureDefaultForms(t.db, { publish: true });
    const def = (await t.pub('GET', '/api/apply/form?slug=rishum')).body.definition;
    const jar = await visitor(t, 'email', 'Abba.Test@Example.TEST ');
    assert.match(jar.cookie, /^talmidim=/);
    const site = await t.pub('GET', '/api/apply/site', null, { jar });
    assert.deepEqual(site.body.session, { kind: 'email', masked: 'ab…@example.test' });

    const started = await t.pub('POST', '/api/apply/draft', { slug: 'rishum' }, { jar });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.match(started.body.id, /^sub-/);
    assert.equal(started.body.resumed, false);
    const id = started.body.id;
    // a partial save: nothing is an error yet, required questions are listed as missing
    const ids = roleIds(def);
    const partial = await t.pub('POST', '/api/apply/draft', { id, answers: byRole(def, { firstName: ' ישראל ', lastName: 'בדיקה' }) }, { jar });
    assert.equal(partial.status, 200);
    assert.deepEqual(partial.body.errors, {});
    assert.ok(partial.body.missing.length > 3);
    // a bad value is reported for its question and the rest is kept
    const bad = await t.pub('POST', '/api/apply/draft', { id, answers: byRole(def, { firstName: 'ישראל', lastName: 'בדיקה', fatherEmail: 'not-an-email' }) }, { jar });
    assert.ok(bad.body.errors[ids.fatherEmail]);
    // submitting a half-filled form is refused, question by question, and it stays a draft
    const early = await t.pub('POST', '/api/apply/submit', { id, answers: byRole(def, { firstName: 'ישראל', lastName: 'בדיקה' }) }, { jar });
    assert.equal(early.status, 400);
    assert.ok(Object.keys(early.body.errors).length > 3);
    assert.equal((await t.db.query('SELECT status FROM adm_submissions WHERE id = $1', [id])).rows[0].status, 'draft');

    const answers = fill(def, byRole(def, { firstName: 'ישראל', lastName: 'בדיקה', fatherEmail: 'abba.test@example.test' }));
    for (const item of def.items.filter(i => i.type === 'photo')) {
      const up = await t.pub('POST', '/api/apply/upload', { id, itemId: item.id, filename: 'תמונה.jpg', dataUrl: dataUrl(JPEG) }, { jar });
      assert.equal(up.status, 200, JSON.stringify(up.body));
      assert.equal(up.body.file.mime, 'image/jpeg');
      answers[item.id] = up.body.value;
      const got = await t.pub('GET', `/api/apply/file?id=${up.body.file.id}`, null, { jar });
      assert.equal(got.status, 200);
      assert.equal(got.type, 'image/jpeg');
      assert.ok(Buffer.compare(got.body, JPEG) === 0);
      assert.equal(got.headers['cache-control'], 'private, no-store');
    }
    const saved = await t.pub('POST', '/api/apply/draft', { id, answers }, { jar });
    assert.deepEqual(saved.body.errors, {});
    assert.deepEqual(saved.body.missing, []);
    // the same contact asks for the form again (a refresh, another device): the same draft comes back with its answers, never a second one
    const again = await t.pub('POST', '/api/apply/draft', { slug: 'rishum', answers: byRole(def, { firstName: 'אחר' }) }, { jar });
    assert.equal(again.body.id, id);
    assert.equal(again.body.resumed, true);
    assert.equal(again.body.answers[ids.firstName], 'ישראל', 'a resumed draft is not overwritten by what the new page sent');

    const done = await t.pub('POST', '/api/apply/submit', { id, answers }, { jar });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.ok, true);
    assert.ok(done.body.done.title);
    const row = (await t.db.query('SELECT * FROM adm_submissions WHERE id = $1', [id])).rows[0];
    assert.equal(row.status, 'submitted');
    assert.ok(row.submitted_at);
    assert.ok(row.applicant_id, 'the submission was linked to an applicant through ctx.match.linkSubmission');
    assert.ok(row.contacts.some(c => c.kind === 'email' && c.value === 'abba.test@example.test' && c.verifiedAt));
    const applicant = (await t.db.query('SELECT * FROM adm_applicants WHERE id = $1', [row.applicant_id])).rows[0];
    assert.equal(applicant.first_name, 'ישראל');
    assert.equal(applicant.last_name, 'בדיקה');
    assert.ok(applicant.photo_file, 'the uploaded photo became the applicant photo');
    assert.ok(!applicant.missing.includes('contact'), 'a verified contact exists');
    // a double click on "send": the same answer, still one form
    const twice = await t.pub('POST', '/api/apply/submit', { id, answers }, { jar });
    assert.equal(twice.status, 200);
    assert.equal(twice.body.repeated, true);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_submissions WHERE status = 'submitted'")).rows[0].n, 1);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_applicants')).rows[0].n, 1);

    // the second-form prevention: this contact already sent this form, so he is led to it
    const second = await t.pub('POST', '/api/apply/draft', { slug: 'rishum', answers: byRole(def, { firstName: 'שוב' }) }, { jar });
    assert.equal(second.status, 200);
    assert.deepEqual(Object.keys(second.body), ['already']);
    assert.equal(second.body.already.id, id);
    assert.equal(second.body.already.name, 'בדיקה ישראל');
    assert.equal((await t.pub('POST', '/api/apply/draft', { id, answers: byRole(def, { firstName: 'שינוי' }) }, { jar })).body.already.id, id, 'a sent form is not saved as a draft again');
    // the same contact after signing in again from another device: still led to the form he sent
    const later = await visitor(t, 'email', 'abba.test@example.test');
    assert.equal((await t.pub('POST', '/api/apply/draft', { slug: 'rishum' }, { jar: later })).body.already.id, id);
    // a brother with the same parent's address: only on an explicit request
    const brother = await t.pub('POST', '/api/apply/draft', { slug: 'rishum', another: true, answers: byRole(def, { firstName: 'שלום', lastName: 'בדיקה' }) }, { jar });
    assert.notEqual(brother.body.id, id);
    assert.equal(brother.body.resumed, false);

    // "my area": what was received and what is missing, nothing internal
    await t.db.query("UPDATE adm_applicants SET grade = 'א', grade_note = 'הערה פנימית', note = 'הערה פנימית', decision = 'accepted' WHERE id = $1", [row.applicant_id]);
    const mine = await t.pub('GET', '/api/apply/mine', null, { jar });
    assert.equal(mine.status, 200);
    assert.equal(mine.headers['cache-control'], 'no-store');
    const sent = mine.body.items.find(i => i.id === id);
    assert.equal(sent.status, 'submitted');
    assert.equal(sent.file.recommendation, false);
    assert.equal(sent.file.verified, true);
    assert.equal(sent.file.photo, true);
    assert.equal(sent.file.decision, undefined, 'the decision is hidden unless the setting allows it');
    assert.doesNotMatch(JSON.stringify(mine.body), /הערה פנימית|grade/);
    assert.ok(mine.body.items.some(i => i.id === brother.body.id && i.status === 'draft'));
    await t.login('admin');
    await t.call('POST', '/api/admissions/settings', { settings: { showDecisionToApplicant: true } });
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar })).body.items.find(i => i.id === id).file.decision.key, 'accepted');
    await t.call('POST', '/api/admissions/settings', { settings: { showStatusToApplicant: false } });
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar })).body.items.find(i => i.id === id).file, undefined);

    // the form he sent, as he sees it
    const view = await t.pub('GET', `/api/apply/submission?id=${id}`, null, { jar });
    assert.equal(view.status, 200);
    assert.equal(view.body.answers[ids.firstName], 'ישראל');
    assert.equal(view.body.status, 'submitted');
    assert.ok(view.body.definition.items.length > 10);
    // a message to the hanhala from his area
    assert.equal((await t.pub('POST', '/api/apply/message', { id, text: 'שלום, מתי תהיה תשובה?' }, { jar })).status, 200);
    assert.equal((await t.pub('POST', '/api/apply/message', { id, text: 'א'.repeat(2001) }, { jar })).status, 400);
    assert.equal((await t.pub('POST', '/api/apply/message', { id, text: '  ' }, { jar })).status, 400);
    assert.equal((await t.pub('POST', '/api/apply/message', { id: brother.body.id, text: 'שאלה' }, { jar })).status, 409, 'a draft has no file to write about yet');
    // signing out ends the session on the server
    const out = await t.pub('POST', '/api/apply/logout', null, { jar: later });
    assert.equal(out.status, 200);
    assert.equal(later.cookie, undefined);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_sessions')).rows[0].n, 1);
  } finally { await t.close(); }
});

test('codes: hashed, ten minutes, five attempts, used once, the same answer for everyone, limits per target and a daily SMS cap', async () => {
  const clock = { t: Date.parse('2026-11-20T15:00:00Z') };
  const sentCodes = [];
  const t = await admApp({ now: () => new Date(clock.t), admissionCode: async (target, channel, code) => { sentCodes.push({ target, channel, code }); } });
  try {
    await addForm(t.db);
    const ask = (kind, value, extra = {}) => t.pub('POST', '/api/apply/code/request', { kind, value, ...extra });
    const check = (kind, value, code, jar = t.pubJar()) => t.pub('POST', '/api/apply/code/verify', { kind, value, code }, { jar });
    // any valid number or address gets the same answer: nothing tells whether it is known
    const a = await ask('phone', '929-555-0101', { channel: 'sms' });
    const b = await ask('email', 'nobody.at.all@example.test');
    // round 22: a phone's answer says how the code went (via), by the number and the WhatsApp codes switch only
    assert.deepEqual(Object.keys(a.body).sort(), ['demoCode', 'sent', 'via']);
    assert.deepEqual(a.body.via, ['sms']);
    assert.deepEqual(Object.keys(b.body).sort(), ['demoCode', 'sent']);
    assert.equal(a.headers['cache-control'], 'no-store');
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(sentCodes.map(s => [s.channel, s.target.phone ?? s.target.email]), [['sms', '+19295550101'], ['email', 'nobody.at.all@example.test']]);
    // only the hash is stored, and the session key is stored hashed too
    const rows = (await t.db.query('SELECT * FROM adm_codes ORDER BY id')).rows;
    assert.equal(rows.length, 2);
    assert.ok(rows.every(r => /^[0-9a-f]{64}$/.test(r.code_hash)));
    assert.ok(!JSON.stringify(rows).includes(a.body.demoCode));
    assert.equal(new Date(rows[0].expires_at).getTime(), clock.t + 10 * 60_000);
    // invalid values are refused before anything is sent
    assert.equal((await ask('phone', '12345')).status, 400);
    assert.equal((await ask('email', 'not an email')).status, 400);
    assert.equal((await ask('passport', '123')).status, 400);
    assert.equal((await ask('email', 'x@example.test', { channel: 'sms' })).status, 400);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_codes')).rows[0].n, 2);

    // a wrong code, then the right one; a code works once
    assert.equal((await check('phone', '+19295550101', '000000')).status, 401);
    const jar = t.pubJar();
    const ok = await check('phone', '(929) 555 0101', a.body.demoCode, jar);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.mine.items, []);
    assert.match(ok.headers['set-cookie'][0], /^talmidim=[\w-]{40,}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax$/);
    const key = jar.cookie.split('=')[1];
    const session = (await t.db.query('SELECT * FROM adm_sessions')).rows[0];
    assert.equal(session.key_hash, sha256(key));
    assert.notEqual(session.key_hash, key);
    assert.equal(session.contact_value, '+19295550101');
    assert.equal((await check('phone', '+19295550101', a.body.demoCode)).status, 401, 'a used code does not work again');
    // the code of one target does not open another
    assert.equal((await check('email', 'someone.else@example.test', b.body.demoCode)).status, 401);
    // expired: ten minutes and a second
    clock.t += 10 * 60_000 + 1000;
    assert.equal((await check('email', 'nobody.at.all@example.test', b.body.demoCode)).status, 401, 'an expired code');
    // five wrong attempts burn the code: the sixth attempt fails even with the right code
    const c = await ask('email', 'six@example.test');
    for (let i = 0; i < 5; i++) assert.equal((await check('email', 'six@example.test', '111111')).status, 401);
    const sixth = await check('email', 'six@example.test', c.body.demoCode);
    assert.equal(sixth.status, 401, 'the sixth attempt');
    assert.equal((await t.db.query("SELECT attempts, used_at FROM adm_codes WHERE target = 'six@example.test'")).rows[0].attempts, 5);
    // and more wrong attempts on that target are slowed down
    const slowed = await check('email', 'six@example.test', '222222');
    assert.equal(slowed.status, 429);
    assert.ok(Number(slowed.headers['retry-after']) > 0);
    assert.match(slowed.body.code, /^E429-/);

    // rate limit per target: four requests in a quarter of an hour
    for (let i = 0; i < 4; i++) assert.equal((await ask('email', 'many@example.test')).status, 200);
    const fifth = await ask('email', 'many@example.test');
    assert.equal(fifth.status, 429);
    assert.ok(fifth.body.retryAfter > 0);
    assert.equal((await ask('email', 'other@example.test')).status, 200, 'another target is not affected');
    // the daily cap of SMS over all targets (kept in the database)
    await t.login('admin');
    await t.call('POST', '/api/admissions/settings', { settings: { smsDailyCap: 3 } });
    assert.equal((await ask('phone', '+19295550102', { channel: 'sms' })).status, 200);
    assert.equal((await ask('phone', '+19295550103', { channel: 'sms' })).status, 200);
    const capped = await ask('phone', '+19295550104', { channel: 'sms' });
    assert.equal(capped.status, 429, 'the third SMS of the day (after the first one above) reaches the cap of 3');
    // round 22: with "קודי אימות גם בוואטסאפ" on, the cap stops only the SMS: the code still goes by WhatsApp
    await t.db.query("INSERT INTO settings (key, value) VALUES ('whatsapp_codes', 'true')");
    const viaWa = await ask('phone', '+19295550104', { channel: 'auto' });
    assert.deepEqual([viaWa.status, viaWa.body.via], [200, ['whatsapp']], 'the other channels still work');
    await t.db.query("DELETE FROM settings WHERE key = 'whatsapp_codes'");
    assert.equal((await ask('email', 'still@example.test')).status, 200);
    clock.t += 24 * 60 * 60_000 + 1000;
    assert.equal((await ask('phone', '+19295550105', { channel: 'sms' })).status, 200, 'a day later the cap is free again');
  } finally { await t.close(); }
});

test('open to staff only (the setting publicSite): a code goes only to an active staff member; anyone else, and an older session, is told the site is not open yet', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    await t.db.query("UPDATE users SET phone = '+19295550177', extra_emails = ARRAY['second.address@example.test'] WHERE email = $1", [DEMO_USERS.admin.email]);
    const ask = (kind, value) => t.pub('POST', '/api/apply/code/request', { kind, value });
    // an applicant signs in while the site is open (the demo starts open)
    const jar = t.pubJar();
    const code = (await ask('email', 'applicant.one@example.test')).body.demoCode;
    assert.equal((await t.pub('POST', '/api/apply/code/verify', { kind: 'email', value: 'applicant.one@example.test', code }, { jar })).status, 200);
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar })).status, 200);
    // staff only
    await t.login('admin');
    const set = await t.call('POST', '/api/admissions/settings', { settings: { publicSite: 'staff' } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal((await t.call('GET', '/api/admissions/me')).body.settings.publicSite, 'staff');
    assert.equal((await t.pub('GET', '/api/apply/site')).body.staffOnly, true);
    const no = await ask('email', 'applicant.two@example.test');
    assert.equal(no.status, 403);
    assert.equal(no.body.staffOnly, true);
    assert.equal((await ask('phone', '929-555-0102')).status, 403);
    assert.equal((await ask('email', DEMO_USERS.admin.email.toUpperCase())).status, 200, 'the email of a staff member');
    assert.equal((await ask('phone', '(929) 555-0177')).status, 200, 'the phone of a staff member');
    assert.equal((await ask('email', 'second.address@example.test')).status, 200, 'an extra address of a staff member');
    const old = await t.pub('GET', '/api/apply/mine', null, { jar });
    assert.equal(old.status, 403, 'the older session of the applicant reaches nothing now');
    // open again: everyone
    await t.call('POST', '/api/admissions/settings', { settings: { publicSite: 'open' } });
    assert.equal((await ask('email', 'applicant.two@example.test')).status, 200);
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar })).status, 200);
    assert.equal((await t.pub('GET', '/api/apply/site')).body.staffOnly, false);
  } finally { await t.close(); }
});

test('round 16: four states of the public site: closed to all, staff only, pilot (the list and invite links), open with a block list', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    const ask = (kind, value) => t.pub('POST', '/api/apply/code/request', { kind, value });
    const jar = t.pubJar();
    const code = (await ask('email', 'applicant.one@example.test')).body.demoCode;
    assert.equal((await t.pub('POST', '/api/apply/code/verify', { kind: 'email', value: 'applicant.one@example.test', code }, { jar })).status, 200);
    await t.login('admin');
    const set = async settings => { const r = await t.call('POST', '/api/admissions/settings', { settings }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
    // closed: nobody gets a code, a staff member neither, and an older session reaches nothing
    await set({ publicSite: 'maintenance' });
    const site = (await t.pub('GET', '/api/apply/site')).body;
    assert.equal(site.maintenance, true);
    assert.equal(site.mode, 'maintenance');
    const shut = await ask('email', DEMO_USERS.admin.email);
    assert.equal(shut.status, 403);
    assert.equal(shut.body.maintenance, true);
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar })).status, 403);
    // round 21: closed, except whoever is named in the list (here, for a test): he gets a code; the staff member still not
    await set({ publicClosedAllow: 'Tester@Example.test' });
    assert.equal((await ask('email', 'tester@example.test')).status, 200, 'named in the list');
    assert.equal((await ask('email', DEMO_USERS.admin.email)).status, 403, 'a staff member not in the list');
    await set({ publicClosedAllow: '' });
    // pilot: the staff, the list (an email in any case, a phone in any form), nobody else
    await set({ publicSite: 'pilot', publicPilot: 'Pilot.One@Example.test\n+1 (929) 555-0144\nnot a contact' });
    assert.deepEqual((await t.call('GET', '/api/admissions/me')).body.settings.publicPilot, ['pilot.one@example.test', '+19295550144']);
    assert.equal((await t.pub('GET', '/api/apply/site')).body.pilotOnly, true);
    assert.equal((await ask('email', 'pilot.one@example.test')).status, 200, 'on the pilot list');
    assert.equal((await ask('phone', '929-555-0144')).status, 200, 'a phone on the pilot list, written otherwise');
    assert.equal((await ask('email', DEMO_USERS.admin.email)).status, 200, 'a staff member');
    const out = await ask('email', 'applicant.two@example.test');
    assert.equal(out.status, 403);
    assert.equal(out.body.pilotOnly, true);
    // open: everyone but the blocked
    await set({ publicSite: 'open', publicBlocked: ['blocked.one@example.test'] });
    assert.equal((await ask('email', 'applicant.two@example.test')).status, 200);
    const blocked = await ask('email', 'BLOCKED.one@example.test');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.blocked, true);
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar })).status, 200, 'the older session works again once open');
  } finally { await t.close(); }
});

test('requests are refused from another origin, without a session, with a body that is too big or not JSON', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    const before = async () => (await t.db.query('SELECT (SELECT count(*)::int FROM adm_codes) + (SELECT count(*)::int FROM adm_submissions) + (SELECT count(*)::int FROM adm_sessions) AS n')).rows[0].n;
    const start = await before();
    // origin: must be exactly the site's own origin. The staff host is a sibling host of the same site: refused too.
    for (const origin of [false, t.base, 'http://evil.example.test', `https://${t.publicHost}`, `http://${t.publicHost}.evil.example.test`, 'null']) {
      const r = await t.pub('POST', '/api/apply/code/request', { kind: 'email', value: 'a@example.test' }, { origin });
      assert.equal(r.status, 403, `origin ${origin}`);
    }
    assert.equal(await before(), start, 'a refused origin wrote nothing');
    const jar = await visitor(t, 'email', 'owner@example.test');
    const made = await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: GOOD }, { jar });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const id = made.body.id;
    assert.equal((await t.pub('POST', '/api/apply/draft', { id, answers: { first: 'פורץ' } }, { jar, origin: t.base })).status, 403, 'a session does not help a foreign origin');
    assert.equal((await t.pub('POST', '/api/apply/logout', null, { jar, origin: 'http://evil.example.test' })).status, 403);
    assert.ok(jar.cookie);

    // no session: every personal route answers 401 and reads nothing
    for (const [method, p, body] of [['GET', '/api/apply/mine'], ['GET', `/api/apply/submission?id=${id}`], ['GET', '/api/apply/file?id=f-aaaaaaaaaaaaaaaa'], ['GET', '/api/apply/invite'],
      ['POST', '/api/apply/draft', { slug: 'bdika', answers: GOOD }], ['POST', '/api/apply/draft', { id, answers: GOOD }], ['POST', '/api/apply/upload', { id, itemId: 'pic', dataUrl: dataUrl(JPEG) }],
      ['POST', '/api/apply/file/remove', { id, fileId: 'f-x' }], ['POST', '/api/apply/submit', { id, answers: GOOD }], ['POST', '/api/apply/complete', { id, answers: { city: 'x' } }],
      ['POST', '/api/apply/verify-contact', { id, kind: 'email', value: 'a@example.test', code: '123456' }], ['POST', '/api/apply/link', { id, kind: 'email', value: 'abba@example.test' }],
      ['POST', '/api/apply/message', { text: 'שלום' }]]) {
      const r = await t.pub(method, p, body);
      assert.equal(r.status, 401, `${method} ${p} without a session`);
    }
    // a made-up or stale cookie is no session, and it is cleared
    const fake = { cookie: `talmidim=${newId(32)}` };
    const stale = await t.pub('GET', '/api/apply/mine', null, { jar: fake });
    assert.equal(stale.status, 401);
    assert.equal(fake.cookie, undefined);
    // a form that requires verification cannot be sent in one anonymous request
    assert.equal((await t.pub('POST', '/api/apply/submit', { slug: 'bdika', answers: GOOD })).status, 401);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions')).rows[0].n, 1);

    // body size: 64 KB for anyone; answers up to 300 KB and a file up to 12 MB only with a verified session, and checked before reading
    const big = n => ({ kind: 'email', value: 'a@example.test', pad: 'x'.repeat(n) });
    assert.equal((await t.pub('POST', '/api/apply/code/request', big(70_000))).status, 413);
    assert.equal((await t.pub('POST', '/api/apply/submit', { slug: 'bdika', answers: { first: 'x'.repeat(70_000) } })).status, 413);
    assert.equal((await t.pub('POST', '/api/apply/upload', { id, itemId: 'pic', dataUrl: 'x'.repeat(2_000_000) })).status, 401, 'an upload without a session is refused without reading it');
    assert.equal((await t.pub('POST', '/api/apply/draft', { id, answers: { ...GOOD, city: 'x'.repeat(100_000) } }, { jar })).status, 200, 'answers may be larger with a session');
    assert.equal((await t.pub('POST', '/api/apply/draft', { id, answers: { ...GOOD, city: 'x'.repeat(320_000) } }, { jar })).status, 413);
    assert.equal((await t.pub('POST', '/api/apply/code/request', big(70_000), { jar })).status, 413, 'a session does not enlarge the other routes');
    assert.equal((await t.pub('POST', '/api/apply/upload', { id, itemId: 'docs', dataUrl: `data:application/pdf;base64,${'A'.repeat(12_100_000)}` }, { jar })).status, 413);
    // not JSON, or not an object
    assert.equal((await t.pub('POST', '/api/apply/code/request', { kind: 'email', value: 'a@example.test' }, { headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await t.pub('POST', '/api/apply/code/request', { kind: 'email', value: 'a@example.test' }, { headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    assert.equal((await t.pub('POST', '/api/apply/code/request', ['email'])).status, 400);
    assert.equal((await t.pub('PUT', '/api/apply/draft', { id })).status, 405);
    assert.equal((await t.pub('DELETE', '/api/apply/mine')).status, 405);
  } finally { await t.close(); }
});

test('a session reaches only its own forms and files; another person\'s id looks exactly like one that does not exist', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    const owner = await visitor(t, 'email', 'owner@example.test');
    const other = await visitor(t, 'phone', '+19295550111');
    const id = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: GOOD }, { jar: owner })).body.id;
    const up = await t.pub('POST', '/api/apply/upload', { id, itemId: 'pic', filename: 'a.jpg', dataUrl: dataUrl(JPEG) }, { jar: owner });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const fileId = up.body.file.id;
    const ghost = 'sub-AAAAAAAAAAAAAA';
    const same = async (method, p, body) => {
      const mineNot = await t.pub(method, p(id), body?.(id), { jar: other });
      const nothing = await t.pub(method, p(ghost), body?.(ghost), { jar: other });
      assert.equal(mineNot.status, 404, `${method} ${p(id)}`);
      assert.deepEqual(mineNot.body, nothing.body, 'the answer does not tell whether the form exists');
    };
    await same('GET', x => `/api/apply/submission?id=${x}`);
    await same('POST', () => '/api/apply/draft', x => ({ id: x, answers: { first: 'פורץ' } }));
    await same('POST', () => '/api/apply/upload', x => ({ id: x, itemId: 'pic', filename: 'b.jpg', dataUrl: dataUrl(JPEG) }));
    await same('POST', () => '/api/apply/file/remove', x => ({ id: x, fileId }));
    await same('POST', () => '/api/apply/submit', x => ({ id: x, answers: GOOD }));
    await same('POST', () => '/api/apply/complete', x => ({ id: x, answers: { city: 'x' } }));
    await same('POST', () => '/api/apply/link', x => ({ id: x, kind: 'email', value: 'abba@example.test' }));
    await same('POST', () => '/api/apply/verify-contact', x => ({ id: x, kind: 'phone', value: '+19295550111', code: '123456' }));
    // files: another person's file, a file that does not exist, a malformed id
    const notMine = await t.pub('GET', `/api/apply/file?id=${fileId}`, null, { jar: other });
    const noSuch = await t.pub('GET', '/api/apply/file?id=f-AAAAAAAAAAAAAAAA', null, { jar: other });
    assert.equal(notMine.status, 404);
    assert.deepEqual(notMine.body, noSuch.body);
    assert.equal((await t.pub('GET', `/api/apply/file?id=${encodeURIComponent("' OR 1=1")}`, null, { jar: other })).status, 404);
    assert.equal((await t.pub('GET', '/api/apply/file', null, { jar: other })).status, 404);
    assert.equal((await t.pub('GET', `/api/apply/file?id=${fileId}`, null, { jar: owner })).status, 200);
    // a staff file (not of a submission) is never served here, also to a session
    await t.db.query("INSERT INTO adm_files (id, kind, applicant_id, filename, mime, size, bytes) VALUES ('f-staffonly0001', 'intro', 'ap-x', 'intro.jpg', 'image/jpeg', 4, $1)", [JPEG]);
    assert.equal((await t.pub('GET', '/api/apply/file?id=f-staffonly0001', null, { jar: owner })).status, 404);
    // nothing changed in the owner's draft, and the other visitor sees nothing in his area
    assert.equal((await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [id])).rows[0].answers.first, 'מנחם');
    assert.deepEqual((await t.pub('GET', '/api/apply/mine', null, { jar: other })).body.items, []);
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar: owner })).body.items.length, 1);
    // typing someone's phone into my own form gives me nothing of his: his forms stay his
    const theirs = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: { ...GOOD, dad: 'owner@example.test' } }, { jar: other })).body.id;
    assert.notEqual(theirs, id);
    assert.deepEqual((await t.pub('GET', '/api/apply/mine', null, { jar: other })).body.items.map(i => i.id), [theirs]);
    assert.equal((await t.pub('GET', '/api/apply/mine', null, { jar: owner })).body.items.length, 1, 'a contact that was only typed, not verified, opens nothing');
  } finally { await t.close(); }
});

test('uploads: type by content, size caps, limits per question and per form, replacing and removing', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    const jar = await visitor(t, 'email', 'files@example.test');
    const id = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: GOOD }, { jar })).body.id;
    const up = (itemId, url, filename = 'file') => t.pub('POST', '/api/apply/upload', { id, itemId, filename, dataUrl: url }, { jar });
    // the declared type is not believed: a text or a script called image/jpeg is refused, and so is a PDF in a photo question
    assert.equal((await up('pic', dataUrl(Buffer.from('<script>alert(1)</script> this is not a picture'), 'image/jpeg'))).status, 400);
    assert.equal((await up('pic', dataUrl(Buffer.from('GIF89a' + 'x'.repeat(40)), 'image/gif'))).status, 400);
    assert.equal((await up('pic', dataUrl(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'), 'image/svg+xml'))).status, 400);
    assert.equal((await up('pic', dataUrl(PDF, 'image/jpeg'))).status, 400, 'a PDF is not a photo');
    assert.equal((await up('docs', dataUrl(JPEG, 'application/pdf'))).status, 400, 'this question accepts only PDF');
    assert.equal((await up('pic', 'not a data url')).status, 400);
    assert.equal((await up('pic', 'data:image/jpeg;base64,')).status, 400);
    // size: a photo up to 1.8 MB (the site shrinks it first), a file up to 8 MB
    assert.equal((await up('pic', dataUrl(Buffer.concat([JPEG, Buffer.alloc(1_900_000, 1)])))).status, 413);
    assert.equal((await up('docs', dataUrl(Buffer.concat([PDF, Buffer.alloc(8_100_000, 1)]), 'application/pdf'))).status, 413);
    // only questions of the form that take a file
    assert.equal((await up('first', dataUrl(JPEG))).status, 400);
    assert.equal((await up('no-such-question', dataUrl(JPEG))).status, 400);
    assert.equal((await up('hidden', dataUrl(JPEG))).status, 400);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_files')).rows[0].n, 0, 'nothing refused was stored');

    // a photo: the stored type is the real one, the file name is cleaned, and a new photo replaces the old one
    const first = await up('pic', dataUrl(PNG, 'image/jpeg'), '../../etc/pass<wd>.jpg');
    assert.equal(first.status, 200);
    assert.equal(first.body.file.mime, 'image/png');
    assert.doesNotMatch(first.body.file.filename, /[\\/<>]/);
    const second = await up('pic', dataUrl(JPEG), 'new.jpg');
    assert.deepEqual(second.body.value, [second.body.file.id]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_files WHERE question_id = 'pic'")).rows[0].n, 1, 'the replaced photo was deleted');
    assert.deepEqual((await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [id])).rows[0].answers.pic, [second.body.file.id]);
    assert.equal((await t.pub('GET', `/api/apply/file?id=${first.body.file.id}`, null, { jar })).status, 404);
    // a file question with two files: the third is refused until one is removed
    const d1 = await up('docs', dataUrl(PDF, 'application/pdf'), 'a.pdf');
    const d2 = await up('docs', dataUrl(PDF, 'application/pdf'), 'b.pdf');
    assert.deepEqual(d2.body.value, [d1.body.file.id, d2.body.file.id]);
    assert.equal((await up('docs', dataUrl(PDF, 'application/pdf'), 'c.pdf')).status, 409);
    const removed = await t.pub('POST', '/api/apply/file/remove', { id, fileId: d1.body.file.id }, { jar });
    assert.deepEqual(removed.body.value, [d2.body.file.id]);
    assert.equal((await t.pub('POST', '/api/apply/file/remove', { id, fileId: d1.body.file.id }, { jar })).status, 404);
    assert.equal((await up('docs', dataUrl(PDF, 'application/pdf'), 'c.pdf')).status, 200);
    // an answer cannot point at a file of another form
    const strangerJar = await visitor(t, 'email', 'stranger@example.test');
    const strangerId = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: GOOD }, { jar: strangerJar })).body.id;
    const stolen = await t.pub('POST', '/api/apply/draft', { id: strangerId, answers: { ...GOOD, pic: [second.body.file.id] } }, { jar: strangerJar });
    assert.ok(stolen.body.errors.pic, 'a file id of someone else is not accepted as an answer');
    assert.equal((await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [strangerId])).rows[0].answers.pic, undefined);
    // the sensitive question, by default (the manager's decision 20.11.2026): kept encrypted, never in the plain column
    await t.pub('POST', '/api/apply/draft', { id, answers: { ...GOOD, secret: 'דבר רגיש' } }, { jar });
    let stored = (await t.db.query('SELECT answers, secret_answers FROM adm_submissions WHERE id = $1', [id])).rows[0];
    assert.equal(stored.answers.secret, undefined, 'never in the plain column');
    assert.ok(stored.secret_answers?.startsWith('v1.') && !stored.secret_answers.includes('רגיש'), 'kept encrypted');
    // with the setting off, its answer is not stored at all (and an earlier one is cleared)
    await t.db.query(`INSERT INTO settings (key, value) VALUES ('admissions', '{"sensitiveAnswers": false}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    await t.pub('POST', '/api/apply/draft', { id, answers: { ...GOOD, secret: 'דבר רגיש' } }, { jar });
    stored = (await t.db.query('SELECT answers, secret_answers FROM adm_submissions WHERE id = $1', [id])).rows[0];
    assert.equal(stored.answers.secret, undefined);
    assert.equal(stored.secret_answers, null);
  } finally { await t.close(); }
});

test('save and continue later: a link to a contact of the draft, opened once, stored hashed, expiring', async () => {
  const clock = { t: Date.parse('2026-11-20T15:00:00Z') };
  const t = await admApp({ now: () => new Date(clock.t) });
  try {
    await addForm(t.db);
    const jar = await visitor(t, 'phone', '+19295550121');
    const id = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: { ...GOOD, city: 'ירושלים' } }, { jar })).body.id;
    const ask = (value, kind = 'email', extra = {}) => t.pub('POST', '/api/apply/link', { id, kind, value, ...extra }, { jar });
    // an address that is not in the draft: the same answer shape, and nothing is sent or stored
    const no = await ask('stranger@example.test');
    assert.equal(no.status, 200);
    assert.equal(no.body.sent, true);
    assert.equal(no.body.demoLink, undefined);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_links')).rows[0].n, 0);
    assert.equal(t.transports.log.length, 0);
    // the father's address that was typed in the form
    const yes = await ask('ABBA@example.test');
    assert.equal(yes.body.sent, true);
    await new Promise(r => setTimeout(r, 20));
    const mail = t.transports.log.find(m => m.channel === 'email' && m.to === 'abba@example.test');
    assert.ok(mail, 'the link went to the address');
    const url = new URL(yes.body.demoLink);
    assert.equal(url.pathname, '/c', 'the token is in the query string, never in the path');
    const token = url.searchParams.get('t');
    assert.ok(mail.text.includes(token));
    // decision 24.11: the validity stays, the "if you did not ask, ignore it" sentence is gone
    assert.ok(mail.text.includes('הקישור תקף ל־14 יום, ולפתיחה אחת.'));
    assert.doesNotMatch(mail.text, /לא ביקשת|להתעלם/);
    const link = (await t.db.query('SELECT * FROM adm_links')).rows[0];
    assert.equal(link.token_hash, sha256(token));
    assert.ok(!JSON.stringify(link).includes(token), 'only the hash is stored');
    assert.equal(link.purpose, 'resume');
    assert.equal(new Date(link.expires_at).getTime(), clock.t + 14 * 86_400_000);
    // by SMS to the session's own phone
    const sms = await ask('+19295550121', 'phone');
    await new Promise(r => setTimeout(r, 20));
    const smsText = t.transports.log.find(m => m.channel === 'sms' && m.to === '+19295550121' && m.text.includes('/c?t='))?.text;
    assert.ok(smsText);
    assert.ok(smsText.includes('הקישור תקף ל־14 יום, ולפתיחה אחת.'));
    assert.doesNotMatch(smsText, /לא ביקשת|להתעלם/);
    // limits per target
    assert.equal((await ask('abba@example.test')).status, 200);
    assert.equal((await ask('abba@example.test')).status, 200);
    assert.equal((await ask('abba@example.test')).status, 429);

    // the father opens the link on his own phone: a session of his address, verified on this draft
    const father = t.pubJar();
    assert.equal((await t.pub('POST', '/api/apply/open', { token: 'x'.repeat(43) }, { jar: father })).status, 410);
    const opened = await t.pub('POST', '/api/apply/open', { token }, { jar: father });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.deepEqual(opened.body, { ok: true, purpose: 'resume', id, slug: 'bdika', status: 'draft' });
    assert.ok(father.cookie);
    const view = await t.pub('GET', `/api/apply/submission?id=${id}`, null, { jar: father });
    assert.equal(view.status, 200);
    assert.equal(view.body.answers.city, 'ירושלים');
    const contacts = (await t.db.query('SELECT contacts FROM adm_submissions WHERE id = $1', [id])).rows[0].contacts;
    assert.ok(contacts.some(c => c.kind === 'email' && c.value === 'abba@example.test' && c.via === 'link' && c.verifiedAt));
    // he continues the same draft (no second one), and the student still sees it
    const cont = await t.pub('POST', '/api/apply/draft', { slug: 'bdika' }, { jar: father });
    assert.equal(cont.body.id, id);
    assert.equal(cont.body.resumed, true);
    // opened once: a third person with the same link gets nothing; the browser that opened it may open it again
    const thief = t.pubJar();
    const reuse = await t.pub('POST', '/api/apply/open', { token }, { jar: thief });
    assert.equal(reuse.status, 410);
    assert.equal(reuse.body.expired, true);
    assert.equal(thief.cookie, undefined);
    assert.equal((await t.pub('POST', '/api/apply/open', { token }, { jar: father })).status, 200);
    // expired: after fourteen days the SMS link opens nothing
    const smsToken = new URL(sms.body.demoLink).searchParams.get('t');
    clock.t += 14 * 86_400_000 + 1000;
    assert.equal((await t.pub('POST', '/api/apply/open', { token: smsToken }, { jar: t.pubJar() })).status, 410);
    // guessing tokens is slowed down
    let last;
    for (let i = 0; i < 17; i++) last = await t.pub('POST', '/api/apply/open', { token: newId(32) });
    assert.equal(last.status, 429);
  } finally { await t.close(); }
});

test('after sending: completion by the editAfter rule, every change logged, a completion request closes itself', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    await addForm(t.db, { id: 'closed-after', settings: { verify: 'start', editAfter: 'none' } });
    await addForm(t.db, { id: 'open-after', settings: { verify: 'start', editAfter: 'all' } });
    const jar = await visitor(t, 'email', 'done@example.test');
    const send = async slug => {
      const id = (await t.pub('POST', '/api/apply/draft', { slug, answers: GOOD }, { jar })).body.id;
      const r = await t.pub('POST', '/api/apply/submit', { id, answers: GOOD }, { jar });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return id;
    };
    const complete = (id, answers) => t.pub('POST', '/api/apply/complete', { id, answers }, { jar });
    const draftId = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers: GOOD }, { jar })).body.id;
    assert.equal((await complete(draftId, { city: 'חיפה' })).status, 409, 'a draft is saved as a draft, not completed');
    const id = (await t.pub('POST', '/api/apply/submit', { id: draftId, answers: GOOD }, { jar })).body.id;
    const applicantId = (await t.db.query('SELECT applicant_id FROM adm_submissions WHERE id = $1', [id])).rows[0].applicant_id;
    assert.ok(applicantId);

    // editAfter 'missing': an answered question is closed, an unanswered one is open
    const view = await t.pub('GET', `/api/apply/submission?id=${id}`, null, { jar });
    assert.ok(view.body.editable.includes('city') && view.body.editable.includes('pic'));
    assert.ok(!view.body.editable.includes('first'));
    assert.equal((await complete(id, { first: 'אחר' })).status, 403);
    const filled = await complete(id, { first: 'אחר', city: ' חיפה ' });
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    assert.deepEqual(filled.body.changed, ['city']);
    assert.deepEqual(filled.body.rejected, ['first']);
    let answers = (await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [id])).rows[0].answers;
    assert.equal(answers.first, 'מנחם');
    assert.equal(answers.city, 'חיפה');
    assert.equal((await complete(id, { city: 'עיר אחרת' })).status, 403, 'now it is answered, so it is closed too');
    let events = (await t.db.query("SELECT * FROM adm_events WHERE applicant_id = $1 AND kind = 'answer.changed' ORDER BY id", [applicantId])).rows;
    assert.equal(events.length, 1);
    assert.equal(events[0].actor, 'applicant');
    assert.deepEqual([events[0].data.itemId, events[0].data.from, events[0].data.to], ['city', '', 'חיפה']);
    // an answered question that nobody asked about stays closed
    assert.equal((await complete(id, { phone: '+19295550199' })).status, 403);
    // a photo after sending: the upload waits for the completion to be saved
    const up = await t.pub('POST', '/api/apply/upload', { id, itemId: 'pic', filename: 'p.jpg', dataUrl: dataUrl(JPEG) }, { jar });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal((await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [id])).rows[0].answers.pic, undefined);
    assert.equal((await t.pub('POST', '/api/apply/upload', { id, itemId: 'docs', filename: 'p.jpg', dataUrl: dataUrl(JPEG) }, { jar })).status, 400);
    const withPhoto = await complete(id, { pic: up.body.value });
    assert.deepEqual(withPhoto.body.changed, ['pic']);
    const applicant = (await t.db.query('SELECT photo_file, missing FROM adm_applicants WHERE id = $1', [applicantId])).rows[0];
    assert.equal(applicant.photo_file, up.body.file.id, 'the photo he added became the photo of his file');
    assert.ok(!applicant.missing.includes('photo'));
    assert.equal((await t.pub('POST', '/api/apply/file/remove', { id, fileId: up.body.file.id }, { jar })).status, 403);

    // the hanhala asked for a completion that names answered questions: they open, the old value is logged, and the request closes itself
    await t.db.query('UPDATE adm_applicants SET requests = $2 WHERE id = $1', [applicantId, JSON.stringify([{ id: 'rq1', text: 'נא לתקן את הטלפון ואת המייל של האב', items: ['phone', 'dad'], at: new Date().toISOString(), by: 'u-admin' }])]);
    const asked = await t.pub('GET', '/api/apply/mine', null, { jar });
    const item = asked.body.items.find(i => i.id === id);
    assert.deepEqual(item.requests.map(r => [r.id, r.items.map(x => x.id)]), [['rq1', ['phone', 'dad']]]);
    assert.ok(item.editable.includes('phone'));
    assert.equal((await complete(id, { phone: 'לא מספר' })).status, 400);
    const half = await complete(id, { phone: '+19295550188' });
    assert.deepEqual(half.body.closedRequests, []);
    const whole = await complete(id, { phone: '+19295550188', dad: 'new.abba@example.test' });
    assert.deepEqual(whole.body.closedRequests, ['rq1']);
    const after = (await t.db.query('SELECT requests, phone, father_email, phones, missing FROM adm_applicants WHERE id = $1', [applicantId])).rows[0];
    assert.ok(after.requests[0].doneAt);
    assert.equal(after.requests[0].doneBy, 'applicant');
    assert.equal(after.phone, '+19295550188', 'the corrected phone reached the applicant file');
    assert.equal(after.father_email, 'new.abba@example.test');
    assert.ok(after.phones.includes('+19295550188'));
    assert.ok(!after.missing.includes('request'));
    events = (await t.db.query('SELECT kind, actor, data FROM adm_events WHERE applicant_id = $1 ORDER BY id', [applicantId])).rows;
    assert.ok(events.some(e => e.kind === 'request.done' && e.data.id === 'rq1' && e.actor === 'applicant'));
    assert.ok(events.some(e => e.kind === 'answer.changed' && e.data.itemId === 'phone' && e.data.to.includes('0188') && e.data.from.includes('0142')));
    assert.equal((await complete(id, { phone: '+19295550100' })).status, 403, 'the request is closed, so the question is closed again');

    // editAfter 'none': nothing; 'all': everything, but a required answer cannot be erased, and a conditional question opens with its trigger
    const closedId = await send('closed-after');
    assert.equal((await complete(closedId, { city: 'חיפה' })).status, 403);
    assert.deepEqual((await t.pub('GET', `/api/apply/submission?id=${closedId}`, null, { jar })).body.editable, []);
    const openId = await send('open-after');
    assert.equal((await complete(openId, { first: 'שם מתוקן' })).status, 200);
    assert.equal((await complete(openId, { first: '' })).status, 400);
    assert.equal((await complete(openId, { smart: 'maybe' })).status, 400);
    const cond = await complete(openId, { smart: 'yes', which: 'מכשיר לניווט' });
    assert.deepEqual(cond.body.changed.sort(), ['smart', 'which']);
    answers = (await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [openId])).rows[0].answers;
    assert.deepEqual([answers.first, answers.smart, answers.which], ['שם מתוקן', 'yes', 'מכשיר לניווט']);
    // verifying one more contact after sending
    const code = (await t.pub('POST', '/api/apply/code/request', { kind: 'phone', value: '+19295550142', channel: 'sms' }, { jar })).body.demoCode;
    assert.equal((await t.pub('POST', '/api/apply/verify-contact', { id, kind: 'phone', value: '+19295550142', code: '000000' }, { jar })).status, 401);
    const verified = await t.pub('POST', '/api/apply/verify-contact', { id, kind: 'phone', value: '+19295550142', code }, { jar });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.deepEqual(verified.body.contacts.map(c => c.value).sort(), ['+19295550142', 'done@example.test']);
    assert.equal((await t.pub('POST', '/api/apply/verify-contact', { id, kind: 'phone', value: '+19295550142', code }, { jar })).status, 401, 'the code was used');
  } finally { await t.close(); }
});

test('forms without verification, closed forms, a preview token that can never save or send, the bot check', async () => {
  // round 21: the bot check is ALTCHA from this server (as in the sign-in), always required
  const t = await admApp({ altchaInDemo: true });
  try {
    await addForm(t.db, { id: 'free', settings: { verify: 'none' } });
    await addForm(t.db, { id: 'shut', open: false, settings: { verify: 'start', closedText: 'ההרשמה תיפתח בראש חודש' } });
    await addForm(t.db, { id: 'coming', publish: false });
    assert.equal((await t.pub('GET', '/api/apply/site')).body.bot.altcha, true);
    assert.equal((await t.pub('GET', '/api/apply/altcha')).body.algorithm, 'SHA-256');
    // the bot check: no answer, a bad one and a used one are refused
    const ask = (value, botToken) => t.pub('POST', '/api/apply/code/request', { kind: 'email', value, botToken });
    const none = await ask('bot@example.test');
    assert.equal(none.status, 403);
    assert.equal(none.body.botCheck, true);
    assert.match(none.body.code, /^E403-/);
    assert.equal((await ask('bot@example.test', 'bad-token')).status, 403);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_codes')).rows[0].n, 0);
    const answer = await solveBot(t);
    const good = await ask('bot@example.test', answer);
    assert.equal(good.status, 200);
    assert.equal((await ask('bot2@example.test', answer)).status, 403, 'an answer is good once');
    const jar = t.pubJar();
    await t.pub('POST', '/api/apply/code/verify', { kind: 'email', value: 'bot@example.test', code: good.body.demoCode }, { jar });
    assert.ok(jar.cookie);
    // a form without verification: sent in one request, fully checked, nothing is left behind when it is refused
    assert.equal((await t.pub('POST', '/api/apply/submit', { slug: 'free', answers: GOOD })).status, 403, 'the final submit is bot-checked');
    const partial = await t.pub('POST', '/api/apply/submit', { slug: 'free', answers: { first: 'רק שם' }, botToken: await solveBot(t) });
    assert.equal(partial.status, 400);
    assert.ok(partial.body.errors.last);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions')).rows[0].n, 0);
    const free = await t.pub('POST', '/api/apply/submit', { slug: 'free', answers: GOOD, botToken: await solveBot(t) });
    assert.equal(free.status, 200, JSON.stringify(free.body));
    assert.equal(free.body.done.title, 'התקבל');
    const sub = (await t.db.query('SELECT * FROM adm_submissions')).rows[0];
    assert.equal(sub.status, 'submitted');
    assert.deepEqual(sub.contacts, []);
    assert.ok(sub.applicant_id);
    // a closed form: no new draft and no sending, with the text the manager wrote; a form that was never published: nothing
    const shut = await t.pub('POST', '/api/apply/draft', { slug: 'shut', answers: GOOD }, { jar });
    assert.equal(shut.status, 409);
    assert.equal(shut.body.closed, true);
    assert.equal(shut.body.error, 'ההרשמה תיפתח בראש חודש');
    assert.equal((await t.pub('GET', '/api/apply/form?slug=shut')).body.open, false);
    assert.equal((await t.pub('POST', '/api/apply/draft', { slug: 'coming', answers: GOOD }, { jar })).status, 404);
    assert.equal((await t.pub('POST', '/api/apply/submit', { slug: 'coming', answers: GOOD, botToken: await solveBot(t) })).status, 404);
    // a draft that was open when the form closed: saving still works (nothing typed is lost), sending does not
    await addForm(t.db, { id: 'late' });
    const lateId = (await t.pub('POST', '/api/apply/draft', { slug: 'late', answers: GOOD }, { jar })).body.id;
    await t.db.query("UPDATE adm_forms SET is_open = false WHERE id = 'late'");
    assert.equal((await t.pub('POST', '/api/apply/draft', { id: lateId, answers: { ...GOOD, city: 'צפת' } }, { jar })).status, 200);
    assert.equal((await t.pub('POST', '/api/apply/submit', { id: lateId, answers: GOOD, botToken: await solveBot(t) }, { jar })).status, 409);

    // the preview token of the form builder: shows the draft, opens no session, saves and sends nothing
    const token = newId(32);
    await t.db.query("INSERT INTO adm_links (token_hash, purpose, form_id, created_by, expires_at) VALUES ($1, 'preview', 'coming', 'u-admin', now() + interval '2 hours')", [sha256(token)]);
    const fresh = t.pubJar();
    const preview = await t.pub('GET', `/api/apply/form?preview=${token}`, null, { jar: fresh });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.preview, true);
    assert.equal(preview.body.definition.items.find(i => i.id === 'first').label, 'שם פרטי');
    assert.equal(fresh.cookie, undefined, 'a preview opens no session');
    assert.equal((await t.pub('GET', '/api/apply/form?preview=' + 'y'.repeat(43))).status, 404);
    const before = (await t.db.query('SELECT count(*)::int AS n FROM adm_submissions')).rows[0].n;
    assert.equal((await t.pub('POST', '/api/apply/open', { token }, { jar: fresh })).status, 410, 'a preview token is not a personal link');
    assert.equal(fresh.cookie, undefined);
    for (const body of [{ slug: 'coming', preview: token, answers: GOOD }, { slug: 'coming', token, answers: GOOD }, { id: token, answers: GOOD }]) {
      assert.equal((await t.pub('POST', '/api/apply/draft', body, { jar: fresh })).status, 401);
      assert.ok([401, 404].includes((await t.pub('POST', '/api/apply/submit', { ...body, botToken: await solveBot(t) }, { jar: fresh })).status));
      assert.ok([404].includes((await t.pub('POST', '/api/apply/draft', body, { jar })).status), 'also a real session cannot save into an unpublished form');
      assert.ok([404].includes((await t.pub('POST', '/api/apply/submit', { ...body, botToken: await solveBot(t) }, { jar })).status));
    }
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions')).rows[0].n, before);
    await t.db.query("UPDATE adm_links SET expires_at = now() - interval '1 minute' WHERE purpose = 'preview'");
    assert.equal((await t.pub('GET', `/api/apply/form?preview=${token}`)).status, 404, 'an expired preview');
  } finally { await t.close(); }
});

test('recommenders: many recommendations from one contact, hidden from the student; by invitation: names only, linked without matching', async () => {
  const t = await admApp();
  try {
    await ensureDefaultForms(t.db, { publish: true });
    const def = (await t.pub('GET', '/api/apply/form?slug=hamlatza')).body.definition;
    const rosh = await visitor(t, 'phone', '+19295550150');
    const recommend = async (jar, first, extra = {}) => {
      const started = await t.pub('POST', '/api/apply/draft', { slug: 'hamlatza', ...extra }, { jar });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const answers = fill(def, byRole(def, { firstName: first, lastName: 'המלצה', recPhone: '+19295550150', recEmail: 'rosh@example.test' }));
      const sent = await t.pub('POST', '/api/apply/submit', { id: started.body.id, answers }, { jar });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      return started.body.id;
    };
    // without an invitation: verify first, and the same contact may send one recommendation per student
    const r1 = await recommend(rosh, 'דוד');
    const r2 = await recommend(rosh, 'שמואל');
    assert.notEqual(r1, r2);
    const mine = await t.pub('GET', '/api/apply/mine', null, { jar: rosh });
    assert.equal(mine.body.items.length, 2);
    assert.ok(mine.body.items.every(i => i.kind === 'recommendation' && i.file === undefined && i.canMessage === false), 'a recommender sees his own recommendations, never the student\'s file');
    // the student named in the recommendation cannot reach it: he verified nothing on it, and a recommendation accepts only the recommender's contacts
    const student = await visitor(t, 'phone', '+19295550177');
    assert.deepEqual((await t.pub('GET', '/api/apply/mine', null, { jar: student })).body.items, []);
    assert.equal((await t.pub('GET', `/api/apply/submission?id=${r1}`, null, { jar: student })).status, 404);
    const code = (await t.pub('POST', '/api/apply/code/request', { kind: 'phone', value: '+19295550177', channel: 'sms' }, { jar: rosh })).body.demoCode;
    assert.equal((await t.pub('POST', '/api/apply/verify-contact', { id: r1, kind: 'phone', value: '+19295550177', code }, { jar: rosh })).status, 400, 'only the recommender\'s own contacts are verified on a recommendation');
    assert.equal((await t.pub('POST', '/api/apply/link', { id: r1, kind: 'phone', value: '+19295550177' }, { jar: rosh })).body.demoLink, undefined);

    // by invitation
    const a1 = await createApplicant(t.db, { season: '5788', ident: { firstName: 'יוסף', lastName: 'מוזמן', yeshiva: 'ישיבה לדוגמה', phone: '+19295550160', birthDate: '2008-01-01' } });
    const a2 = await createApplicant(t.db, { season: '5788', ident: { firstName: 'לוי', lastName: 'מוזמן', yeshiva: 'ישיבה לדוגמה' } });
    const a3 = await createApplicant(t.db, { season: '5788', ident: { firstName: 'זר', lastName: 'אחר' } });
    await t.db.query("INSERT INTO adm_recommenders (id, name, yeshiva, phones) VALUES ('rec-1', 'הרב בדיקה', 'ישיבה לדוגמה', '{+19295550151}')");
    await t.db.query("INSERT INTO adm_invites (id, season, recommender_id, applicant_ids, expires_at) VALUES ('inv-1', '5788', 'rec-1', $1, now() + interval '30 days')", [[a1.id, a2.id]]);
    const token = newId(32);
    await t.db.query("INSERT INTO adm_links (token_hash, purpose, invite_id, contact_kind, contact_value, expires_at) VALUES ($1, 'invite', 'inv-1', 'phone', '+19295550151', now() + interval '30 days')", [sha256(token)]);
    const invited = t.pubJar();
    const opened = await t.pub('POST', '/api/apply/open', { token }, { jar: invited });
    assert.deepEqual(opened.body, { ok: true, purpose: 'invite', slug: 'hamlatza' });
    assert.deepEqual((await t.pub('GET', '/api/apply/site', null, { jar: invited })).body.session, { kind: 'invite', masked: 'הרב בדיקה' });
    const list = await t.pub('GET', '/api/apply/invite', null, { jar: invited });
    assert.equal(list.status, 200);
    assert.equal(list.body.recommender.name, 'הרב בדיקה');
    assert.deepEqual(list.body.students.map(s => Object.keys(s).sort()), [0, 1].map(() => ['done', 'draftId', 'firstName', 'id', 'lastName', 'submittedAt', 'yeshiva']), 'first name, last name and yeshiva only');
    assert.doesNotMatch(JSON.stringify(list.body), /5550160|2008-01-01/);
    assert.equal((await t.pub('GET', '/api/apply/invite', null, { jar: rosh })).status, 404);
    // only the students of the invitation, and only the recommendation form
    assert.equal((await t.pub('POST', '/api/apply/draft', { slug: 'hamlatza', forApplicant: a3.id }, { jar: invited })).status, 404);
    assert.equal((await t.pub('POST', '/api/apply/draft', { slug: 'hamlatza' }, { jar: invited })).status, 404);
    assert.equal((await t.pub('POST', '/api/apply/draft', { slug: 'rishum', forApplicant: a1.id }, { jar: invited })).status, 404);
    const rid = await recommend(invited, 'יוסף', { forApplicant: a1.id });
    const row = (await t.db.query('SELECT * FROM adm_submissions WHERE id = $1', [rid])).rows[0];
    assert.deepEqual([row.applicant_id, row.source, row.invite_id, row.recommender_id, row.status], [a1.id, 'invite', 'inv-1', 'rec-1', 'submitted']);
    assert.ok(['confirmed', 'auto'].includes(row.link_state));
    assert.ok(row.contacts.some(c => c.value === '+19295550151' && c.via === 'link'), 'the contact the invitation was sent to counts as verified');
    assert.equal((await t.pub('POST', '/api/apply/draft', { slug: 'hamlatza', forApplicant: a1.id }, { jar: invited })).body.already.id, rid, 'one recommendation per student per invitation');
    const after = await t.pub('GET', '/api/apply/invite', null, { jar: invited });
    assert.deepEqual(after.body.students.map(s => s.done), [true, false]);
    // the invitation link works again until it expires (he returns for the next student); a revoked invitation ends its sessions
    assert.equal((await t.pub('POST', '/api/apply/open', { token }, { jar: t.pubJar() })).status, 200);
    await t.db.query("UPDATE adm_invites SET revoked_at = now() WHERE id = 'inv-1'");
    assert.equal((await t.pub('GET', '/api/apply/invite', null, { jar: invited })).status, 401);
    assert.equal((await t.pub('POST', '/api/apply/open', { token }, { jar: t.pubJar() })).status, 410);
  } finally { await t.close(); }
});

// round 21: the public site through the portal app: the address and the visitor's IP are believed only with the portal key
test('the public site passed on by the portal app: x-portal-host and x-portal-client-ip count only with the portal key', async () => {
  const KEY = 'p'.repeat(40);
  const before = process.env.RISHUM_PORTAL_TOKEN;
  process.env.RISHUM_PORTAL_TOKEN = KEY;
  const t = await admApp({ altchaInDemo: true });
  const { request } = await import('node:http');
  const raw = (method, path, headers, body = null) => new Promise((resolve, reject) => {
    const req = request(`${t.base}${path}`, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: json }); });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
  try {
    const via = { 'x-portal-proxy': KEY, 'x-portal-host': 'talmidim.localhost', 'x-portal-client-ip': '203.0.113.9' };
    const site = await raw('GET', '/api/apply/site', via);
    assert.equal(site.status, 200);
    assert.equal(site.body.bot.altcha, true);
    // without the key, or with a wrong one, the headers mean nothing: the staff host answers, and it has no public routes
    assert.equal((await raw('GET', '/api/apply/site', { ...via, 'x-portal-proxy': 'x'.repeat(40) })).status, 404);
    assert.equal((await raw('GET', '/api/apply/site', { 'x-portal-host': 'talmidim.localhost' })).status, 404);
    // the visitor's IP is the one the portal sent (a refused bot check is logged with it)
    const refused = await raw('POST', '/api/apply/code/request', { ...via, origin: t.base }, JSON.stringify({ kind: 'email', value: 'via@example.test' }));
    assert.equal(refused.status, 403);
    const row = (await t.db.query("SELECT after FROM audit_log WHERE action = 'auth.bot_failed' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.equal(row.after.ip, '203.0.113.9');
  } finally {
    await t.close();
    if (before === undefined) delete process.env.RISHUM_PORTAL_TOKEN; else process.env.RISHUM_PORTAL_TOKEN = before;
  }
});
