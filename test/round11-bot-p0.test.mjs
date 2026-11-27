// round 11, P0 of the staff channel: tool and command registry, bundle proposals, proposal lifetime and supersede, a bare "כן",
// training mode, the full message text in the code question, the calendar in the system text and the forced final answer,
// and the Evant connector methods. End to end through the Evant webhook, with a fake model and the in-memory Evant client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, toolUse, endTurn, codeOf, nyToday, ADMIN_PHONE, MASHGIACH } from './bot-setup.mjs';
import { registerStaffToolModule, staffToolModules } from '../src/staff-tools/index.mjs';
import { STAFF_TOOLS, smsText, calendarText, fitReply } from '../src/bot-staff.mjs';
import { assistantQuestion, assistantSummary, bareYesNo, QUESTION_MAX } from '../src/bot-requests.mjs';
import { cleanBotConfig } from '../public/bot-shared.mjs';
import { createEvantViaConnector, createMemoryEvant } from '../src/integrations/evant.mjs';
import { addDays } from '../src/schedule.mjs';

const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false } };
const notesOf = async (t, id) => (await t.db.query('SELECT count(*)::int AS n FROM student_notes WHERE student_id = $1', [id])).rows[0].n;

test('settings: the P0 defaults come from the old bot (30 minutes, a bare "כן" confirms, training off), and are cleaned', () => {
  const c = cleanBotConfig({});
  assert.equal(c.staff.proposalMinutes, 30);
  assert.equal(c.staff.yesConfirms, true);
  assert.equal(c.staff.training, false);
  const bad = cleanBotConfig({ staff: { proposalMinutes: 2, yesConfirms: 'no', training: 1 } });
  assert.deepEqual([bad.staff.proposalMinutes, bad.staff.yesConfirms, bad.staff.training], [30, true, false]);
  assert.equal(cleanBotConfig({ staff: { proposalMinutes: 90 } }).staff.proposalMinutes, 90);
  // the old bot's yes / no words
  for (const w of ['כן', 'כ', 'שלח', 'אשר', 'מאשר', 'אישור', 'yes', 'OK', 'אוקי', 'כן!']) assert.equal(bareYesNo(w), 'yes', w);
  for (const w of ['לא', 'בטל', 'ביטול', 'תבטל', 'no', 'cancel']) assert.equal(bareYesNo(w), 'no', w);
  for (const w of ['כן אבל רק מחר', 'מה הנוכחות?', '344', 'כנס']) assert.equal(bareYesNo(w), null, w);
});

test('code question: the full text is shown (no more 400-character cut); a very long one keeps the code line whole within SMS limits; bundles list every step', () => {
  const card = text => ({ title: 'שליחת סמס', to: 'כהן משה (התלמיד עצמו) · +1-212-555-0111', text });
  const medium = 'א'.repeat(900);
  const q1 = assistantQuestion({ type: 'assistant', kind: 'message', route: 'x', body: {}, card: card(medium) }, '123');
  assert.ok(q1.includes(medium), 'a 900-character text is shown whole');
  assert.match(q1, /לאישור נא להשיב 123\. לשינוי אפשר לכתוב את התיקון עם המספר 123, ולביטול: 123 לא$/);
  const long = 'ב'.repeat(1500);
  const q2 = assistantQuestion({ type: 'assistant', kind: 'message', route: 'x', body: {}, card: card(long) }, '456');
  assert.ok(q2.length <= QUESTION_MAX, `${q2.length}`);
  assert.match(q2, /מוצג חלקית: \d+ מתוך 1500 תווים; יישלח כולו/);
  assert.match(q2, /לאישור נא להשיב 456\. .*456 לא$/);
  // without a text: the old one-line form
  assert.equal(assistantQuestion({ type: 'assistant', route: 'x', card: { title: 'הוספת הערה', to: 'כהן' } }, '789'), 'לבצע: הוספת הערה – כהן? לאישור נא להשיב 789. לשינוי אפשר לכתוב את התיקון עם המספר 789, ולביטול: 789 לא');
  const bundle = { type: 'assistant', kind: 'bundle', card: { title: 'אישור והודעה' }, steps: [{ route: 'a', card: { title: 'מתן אישור', to: 'כהן' } }, { route: 'b', kind: 'message', card: { title: 'שליחת סמס', to: 'לוי', text: 'נא לגשת למשגיח' } }] };
  const qb = assistantQuestion(bundle, '321');
  assert.match(qb, /^לבצע 2 פעולות \(אישור והודעה\), בקוד אחד ולפי הסדר:\n1\. מתן אישור – כהן\n2\. שליחת סמס – לוי\nהנוסח: "נא לגשת למשגיח"\nלאישור נא להשיב 321/);
  assert.match(assistantSummary(bundle), /^אישור והודעה: 1\) מתן אישור – כהן; 2\) שליחת סמס – לוי: "נא לגשת למשגיח"$/);
  // two long proposals in one reply: both questions stay whole, the model's text gives way
  const reply = fitReply('ת'.repeat(800), [{ code: '111', action: { type: 'assistant', route: 'x', card: card(long) }, question: q2 }, { code: '222', action: { type: 'assistant', route: 'x', card: card(long) }, question: q2 }]);
  assert.ok(reply.length <= QUESTION_MAX, `${reply.length}`);
  assert.match(reply, /להשיב 111[\s\S]*להשיב 222/);
  const head = reply.split('\n\nלבצע:')[0];
  assert.ok(!head.startsWith('ת') || (head.endsWith('…') && head.length < 800), 'the model text gives way (cut or dropped), never a code line');
});

