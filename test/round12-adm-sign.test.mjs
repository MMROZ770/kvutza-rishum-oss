// Round 12, admissions: signing the acceptance conditions on the public site (the parents, or for some students the student himself).
// The staff side keeps who signs and the full terms on the condition; the applicant's area shows the open ones; POST /api/apply/condition/sign
// stores the signature with the exact text that was signed, closes the condition and lets recompute release the placement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, solveBot } from './adm-helpers.mjs';
import { cleanDefinition } from '../public/adm-form-core.mjs';

const FORM = {
  intro: { title: 'טופס בדיקה', text: '' }, done: { title: 'התקבל', text: '' },
  items: [
    { id: 'first', type: 'text', label: 'שם פרטי', required: true, role: 'firstName' },
    { id: 'last', type: 'text', label: 'שם משפחה', required: true, role: 'lastName' },
    { id: 'birth', type: 'date', label: 'תאריך לידה', required: true, role: 'birthDate' },
    { id: 'phone', type: 'phone', label: 'טלפון', role: 'phone' },
    { id: 'dad', type: 'email', label: 'מייל של האב', role: 'fatherEmail' },
  ],
};
const TERMS = 'תנאי הקבלה המיוחדים (נוסח לבדיקה):\n1. התלמיד ישתתף בכל הסדרים.\n2. ההורים מתחייבים לעדכן את ההנהלה.\n\nבברכה, ההנהלה';

async function addForm(db) {
  const def = cleanDefinition(FORM);
  await db.query("INSERT INTO adm_forms (id, kind, slug, title, draft, published, version, is_open, settings) VALUES ('bdika', 'applicant', 'bdika', 'טופס בדיקה', $1, $1, 1, true, $2)",
    [JSON.stringify(def), JSON.stringify({ verify: 'start', editAfter: 'missing' })]);
  await db.query("INSERT INTO adm_form_versions (form_id, version, definition) VALUES ('bdika', 1, $1)", [JSON.stringify(def)]);
}
/** A visitor who verified an e-mail by code and sent the form: returns { jar, applicantId } */
async function applicant(t, email, answers) {
  const jar = t.pubJar();
  const sent = await t.pub('POST', '/api/apply/code/request', { kind: 'email', value: email, channel: 'email' }, { jar });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal((await t.pub('POST', '/api/apply/code/verify', { kind: 'email', value: email, code: sent.body.demoCode }, { jar })).status, 200);
  const id = (await t.pub('POST', '/api/apply/draft', { slug: 'bdika', answers }, { jar })).body.id;
  const done = await t.pub('POST', '/api/apply/submit', { id, answers }, { jar });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const applicantId = (await t.db.query('SELECT applicant_id FROM adm_submissions WHERE id = $1', [id])).rows[0].applicant_id;
  assert.ok(applicantId);
  return { jar, applicantId };
}
const conditionsOf = async (t, id) => (await t.db.query('SELECT conditions FROM adm_applicants WHERE id = $1', [id])).rows[0].conditions;
const row = async (t, id) => (await t.db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0];

