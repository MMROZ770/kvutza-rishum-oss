// Round 12, admissions: the shared core. Permissions by default, the public host is separate from the staff host,
// the form rules (validation, conditional questions, identity extraction), and the stage / placement rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, cipher } from './adm-helpers.mjs';
import { can, ROLE_DEFAULTS } from '../src/permissions.mjs';
import { validateAnswers, extractIdent, cleanDefinition, pagesOf, describeAnswers, isVisible } from '../public/adm-form-core.mjs';
import { deriveStage, placementCheck, GRADES } from '../public/adm-shared.mjs';
import { createApplicant, recompute, loadApplicant, applyIdent, isoDate } from '../src/adm-core.mjs';
import { sniffMime, fileFromDataUrl, createSubmission, storeAnswers, readAnswers, describeSubmission } from '../src/adm-submissions.mjs';

const DEF = cleanDefinition({
  intro: { title: 'טופס בדיקה', text: '' }, done: { title: 'תודה', text: '' },
  items: [
    { id: 's1', type: 'section', label: 'פרטים אישיים' },
    { id: 'q1', type: 'text', label: 'שם פרטי', required: true, role: 'firstName' },
    { id: 'q2', type: 'text', label: 'שם משפחה', required: true, role: 'lastName' },
    { id: 'q3', type: 'date', label: 'תאריך לידה', required: true, role: 'birthDate' },
    { id: 'q4', type: 'phone', label: 'טלפון', role: 'phone' },
    { id: 'q5', type: 'email', label: 'מייל של האב', role: 'fatherEmail' },
    { id: 's2', type: 'section', label: 'שאלות' },
    { id: 'q6', type: 'choice', label: 'יש סמרטפון?', required: true, options: [{ id: 'yes', label: 'כן' }, { id: 'no', label: 'לא' }] },
    { id: 'q7', type: 'longtext', label: 'פרט איזה', required: true, showIf: { item: 'q6', op: 'is', value: 'yes' } },
    { id: 'q8', type: 'multi', label: 'מכשירים', options: [{ id: 'a', label: 'מחשב' }, { id: 'b', label: 'טאבלט' }], allowOther: true },
    { id: 'q9', type: 'longtext', label: 'רקע', sensitive: true },
  ],
});

test('admissions: only admin and manager by default; a mashgiach gets nothing until it is given', () => {
  for (const p of ['admissions.view', 'admissions.manage', 'admissions.grade']) {
    assert.ok(ROLE_DEFAULTS.admin.has(p) && ROLE_DEFAULTS.manager.has(p), p);
    assert.equal(can({ id: 'x', role: 'mashgiach' }, p), false, p);
    assert.equal(can({ id: 'x', role: 'registrar' }, p), false, p);
    assert.equal(can({ id: 'x', role: 'readonly' }, p), false, p);
  }
  assert.equal(can({ id: 'x', role: 'mashgiach', overrides: new Map([['admissions.grade', true]]) }, 'admissions.grade'), true);
});

test('admissions: the staff API refuses whoever has no permission, and the public host serves nothing of the staff', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('registrar'); await t.mashgiach();
    const me = await t.call('GET', '/api/admissions/me');
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.can, { view: true, manage: true, grade: true });
    assert.equal((await t.call('GET', '/api/admissions/me', null, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/api/admissions/me', null, 'mashgiach')).status, 403);
    assert.equal((await t.call('POST', '/api/admissions/settings', { settings: { slaDays: 3 } }, 'mashgiach')).status, 403);
    const saved = await t.call('POST', '/api/admissions/settings', { settings: { slaDays: 3, handover: 'approved', nonsense: 1 } });
    assert.equal(saved.body.settings.slaDays, 3);
    assert.equal(saved.body.settings.handover, 'approved');
    assert.equal(saved.body.settings.nonsense, undefined);
    // the public host: no staff page, no staff API, no sign-in, no connectors
    for (const p of ['/api/me', '/api/login/options', '/api/admissions/me', '/api/students', '/mcp', '/sw.js', '/app.mjs', '/api/health']) {
      const r = await t.pub('GET', p);
      assert.notEqual(r.status, 200, `public host answered ${p}`);
    }
    const login = await t.pub('POST', '/api/login/password', { username: 'admin@example.test', password: 'x' });
    assert.ok([403, 404].includes(login.status));
  } finally { await t.close(); }
});