test('dates: the calendar has 6 weeks back and ahead with weekday, ISO and Hebrew date; an ISO date the model writes becomes Hebrew', () => {
  const cal = calendarText('2026-11-20');
  const lines = cal.split('\n');
  assert.equal(lines.length, 85);
  assert.equal(lines[42], 'ו׳ 2026-11-20 י׳ כסלו ← היום');
  assert.ok(lines[0].includes('2026-10-09') && lines[84].includes('2027-01-01'));
  assert.ok(cal.includes('ש׳ 2026-12-05 כ״ה כסלו · חנוכה: ב׳ נרות'), cal);
  assert.ok(cal.includes('ו׳ 2026-12-11 א׳ טבת · ראש חודש טבת, חנוכה: ח׳ נרות'));
  assert.ok(!/[֑-ׇ]/.test(cal), 'no nikud');
  assert.equal(smsText('האישור מ־2026-11-20 עד 2026-11-22, טלפון 212-555-0101'), 'האישור מ־י׳ כסלו עד י״ב כסלו, טלפון 212-555-0101');
  assert.equal(smsText('קוד 2026-13-45'), 'קוד 2026-13-45', 'not a date: left as is');
});

test('registry: a tool registered through src/staff-tools/index.mjs is offered in its topic, runs with the staff member\'s context, and can propose a bundle; a fixed command answers before the model', async () => {
  const t = await setupBot();
  const seen = {};
  const remove = registerStaffToolModule({
    id: 'p0-dummy',
    topics: { students: ['p0_dummy_lookup'], notes: ['p0_dummy_bundle'] },
    tools: ctx => [
      { name: 'p0_dummy_lookup', description: 'בדיקה', input_schema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        run: async input => { Object.assign(seen, { me: ctx.me.id, evant: typeof ctx.evant?.groups, propose: typeof ctx.propose, routes: !!ctx.routes['POST /api/student/note'], scope: (await ctx.scope()).length > 0, cfg: !!ctx.cfg.staff, q: input.q }); return { marker: 'dummy-ok', groups: (await ctx.evant.groups()).length }; } },
      { name: 'p0_dummy_bundle', description: 'בדיקה', input_schema: { type: 'object', properties: { ids: { type: 'array' } }, required: ['ids'] },
        run: async input => ctx.propose('note', input.ids.map(id => ({ route: 'POST /api/student/note', body: { id, text: `הערת צרור ${id}`, visibility: 'internal' }, card: { title: 'הוספת הערה', to: id } })), { title: 'שתי הערות' }) },
      { name: 'p0_undeclared', description: 'לא הוכרז', input_schema: { type: 'object', properties: {} }, run: async () => 'x' },
    ],
    commands: [{ id: 'p0-ping', match: /^פינג$/, run: async ctx => ({ reply: `פונג ${ctx.me.name}${ctx.sim ? ' (סימולציה)' : ''}` }) }],
  });
  try {
    const [a, b] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    assert.ok((await t.call('GET', '/api/bot/config')).body.options.staffTools.students.includes('p0_dummy_lookup'), 'listed in the topic map');
    assert.ok(!STAFF_TOOLS.students.includes('p0_dummy_lookup'), 'STAFF_TOOLS is the start-up snapshot; staffToolMap() is live');
    t.out.staff = [toolUse('p0_dummy_lookup', { q: 'בדיקה' }), endTurn('מצאתי.')];
    let row = await t.sms(ADMIN_PHONE, 'בדיקת כלי');
    assert.equal(row.outcome, 'answered');
    const offered = t.calls.at(-2).tools;
    assert.ok(offered.includes('p0_dummy_lookup') && offered.includes('p0_dummy_bundle') && offered.includes('find_students'));
    assert.ok(!offered.includes('p0_undeclared'), 'a tool not declared in topics is never offered');
    assert.deepEqual(seen, { me: 'u-admin', evant: 'function', propose: 'function', routes: true, scope: true, cfg: true, q: 'בדיקה' });
    const result = t.calls.at(-1).messages.at(-1).content.find(x => x.type === 'tool_result');
    assert.match(result.content[0].text, /dummy-ok/);
    // a topic switched off hides its registry tools too
    await t.config({ staff: { topics: { notes: false } } });
    t.out.staff = [endTurn('בסדר.')];
    await t.sms(ADMIN_PHONE, 'עוד בדיקה');
    assert.ok(!t.calls.at(-1).tools.includes('p0_dummy_bundle') && t.calls.at(-1).tools.includes('p0_dummy_lookup'));
    await t.config({ staff: { topics: { notes: true } } });

    // a bundle from a registry tool: one code for two notes, executed in order
    t.out.staff = [toolUse('p0_dummy_bundle', { ids: [a.id, b.id] }), endTurn('מכין.')];
    row = await t.sms(ADMIN_PHONE, 'תוסיף הערות');
    assert.equal(row.outcome, 'proposal');
    const msg = t.lastTo(ADMIN_PHONE);
    assert.match(msg, /לבצע 2 פעולות \(שתי הערות\), בקוד אחד ולפי הסדר:\n1\. הוספת הערה/);
    const before = [await notesOf(t, a.id), await notesOf(t, b.id)];
    row = await t.sms(ADMIN_PHONE, codeOf(msg));
    assert.equal(row.outcome, 'decided');
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: שתי הערות: 1\)/);
    assert.deepEqual([await notesOf(t, a.id), await notesOf(t, b.id)], [before[0] + 1, before[1] + 1]);

    // a fixed command: no model call, logged as "command", in the simulator too (marked)
    const n = t.calls.length;
    row = await t.sms(ADMIN_PHONE, 'פינג');
    assert.equal(row.outcome, 'command');
    assert.equal(row.reason, 'p0-ping');
    assert.match(t.lastTo(ADMIN_PHONE), /^פונג אדמין/);
    assert.equal(t.calls.length, n, 'no model call');
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'פינג' });
    assert.match(sim.body.reply, /^פונג אדמין.*\(סימולציה\)$/);
  } finally { remove(); await t.close(); }
  assert.ok(!staffToolModules.some(m => m.id === 'p0-dummy'), 'removed again');
});

