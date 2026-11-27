// Round 12, admissions, part A: the forms engine on the staff side (the question builder's routes, reading and correcting a filled form, files).
// What is protected here: a published form cannot be broken by accident (publishing is a separate step, every version is kept, ids are never
// reused, a question with answers cannot be deleted), who may see what (sensitive answers, files), and that the staff's corrections are logged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, cipher } from './adm-helpers.mjs';
import { DEFAULT_FORMS, YESHIVOT } from '../src/adm-default-forms.mjs';
import { admForms } from '../src/adm-forms.mjs';
import { cleanDefinition, inputItems, ROLES } from '../public/adm-form-core.mjs';
import { diffDefinitions, definitionProblems, collectIds, newSubId, sameDefinition, conditionText } from '../public/adm-form-diff.mjs';
import { createApplicant } from '../src/adm-core.mjs';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(60, 7)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(60, 32)]);
const dataUrl = (bytes, mime = 'image/png') => `data:${mime};base64,${bytes.toString('base64')}`;
const clone = v => JSON.parse(JSON.stringify(v));

const getForm = async (t, id = 'applicant') => (await t.call('GET', `/api/admissions/form?id=${id}`)).body;
const save = (t, id, draft, extra = {}, who = 'admin') => t.call('POST', '/api/admissions/form/save', { id, draft, ...extra }, who);
const publish = (t, id, extra = {}) => t.call('POST', '/api/admissions/form/publish', { id, ...extra });
/** The minimum a staff member types from a paper questionnaire */
const PAPER = { lastName: 'ברגר', firstName: 'שלום דובער', birthDate: '2008-05-06', city: 'כפר חב״ד', fatherName: 'יעקב', motherName: 'רבקה',
  fatherEmail: 'Father.Berger@Example.TEST', phone: '058-555-0142', yeshiva: 'tzfat', yeshivaKetana: 'לוד', otherPlans: 'no', smartphone: 'no' };

test('default forms: this year\'s questions, with the birth date and the parents\' phones added, and the sensitive details (ID, passport, medical, family, background) asked and kept encrypted', () => {
  const [applicant, recommendation] = DEFAULT_FORMS.map(f => ({ ...f, def: cleanDefinition(f.definition) }));
  const roles = def => new Set(inputItems(def).map(i => i.role).filter(Boolean));
  for (const r of ['firstName', 'lastName', 'nickname', 'birthDate', 'phone', 'email', 'fatherName', 'motherName', 'fatherPhone', 'motherPhone', 'fatherEmail', 'motherEmail', 'city', 'yeshiva', 'yeshivaKetana', 'friends', 'photo']) {
    assert.ok(roles(applicant.def).has(r), `applicant form has the role ${r}`);
  }
  const item = (f, id) => f.def.items.find(i => i.id === id);
  assert.equal(item(applicant, 'birthDate').required, true);
  assert.equal(item(applicant, 'motherEmail').required, undefined, 'the mother\'s e-mail is optional');
  assert.deepEqual([item(applicant, 'yeshiva').type, item(applicant, 'yeshiva').options.length, item(applicant, 'yeshiva').allowOther], ['select', YESHIVOT.length, true]);
  assert.equal(YESHIVOT.length, 19);
  // yes / no with a text box only on yes
  for (const [q, more] of [['otherPlans', 'otherPlansWhat'], ['smartphone', 'smartphoneWhat']]) {
    assert.deepEqual(item(applicant, q).options.map(o => o.id), ['yes', 'no']);
    assert.deepEqual(item(applicant, more).showIf, { item: q, op: 'is', value: ['yes'] });
  }
  const consents = applicant.def.items.filter(i => i.type === 'consent');
  assert.equal(consents.length, 6, 'the five yeshiva consents plus the privacy consent');
  assert.ok(consents.every(c => c.required && c.label.length > 60), 'every consent carries its full text');
  // the manager decided (20.11.2026) to keep ID, passport and medical details: asked, sensitive (encrypted), with explicit consent
  for (const id of ['idNumber', 'passportNumber', 'medical']) assert.equal(item(applicant, id).sensitive, true, `${id} is sensitive`);
  assert.equal(item(applicant, 'privacyConsent').required, true, 'the privacy consent is required');
  // the recommendation: six words over nine rows, ids that the grading hint relies on
  const rating = item(recommendation, 'rating');
  assert.deepEqual(rating.scale.map(s => s.id), ['s1', 's2', 's3', 's4', 's5', 's6']);
  assert.deepEqual(rating.scale.map(s => s.label), ['מצוין מאוד', 'מצוין', 'טוב מאוד', 'טוב', 'ממוצע', 'חלש']);
  assert.deepEqual(rating.rows.map(r => r.id), ['nigleh', 'chassidus', 'kima', 'zmanim', 'hasmada', 'midos', 'chassidish', 'chaver', 'levush']);
  assert.deepEqual(item(recommendation, 'fullDay').options.map(o => o.id), ['full', 'most', 'hard']);
  assert.deepEqual(item(recommendation, 'devices').options.map(o => o.id), ['ok', 'watch']);
  assert.deepEqual(item(recommendation, 'howLong').options.map(o => o.id), ['year', 'trial']);
  assert.deepEqual(item(recommendation, 'smartphone').options.map(o => o.id), ['no', 'yes', 'unsure']);
  assert.equal(item(recommendation, 'years').type, 'multi');
  for (const id of ['family', 'background']) assert.deepEqual([!!item(recommendation, id).off, item(recommendation, id).sensitive], [false, true], `${id} is asked and sensitive`);
  for (const r of ['recName', 'recYeshiva', 'firstName', 'lastName', 'birthDate']) assert.ok(roles(recommendation.def).has(r));
  // every role is used by a type that fits it
  for (const f of [applicant, recommendation]) for (const i of f.def.items.filter(x => x.role)) assert.ok(ROLES.find(r => r.key === i.role).types.includes(i.type));
});

