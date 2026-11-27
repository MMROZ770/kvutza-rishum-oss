// Round 12, admissions, part C: the applicants pipeline (the list with its exception queues, the applicant card,
// the decision / conditions / assembly chain through recompute, bulk actions, search, and the decision-by-grade rules).
// Server rules only (permissions, validation, edge cases, privacy); the screens are checked in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, cipher } from './adm-helpers.mjs';
import { cleanDefinition } from '../public/adm-form-core.mjs';
import { GRADES } from '../public/adm-shared.mjs';
import { createApplicant, recompute, loadApplicant } from '../src/adm-core.mjs';
import { createSubmission, storeAnswers } from '../src/adm-submissions.mjs';

const NOW = new Date('2026-11-20T12:00:00.000Z');
const DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString();

// ===== two small forms of our own, so the queue counts do not depend on the wording of the default forms =====
const QUEST = cleanDefinition({ items: [
  { id: 'lastName', type: 'text', label: 'שם משפחה', role: 'lastName' },
  { id: 'firstName', type: 'text', label: 'שם פרטי', role: 'firstName' },
  { id: 'phone', type: 'phone', label: 'טלפון', role: 'phone' },
  { id: 'fatherEmail', type: 'email', label: 'מייל של האב', role: 'fatherEmail' },
] });
const REC = cleanDefinition({ items: [
  { id: 'recName', type: 'text', label: 'שם הממליץ', role: 'recName' },
  { id: 'lastName', type: 'text', label: 'שם משפחה', role: 'lastName' },
  { id: 'firstName', type: 'text', label: 'שם פרטי', role: 'firstName' },
] });

async function forms(t) {
  for (const [id, kind, def] of [['tq', 'applicant', QUEST], ['tr', 'recommendation', REC]]) {
    await t.db.query(`INSERT INTO adm_forms (id, kind, slug, title, draft, published, version) VALUES ($1, $2, $1, $3, $4, $4, 1)`,
      [id, kind, kind === 'applicant' ? 'שאלון בדיקה' : 'המלצת בדיקה', JSON.stringify(def)]);
    await t.db.query('INSERT INTO adm_form_versions (form_id, version, definition) VALUES ($1, 1, $2)', [id, JSON.stringify(def)]);
  }
}
const grant = (t, userId, permission, granted = true) => t.db.query(
  `INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, $2, $3)
   ON CONFLICT (user_id, permission) DO UPDATE SET granted = EXCLUDED.granted`, [userId, permission, granted]);
const kinds = async (t, id) => (await t.db.query('SELECT kind, data FROM adm_events WHERE applicant_id = $1 ORDER BY id', [id])).rows;