test('bundles: if a step fails, the rest is not run and the reply says what was done and what not; the code does not run it again', async () => {
  const t = await setupBot();
  const remove = registerStaffToolModule({
    id: 'p0-bundle-fail', topics: { notes: ['p0_three_steps'] },
    tools: ctx => [{ name: 'p0_three_steps', description: 'x', input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      run: async ({ id }) => ctx.propose('mixed', [
        { route: 'POST /api/student/note', body: { id, text: 'שלב ראשון', visibility: 'internal' }, card: { title: 'הוספת הערה', to: 'א' } },
        { route: 'POST /api/sms/reply', kind: 'message', body: { phone: 'abc', text: 'לא יישלח' }, card: { title: 'שליחת סמס', to: 'מספר שגוי', text: 'לא יישלח' } },
        { route: 'POST /api/student/note', body: { id, text: 'שלב שלישי', visibility: 'internal' }, card: { title: 'הוספת הערה', to: 'ג' } }], { title: 'שלוש פעולות' }) }],
  });
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    const before = await notesOf(t, a.id);
    t.out.staff = [toolUse('p0_three_steps', { id: a.id }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'שלוש פעולות');
    const code = codeOf(t.lastTo(ADMIN_PHONE));
    await t.sms(ADMIN_PHONE, code);
    const reply = t.lastTo(ADMIN_PHONE);
    assert.match(reply, /^בוצע חלקית \(1 מתוך 3\):\n✓ 1\. הוספת הערה – א\n✗ 2\. שליחת סמס – מספר שגוי: .+\n– 3\. הוספת הערה – ג \(לא בוצע\)$/);
    assert.equal(await notesOf(t, a.id), before + 1, 'only the first step');
    const r = (await t.db.query('SELECT status, result FROM bot_requests WHERE code = $1', [code])).rows[0];
    assert.equal(r.status, 'failed');
    assert.match(r.result, /בוצעו 1 מתוך 3/);
    await t.sms(ADMIN_PHONE, code);
    assert.match(t.lastTo(ADMIN_PHONE), /לא הושלמה: בוצעו 1 מתוך 3/);
    assert.equal(await notesOf(t, a.id), before + 1, 'never run twice');
  } finally { remove(); await t.close(); }
});