test('forms routes: only whoever manages admissions; a grade-only user reads a filled form without its sensitive answers', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('manager'); await t.login('registrar'); await t.mashgiach();
    const gets = ['/api/admissions/forms', '/api/admissions/form?id=applicant', '/api/admissions/form/version?id=applicant&version=1', '/api/admissions/submission?id=sub-x', '/api/admissions/file?id=f-xxxxxx'];
    const posts = ['/api/admissions/form/save', '/api/admissions/form/publish', '/api/admissions/form/open', '/api/admissions/form/discard', '/api/admissions/form/restore',
      '/api/admissions/form/create', '/api/admissions/form/delete', '/api/admissions/form/preview', '/api/admissions/submission/save', '/api/admissions/file'];
    for (const who of ['registrar', 'mashgiach']) {
      for (const p of gets) assert.equal((await t.call('GET', p, null, who)).status, 403, `${who} GET ${p}`);
      for (const p of posts) assert.equal((await t.call('POST', p, { id: 'applicant', answers: {} }, who)).status, 403, `${who} POST ${p}`);
    }
    for (const p of gets) assert.equal((await t.call('GET', p, null, 'nobody')).status, 401, `signed out GET ${p}`);
    for (const p of posts) assert.equal((await t.call('POST', p, { id: 'applicant' }, 'nobody')).status, 401, `signed out POST ${p}`);
    // nothing was created by the refused calls; the first real call creates the two default forms as unpublished drafts
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_forms')).rows[0].n, 0);
    const list = await t.call('GET', '/api/admissions/forms', null, 'manager');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.forms.map(f => [f.id, f.state, f.isOpen, f.builtin, f.version]), [['applicant', 'never', false, true, 0], ['recommendation', 'never', false, true, 0]]);
    assert.ok(list.body.forms[0].url.endsWith('/rishum') && list.body.forms[1].url.endsWith('/hamlatza'));
    // missing and unknown ids: 400 and 404, never a fault
    assert.equal((await t.call('GET', '/api/admissions/form')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/form?id=nope')).status, 404);
    assert.equal((await t.call('GET', '/api/admissions/form?id=a/b')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/form/version?id=applicant&version=x')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/form/version?id=applicant&version=7')).status, 404);
    assert.equal((await t.call('GET', '/api/admissions/submission')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/submission?id=sub-nope')).status, 404);
    assert.equal((await t.call('GET', '/api/admissions/file')).status, 400);
    assert.equal((await t.call('GET', '/api/admissions/file?id=f-nope')).status, 404);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'server'")).rows[0].n, 0);

    // a recommendation with a sensitive answer (the manager switched the question on and allowed sensitive answers)
    await t.call('POST', '/api/admissions/settings', { settings: { sensitiveAnswers: true } });
    const rec = (await getForm(t, 'recommendation')).form;
    const draft = clone(rec.draft);
    draft.items.find(i => i.id === 'family').off = false;
    assert.equal((await save(t, 'recommendation', draft)).status, 200);
    assert.equal((await publish(t, 'recommendation', { open: true })).status, 200);
    const made = await t.call('POST', '/api/admissions/submission/save', { formId: 'recommendation', submit: true,
      answers: { recName: 'הרב לוי', lastName: 'ברגר', firstName: 'שלום דובער', family: 'other:פרט רגיש מאוד', notes: 'בחור רציני' } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const stored = (await t.db.query('SELECT answers, secret_answers FROM adm_submissions WHERE id = $1', [made.body.id])).rows[0];
    assert.equal(stored.answers.family, undefined, 'never in the plain column');
    assert.ok(stored.secret_answers.startsWith('v1.'));
    const asManager = (await t.call('GET', `/api/admissions/submission?id=${made.body.id}`, null, 'manager')).body;
    assert.equal(asManager.answers.find(a => a.id === 'family').text, 'פרט רגיש מאוד');
    assert.deepEqual([asManager.form.kind, asManager.form.version, asManager.submission.source, asManager.submission.status], ['recommendation', 1, 'staff', 'submitted']);
    // grade only: sees the form, not the sensitive answer, cannot ask for the raw values, cannot write
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-mash', 'admissions.grade', true)");
    const asGrader = await t.call('GET', `/api/admissions/submission?id=${made.body.id}`, null, 'mashgiach');
    assert.equal(asGrader.status, 200);
    const hidden = asGrader.body.answers.find(a => a.id === 'family');
    assert.deepEqual([hidden.text, hidden.value, hidden.hidden], ['מוסתר', null, true]);
    assert.equal(asGrader.body.answers.find(a => a.id === 'notes').text, 'בחור רציני');
    assert.ok(!JSON.stringify(asGrader.body).includes('רגיש מאוד'));
    assert.equal((await t.call('GET', `/api/admissions/submission?id=${made.body.id}&edit=1`, null, 'mashgiach')).status, 403);
    assert.equal((await t.call('GET', '/api/admissions/forms', null, 'mashgiach')).status, 403);
    assert.equal((await t.call('POST', '/api/admissions/submission/save', { id: made.body.id, answers: { notes: 'x' } }, 'mashgiach')).status, 403);
    // view only (no manage): the same: no sensitive answers
    await t.db.query("UPDATE user_permission_overrides SET permission = 'admissions.view' WHERE user_id = 'u-mash'");
    const asViewer = (await t.call('GET', `/api/admissions/submission?id=${made.body.id}`, null, 'mashgiach')).body;
    assert.equal(asViewer.answers.find(a => a.id === 'family').text, 'מוסתר');
  } finally { await t.close(); }
});

test('saving a draft: a bad definition is refused with a Hebrew explanation, and nothing reaches the public before publishing', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    const { form } = await getForm(t);
    const bad = async (change, pattern) => {
      const draft = clone(form.draft); change(draft);
      const r = await save(t, 'applicant', draft);
      assert.equal(r.status, 400, JSON.stringify(r.body).slice(0, 200));
      assert.match(r.body.error, pattern);
    };
    await bad(d => { d.items.find(i => i.id === 'city').label = '  '; }, /בלי נוסח/);
    await bad(d => { d.items.find(i => i.id === 'otherPlans').options = []; }, /חסרות אפשרויות/);
    await bad(d => { d.items.find(i => i.id === 'city').type = 'riddle'; }, /סוג שאלה לא מוכר/);
    await bad(d => { d.items.push({ id: 'city', type: 'text', label: 'עוד עיר' }); }, /כפול/);
    await bad(d => { d.items.find(i => i.id === 'nickname').role = 'firstName'; }, /יותר משאלה אחת/);
    await bad(d => { d.items.find(i => i.id === 'city').role = 'birthDate'; }, /לא מתאים לסוג השאלה/);
    await bad(d => { const i = d.items.findIndex(x => x.id === 'otherPlansWhat'); const [x] = d.items.splice(i, 1); d.items.splice(1, 0, x); }, /לא נמצאת לפניה/);
    await bad(d => { d.items.find(i => i.id === 'otherPlansWhat').showIf = { item: 'otherPlans', op: 'is', value: [] }; }, /לא נבחרה תשובה/);
    assert.equal((await save(t, 'applicant', { items: 'x' })).status, 400);
    assert.equal((await save(t, 'applicant', clone(form.draft), { title: 'x' })).status, 400);
    assert.match((await save(t, 'applicant', clone(form.draft), { settings: { verify: 'start', channels: [] } })).body.error, /לפחות דרך אחת/);
    assert.match((await save(t, 'applicant', clone(form.draft), { settings: { editAfter: 'whenever' } })).body.error, /לא מוכרת/);
    assert.equal((await save(t, 'nope', clone(form.draft))).status, 404);
    // the same problems are shown next to the question in the builder, before the server is asked
    const broken = clone(form.draft);
    broken.items.find(i => i.id === 'city').label = '';
    broken.items.find(i => i.id === 'otherPlans').options = [];
    assert.deepEqual(definitionProblems(broken).map(p => p.id).sort(), ['city', 'otherPlans']);
    assert.deepEqual(definitionProblems(form.draft), []);

    // a good save: the title and settings are kept, unknown settings are dropped, the public version is untouched
    const draft = clone(form.draft);
    draft.items.find(i => i.id === 'city').label = 'עיר מגורים (של ההורים)';
    const ok = await save(t, 'applicant', draft, { title: 'שאלון לתלמיד תשפ״ח', settings: { verify: 'submit', channels: ['email', 'pigeon'], editAfter: 'all', closedText: 'ההרשמה תיפתח בקרוב', nonsense: 1 } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.form.settings, { verify: 'submit', channels: ['email'], editAfter: 'all', closedText: 'ההרשמה תיפתח בקרוב' });
    assert.deepEqual([ok.body.form.title, ok.body.form.state, ok.body.form.version, ok.body.form.published], ['שאלון לתלמיד תשפ״ח', 'never', 0, null]);
    assert.equal((await t.pub('GET', '/api/apply/form?slug=rishum')).body?.items, undefined, 'an unpublished draft is not served to the public');
    const audit = (await t.db.query("SELECT after FROM audit_log WHERE action = 'admissions.form.save' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.match(JSON.stringify(audit.after), /עיר מגורים/);

    // two people editing: whoever saves over a stale copy is told, and does not overwrite
    const stale = await save(t, 'applicant', clone(form.draft), { rev: form.rev });
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /נשמר בינתיים/);
    assert.equal((await save(t, 'applicant', clone(draft), { rev: ok.body.form.rev })).status, 200);
  } finally { await t.close(); }
});

test('publishing: an explicit step that makes a new version; old versions and the forms filled in them stay as they were', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    let { form } = await getForm(t);
    // opening before the first publish is refused; a form with no name questions cannot be published
    assert.match((await t.call('POST', '/api/admissions/form/open', { id: 'applicant', open: true })).body.error, /עוד לא פורסם/);
    assert.match((await t.call('POST', '/api/admissions/form/discard', { id: 'applicant' })).body.error, /עוד לא פורסם/);
    const noNames = clone(form.draft);
    noNames.items.find(i => i.id === 'firstName').off = true;
    await save(t, 'applicant', noNames);
    const refused = await publish(t, 'applicant');
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /שם פרטי של התלמיד/);
    await save(t, 'applicant', clone(form.draft));

    const first = await publish(t, 'applicant', { open: true });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual([first.body.version, first.body.form.state, first.body.form.isOpen, first.body.changes.first], [1, 'published', true, true]);
    assert.match((await publish(t, 'applicant')).body.error, /אין שינויים לפרסם/);

    // a form filled in version 1
    const v1 = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', answers: PAPER, submit: true });
    assert.equal(v1.status, 200, JSON.stringify(v1.body));

    // version 2: a question re-worded, one switched off, one added. Until it is published the public version does not move.
    const draft = clone(form.draft);
    draft.items.find(i => i.id === 'city').label = 'עיר ומדינה';
    draft.items.find(i => i.id === 'nickname').off = true;
    draft.items.push({ id: 'q-new', type: 'choice', label: 'שאלה חדשה', required: true, options: [{ id: 'o1', label: 'א' }, { id: 'o2', label: 'ב' }] });
    const saved = await save(t, 'applicant', draft);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.form.state, saved.body.form.version], ['changed', 1]);
    assert.equal(saved.body.form.published.items.find(i => i.id === 'city').label, 'עיר מגורים');
    // the summary the manager sees before publishing says exactly what changes
    const ch = saved.body.changes;
    assert.deepEqual([ch.added.map(i => i.id), ch.removed, ch.changed.map(c => c.id).sort(), ch.total], [['q-new'], [], ['city', 'nickname'], 3]);
    assert.match(ch.changed.find(c => c.id === 'city').what.join(' '), /"עיר מגורים" ← "עיר ומדינה"/);
    assert.match(ch.changed.find(c => c.id === 'nickname').what.join(' '), /כובתה/);
    assert.equal((await t.call('GET', '/api/admissions/forms')).body.forms[0].changes, 3);

    const second = await publish(t, 'applicant', { rev: saved.body.form.rev });
    assert.deepEqual([second.status, second.body.version, second.body.form.isOpen], [200, 2, true]);
    const info = await getForm(t);
    assert.deepEqual(info.versions.map(v => [v.version, v.by, v.submissions]), [[1, 'מנהל המערכת', 1], [2, 'מנהל המערכת', 0]].map(([v, , n]) => [v, info.versions[0].by, n]));
    assert.ok(info.versions[0].by, 'who published is named');
    const old = await t.call('GET', '/api/admissions/form/version?id=applicant&version=1');
    assert.equal(old.body.definition.items.find(i => i.id === 'city').label, 'עיר מגורים');
    const newer = await t.call('GET', '/api/admissions/form/version?id=applicant&version=2');
    assert.deepEqual(newer.body.changes.added.map(i => i.id), ['q-new']);

    // the form filled in version 1 still shows the questions as they were asked then
    const shown = (await t.call('GET', `/api/admissions/submission?id=${v1.body.id}`)).body;
    assert.deepEqual([shown.form.version, shown.form.currentVersion], [1, 2]);
    assert.equal(shown.answers.find(a => a.id === 'city').label, 'עיר מגורים');
    assert.ok(shown.answers.some(a => a.id === 'nickname'), 'the question that was later switched off is still part of the old form');
    assert.ok(!shown.answers.some(a => a.id === 'q-new'));
    // a new staff entry is made in version 2
    const v2 = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', answers: { ...PAPER, firstName: 'אחר', lastName: 'לגמרי', birthDate: '2007-01-09', phone: '', fatherEmail: 'other@example.test', 'q-new': 'o2' }, submit: true });
    assert.equal((await t.call('GET', `/api/admissions/submission?id=${v2.body.id}`)).body.form.version, 2);

    // discard: the draft goes back to what is published; restore: an old version becomes the draft (and is not published by itself)
    const again = clone(info.form.draft);
    again.items.find(i => i.id === 'city').label = 'ניסוי';
    await save(t, 'applicant', again);
    const dropped = await t.call('POST', '/api/admissions/form/discard', { id: 'applicant' });
    assert.deepEqual([dropped.body.form.state, dropped.body.changes.total], ['published', 0]);
    const restored = await t.call('POST', '/api/admissions/form/restore', { id: 'applicant', version: 1 });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual([restored.body.form.state, restored.body.form.version], ['changed', 2]);
    const back = restored.body.form.draft.items;
    assert.equal(back.find(i => i.id === 'city').label, 'עיר מגורים');
    assert.equal(back.find(i => i.id === 'q-new').off, true, 'a question that has answers is kept, switched off, when an older version is restored');
    assert.equal((await t.call('POST', '/api/admissions/form/restore', { id: 'applicant', version: 9 })).status, 404);
    // closing keeps the questions and stores what the public is told
    const closed = await t.call('POST', '/api/admissions/form/open', { id: 'applicant', open: false, closedText: 'ההרשמה הסתיימה' });
    assert.deepEqual([closed.body.form.isOpen, closed.body.form.settings.closedText, closed.body.form.version], [false, 'ההרשמה הסתיימה', 2]);
    assert.equal((await t.call('POST', '/api/admissions/form/open', { id: 'applicant' })).status, 400);
    const kinds = (await t.db.query("SELECT action FROM audit_log WHERE action LIKE 'admissions.form.%' ORDER BY id")).rows.map(r => r.action.replace('admissions.form.', ''));
    for (const k of ['save', 'publish', 'discard', 'restore', 'close']) assert.ok(kinds.includes(k), `audit has form.${k}`);
  } finally { await t.close(); }
});