test('admissions forms: validation, conditional questions, identity extraction, pages, sensitive answers', async () => {
  const good = { q1: ' מנחם  מענדל ', q2: 'כהן', q3: '2008-03-14', q4: '0581234501', q5: 'Abba@Example.TEST', q6: 'no', q7: 'לא רלוונטי', q8: ['a', 'other:קורא ספרים', 'zzz'] };
  let r = validateAnswers(DEF, good);
  assert.equal(r.errors.q8, 'צריך לסמן מתוך האפשרויות');
  r = validateAnswers(DEF, { ...good, q8: ['a', 'other:קורא ספרים'] });
  assert.deepEqual(r.errors, {});
  assert.equal(r.answers.q1, 'מנחם מענדל');
  assert.equal(r.answers.q4, '+972581234501');
  assert.equal(r.answers.q5, 'abba@example.test');
  assert.equal(r.answers.q7, undefined, 'a hidden conditional question keeps no answer');
  // the conditional question becomes required only when it is shown
  r = validateAnswers(DEF, { ...good, q6: 'yes', q7: '' });
  assert.equal(r.errors.q7, 'שאלת חובה');
  assert.equal(isVisible(DEF.items.find(i => i.id === 'q7'), { q6: 'yes' }, DEF), true);
  // a draft: missing answers are listed, not errors; a bad value is still an error
  r = validateAnswers(DEF, { q1: 'דוד', q4: '12', q3: '1890-01-01' }, { partial: true });
  assert.deepEqual(r.missing.sort(), ['q2', 'q6'], 'a question with a bad value is an error, not a missing answer');
  assert.ok(r.errors.q4 && r.errors.q3);
  const ident = extractIdent(DEF, validateAnswers(DEF, good).answers);
  assert.deepEqual({ f: ident.firstName, l: ident.lastName, b: ident.birthDate, p: ident.phones, e: ident.emails },
    { f: 'מנחם מענדל', l: 'כהן', b: '2008-03-14', p: ['+972581234501'], e: ['abba@example.test'] });
  assert.deepEqual(pagesOf(DEF).map(p => [p.title, p.items.length]), [['פרטים אישיים', 5], ['שאלות', 4]]);
  assert.equal(describeAnswers(DEF, validateAnswers(DEF, { ...good, q8: ['b'] }).answers).find(x => x.id === 'q8').text, 'טאבלט');
  assert.throws(() => cleanDefinition({ items: [{ id: 'a', type: 'text', label: 'x', role: 'firstName' }, { id: 'b', type: 'text', label: 'y', role: 'firstName' }] }), /יותר משאלה אחת/);
  assert.throws(() => cleanDefinition({ items: [{ id: 'a', type: 'text', label: 'x', showIf: { item: 'zz', op: 'is', value: '1' } }] }), /מפנה לשאלה/);
  assert.throws(() => cleanDefinition({ items: [{ id: 'a', type: 'choice', label: 'x' }] }), /חסרות אפשרויות/);

  // storage: a sensitive answer is dropped unless the setting allows it, and then it is stored encrypted
  const t = await admApp();
  try {
    await t.db.query(`INSERT INTO adm_forms (id, kind, slug, title, draft, published, version) VALUES ('f1', 'applicant', 'f1', 'בדיקה', $1, $1, 1)`, [JSON.stringify(DEF)]);
    await t.db.query(`INSERT INTO adm_form_versions (form_id, version, definition) VALUES ('f1', 1, $1)`, [JSON.stringify(DEF)]);
    const form = { id: 'f1', version: 1 };
    const row = await createSubmission(t.db, { form, db: t.db });
    // the default now keeps sensitive answers (the manager's decision); switch it off to check that nothing is stored then
    await t.db.query(`INSERT INTO settings (key, value) VALUES ('admissions', '{"sensitiveAnswers": false}')`);
    let out = await storeAnswers(t.db, cipher, row, DEF, { ...good, q8: ['a'], q9: 'פרט רגיש' });
    assert.equal(out.answers.q9, undefined);
    let saved = (await t.db.query('SELECT * FROM adm_submissions WHERE id = $1', [row.id])).rows[0];
    assert.equal(saved.secret_answers, null);
    assert.equal(saved.ident.lastName, 'כהן');
    await t.db.query(`UPDATE settings SET value = '{"sensitiveAnswers": true}' WHERE key = 'admissions'`);
    out = await storeAnswers(t.db, cipher, saved, DEF, { ...good, q8: ['a'], q9: 'פרט רגיש' });
    saved = (await t.db.query('SELECT * FROM adm_submissions WHERE id = $1', [row.id])).rows[0];
    assert.equal(saved.answers.q9, undefined, 'never in the plain column');
    assert.ok(saved.secret_answers.startsWith('v1.') && !saved.secret_answers.includes('רגיש'));
    assert.equal(readAnswers(cipher, saved).q9, 'פרט רגיש');
    assert.equal((await describeSubmission(t.db, cipher, saved)).find(x => x.id === 'q9').text, 'מוסתר');
    assert.equal((await describeSubmission(t.db, cipher, saved, { secrets: true })).find(x => x.id === 'q9').text, 'פרט רגיש');
  } finally { await t.close(); }
});