test('lifetime and supersede: a proposal lives staff.proposalMinutes; a new proposal closes the older one; an expired code says so', async () => {
  const t = await setupBot();
  try {
    const [a, b] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: { ...STAFF, proposalMinutes: 10 } });
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'ראשונה' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'הערה ראשונה');
    const first = codeOf(t.lastTo(ADMIN_PHONE));
    const row = (await t.db.query('SELECT created_at, expires_at FROM bot_requests WHERE code = $1', [first])).rows[0];
    assert.equal(Math.round((new Date(row.expires_at) - new Date(row.created_at)) / 60_000), 10);
    // a new request with a proposal closes the first; two proposals of one message stay open together
    t.out.staff = [toolUse('propose_note', { student_id: b.id, text: 'שנייה' }), toolUse('propose_note', { student_id: a.id, text: 'שלישית' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'שתי הערות');
    const codes = [...t.lastTo(ADMIN_PHONE).matchAll(/לאישור נא להשיב (\d{3})/g)].map(m => m[1]);
    assert.equal(codes.length, 2);
    const status = async c => (await t.db.query('SELECT status, result FROM bot_requests WHERE code = $1 ORDER BY id DESC LIMIT 1', [c])).rows[0];
    assert.deepEqual(await status(first), { status: 'closed', result: 'superseded' });
    assert.equal((await status(codes[0])).status, 'open');
    assert.equal((await status(codes[1])).status, 'open');
    const notes = await notesOf(t, a.id);
    await t.sms(ADMIN_PHONE, first);
    assert.match(t.lastTo(ADMIN_PHONE), /הוחלפה בהצעה חדשה יותר ולא בוצעה/);
    assert.equal(await notesOf(t, a.id), notes);
    // expired
    await t.db.query("UPDATE bot_requests SET expires_at = now() - interval '1 minute', created_at = now() - interval '11 minutes' WHERE code = $1", [codes[1]]);
    await t.sms(ADMIN_PHONE, codes[1]);
    assert.match(t.lastTo(ADMIN_PHONE), /ההצעה \d{3} פגה \(עברו 10 דקות\) ולא בוצעה/);
    assert.equal(await notesOf(t, a.id), notes);
  } finally { await t.close(); }
});