test('a question id is never reused; a question with answers is switched off, not deleted; a published question keeps its type', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    const { form, usedIds } = await getForm(t);
    assert.ok(usedIds.includes('city') && usedIds.includes('s-student'));
    // add a question, save, delete it, and try to bring the id back as another question
    const withTemp = clone(form.draft);
    withTemp.items.push({ id: 'temp1', type: 'text', label: 'זמנית' });
    assert.equal((await save(t, 'applicant', withTemp)).status, 200);
    assert.equal((await save(t, 'applicant', clone(form.draft))).status, 200, 'a question without answers can be deleted');
    assert.ok((await getForm(t)).usedIds.includes('temp1'), 'the id of a deleted question stays taken');
    const reuse = clone(form.draft);
    reuse.items.push({ id: 'temp1', type: 'number', label: 'שאלה אחרת לגמרי' });
    const r = await save(t, 'applicant', reuse);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /כבר שימש/);
    // option ids too: what was once an option of a question is remembered
    const opts = clone(form.draft);
    opts.items.find(i => i.id === 'otherPlans').options.push({ id: 'maybe', label: 'אולי' });
    await save(t, 'applicant', opts);
    await save(t, 'applicant', clone(form.draft));
    const used = (await getForm(t)).usedSubIds.otherPlans;
    assert.ok(used.includes('maybe') && used.includes('yes'));
    assert.equal(newSubId('o', ['o1', 'o2', 'gone']), 'o4');
    assert.deepEqual(collectIds({ items: [{ id: 'a', options: [{ id: 'x' }] }] }, { items: ['z'], subs: { a: ['w'] } }), { items: ['z', 'a'], subs: { a: ['w', 'x'] } });

    await publish(t, 'applicant', { open: true });
    const sub = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', answers: PAPER, submit: true });
    assert.equal(sub.status, 200, JSON.stringify(sub.body));
    const info = await getForm(t);
    assert.equal(info.answered.city, 1);
    assert.equal(info.publishedTypes.city, 'text');
    // deleting a question that has answers: refused, with the way out
    const del = clone(form.draft);
    del.items = del.items.filter(i => i.id !== 'city');
    const refused = await save(t, 'applicant', del);
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /כבר התקבלו תשובות \(1\).*לכבות/s);
    // switching it off is the way
    const off = clone(form.draft);
    off.items.find(i => i.id === 'city').off = true;
    assert.equal((await save(t, 'applicant', off)).status, 200);
    // a published question that nobody answered yet may be deleted
    const noAnswers = clone(off);
    noAnswers.items = noAnswers.items.filter(i => i.id !== 'smartphoneWhat');
    assert.equal((await save(t, 'applicant', noAnswers)).status, 200);
    // the type of a published question: text to long text is fine, text to a number is not
    const longer = clone(off);
    longer.items.find(i => i.id === 'staffContact').type = 'longtext';
    assert.equal((await save(t, 'applicant', longer)).status, 200);
    const retyped = clone(off);
    retyped.items.find(i => i.id === 'staffContact').type = 'number';
    const typeRefused = await save(t, 'applicant', retyped);
    assert.equal(typeRefused.status, 400);
    assert.match(typeRefused.body.error, /אי אפשר לשנות את הסוג/);
  } finally { await t.close(); }
});