test('admissions files: the type is taken from the content, not from what the browser claims', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(40)]);
  assert.equal(sniffMime(png), 'image/png');
  assert.equal(sniffMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')), null);
  assert.equal(fileFromDataUrl(`data:image/jpeg;base64,${png.toString('base64')}`, { accept: 'image' }).mime, 'image/png');
  assert.throws(() => fileFromDataUrl(`data:image/png;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`), /אפשר להעלות/);
  assert.throws(() => fileFromDataUrl(`data:application/pdf;base64,${png.toString('base64')}`, { accept: 'pdf' }), /PDF/);
  assert.throws(() => fileFromDataUrl(`data:image/png;base64,${png.toString('base64')}`, { maxBytes: 10 }), /גדול מדי/);
});

test('admissions stages: derived from the facts; approved for placement only when accepted, attended and nothing blocks', async () => {
  assert.deepEqual([GRADES.length, GRADES.at(-1)], [10, 'ד']);
  assert.equal(deriveStage({}, {}), 'applied');
  assert.equal(deriveStage({}, { questionnaire: true, recommendation: true }), 'ready');
  assert.equal(deriveStage({ grade: 'ב+' }, { questionnaire: true }), 'graded');
  assert.equal(deriveStage({ decision: 'conditional', conditions: [{ status: 'open' }] }), 'conditional');
  assert.equal(deriveStage({ decision: 'accepted', arrivedAt: 'x' }), 'arrived');
  assert.equal(deriveStage({ decision: 'rejected', arrivedAt: 'x', approvedAt: 'x' }), 'rejected');
  assert.deepEqual(placementCheck({ decision: 'accepted', assemblyAt: 'x', conditions: [] }), { ok: true, blockers: [] });
  assert.equal(placementCheck({ decision: 'conditional', assemblyAt: 'x', conditions: [{ status: 'open', blocks: 'placement', text: 'משכון' }] }).ok, false);
  assert.equal(placementCheck({ decision: 'conditional', assemblyAt: 'x', conditions: [{ status: 'open', blocks: 'none' }] }).ok, true);
  assert.equal(placementCheck({ decision: 'accepted', assemblyAt: 'x', hold: true }).ok, false);

  const t = await admApp();
  try {
    const a = await createApplicant(t.db, { season: '5788', ident: { firstName: 'יוסף', lastName: 'לוי', birthDate: '2008-01-02', phones: ['+19295550111'] } });
    assert.ok(a.no >= 1001);
    // the birth date never moves by a day, whatever the machine's time zone and the database driver
    assert.equal(a.birthDate, '2008-01-02');
    assert.equal((await loadApplicant(t.db, a.id)).birthDate, '2008-01-02');
    assert.equal(isoDate(new Date('2008-01-02T00:00:00.000Z')), '2008-01-02');       // PGlite: UTC midnight
    assert.equal(isoDate(new Date(2008, 0, 2)), '2008-01-02');                       // node-postgres: local midnight
    assert.equal(isoDate('2008-01-02'), '2008-01-02');
    let r = await recompute(t.db, a.id);
    assert.equal(r.stage, 'applied');
    assert.deepEqual(r.missing, ['questionnaire', 'recommendation']);
    await applyIdent(t.db, a.id, { firstName: 'אחר', email: 'y@example.test', emails: ['y@example.test'] });
    r = await loadApplicant(t.db, a.id);
    assert.equal(r.firstName, 'יוסף', 'a filled field is not overwritten');
    assert.deepEqual([r.email, r.emails], ['y@example.test', ['y@example.test']]);
    // accepted on a condition that blocks placement: attending the assembly is not enough until the condition is done
    const cond = [{ id: 'c1', kind: 'deposit', text: 'משכון', blocks: 'placement', status: 'open' }];
    await t.db.query(`UPDATE adm_applicants SET decision = 'conditional', conditions = $2, assembly_at = now(), arrived_at = now(), intro_file = 'f-x' WHERE id = $1`, [a.id, JSON.stringify(cond)]);
    r = await recompute(t.db, a.id);
    assert.equal(r.stage, 'assembly');
    assert.equal(r.approvedAt, null);
    assert.ok(r.missing.includes('conditions'));
    await t.db.query(`UPDATE adm_applicants SET conditions = $2 WHERE id = $1`, [a.id, JSON.stringify([{ ...cond[0], status: 'done' }])]);
    r = await recompute(t.db, a.id);
    assert.equal(r.stage, 'approved');
    assert.equal(r.approvedBy, 'auto');
    // a manual hold takes the approval back
    await t.db.query('UPDATE adm_applicants SET hold = true WHERE id = $1', [a.id]);
    r = await recompute(t.db, a.id);
    assert.equal(r.approvedAt, null);
    assert.equal(r.stage, 'assembly');
    const kinds = (await t.db.query('SELECT kind FROM adm_events WHERE applicant_id = $1 ORDER BY id', [a.id])).rows.map(x => x.kind);
    assert.ok(kinds.includes('placement.approved') && kinds.includes('placement.revoked') && kinds.includes('applicant.created'));
  } finally { await t.close(); }
});