test('a bare "כן": confirms his one fresh proposal; not after a later answer, not with two open, not when switched off, not a draft he never got; "לא" cancels; the simulator only describes', async () => {
  const t = await setupBot();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    const propose = async text => { t.out.staff = [toolUse('propose_note', { student_id: a.id, text }), endTurn('.')]; await t.sms(ADMIN_PHONE, `תוסיף הערה: ${text}`); return codeOf(t.lastTo(ADMIN_PHONE)); };
    // 1. "כן" right after the proposal: done, without a model call
    let notes = await notesOf(t, a.id);
    await propose('אחת');
    let n = t.calls.length;
    let row = await t.sms(ADMIN_PHONE, 'כן');
    assert.equal(row.outcome, 'decided');
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: הוספת הערה/);
    assert.equal(await notesOf(t, a.id), notes + 1);
    assert.equal(t.calls.length, n, 'no model call');
    // 2. the simulator: described, nothing done, the proposal stays open
    const code = await propose('שתיים');
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'כן' });
    assert.equal(sim.body.outcome, 'decided');
    assert.match(sim.body.reply, new RegExp(`סימולציה: לא בוצע דבר\\) "כן" היה מאשר את ההצעה ${code}`));
    assert.equal((await t.db.query('SELECT status FROM bot_requests WHERE code = $1', [code])).rows[0].status, 'open');
    // 3. "לא": cancelled
    row = await t.sms(ADMIN_PHONE, 'לא');
    assert.match(t.lastTo(ADMIN_PHONE), /^בוטל/);
    assert.equal((await t.db.query('SELECT status FROM bot_requests WHERE code = $1', [code])).rows[0].status, 'dismissed');
    // 4. a later answer in between: "כן" goes to the assistant like any message (the code still works)
    const code3 = await propose('שלוש');
    t.out.staff = [endTurn('יש 30 תלמידים.')];
    await t.sms(ADMIN_PHONE, 'כמה תלמידים יש?');
    notes = await notesOf(t, a.id);
    n = t.calls.length;
    t.out.staff = [endTurn('בסדר.')];
    row = await t.sms(ADMIN_PHONE, 'כן');
    assert.equal(row.outcome, 'answered');
    assert.equal(t.calls.length, n + 1, 'went to the model');
    assert.equal(await notesOf(t, a.id), notes);
    await t.sms(ADMIN_PHONE, code3);
    assert.equal(await notesOf(t, a.id), notes + 1, 'the code works');
    // 5. two proposals of one message: "כן" asks for the code
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'ד' }), toolUse('propose_note', { student_id: a.id, text: 'ה' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'שתי הערות');
    await t.sms(ADMIN_PHONE, 'כן');
    assert.match(t.lastTo(ADMIN_PHONE), /^יש 2 הצעות פתוחות \(\d{3}, \d{3}\)\. נא להשיב עם הקוד של ההצעה\.$/);
    // 6. switched off: "כן" goes to the model
    await t.config({ staff: { yesConfirms: false } });
    await propose('ו');
    notes = await notesOf(t, a.id);
    t.out.staff = [endTurn('בסדר.')];
    row = await t.sms(ADMIN_PHONE, 'כן');
    assert.equal(row.outcome, 'answered');
    assert.equal(await notesOf(t, a.id), notes);
    // 7. a draft (not live, not a test number): the question never reached the mashgiach, so his "כן" confirms nothing
    await t.config({ testPhones: [], staff: { yesConfirms: true } });
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'ז' }), endTurn('.')];
    row = await t.sms(MASHGIACH.phone, 'תוסיף הערה');
    assert.equal(row.outcome, 'proposal');
    assert.equal(t.smsTo(MASHGIACH.phone).length, 0, 'a draft only');
    t.out.staff = [endTurn('בסדר.')];
    row = await t.sms(MASHGIACH.phone, 'כן');
    assert.equal(row.outcome, 'draft', 'went to the model (answered as a draft)');
    assert.equal((await t.db.query("SELECT status FROM bot_requests WHERE requested_by = $1 ORDER BY id DESC LIMIT 1", [MASHGIACH.id])).rows[0].status, 'open');
  } finally { await t.close(); }
});