test('the summary of changes (pure): added, removed, re-worded, options, order, texts', () => {
  const a = cleanDefinition({ intro: { title: 'א', text: 'פתיח' }, done: { title: 'ת', text: '' }, items: [
    { id: 'q1', type: 'text', label: 'שם' },
    { id: 'q2', type: 'choice', label: 'צבע', options: [{ id: 'o1', label: 'אדום' }, { id: 'o2', label: 'כחול' }] },
    { id: 'q3', type: 'longtext', label: 'הערות' },
  ] });
  const b = clone(a);
  b.intro.text = 'פתיח אחר';
  b.items[1].options = [{ id: 'o1', label: 'אדום כהה' }, { id: 'o3', label: 'ירוק' }];
  b.items[1].required = true;
  b.items[0].showIf = undefined;
  b.items = [b.items[1], b.items[0], { id: 'q4', type: 'consent', label: 'מאשר' }];
  const d = diffDefinitions(a, b);
  assert.deepEqual([d.first, d.added.map(i => i.id), d.removed.map(i => i.id), d.changed.map(c => c.id), d.moved, d.texts], [false, ['q4'], ['q3'], ['q2'], true, ['הפתיח']]);
  const what = d.changed[0].what.join(' | ');
  assert.match(what, /נהייתה שאלת חובה/);
  assert.match(what, /נוספו "ירוק"/);
  assert.match(what, /הוסרו "כחול"/);
  assert.match(what, /"אדום" ← "אדום כהה"/);
  assert.equal(d.total, 5);
  assert.equal(diffDefinitions(a, clone(a)).total, 0);
  assert.equal(sameDefinition(a, JSON.parse(JSON.stringify(a, Object.keys(a).sort().reverse()))), false, 'a real difference is seen');
  assert.equal(sameDefinition({ x: 1, y: [1, { b: 2, a: 1 }] }, { y: [1, { a: 1, b: 2 }], x: 1 }), true, 'key order does not matter');
  assert.equal(diffDefinitions(null, a).first, true);
  const cond = cleanDefinition({ items: [a.items[1], { id: 'q9', type: 'text', label: 'איזה', showIf: { item: 'q2', op: 'not', value: ['o1'] } }] });
  assert.equal(conditionText(cond, cond.items[1]), 'מוצגת רק אם התשובה על "צבע" אינה "אדום"');
});