/** submit a form into an applicant's file, with an explicit submitted-at and verified / unverified contact */
async function submit(t, formId, def, applicantId, answers, { when = NOW.getTime(), verified = true } = {}) {
  const row = await createSubmission(t.db, { form: { id: formId, version: 1 }, applicantId, db: t.db });
  await storeAnswers(t.db, cipher, row, def, answers, { partial: true });
  const contacts = verified ? [{ kind: 'phone', value: answers.phone ?? '+972585550000', verifiedAt: iso(when), via: 'code' }] : [];
  await t.db.query(`UPDATE adm_submissions SET status = 'submitted', submitted_at = $2, created_at = $2, contacts = $3, link_state = 'auto' WHERE id = $1`,
    [row.id, iso(when), JSON.stringify(contacts)]);
  return row.id;
}
/** create an applicant in a season, set columns, recompute at the fixed NOW */
async function mk(t, season, ident, set = {}) {
  const a = await createApplicant(t.db, { season, ident });
  const cols = Object.keys(set);
  if (cols.length) await t.db.query(`UPDATE adm_applicants SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [a.id, ...cols.map(c => set[c])]);
  await recompute(t.db, a.id, { now: () => NOW });
  return a.id;
}
const rejected = (t, season) => mk(t, season, { firstName: 'דחוי', lastName: 'בקרה' }, { decision: 'rejected', decided_at: iso(NOW.getTime()) });
const list = (t, qs, who = 'admin') => t.call('GET', `/api/admissions/list?${qs}`, null, who);

// ===== every pipeline route refuses whoever has no permission; a grade-only user gets only the grading subset =====
test('pipeline permissions: registrar and a plain mashgiach refused; a grade-only user gets only the grading subset', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await forms(t);
    await t.login('admin'); await t.login('registrar'); await t.mashgiach();
    const id = await mk(t, '5788', { firstName: 'נחמן', lastName: 'אלטמן', birthDate: '2008-02-03', phone: '+972585550101', city: 'צפת', yeshiva: 'צפת' },
      { grade: 'ב', photo_file: null });

    const GET = [['/api/admissions/list', 'view'], ['/api/admissions/applicant?id=' + id, 'any'], ['/api/admissions/rules', 'view'],
      ['/api/admissions/stats', 'view'], ['/api/admissions/export', 'manage']];
    const POST = [['/api/admissions/applicant/save', { fields: { note: 'x' } }], ['/api/admissions/decision', { ids: [id], decision: 'accepted' }],
      ['/api/admissions/stage', { id, stage: 'ready' }], ['/api/admissions/condition', { ids: [id], condition: { kind: 'terms', text: 'x' } }],
      ['/api/admissions/condition/remove', { id, conditionId: 'c1' }], ['/api/admissions/request', { ids: [id], text: 'x' }],
      ['/api/admissions/request/done', { id, requestId: 'r1' }], ['/api/admissions/milestone', { ids: [id], what: 'arrived' }],
      ['/api/admissions/assign', { ids: [id], userId: null }], ['/api/admissions/tags', { ids: [id], add: ['x'] }],
      ['/api/admissions/track', { ids: [id], track: 'office' }], ['/api/admissions/note', { ids: [id], text: 'x' }],
      ['/api/admissions/delete', { id }], ['/api/admissions/rules', { rules: {} }], ['/api/admissions/rules/preview', { ids: [id] }],
      ['/api/admissions/rules/apply', { ids: [id] }]];
    for (const who of ['registrar', 'mashgiach']) {
      for (const [path] of GET) assert.equal((await t.call('GET', path, null, who)).status, 403, `GET ${path} for ${who}`);
      for (const [path, body] of POST) assert.equal((await t.call('POST', path, body, who)).status, 403, `POST ${path} for ${who}`);
    }

    // a mashgiach given "grading" only: the applicant card as a grading subset, and nothing of the list / decisions
    await grant(t, 'u-mash', 'admissions.grade');
    assert.equal((await list(t, '', 'mashgiach')).status, 403, 'the list needs view, not grade');
    assert.equal((await t.call('POST', '/api/admissions/decision', { ids: [id], decision: 'accepted' }, 'mashgiach')).status, 403);
    assert.equal((await t.call('GET', '/api/admissions/stats', null, 'mashgiach')).status, 403);
    const card = await t.call('GET', `/api/admissions/applicant?id=${id}`, null, 'mashgiach');
    assert.equal(card.status, 200);
    assert.equal(card.body.partial, 'grade');
    assert.deepEqual(Object.keys(card.body.applicant).sort(),
      ['birthDate', 'city', 'firstName', 'lastName', 'gradeHint', 'gradeNote', 'gradedAt', 'gradedBy', 'grade', 'id', 'nickname', 'no', 'photoFile', 'season', 'yeshiva'].sort());
    assert.equal(/5550101|example\.test/.test(JSON.stringify(card.body)), false, 'no contact details for a grader');
    assert.equal(card.body.applicant.grade, 'ב');
    // the full card for someone who may view: the seven steps, the suggestion and the placement check
    const full = await t.call('GET', `/api/admissions/applicant?id=${id}`);
    assert.equal(full.body.partial, undefined);
    assert.equal(full.body.steps.length, 7);
    assert.ok(full.body.placement && Array.isArray(full.body.placement.blockers));
    assert.equal((await t.call('GET', '/api/admissions/applicant')).status, 400, 'a missing id is a 400');
    assert.equal((await t.call('GET', '/api/admissions/applicant?id=ap-nothing')).status, 404);
  } finally { await t.close(); }
});

// ===== each exception queue returns exactly the applicants it should (small fixtures by SQL, one season per queue) =====
test('queues: each exception queue returns exactly the applicants it should', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await forms(t);
    await t.login('admin');
    const only = async (season, key) => {
      const r = await list(t, `season=${season}&queue=${key}`);
      assert.equal(r.status, 200, `${key}`);
      return r.body;
    };
    const ident = (f, l) => ({ firstName: f, lastName: l, yeshiva: 'צפת' });

    // waiting for our answer
    let s = 'qwait', target = await mk(t, s, ident('א', 'ממתין'), { waiting_since: iso(NOW.getTime() - 3 * DAY) });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'waiting')).ids, [target]);

    // a questionnaire older than recommendationDays, no recommendation, no decision
    s = 'qnorec'; target = await mk(t, s, ident('ב', 'חסרההמלצה'));
    await submit(t, 'tq', QUEST, target, { lastName: 'חסרההמלצה', firstName: 'ב' }, { when: NOW.getTime() - 10 * DAY });
    await recompute(t.db, target, { now: () => NOW });
    const fresh = await mk(t, s, ident('ג', 'טרי'));                 // a recent questionnaire: not yet in the queue
    await submit(t, 'tq', QUEST, fresh, { lastName: 'טרי', firstName: 'ג' }, { when: NOW.getTime() - 1 * DAY });
    await recompute(t.db, fresh, { now: () => NOW });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'no-recommendation')).ids, [target]);

    // a file opened with no questionnaire
    s = 'qnoq'; target = await mk(t, s, ident('ד', 'בלישאלון'));
    await rejected(t, s);
    assert.deepEqual((await only(s, 'no-questionnaire')).ids, [target]);

    // a questionnaire with no verified contact
    s = 'qunver'; target = await mk(t, s, ident('ה', 'לאמאומת'));
    await submit(t, 'tq', QUEST, target, { lastName: 'לאמאומת', firstName: 'ה' }, { verified: false });
    await recompute(t.db, target, { now: () => NOW });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'unverified')).ids, [target]);
    assert.deepEqual((await list(t, `season=${s}&queue=no-recommendation`)).body.ids, [], 'a fresh questionnaire is not "missing recommendation"');

    // we asked for a completion
    s = 'qreq'; target = await mk(t, s, ident('ו', 'השלמה'),
      { requests: JSON.stringify([{ id: 'rq-1', text: 'נא להשלים', items: [], at: iso(NOW.getTime() - DAY), by: 'u-admin', doneAt: null }]) });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'requests')).ids, [target]);

    // questionnaire + recommendation, no grade: waiting for grading (stage ready)
    s = 'qgrade'; target = await mk(t, s, ident('ז', 'לדירוג'));
    await submit(t, 'tq', QUEST, target, { lastName: 'לדירוג', firstName: 'ז' });
    await submit(t, 'tr', REC, target, { lastName: 'לדירוג', firstName: 'ז', recName: 'הרב לוין' });
    await recompute(t.db, target, { now: () => NOW });
    assert.equal((await loadApplicant(t.db, target)).stage, 'ready');
    await rejected(t, s);
    assert.deepEqual((await only(s, 'to-grade')).ids, [target]);

    // graded, waiting for a decision
    s = 'qdecide'; target = await mk(t, s, ident('ח', 'דורג'), { grade: 'ב' });
    await rejected(t, s);
    assert.equal((await loadApplicant(t.db, target)).stage, 'graded');
    assert.deepEqual((await only(s, 'to-decide')).ids, [target]);

    // accepted with an open condition
    s = 'qcond'; target = await mk(t, s, ident('ט', 'בתנאי'),
      { decision: 'conditional', conditions: JSON.stringify([{ id: 'c1', kind: 'deposit', text: 'משכון', blocks: 'placement', status: 'open' }]) });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'conditions')).ids, [target]);

    // accepted on the office track, not marked there
    s = 'qoffice'; target = await mk(t, s, ident('י', 'למשרד'), { decision: 'accepted', track: 'office' });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'office-pending')).ids, [target]);
    assert.deepEqual((await list(t, `season=${s}&queue=union-pending`)).body.ids, [], 'the office track is not the union queue');

    // accepted on the union track, not reported
    s = 'qunion'; target = await mk(t, s, ident('כ', 'לאיגוד'), { decision: 'accepted', track: 'union' });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'union-pending')).ids, [target]);

    // accepted with no lodging track
    s = 'qnotrk'; target = await mk(t, s, ident('ל', 'בלימסלול'), { decision: 'accepted' });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'no-track')).ids, [target]);

    // arrived, not yet at the assembly
    s = 'qarr'; target = await mk(t, s, ident('מ', 'הגיע'), { decision: 'accepted', arrived_at: iso(NOW.getTime() - DAY) });
    await rejected(t, s);
    assert.deepEqual((await only(s, 'arrived-no-assembly')).ids, [target]);

    // attended the assembly, something blocks the placement approval
    s = 'qblock'; target = await mk(t, s, ident('נ', 'חסום'), { decision: 'accepted', arrived_at: iso(NOW.getTime() - DAY), assembly_at: iso(NOW.getTime() - DAY), hold: true, hold_note: 'ממתין לשיחה' });
    await rejected(t, s);
    assert.equal((await loadApplicant(t.db, target)).approvedAt, null);
    assert.deepEqual((await only(s, 'blocked')).ids, [target]);

    // approved for placement, not yet opened as a student
    s = 'qapprov'; target = await mk(t, s, ident('ס', 'מאושר'), { decision: 'accepted', arrived_at: iso(NOW.getTime() - DAY), assembly_at: iso(NOW.getTime() - DAY) });
    await rejected(t, s);
    const saved = await loadApplicant(t.db, target);
    assert.deepEqual([saved.stage, saved.approvedBy, saved.studentId], ['approved', 'auto', null], 'recompute approved it automatically');
    assert.deepEqual((await only(s, 'approved-no-student')).ids, [target]);
  } finally { await t.close(); }
});

// ===== decision + conditions + assembly lead through recompute to the right stage and to "approved" only when nothing blocks =====
test('decision, conditions and assembly: approved for placement only when nothing blocks, with the events', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await t.login('admin');
    // nothing blocks: accept, then attend the assembly -> approved automatically
    const clean = await mk(t, '5788', { firstName: 'ברוך', lastName: 'הלפרין' });
    let r = await t.call('POST', '/api/admissions/decision', { ids: [clean], decision: 'accepted' });
    assert.deepEqual([r.status, r.body.results[0].ok, r.body.results[0].stage], [200, true, 'accepted']);
    r = await t.call('POST', '/api/admissions/milestone', { ids: [clean], what: 'assembly' });
    assert.deepEqual([r.body.results[0].approved, r.body.results[0].stage], [true, 'approved']);
    let a = await loadApplicant(t.db, clean);
    assert.deepEqual([!!a.approvedAt, a.approvedBy], [true, 'auto']);
    let ev = (await kinds(t, clean)).map(e => e.kind);
    assert.ok(['decision.set', 'arrived', 'assembly', 'placement.approved'].every(k => ev.includes(k)), 'an event for every change');

    // a blocking condition holds the approval back until it is done
    const cond = await mk(t, '5788', { firstName: 'גד', lastName: 'וולף' });
    await t.call('POST', '/api/admissions/decision', { ids: [cond], decision: 'accepted' });
    r = await t.call('POST', '/api/admissions/condition', { ids: [cond], condition: { kind: 'deposit', text: 'משכון', blocks: true } });
    assert.equal(r.body.results[0].ok, true);
    assert.equal((await loadApplicant(t.db, cond)).decision, 'conditional', 'a condition on an accepted file makes it "accepted on condition"');
    r = await t.call('POST', '/api/admissions/milestone', { ids: [cond], what: 'assembly' });
    assert.deepEqual([r.body.results[0].approved, r.body.results[0].stage], [false, 'assembly'], 'attended, but a condition blocks');
    const cid = (await loadApplicant(t.db, cond)).conditions[0].id;
    r = await t.call('POST', '/api/admissions/condition', { id: cond, condition: { id: cid, status: 'done' } });
    assert.deepEqual([r.body.results[0].approved, r.body.results[0].stage], [true, 'approved'], 'the condition done: approved');
    a = await loadApplicant(t.db, cond);
    assert.equal(a.approvedBy, 'auto');
    ev = (await kinds(t, cond)).map(e => e.kind);
    assert.ok(['condition.added', 'condition.done', 'placement.approved'].every(k => ev.includes(k)));

    // a manual hold takes the automatic approval back
    r = await t.call('POST', '/api/admissions/milestone', { ids: [clean], what: 'hold', value: true, note: 'בדיקה' });
    assert.equal(r.status, 200);
    a = await loadApplicant(t.db, clean);
    assert.deepEqual([a.hold, a.approvedAt, a.stage], [true, null, 'assembly']);
    assert.ok((await kinds(t, clean)).some(e => e.kind === 'placement.revoked'));
  } finally { await t.close(); }
});

// ===== a manual stage override, on and off =====
test('stage: a manual override sticks through recompute, and clearing it returns to the computed stage', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await t.login('admin');
    const id = await mk(t, '5788', { firstName: 'דן', lastName: 'זילברשטיין' });
    assert.equal((await loadApplicant(t.db, id)).stage, 'applied');
    let r = await t.call('POST', '/api/admissions/stage', { id, stage: 'approved' });
    assert.deepEqual([r.status, r.body.results[0].stage], [200, 'approved']);
    let a = await loadApplicant(t.db, id);
    assert.deepEqual([a.stage, a.stageManual], ['approved', true]);
    await recompute(t.db, id, { now: () => NOW });
    assert.equal((await loadApplicant(t.db, id)).stage, 'approved', 'recompute does not move a manual stage');
    r = await t.call('POST', '/api/admissions/stage', { id, stage: null });
    assert.deepEqual([r.body.results[0].stage], ['applied']);
    a = await loadApplicant(t.db, id);
    assert.deepEqual([a.stage, a.stageManual], ['applied', false]);
    assert.ok((await kinds(t, id)).some(e => e.kind === 'stage.manual'));
    assert.equal((await t.call('POST', '/api/admissions/stage', { id, stage: 'nope' })).status, 400);
  } finally { await t.close(); }
});

// ===== bulk routes answer per id and refuse over 500 =====
test('bulk routes: an answer per id, a partial failure is only that id, over 500 is refused', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await t.login('admin');
    const a = await mk(t, '5788', { firstName: 'אשר', lastName: 'דייטש' });
    const b = await mk(t, '5788', { firstName: 'הלל', lastName: 'חדד' });
    const r = await t.call('POST', '/api/admissions/decision', { ids: [a, b, 'ap-missing'], decision: 'accepted' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.ok, r.body.failed], [2, 1]);
    assert.deepEqual(r.body.results.map(x => x.ok), [true, true, false]);
    assert.equal(r.body.results[2].error, 'המועמד לא נמצא');
    assert.equal((await loadApplicant(t.db, a.id ?? a)).decision ?? (await loadApplicant(t.db, a)).decision, 'accepted');
    // over the cap, and a malformed id, are a 400 before anything is written
    assert.equal((await t.call('POST', '/api/admissions/decision', { ids: Array.from({ length: 501 }, (_, i) => `ap-${i}`), decision: 'accepted' })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/decision', { ids: ['bad id!'], decision: 'accepted' })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/decision', {})).status, 400, 'no ids');
    // tags and assign answer per id too
    const tags = await t.call('POST', '/api/admissions/tags', { ids: [a, b], add: ['לבדוק'] });
    assert.deepEqual(tags.body.results.map(x => x.tags), [['לבדוק'], ['לבדוק']]);
    assert.ok((await kinds(t, a)).some(e => e.kind === 'tags.changed'));
  } finally { await t.close(); }
});

// ===== search: tolerant of spelling, and by phone tail / applicant number =====
test('search: a close spelling, the tail of a phone, and the applicant number', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await t.login('admin');
    const id = await mk(t, 'qsrch', { firstName: 'שלום', lastName: 'רוזנברג', nickname: 'שלומי', phone: '+972585557788', phones: ['+972585557788'], yeshiva: 'צפת' });
    await mk(t, 'qsrch', { firstName: 'אחר', lastName: 'גולדברג', phone: '+972585551111', phones: ['+972585551111'] });
    const no = (await loadApplicant(t.db, id)).no;
    const hit = async q => (await list(t, `season=qsrch&q=${encodeURIComponent(q)}`)).body.ids;
    assert.deepEqual(await hit(String(no)), [id], 'by applicant number');
    assert.deepEqual(await hit('5557788'), [id], 'by the tail of the phone');
    assert.deepEqual(await hit('שלום רוזנברג'), [id], 'the name, in the other order');
    assert.deepEqual(await hit('שלומי'), [id], 'by the nickname');
    assert.deepEqual(await hit('רוזנברגר שלום'), [id], 'a close spelling of the family name');
    assert.deepEqual(await hit('זזזזז'), [], 'no match');
  } finally { await t.close(); }
});

// ===== the decision-by-grade suggestion rules =====
test('decision by grade: the default rules, the preview and applying them', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await t.login('admin');
    const r = await t.call('GET', '/api/admissions/rules');
    assert.equal(r.status, 200);
    assert.equal(r.body.grades.length, 10);
    assert.deepEqual(r.body.rules['ד'], { decision: 'none' }, 'ד: no suggested decision');
    assert.deepEqual(r.body.rules['א'], { decision: 'accepted' });
    assert.deepEqual([r.body.rules['ב-'].decision, r.body.rules['ב-'].condition.kind], ['conditional', 'terms']);
    assert.deepEqual([r.body.rules['ג'].decision, r.body.rules['ג'].condition.kind], ['conditional', 'deposit']);
    assert.deepEqual([r.body.rules['ג-'].decision, r.body.rules['ג-'].condition.kind], ['conditional', 'deposit']);

    const top = await mk(t, '5788', { firstName: 'א', lastName: 'עליון' }, { grade: 'א' });
    const terms = await mk(t, '5788', { firstName: 'ב', lastName: 'תנאים' }, { grade: 'ב-' });
    const deposit = await mk(t, '5788', { firstName: 'ג', lastName: 'משכון' }, { grade: 'ג' });
    const ungraded = await mk(t, '5788', { firstName: 'ד', lastName: 'בלידרגה' });

    const prev = await t.call('POST', '/api/admissions/rules/preview', { ids: [top, terms, deposit, ungraded] });
    const byId = Object.fromEntries(prev.body.items.map(x => [x.id, x]));
    assert.equal(byId[top].suggestion.decision, 'accepted');
    assert.deepEqual([byId[terms].suggestion.decision, byId[terms].suggestion.condition.kind], ['conditional', 'terms']);
    assert.deepEqual([byId[deposit].suggestion.decision, byId[deposit].suggestion.condition.kind], ['conditional', 'deposit']);
    assert.equal(byId[ungraded].skip, 'עוד לא דורג');

    const applied = await t.call('POST', '/api/admissions/rules/apply', { ids: [top, terms, deposit, ungraded] });
    assert.equal(applied.status, 200);
    const res = Object.fromEntries(applied.body.results.map(x => [x.id, x]));
    assert.deepEqual([res[top].ok, res[top].decision], [true, 'accepted']);
    assert.deepEqual([res[terms].ok, res[terms].decision], [true, 'conditional']);
    assert.equal(res[ungraded].ok, false, 'an ungraded file is not decided by the rule');
    assert.equal((await loadApplicant(t.db, top)).decision, 'accepted');
    let a = await loadApplicant(t.db, deposit);
    assert.deepEqual([a.decision, a.conditions[0].kind], ['conditional', 'deposit']);
    // the applicant card carries the suggestion for a graded file
    const card = await t.call('GET', `/api/admissions/applicant?id=${await mk(t, '5788', { firstName: 'ה', lastName: 'הצעה' }, { grade: 'ב-' })}`);
    assert.deepEqual([card.body.suggestion.decision, card.body.suggestion.condition.kind], ['conditional', 'terms']);
    // bad rules are rejected
    assert.equal((await t.call('POST', '/api/admissions/rules', { rules: { 'א': { decision: 'nonsense' } } })).status, 400);
    assert.equal((await t.call('POST', '/api/admissions/rules', {})).status, 400);
  } finally { await t.close(); }
});

// ===== bad input is a 400, never a 500 =====
test('bad input is a 400, not a 500', async () => {
  const t = await admApp({ now: () => NOW });
  try {
    await t.login('admin');
    const id = await mk(t, '5788', { firstName: 'עזרא', lastName: 'עמר' });
    const bad = [
      ['GET', '/api/admissions/list?season=' + encodeURIComponent('<x>')],
      ['GET', '/api/admissions/list?grade=zzz'],
      ['GET', '/api/admissions/list?queue=nope'],
      ['GET', '/api/admissions/list?track=nope'],
      ['GET', '/api/admissions/list?sort=nope'],
      ['POST', '/api/admissions/decision', { ids: [id], decision: 'nope' }],
      ['POST', '/api/admissions/decision', { ids: [id], decision: 'accepted', condition: { kind: 'terms', text: 'x' } }],
      ['POST', '/api/admissions/milestone', { ids: [id], what: 'nope' }],
      ['POST', '/api/admissions/milestone', { ids: [id], what: 'assembly', phone: 'abc' }],
      ['POST', '/api/admissions/condition', { ids: [id] }],
      ['POST', '/api/admissions/condition', { ids: [id], condition: { kind: 'nope', text: 'x' } }],
      ['POST', '/api/admissions/request', { ids: [id] }],
      ['POST', '/api/admissions/note', { ids: [id], text: '' }],
      ['POST', '/api/admissions/tags', { ids: [id] }],
      ['POST', '/api/admissions/track', { ids: [id], track: 'nope' }],
      ['POST', '/api/admissions/applicant/save', { fields: { bogus: 1 } }],
      ['POST', '/api/admissions/applicant/save', { id, fields: { phone: 'not a phone' } }],
      ['POST', '/api/admissions/applicant/save', { id, fields: { fatherEmail: 'not an email' } }],
      ['POST', '/api/admissions/applicant/save', { fields: {} }],
    ];
    for (const [method, path, body] of bad) {
      const r = await t.call(method, path, body);
      assert.equal(r.status, 400, `${method} ${path} -> ${r.status}`);
    }
    // a decision with a note writes the audit and the event; an empty questionnaire file cannot be deleted vs. one that can
    const del = await t.call('POST', '/api/admissions/delete', { id });
    assert.equal(del.status, 200, 'an empty file with no submissions can be deleted');
    assert.equal((await t.call('POST', '/api/admissions/delete', { id })).status, 404);
  } finally { await t.close(); }
});