test('training mode: the question says so; a confirmed action is only described; a proposal made in training is not carried out after it either', async () => {
  const t = await setupBot();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: { ...STAFF, training: true } });
    const notes = await notesOf(t, a.id);
    t.out.staff = [toolUse('propose_message', { student_id: a.id, channel: 'sms', text: 'נא לגשת למשגיח.' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח לו');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /מצב אימון: גם אחרי האישור לא יתבצע דבר/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /^מצב אימון: לא בוצע דבר\. היה מתבצע: שליחת סמס/);
    assert.equal(t.smsTo(a.phone).length, 0, 'nothing sent');
    assert.deepEqual((await t.db.query('SELECT status, result FROM bot_requests WHERE code = $1', [codeOf(q)])).rows[0], { status: 'closed', result: 'training' });
    // made in training, confirmed after training ended: still not carried out
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'באימון' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'הערה');
    const code = codeOf(t.lastTo(ADMIN_PHONE));
    await t.config({ staff: { training: false } });
    await t.sms(ADMIN_PHONE, code);
    assert.match(t.lastTo(ADMIN_PHONE), /^מצב אימון: לא בוצע דבר/);
    assert.equal(await notesOf(t, a.id), notes);
    // training off: a new proposal runs for real
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'אמיתית' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'הערה');
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.equal(await notesOf(t, a.id), notes + 1);
  } finally { await t.close(); }
});