test('preview link: shows the draft for two hours, and is not a way in', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    const { form } = await getForm(t);
    const draft = clone(form.draft);
    draft.items.find(i => i.id === 'city').label = 'נוסח שעוד לא פורסם';
    await save(t, 'applicant', draft);
    const made = await t.call('POST', '/api/admissions/form/preview', { id: 'applicant' });
    assert.equal(made.status, 200);
    const token = new URL(made.body.url).searchParams.get('preview');
    assert.ok(token.length >= 24 && made.body.url.includes('talmidim.'), made.body.url);
    const link = (await t.db.query("SELECT * FROM adm_links WHERE purpose = 'preview'")).rows;
    assert.equal(link.length, 1);
    assert.deepEqual([link[0].form_id, link[0].submission_id, link[0].contact_value, link[0].created_by], ['applicant', null, null, 'u-admin']);
    assert.ok(!JSON.stringify(link[0]).includes(token), 'only the hash of the token is stored');
    const life = new Date(link[0].expires_at).getTime() - Date.now();
    assert.ok(life > 115 * 60_000 && life <= 120 * 60_000 + 5000, `two hours (${life})`);
    assert.equal((await t.call('POST', '/api/admissions/form/preview', { id: 'nope' })).status, 404);

    // the function the public site uses: the draft while the link lives, nothing afterwards
    let clock = new Date();
    const forms = admForms({ db: t.db, cipher, now: () => clock, publicBase: () => 'http://talmidim.localhost' });
    const seen = await forms.previewForm(token);
    assert.equal(seen.form.id, 'applicant');
    assert.equal(seen.definition.items.find(i => i.id === 'city').label, 'נוסח שעוד לא פורסם');
    assert.equal(await forms.previewForm(`${token}x`), null);
    assert.equal(await forms.previewForm(''), null);
    assert.equal(await forms.previewForm(null), null);
    clock = new Date(Date.now() + 121 * 60_000);
    assert.equal(await forms.previewForm(token), null, 'expired after two hours');

    // it opens no session on the public site and saves nothing: not a resume link, not an invitation
    const open = await t.pub('POST', '/api/apply/open', { token });
    assert.ok(open.status >= 400, `a preview token must not open a session (${open.status})`);
    const jar = t.pubJar();
    const asDraft = await t.pub('POST', '/api/apply/draft', { slug: 'rishum', preview: token, answers: { city: 'x' } }, { jar });
    assert.ok(asDraft.status >= 400, `a preview token must not save a draft (${asDraft.status})`);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions')).rows[0].n, 0);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_sessions')).rows[0].n, 0);
  } finally { await t.close(); }
});