test('signing the conditions on the site: the parent signs, the exact text is kept, the placement is released; every refusal', async () => {
  const t = await admApp();
  try {
    await addForm(t.db);
    const A = await applicant(t, 'parent.a@example.test', { first: 'מנחם', last: 'חותם', birth: '2008-03-14', phone: '(929) 555-0142', dad: 'abba.a@example.test' });
    const B = await applicant(t, 'other.b@example.test', { first: 'יוסף', last: 'אחר', birth: '2007-06-01', phone: '(929) 555-0177', dad: 'abba.b@example.test' });
    assert.notEqual(A.applicantId, B.applicantId);
    await t.login('admin');
    const staff = (path, body) => t.call('POST', path, body);

    // staff: accepted, attended the assembly, and a parents' terms condition with the full text is the only thing that blocks
    assert.equal((await staff('/api/admissions/decision', { ids: [A.applicantId, B.applicantId], decision: 'accepted' })).body.ok, 2);
    assert.equal((await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'terms', text: 'חתימה על התנאים המיוחדים', blocks: true, signer: 'parent', terms: `\r\n${TERMS.replace(/\n/g, '\r\n')}  ` } })).status, 200);
    let r = await staff('/api/admissions/milestone', { ids: [A.applicantId], what: 'assembly', value: true });
    assert.deepEqual([r.body.results[0].approved, r.body.results[0].stage], [false, 'assembly'], 'attended, the unsigned terms block the placement');
    const [cond] = await conditionsOf(t, A.applicantId);
    assert.deepEqual([cond.kind, cond.signer, cond.signable, cond.status, cond.terms], ['terms', 'parent', true, 'open', TERMS], 'the terms are kept as written (only line ends normalised and the ends trimmed)');
    assert.equal(cond.signed, undefined);
    const added = (await t.db.query("SELECT data FROM adm_events WHERE applicant_id = $1 AND kind = 'condition.added'", [A.applicantId])).rows[0].data;
    assert.deepEqual([added.online, added.signer], [true, 'parent']);

    // the applicant's area shows the open condition with the full text, once, only to its own applicant
    const mineA = await t.pub('GET', '/api/apply/mine', null, { jar: A.jar });
    const item = mineA.body.items.find(i => i.conditions);
    assert.ok(item, JSON.stringify(mineA.body));
    assert.equal(item.conditions.applicantId, A.applicantId);
    assert.deepEqual(item.conditions.items, [{ id: cond.id, kind: 'terms', title: 'חתימה על התנאים המיוחדים', state: 'open', doneAt: null, signable: true, signer: 'parent', terms: TERMS, signed: null }]);
    assert.ok(!JSON.stringify(mineA.body).includes('"note"'), 'no internal note reaches the site');
    const mineB = await t.pub('GET', '/api/apply/mine', null, { jar: B.jar });
    assert.ok(mineB.body.items.every(i => !i.conditions), 'B has no conditions and sees nothing of A');
    assert.ok(!JSON.stringify(mineB.body).includes(cond.id) && !JSON.stringify(mineB.body).includes(A.applicantId));
    const mineOf = async jar => (await t.pub('GET', '/api/apply/mine', null, { jar })).body.items.find(i => i.conditions)?.conditions.items ?? [];

    const sign = (body, opts = {}) => t.pub('POST', '/api/apply/condition/sign', body, { jar: A.jar, ...opts });
    const good = { applicantId: A.applicantId, conditionId: cond.id, name: 'אהרן חותם', agree: true };
    // refusals: no session, wrong or missing Origin, another applicant's session, no name, no agreement, unknown ids
    assert.equal((await t.pub('POST', '/api/apply/condition/sign', good)).status, 401, 'no session');
    assert.equal((await sign(good, { origin: 'http://evil.example' })).status, 403, 'wrong Origin');
    assert.equal((await sign(good, { origin: false })).status, 403, 'no Origin');
    assert.equal((await sign(good, { origin: t.base })).status, 403, 'the staff host is another origin');
    const missing = await sign({ ...good, conditionId: 'c-nosuch' });
    assert.equal(missing.status, 404);
    for (const body of [good, { ...good, applicantId: undefined }, { ...good, applicantId: 'ap-nosuch' }]) {
      const other = await t.pub('POST', '/api/apply/condition/sign', body, { jar: B.jar });
      assert.equal(other.status, 404, `another applicant's session: ${JSON.stringify(body)}`);
      assert.deepEqual(other.body, missing.body, 'answered exactly like a condition that does not exist');
    }
    assert.equal((await sign({ ...good, applicantId: B.applicantId })).status, 404, 'A cannot name B as the applicant');
    for (const name of [undefined, '', '   ', 'א', '12345', 'א'.repeat(121)]) assert.equal((await sign({ ...good, name })).status, 400, `name ${JSON.stringify(name)}`);
    for (const agree of [undefined, false, 'yes', 1]) {
      const res = await sign({ ...good, agree });
      assert.equal(res.status, 400, `agree ${JSON.stringify(agree)}`);
      assert.ok(res.body.errors?.agree);
    }
    assert.equal((await conditionsOf(t, A.applicantId))[0].status, 'open', 'nothing was stored by a refused call');

    // the happy path: the parent signs; the condition is done, the exact text is kept, the placement is released
    const signed = await sign({ ...good, applicantId: undefined, name: '  אהרן   חותם ' });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    assert.deepEqual([signed.body.signed.name, signed.body.signed.role], ['אהרן חותם', 'parent']);
    assert.equal(signed.body.conditions[0].signed.name, 'אהרן חותם');
    let c = (await conditionsOf(t, A.applicantId))[0];
    assert.deepEqual([c.status, c.doneBy, c.termsSnapshot, c.signed.name, c.signed.role], ['done', 'applicant', TERMS, 'אהרן חותם', 'parent']);
    assert.deepEqual(c.signed.contact, { kind: 'email', value: 'parent.a@example.test' });
    assert.ok(c.signed.ip, 'the address the signature came from');
    assert.match(c.signed.hash, /^[0-9a-f]{64}$/);
    assert.ok(!Number.isNaN(Date.parse(c.signed.at)));
    let a = await row(t, A.applicantId);
    assert.ok(a.approved_at, 'the signed terms were the only blocker: approved for placement');
    assert.equal(a.stage, 'approved');
    assert.ok(!a.missing.includes('conditions'));
    const events = (await t.db.query('SELECT kind, actor, data FROM adm_events WHERE applicant_id = $1 ORDER BY id', [A.applicantId])).rows;
    const ev = events.find(e => e.kind === 'condition.signed');
    assert.deepEqual([ev.actor, ev.data.id, ev.data.name, ev.data.role], ['applicant', cond.id, 'אהרן חותם', 'parent']);
    assert.ok(!JSON.stringify(ev.data).includes('parent.a@example.test'), 'the history keeps the contact masked');
    assert.ok(events.some(e => e.kind === 'placement.approved'));
    const audit = (await t.db.query("SELECT * FROM audit_log WHERE action = 'admissions.condition.sign'")).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].entity_id, A.applicantId);

    // already signed: refused; the site now shows it as signed, with the text that was signed
    assert.equal((await sign(good)).status, 409, 'already signed');
    const after = (await mineOf(A.jar))[0];
    assert.deepEqual([after.state, after.signable, after.signed.name, after.signed.role, after.terms], ['done', false, 'אהרן חותם', 'parent', TERMS]);
    assert.equal(after.signed.ip, undefined, 'the site does not echo the address or the contact');

    // staff edit the condition after the signing: the snapshot and the signature never change
    r = await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: cond.id, text: 'נוסח מעודכן', terms: 'נוסח אחר לגמרי' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    c = (await conditionsOf(t, A.applicantId))[0];
    assert.deepEqual([c.text, c.terms, c.termsSnapshot, c.signed.name, c.status], ['נוסח מעודכן', 'נוסח אחר לגמרי', TERMS, 'אהרן חותם', 'done']);
    assert.equal((await mineOf(A.jar))[0].terms, TERMS, 'the site shows what was signed');
    const card = await t.call('GET', `/api/admissions/applicant?id=${A.applicantId}`);
    assert.equal(card.body.applicant.conditions[0].signed.name, 'אהרן חותם');
    assert.match(card.body.steps.find(s => s.key === 'conditions').lines[0].label, /נחתם באתר: אהרן חותם \(הורה\)/);

    // a deposit (with its amount) is never signed on the site, whatever text it carries; "other" only when marked; terms without text: not on the site
    for (const amount of [-5, 0, 'abc', '5.123', 2_000_000, '1e3', true, '']) {
      const bad = await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'deposit', text: 'משכון', amount } });
      if (amount === '') assert.equal(bad.status, 200, 'an empty amount is "no amount"');
      else assert.equal(bad.status, 400, `amount ${JSON.stringify(amount)}`);
    }
    const noAmount = (await conditionsOf(t, A.applicantId)).at(-1);
    assert.deepEqual([noAmount.kind, noAmount.amount, noAmount.currency], ['deposit', null, 'ILS']);
    await staff('/api/admissions/condition/remove', { id: A.applicantId, conditionId: noAmount.id });
    assert.equal((await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'deposit', text: 'משכון', amount: 100, currency: 'EUR' } })).status, 400, 'currency: ₪ or $ only');
    assert.equal((await conditionsOf(t, A.applicantId)).length, 1, 'nothing stored by the refused deposits');
    await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'deposit', text: 'משכון', blocks: true, terms: 'אין לחתום', amount: '5,000' } });
    await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'other', text: 'אישור רופא', blocks: false, terms: 'נוסח', amount: 300 } });
    await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'terms', text: 'תנאים על נייר', blocks: false } });
    await staff('/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'other', text: 'התחייבות התלמיד', blocks: false, signable: true, signer: 'student', terms: 'אני מתחייב ללמוד בשקידה.' } });
    const list = await conditionsOf(t, A.applicantId);
    const [deposit, other, paper, student] = list.slice(1);
    assert.deepEqual([deposit.terms, deposit.signable, deposit.amount, deposit.currency, other.signable, other.amount, paper.signable, student.signable, student.signer],
      ['', false, 5000, 'ILS', false, undefined, true, true, 'student'], 'the amount belongs to a deposit only');
    assert.equal((await row(t, A.applicantId)).approved_at, null, 'the open deposit blocks the placement again');
    assert.equal((await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: deposit.id, amount: 'x' } })).status, 400);
    assert.equal((await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: deposit.id, currency: 'GBP' } })).status, 400);
    assert.equal((await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: deposit.id, amount: 1500.5, currency: 'USD' } })).status, 200);
    let dep = (await conditionsOf(t, A.applicantId)).find(x => x.id === deposit.id);
    assert.deepEqual([dep.amount, dep.currency], [1500.5, 'USD']);
    await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: deposit.id, amount: 5000, currency: 'ILS' } });
    const depLine = (await t.call('GET', `/api/admissions/applicant?id=${A.applicantId}`)).body.steps.find(s => s.key === 'conditions').lines.find(l => l.conditionId === deposit.id);
    assert.match(depLine.label, /₪5,000/);
    // the applicant's area lists every open condition: terms to sign, the deposit (with its amount) and other conditions read-only
    let shown = await mineOf(A.jar);
    assert.deepEqual(shown.map(x => [x.id, x.kind, x.state, x.signable, !!x.signed, x.amount, x.currency]), [
      [cond.id, 'terms', 'done', false, true, undefined, undefined], [deposit.id, 'deposit', 'open', false, false, 5000, 'ILS'], [other.id, 'other', 'open', false, false, undefined, undefined],
      [paper.id, 'terms', 'open', false, false, undefined, undefined], [student.id, 'other', 'open', true, false, undefined, undefined]]);
    assert.deepEqual(shown.filter(x => [deposit.id, other.id, paper.id].includes(x.id)).map(x => x.terms), [null, null, null], 'no text of a condition that is not signed on the site');
    assert.equal(shown.find(x => x.id === student.id).signer, 'student');
    for (const x of [deposit, other, paper]) assert.equal((await sign({ ...good, conditionId: x.id })).status, 409, `not signed on the site: ${x.kind} ${x.text}`);
    const byStudent = await sign({ ...good, conditionId: student.id, name: 'מנחם חותם' });
    assert.equal(byStudent.status, 200, JSON.stringify(byStudent.body));
    const s2 = (await conditionsOf(t, A.applicantId)).find(x => x.id === student.id);
    assert.deepEqual([s2.status, s2.signed.role, s2.signed.name, s2.termsSnapshot], ['done', 'student', 'מנחם חותם', 'אני מתחייב ללמוד בשקידה.']);
    // staff mark the deposit given: the placement is released again (a deposit is never signed, staff mark it); the area shows it given, with the amount
    r = await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: deposit.id, status: 'done' } });
    assert.equal(r.body.results[0].approved, true);
    const doneEv = (await t.db.query("SELECT data FROM adm_events WHERE applicant_id = $1 AND kind = 'condition.done' ORDER BY id DESC LIMIT 1", [A.applicantId])).rows[0].data;
    assert.deepEqual([doneEv.id, doneEv.amount, doneEv.currency], [deposit.id, 5000, 'ILS']);
    // a waived condition leaves the area
    await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: paper.id, status: 'waived' } });
    shown = await mineOf(A.jar);
    dep = shown.find(x => x.id === deposit.id);
    assert.deepEqual([dep.state, dep.amount, !Number.isNaN(Date.parse(dep.doneAt))], ['done', 5000, true]);
    assert.ok(!shown.some(x => x.id === paper.id));
    assert.ok(!JSON.stringify(shown).includes('doneBy'), 'who of the staff marked it stays inside');

    // reopened after the signing: a new signature is asked for, the old one and its text are kept
    await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: cond.id, status: 'open' } });
    c = (await conditionsOf(t, A.applicantId))[0];
    assert.deepEqual([c.status, c.signed, c.termsSnapshot, c.signedBefore.length, c.signedBefore[0].name, c.signedBefore[0].termsSnapshot], ['open', undefined, undefined, 1, 'אהרן חותם', TERMS]);
    assert.equal((await row(t, A.applicantId)).approved_at, null);
    const again = await sign({ ...good, name: 'שרה חותמת' });
    assert.equal(again.status, 200);
    c = (await conditionsOf(t, A.applicantId))[0];
    assert.deepEqual([c.signed.name, c.termsSnapshot, c.signedBefore.length], ['שרה חותמת', 'נוסח אחר לגמרי', 1], 'the new signature is on the text in force now');
    assert.ok((await row(t, A.applicantId)).approved_at);

    // the staff route checks what it stores; registrar and mashgiach are refused
    assert.equal((await staff('/api/admissions/condition', { ids: [B.applicantId], condition: { kind: 'terms', signer: 'uncle', terms: 'x' } })).status, 400);
    assert.equal((await staff('/api/admissions/condition', { ids: [B.applicantId], condition: { kind: 'terms', terms: 'א'.repeat(6001) } })).status, 400);
    assert.equal((await staff('/api/admissions/condition', { ids: [B.applicantId], condition: { kind: 'terms', terms: 42 } })).status, 400);
    assert.equal((await staff('/api/admissions/condition', { id: A.applicantId, condition: { id: cond.id, signer: 'uncle' } })).status, 400);
    assert.equal((await staff('/api/admissions/condition', { ids: [B.applicantId], condition: { kind: 'terms', terms: 'א'.repeat(6000) } })).status, 200, 'up to 6000 characters');
    await t.login('registrar'); await t.mashgiach();
    for (const who of ['registrar', 'mashgiach']) {
      assert.equal((await t.call('POST', '/api/admissions/condition', { ids: [A.applicantId], condition: { kind: 'terms', terms: 'x' } }, who)).status, 403, who);
      assert.equal((await t.call('POST', '/api/admissions/condition', { id: A.applicantId, condition: { id: cond.id, terms: 'x' } }, who)).status, 403, who);
      assert.equal((await t.call('GET', `/api/admissions/applicant?id=${A.applicantId}`, null, who)).status, 403, who);
    }
    assert.equal((await t.call('POST', '/api/apply/condition/sign', good)).status, 404, 'the staff host knows nothing of the public route');

    // B's open terms condition: signing is rate limited per session with its own adm… key
    const bTerms = (await conditionsOf(t, B.applicantId)).find(x => x.terms);
    let last;
    for (let i = 0; i < 13; i++) last = await t.pub('POST', '/api/apply/condition/sign', { conditionId: 'c-nosuch', name: 'יוסף אחר', agree: true }, { jar: B.jar });
    assert.equal(last.status, 429);
    assert.equal((await t.pub('POST', '/api/apply/condition/sign', { conditionId: bTerms.id, name: 'יוסף אחר', agree: true }, { jar: B.jar })).status, 429);

    // conditions are shown to their own applicant whatever the "what the applicant sees" settings say, and only once he was accepted
    await t.call('POST', '/api/admissions/settings', { settings: { showStatusToApplicant: false, showDecisionToApplicant: false } });
    const bShown = await mineOf(B.jar);
    assert.deepEqual(bShown.map(x => [x.id, x.signable]), [[bTerms.id, true]]);
    assert.ok(!JSON.stringify(bShown).includes(cond.id), 'never a condition of another applicant');
    await staff('/api/admissions/decision', { ids: [B.applicantId], decision: 'waitlist' });
    assert.deepEqual(await mineOf(B.jar), [], 'not accepted (any more): no conditions');
  } finally { await t.close(); }
});

test('signing is bot-checked when Turnstile is configured', async () => {
  const t = await admApp({ altchaInDemo: true });     // round 21: ALTCHA
  try {
    const jar = t.pubJar();
    const sent = await t.pub('POST', '/api/apply/code/request', { kind: 'email', value: 'bot.sign@example.test', botToken: await solveBot(t) }, { jar });
    assert.equal((await t.pub('POST', '/api/apply/code/verify', { kind: 'email', value: 'bot.sign@example.test', code: sent.body.demoCode }, { jar })).status, 200);
    const body = { conditionId: 'c-abcdef', name: 'אבא בדיקה', agree: true };
    const none = await t.pub('POST', '/api/apply/condition/sign', body, { jar });
    assert.equal(none.status, 403);
    assert.equal(none.body.botCheck, true);
    assert.equal((await t.pub('POST', '/api/apply/condition/sign', { ...body, botToken: 'bad-token' }, { jar })).status, 403);
    assert.equal((await t.pub('POST', '/api/apply/condition/sign', { ...body, botToken: await solveBot(t) }, { jar })).status, 404, 'past the bot check: an unknown condition');
  } finally { await t.close(); }
});