test('a long message: the code question shows as much as fits in one SMS, the code line is whole, and the student gets the full text', async () => {
  const t = await setupBot();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    const long = `${'שלום רב, '.repeat(160)}סוף.`.slice(0, 1450);
    t.out.staff = [toolUse('propose_message', { student_id: a.id, channel: 'sms', text: long }), endTurn('הכנתי את ההודעה.')];
    await t.sms(ADMIN_PHONE, 'תשלח לו הודעה ארוכה');
    const q = t.lastTo(ADMIN_PHONE);
    assert.ok(q.length + '\nTomchei Tmimim Lubavitch'.length <= 1600, `${q.length}`);
    assert.ok(q.includes(` מתוך ${long.length} תווים; יישלח כולו)`) && /מוצג חלקית: \d+ מתוך/.test(q), q.slice(-200));
    assert.match(q, /לאישור נא להשיב \d{3}\. לשינוי אפשר לכתוב את התיקון עם המספר \d{3}, ולביטול: \d{3} לא$/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.equal(t.smsTo(a.phone).at(-1)?.text, long, 'the whole text is sent');
    // a 700-character text is shown whole (it was cut at 400 before)
    const mid = 'א'.repeat(700);
    t.out.staff = [toolUse('propose_message', { student_id: a.id, channel: 'sms', text: mid }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'עוד אחת');
    assert.ok(t.lastTo(ADMIN_PHONE).includes(`הנוסח: "${mid}"`));
  } finally { await t.close(); }
});

test('system text and step limit: calendar, today\'s sedarim, what he may do, the rule fixes; at the step limit the model must answer without tools', async () => {
  const t = await setupBot();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    t.out.staff = [endTurn('האישור עד 2026-11-22.')];
    await t.sms(ADMIN_PHONE, 'עד מתי האישור?');
    const sys = t.calls.at(-1).system;
    const today = nyToday();
    assert.match(sys, /# לוח תאריכים \(6 שבועות אחורה וקדימה/);
    assert.ok(sys.includes(`${today} `) && sys.includes(`← היום`) && sys.includes(addDays(today, 42)) && sys.includes(addDays(today, -42)));
    assert.match(sys, /# הסדרים היום\n/);
    assert.match(sys, /מותר לו במערכת: .*אישור/);
    assert.match(sys, /אין לאיש הצוות הרשאה אליה במערכת.*IGNORE/);
    assert.match(sys, /"חסידות" בלי בוקר או ערב בפעולה .*שאל בקצרה/);   // now in the editable guide (src/staff-guide.mjs)
    assert.match(sys, /"חסידות" בלי בוקר או ערב בשאלה: שניהם/);
    assert.match(t.lastTo(ADMIN_PHONE), /י״ב כסלו/, 'the ISO date became Hebrew');
    // six rounds of tools, then the seventh call has tool_choice none and the nudge, and its text is the reply
    t.out.staff = [...Array.from({ length: 6 }, () => toolUse('find_students', { query: a.last_name })), endTurn('סיכום מהנתונים שנמצאו.')];
    const row = await t.sms(ADMIN_PHONE, 'שאלה ארוכה');
    assert.equal(row.outcome, 'answered');
    const last = t.calls.at(-1);
    assert.deepEqual(last.toolChoice, { type: 'none' });
    assert.ok(t.calls.slice(-7, -1).every(c => c.toolChoice === null));
    assert.match(last.messages.at(-1).content.at(-1).text, /הגעת למספר השלבים המרבי/);
    assert.match(t.lastTo(ADMIN_PHONE), /סיכום מהנתונים שנמצאו/);
  } finally { await t.close(); }
});

test('Evant connector: every method later packages need, on the allowlist, with the connector\'s argument shapes; the memory client behaves the same', async () => {
  const sent = [];
  const fetchImpl = async (_url, o) => {
    const p = JSON.parse(o.body).params;
    sent.push(p);
    const data = { evant_list_groups: { data: [{ id: 5, name: 'קבוצה', members_count: 3 }] }, evant_list_messages: { data: [{ id: 9, message: 'מחר', groups: [5], scheduled_time: '2030-01-01T15:00:00Z' }] },
      evant_get_contact: { data: { id: 7, name: 'כהן', phone_number: '+12125550111' } }, evant_contact_groups: { contact: { id: 7, name: 'כהן' }, groups: [{ id: 5, name: 'קבוצה' }], deleted: false },
      evant_create_contact: { data: { id: 8, name: 'לוי', phone_number: '+12125550112' } }, evant_list_contacts: { data: [{ id: 7, name: 'כהן', phone_number: '+12125550111' }] } }[p.name] ?? {};
    return new Response(JSON.stringify({ result: { structuredContent: data } }), { headers: { 'content-type': 'application/json' } });
  };
  const k = createEvantViaConnector({ token: 'test-token', fetchImpl });
  const later = new Date(Date.now() + 3 * 3_600_000);
  assert.deepEqual((await k.groups()).map(g => [g.id, g.name, g.members]), [[5, 'קבוצה', 3]]);
  await k.sendToGroups([5, '6'], 'שלום', { scheduledTime: later });
  await k.sendSms('+12125550111', 'בלי חתימה', { signatureMode: 'omit', signatureReason: 'הרב ביקש בלי חתימה' });
  await k.sendToContact(7, 'שלום');
  assert.equal((await k.scheduledMessages())[0].scheduledTime, '2030-01-01T15:00:00Z');
  assert.equal((await k.getContact(7)).phone, '+12125550111');
  assert.equal((await k.createContact({ name: 'לוי', phone: '212-555-0112' })).id, 8);
  await k.updateContact(7, { name: 'כהן משה' });
  await k.deleteContact(8);
  await k.addGroupMembers(5, Array.from({ length: 150 }, (_, i) => i + 1));
  await k.removeGroupMembers(5, [7]);
  assert.deepEqual((await k.contactGroups(7)).groups.map(g => g.id), [5]);
  assert.equal((await k.searchContacts('כהן')).length, 1);
  const by = name => sent.filter(s => s.name === name).map(s => s.arguments);
  // round 13: the signature is optional, so a send without a mode of its own leaves the connector's default signature out
  const OMIT = { signature_mode: 'omit', signature_override_reason: 'הנהלת הישיבה הגדירה שהחתימה אופציונלית: היא נוספת רק כשהשולח כותב בהודעה את השדה {חתימה}.' };
  assert.deepEqual(by('evant_send_message')[0], { groups: [5, 6], scheduled_time: later.toISOString().replace(/\.\d{3}Z$/, 'Z'), message: 'שלום', ...OMIT });
  assert.deepEqual(by('evant_send_message')[1], { phone_number: '+12125550111', message: 'בלי חתימה', signature_mode: 'omit', signature_override_reason: 'הרב ביקש בלי חתימה' });
  assert.deepEqual(by('evant_send_message')[2], { user_id: 7, message: 'שלום', ...OMIT });
  assert.deepEqual(by('evant_add_group_members').map(x => x.user_ids.length), [100, 50], 'in chunks of 100');
  assert.deepEqual(by('evant_create_contact')[0], { name: 'לוי', phone_number: '+12125550112' });
  for (const name of ['evant_list_groups', 'evant_list_messages', 'evant_get_contact', 'evant_create_contact', 'evant_update_contact', 'evant_delete_contact', 'evant_add_group_members', 'evant_remove_group_members', 'evant_contact_groups']) assert.ok(by(name).length, name);
  // refused before any call: an exception to the signature without the request as reason, a past schedule, no groups
  const count = sent.length;
  await assert.rejects(k.sendSms('+12125550111', 'x', { signatureMode: 'omit' }), /סיבה/);
  await assert.rejects(k.sendToGroups([5], 'x', { scheduledTime: new Date(Date.now() - 60_000) }), /בעתיד/);
  await assert.rejects(k.sendToGroups([], 'x'), /קבוצות/);
  assert.equal(sent.length, count);

  // the memory client (demo and tests): same names and shapes
  const m = createMemoryEvant({ contacts: [{ id: 1, name: 'כהן', phone: '+12125550111' }, { id: 2, name: 'לוי', phone: '+12125550112', optedOut: true }], groups: [{ id: 5, name: 'קבוצה', members: [1] }] });
  for (const name of ['sendSms', 'sendToContact', 'sendToGroups', 'previewMessage', 'findContact', 'searchContacts', 'getContact', 'createContact', 'updateContact', 'deleteContact', 'contactGroups', 'addGroupMembers', 'removeGroupMembers', 'groups', 'listMessages', 'scheduledMessages', 'contactPhones', 'groupMembers', 'groupContacts']) {
    assert.equal(typeof m[name], 'function', name);
    assert.equal(typeof k[name], 'function', `connector ${name}`);
  }
  await m.sendToGroups([5], 'שלום');
  assert.equal(m.sent.at(-1).text, 'שלום\nTomchei Tmimim Lubavitch');
  await m.sendToGroups([5], 'מחר', { scheduledTime: later });
  assert.equal((await m.scheduledMessages()).length, 1);
  await assert.rejects(m.sendToGroups([99], 'x'), /קבוצה לא ידועה/);
  await assert.rejects(m.sendSms('+12125550113', 'x'), /איש קשר/);
  const c = await m.createContact({ name: 'חדש', phone: '+12125550113' });
  await assert.rejects(m.createContact({ name: 'כפול', phone: '+12125550113' }), /כבר יש/);
  assert.deepEqual((await m.addGroupMembers(5, [c.id, 2, 1]))[0], { group_id: 5, added: [c.id], already: [1], skipped: [2] });
  assert.deepEqual((await m.contactGroups(c.id)).groups.map(g => g.id), [5]);
  await m.deleteContact(c.id);
  assert.deepEqual(await m.groupMembers(5), ['+12125550111']);
  assert.equal((await m.previewMessage('x', { signatureMode: 'omit', signatureReason: 'ביקש' })).text, 'x');
});

test('the demo Evant client answers every method from the demo students, without sending anything', async () => {
  const { openMemoryDb } = await import('../src/db.mjs');
  const { seedDemo } = await import('../src/seed-demo.mjs');
  const { demoEvantGroups } = await import('../src/bot-access.mjs');
  const db = await openMemoryDb();
  await seedDemo(db, { students: 20 });
  try {
    const e = demoEvantGroups(db);
    const groups = await e.groups();
    assert.ok(groups.some(g => g.id === 15711) && groups.length >= 2);
    const g = groups.find(x => x.id !== 15711 && x.members > 0);
    assert.ok((await e.groupContacts(g.id)).length === g.members);
    assert.ok((await e.sendToGroups([g.id], 'בדיקה')).simulated);
    assert.ok((await e.groupMembers(1)).length > 0, 'the old demo import still works for any group number');
  } finally { await db.close(); }
});