test('a form typed or corrected by the staff: source staff, every changed answer in the applicant\'s history, bad values refused whole', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    await getForm(t);
    assert.match((await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', answers: PAPER })).body.error, /עוד לא פורסם/);
    await publish(t, 'applicant', { open: true });
    assert.equal((await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant' })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/submission/save', { formId: 'nope', answers: {} })).status, 404);
    assert.equal((await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', applicantId: 'ap-nope', answers: PAPER })).status, 404);

    // a bad value: nothing is saved, and the message is per question
    const bad = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', answers: { ...PAPER, phone: '12', fatherEmail: 'not-a-mail' }, submit: true });
    assert.deepEqual([bad.status, bad.body.ok, Object.keys(bad.body.errors).sort()], [200, false, ['fatherEmail', 'phone']]);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_submissions')).rows[0].n, 0);

    // a draft first (not yet in anybody's file), then sent
    const draft = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', answers: PAPER });
    assert.deepEqual([draft.status, draft.body.ok, draft.body.status, draft.body.applicantId], [200, true, 'draft', null]);
    assert.ok(draft.body.missing.includes('photo') && draft.body.missing.includes('termsDevices'), 'required answers that the paper lacks are listed, not refused');
    const sent = await t.call('POST', '/api/admissions/submission/save', { id: draft.body.id, answers: {}, submit: true });
    assert.deepEqual([sent.status, sent.body.status], [200, 'submitted']);
    const applicantId = sent.body.applicantId;
    assert.ok(applicantId, 'sending opens (or joins) an applicant file');
    const row = (await t.db.query('SELECT * FROM adm_submissions WHERE id = $1', [draft.body.id])).rows[0];
    assert.deepEqual([row.source, row.status, row.applicant_id, row.answers.fatherEmail, row.answers.phone, row.ident.lastName], ['staff', 'submitted', applicantId, 'father.berger@example.test', '+972585550142', 'ברגר']);
    let applicant = (await t.db.query('SELECT * FROM adm_applicants WHERE id = $1', [applicantId])).rows[0];
    assert.deepEqual([applicant.last_name, applicant.phone], ['ברגר', '+972585550142']);
    assert.ok(applicant.missing.includes('answers'), 'the file says that required answers are missing');
    let events = (await t.db.query('SELECT kind, actor, user_id, data FROM adm_events WHERE applicant_id = $1 ORDER BY id', [applicantId])).rows;
    assert.ok(events.some(e => e.kind === 'submission.staff' && e.user_id === 'u-admin' && e.data.submissionId === draft.body.id));

    // a correction: only what was sent changes; old and new values are in the history; the file follows the corrected phone
    const fix = await t.call('POST', '/api/admissions/submission/save', { id: draft.body.id, answers: { phone: '+1 929 555 0177', city: 'ירושלים', nickname: 'בערל', otherPlans: 'yes', otherPlansWhat: 'עבודה בערבים' } });
    assert.deepEqual([fix.status, fix.body.ok, fix.body.changed], [200, true, 5]);
    const after = (await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [draft.body.id])).rows[0].answers;
    assert.deepEqual([after.phone, after.city, after.lastName, after.yeshiva], ['+19295550177', 'ירושלים', 'ברגר', 'tzfat']);
    events = (await t.db.query("SELECT actor, user_id, data FROM adm_events WHERE applicant_id = $1 AND kind = 'answers.changed' ORDER BY id", [applicantId])).rows;
    assert.equal(events.length, 1);
    assert.deepEqual([events[0].actor, events[0].user_id, events[0].data.submissionId], ['staff', 'u-admin', draft.body.id]);
    const byItem = Object.fromEntries(events[0].data.changes.map(c => [c.itemId, [c.from, c.to]]));
    assert.deepEqual(byItem.city, ['כפר חב״ד', 'ירושלים']);
    assert.deepEqual(byItem.nickname, ['', 'בערל']);
    assert.deepEqual(byItem.otherPlans, ['לא', 'כן']);
    assert.match(byItem.phone.join(' → '), /972.*→.*929/);
    applicant = (await t.db.query('SELECT * FROM adm_applicants WHERE id = $1', [applicantId])).rows[0];
    assert.deepEqual([applicant.phone, applicant.city, applicant.nickname], ['+19295550177', 'ירושלים', 'בערל']);
    assert.ok(applicant.phones.includes('+972585550142') && applicant.phones.includes('+19295550177'), 'the earlier number is not lost');
    // clearing an answer, and a save that changes nothing writes no history
    const cleared = await t.call('POST', '/api/admissions/submission/save', { id: draft.body.id, answers: { nickname: null, city: 'ירושלים' } });
    assert.equal(cleared.body.changed, 1);
    assert.equal((await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [draft.body.id])).rows[0].answers.nickname, undefined);
    const same = await t.call('POST', '/api/admissions/submission/save', { id: draft.body.id, answers: { city: 'ירושלים' } });
    assert.equal(same.body.changed, 0);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_events WHERE applicant_id = $1 AND kind = 'answers.changed'", [applicantId])).rows[0].n, 2);
    // a bad correction leaves the stored answers alone
    const badFix = await t.call('POST', '/api/admissions/submission/save', { id: draft.body.id, answers: { city: 'חיפה', birthDate: '14/03/2008' } });
    assert.deepEqual([badFix.body.ok, Object.keys(badFix.body.errors)], [false, ['birthDate']]);
    assert.equal((await t.db.query('SELECT answers FROM adm_submissions WHERE id = $1', [draft.body.id])).rows[0].answers.city, 'ירושלים');
    // the staff reads it back for editing with the definition of its own version
    const edit = (await t.call('GET', `/api/admissions/submission?id=${draft.body.id}&edit=1`)).body;
    assert.equal(edit.values.city, 'ירושלים');
    assert.ok(edit.definition.items.some(i => i.id === 'city'));
    // a paper form typed straight into an existing file
    const other = await createApplicant(t.db, { season: '5788', ident: { firstName: 'זלמן', lastName: 'גורדון' } });
    const into = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', applicantId: other.id, submit: true, answers: { ...PAPER, firstName: 'זלמן', lastName: 'גורדון', phone: '' } });
    assert.deepEqual([into.status, into.body.applicantId], [200, other.id]);
    const audit = (await t.db.query("SELECT action FROM audit_log WHERE action LIKE 'admissions.submission.%' ORDER BY id")).rows.map(r => r.action);
    assert.ok(audit.includes('admissions.submission.create') && audit.includes('admissions.submission.edit'));
  } finally { await t.close(); }
});

test('sensitive answers and staff corrections: none added while the setting is off, none lost by correcting another answer', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    await t.call('POST', '/api/admissions/settings', { settings: { sensitiveAnswers: true } });
    const rec = (await getForm(t, 'recommendation')).form;
    const draft = clone(rec.draft);
    draft.items.find(i => i.id === 'family').off = false;
    await save(t, 'recommendation', draft);
    await publish(t, 'recommendation', { open: true });
    const made = await t.call('POST', '/api/admissions/submission/save', { formId: 'recommendation', answers: { recName: 'הרב כהן', lastName: 'לוין', firstName: 'מאיר', family: 'other:פרט שמור' } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    await t.call('POST', '/api/admissions/settings', { settings: { sensitiveAnswers: false } });
    const fix = await t.call('POST', '/api/admissions/submission/save', { id: made.body.id, answers: { notes: 'תוספת', family: 'other:ניסיון לשנות' } });
    assert.equal(fix.status, 200, JSON.stringify(fix.body));
    const shown = (await t.call('GET', `/api/admissions/submission?id=${made.body.id}`)).body;
    assert.equal(shown.answers.find(a => a.id === 'family').text, 'פרט שמור', 'kept, and not replaced while saving sensitive answers is off');
    assert.equal(shown.answers.find(a => a.id === 'notes').text, 'תוספת');
    const fresh = await t.call('POST', '/api/admissions/submission/save', { formId: 'recommendation', answers: { recName: 'הרב כהן', lastName: 'אחר', firstName: 'דוד', family: 'other:לא אמור להישמר' } });
    assert.equal((await t.db.query('SELECT secret_answers FROM adm_submissions WHERE id = $1', [fresh.body.id])).rows[0].secret_answers, null);
  } finally { await t.close(); }
});

test('files: the type comes from the content; no file is reachable without permission, whoever guesses its id', async () => {
  const t = await admApp();
  try {
    await t.login('admin'); await t.login('registrar'); await t.mashgiach();
    await getForm(t);
    await publish(t, 'applicant', { open: true });
    const a = await createApplicant(t.db, { season: '5788', ident: { firstName: 'לוי', lastName: 'יצחק' } });
    const b = await createApplicant(t.db, { season: '5788', ident: { firstName: 'אחר', lastName: 'לגמרי' } });
    const up = (body, who = 'admin') => t.call('POST', '/api/admissions/file', body, who);
    // validation
    assert.equal((await up({ kind: 'virus', applicantId: a.id, dataUrl: dataUrl(PNG) })).status, 400);
    assert.equal((await up({ kind: 'photo', dataUrl: dataUrl(PNG) })).status, 400);
    assert.equal((await up({ kind: 'photo', applicantId: 'ap-nope', dataUrl: dataUrl(PNG) })).status, 404);
    assert.match((await up({ kind: 'photo', applicantId: a.id, dataUrl: dataUrl(Buffer.from('<html><script>alert(1)</script></html>'), 'image/png') })).body.error, /רק תמונה/);
    assert.match((await up({ kind: 'photo', applicantId: a.id, dataUrl: dataUrl(PDF, 'image/jpeg') })).body.error, /רק תמונה/);
    assert.equal((await up({ kind: 'attachment', applicantId: a.id, dataUrl: 'data:text/html;base64,PGI+' })).status, 400);
    assert.equal((await up({ kind: 'photo', applicantId: a.id, dataUrl: dataUrl(Buffer.concat([PNG, Buffer.alloc(2_000_000)])) })).status, 413);
    // the photo: stored as what it is (not what the browser said), becomes the applicant's photo, and is in his history
    const photo = await up({ kind: 'photo', applicantId: a.id, filename: 'פנים.jpg', dataUrl: dataUrl(PNG, 'image/jpeg') });
    assert.deepEqual([photo.status, photo.body.file.mime, photo.body.file.kind], [200, 'image/png', 'photo']);
    assert.equal((await t.db.query('SELECT photo_file FROM adm_applicants WHERE id = $1', [a.id])).rows[0].photo_file, photo.body.file.id);
    assert.ok((await t.db.query("SELECT 1 FROM adm_events WHERE applicant_id = $1 AND kind = 'photo.set'", [a.id])).rows.length);
    const doc = await up({ kind: 'condition', applicantId: b.id, filename: 'תנאים חתומים.pdf', dataUrl: dataUrl(PDF, 'application/pdf') });
    assert.deepEqual([doc.status, doc.body.file.mime], [200, 'application/pdf']);
    // a file for a file question of a typed form: only for an upload question, by that question's rules
    const sub = await t.call('POST', '/api/admissions/submission/save', { formId: 'applicant', applicantId: a.id, answers: PAPER });
    assert.match((await up({ kind: 'answer', submissionId: sub.body.id, itemId: 'city', dataUrl: dataUrl(PNG) })).body.error, /אינה שאלה של קובץ/);
    assert.match((await up({ kind: 'answer', submissionId: sub.body.id, itemId: 'photo', dataUrl: dataUrl(PDF, 'application/pdf') })).body.error, /רק תמונה/);
    assert.equal((await up({ kind: 'answer', submissionId: 'sub-nope', itemId: 'photo', dataUrl: dataUrl(PNG) })).status, 404);
    const ans = await up({ kind: 'answer', submissionId: sub.body.id, itemId: 'photo', dataUrl: dataUrl(PNG) });
    assert.equal(ans.status, 200, JSON.stringify(ans.body));
    const withPhoto = await t.call('POST', '/api/admissions/submission/save', { id: sub.body.id, answers: { photo: [ans.body.file.id] } });
    assert.equal(withPhoto.body.ok, true, JSON.stringify(withPhoto.body));
    assert.match(JSON.stringify((await t.call('POST', '/api/admissions/submission/save', { id: sub.body.id, answers: { photo: [photo.body.file.id] } })).body.errors), /לא נמצא/, 'a file of another form is not accepted as an answer');
    const listed = (await t.call('GET', `/api/admissions/submission?id=${sub.body.id}`)).body.files;
    assert.deepEqual(listed.map(f => [f.id, f.itemId, f.mime]), [[ans.body.file.id, 'photo', 'image/png']]);

    // reading: the manager gets the bytes with the real type
    const got = await t.call('GET', `/api/admissions/file?id=${photo.body.file.id}`);
    assert.deepEqual([got.status, got.type, got.body.equals(PNG)], [200, 'image/png', true]);
    const pdf = await t.call('GET', `/api/admissions/file?id=${doc.body.file.id}&download=1`);
    assert.deepEqual([pdf.status, pdf.type], [200, 'application/pdf']);
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'admissions.file.view' AND entity_id = $1", [doc.body.file.id])).rows.length, 'reading a condition document is audited');
    // knowing an id is not enough: a registrar, a mashgiach without the permission, and nobody at all
    for (const id of [photo.body.file.id, doc.body.file.id, ans.body.file.id]) {
      assert.equal((await t.call('GET', `/api/admissions/file?id=${id}`, null, 'registrar')).status, 403);
      assert.equal((await t.call('GET', `/api/admissions/file?id=${id}`, null, 'mashgiach')).status, 403);
      assert.equal((await t.call('GET', `/api/admissions/file?id=${id}`, null, 'nobody')).status, 401);
      assert.equal((await t.pub('GET', `/api/admissions/file?id=${id}`)).status, 404, 'the public host does not serve staff files');
    }
    assert.equal((await up({ kind: 'photo', applicantId: a.id, dataUrl: dataUrl(PNG) }, 'registrar')).status, 403);
    // grade only: photos and the files of answers, not the documents of another applicant's conditions
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-mash', 'admissions.grade', true)");
    assert.equal((await t.call('GET', `/api/admissions/file?id=${photo.body.file.id}`, null, 'mashgiach')).status, 200);
    assert.equal((await t.call('GET', `/api/admissions/file?id=${ans.body.file.id}`, null, 'mashgiach')).status, 200);
    assert.equal((await t.call('GET', `/api/admissions/file?id=${doc.body.file.id}`, null, 'mashgiach')).status, 403);
    assert.equal((await up({ kind: 'attachment', applicantId: a.id, dataUrl: dataUrl(PDF) }, 'mashgiach')).status, 403);
  } finally { await t.close(); }
});

test('extra forms: created as an unpublished draft with its own address; deleted only while nobody filled them; the two built-in forms stay', async () => {
  const t = await admApp();
  try {
    await t.login('admin');
    const create = body => t.call('POST', '/api/admissions/form/create', body);
    assert.match((await create({ title: 'מבחן כניסה', slug: 'Mivchan Knisa' })).body.error, /אותיות קטנות באנגלית/);
    assert.match((await create({ title: 'מבחן כניסה', slug: 'sheli' })).body.error, /שמורה/);
    assert.match((await create({ title: 'מבחן כניסה', slug: 'rishum' })).body.error, /כבר יש טופס/);
    assert.match((await create({ title: '', slug: 'mivchan' })).body.error, /שם/);
    assert.equal((await create({ kind: 'applicant', title: 'עוד שאלון', slug: 'another' })).status, 400);
    const made = await create({ title: 'מבחן כניסה', slug: 'mivchan' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const id = made.body.form.id;
    assert.deepEqual([made.body.form.kind, made.body.form.state, made.body.form.isOpen, made.body.form.builtin, made.body.form.url.endsWith('/mivchan')], ['other', 'never', false, false, true]);
    assert.equal((await t.call('GET', '/api/admissions/forms')).body.forms.length, 3);
    // the built-in forms cannot be deleted
    for (const builtin of ['applicant', 'recommendation']) assert.match((await t.call('POST', '/api/admissions/form/delete', { id: builtin })).body.error, /אי אפשר למחוק/);
    // once somebody filled it (even a draft), it cannot be deleted
    assert.equal((await publish(t, id, { open: true })).status, 200);
    const sub = await t.call('POST', '/api/admissions/submission/save', { formId: id, answers: { q2: 'כהן', q3: 'דוד' } });
    assert.equal(sub.status, 200, JSON.stringify(sub.body));
    const refused = await t.call('POST', '/api/admissions/form/delete', { id });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /כבר מילאו אותו \(1/);
    assert.equal((await t.call('GET', `/api/admissions/form?id=${id}`)).status, 200);
    // a form nobody filled: deleted, with its versions and preview links
    const other = (await create({ title: 'טופס זמני', slug: 'zmani' })).body.form.id;
    await publish(t, other);
    await t.call('POST', '/api/admissions/form/preview', { id: other });
    assert.equal((await t.call('POST', '/api/admissions/form/delete', { id: other })).status, 200);
    assert.equal((await t.call('GET', `/api/admissions/form?id=${other}`)).status, 404);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_form_versions WHERE form_id = $1', [other])).rows[0].n, 0);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_links WHERE form_id = $1', [other])).rows[0].n, 0);
    assert.equal((await t.call('POST', '/api/admissions/form/delete', { id: 'nope' })).status, 404);
    assert.equal((await t.call('POST', '/api/admissions/form/delete', {})).status, 400);
  } finally { await t.close(); }
});
