// round 11 (bot-selfreg): a number that registers in Evant by itself (self-registration into a watched group) goes to the student's card,
// with the name as typed matched by the app's own name matching plus the place words; and the alumni-aware phones mapping ('group+yeshiva').
// End to end with test/bot-setup.mjs and the in-memory Evant client: a "registration" is a new contact added to the watched group.
// All numbers are made-up 555 numbers; no real group, name or phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, waitFor, sleep, cipher, MASHGIACH } from './bot-setup.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { cleanBotConfig, SELFREG_DEFAULT, SELFREG_IGNORE, SELFREG_AI_PROMPT, selfregMin } from '../public/bot-shared.mjs';
import { matchContact } from '../src/evant-selfreg.mjs';
import { groupsFor, planPhones } from '../src/evant-sync.mjs';
import { botConfig } from '../src/bot-config.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { cacheFor } from '../src/cache.mjs';
import { botMcpTools } from '../src/bot-tools.mjs';

const WATCH = 900, LOD_NOW = 610, LOD_ALUMNI = 620;
async function world(selfreg = {}, extra = {}) {
  const t = await setupBot({ evantGroups: [{ id: WATCH, name: 'הרשמה עצמית (בדיקה)', members: [] }, { id: LOD_NOW, name: 'לוד תשפ"ז (בדיקה)' }, { id: LOD_ALUMNI, name: 'בוגרי קבוצה - לוד (בדיקה)' }] });
  const r = await t.config({ selfreg: { enabled: true, groups: [WATCH], ...selfreg }, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return t;
}
const poll = t => t.call('POST', '/api/bot/selfreg/poll', {});
const rowOf = async (t, contactId) => (await t.db.query('SELECT * FROM evant_selfreg WHERE contact_id = $1 ORDER BY id', [contactId])).rows;
const card = async (t, id) => (await t.db.query('SELECT phone, phone_alt FROM students WHERE id = $1', [id])).rows[0];
/** somebody registers himself into a group: a new Evant contact in it */
const joins = async (t, name, phone, group = WATCH) => { const c = await t.evant.createContact({ name, phone }); await t.evant.addGroupMembers(group, [c.id]); return c; };
/** the model's matching calls (the fixed answer format is in their system text) */
const aiCalls = t => t.calls.filter(c => String(c.system ?? '').includes('<match id="ID"'));
/** the fake model answers the matching calls with fn(the user text); anything else as before */
const answers = (t, fn) => { const before = t.out.student; t.out.student = text => (String(text).includes('השם שנכתב באיבנט') ? fn(text) : before(text)); };
const mailsTo = (t, re = /הרשמה עצמית/) => t.transports.log.filter(m => m.channel === 'email' && m.to === DEMO_USERS.admin.email && re.test(m.subject));
const audits = async (t, id) => (await t.db.query("SELECT * FROM audit_log WHERE action = 'student.update' AND entity_id = $1 AND after->>'source' = 'evant-selfreg' ORDER BY id", [id])).rows;
const fresh = async t => { cacheFor(t.db).noteWrite(); await cacheFor(t.db).students(await loadPrincipal(t.db, 'u-admin')); };
async function addStudent(t, id, last, first, yeshiva, group, phone = null) {
  await t.db.query('INSERT INTO students (id, last_name, first_name, yeshiva_id, group_id, phone) VALUES ($1,$2,$3,$4,$5,$6)', [id, last, first, yeshiva, group, phone]);
  await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'active', '2026-10-12')", [id]);
  await fresh(t);
}

// ===================================================================================================================================
test('settings: off by default with no watched group, sensible defaults, cleaned; the switch, the connector tools and the help are there', async () => {
  const c = cleanBotConfig({});
  const { texts, reasons, aiPrompt, ...rest } = c.selfreg;
  assert.deepEqual(rest, { ...SELFREG_DEFAULT, groups: [], channels: ['email'], users: [] });
  assert.equal(aiPrompt, SELFREG_AI_PROMPT, 'the model\'s instructions are an editable text with a default');
  assert.deepEqual([c.selfreg.ai, c.selfreg.aiModel, c.selfreg.aiConfidence, c.selfreg.noMatch, c.selfreg.shared], [true, '', 80, 'both', true]);
  assert.match(reasons.owned, /הורה או לאיש צוות/);
  assert.equal(cleanBotConfig({ selfreg: { notify: false } }).selfreg.noMatch, 'review', 'saved before the setting: notify off = the list only');
  assert.equal(cleanBotConfig({ selfreg: { aiPrompt: '   ' } }).selfreg.aiPrompt, SELFREG_AI_PROMPT);
  assert.equal(c.selfreg.enabled, false);
  assert.deepEqual(c.selfreg.groups, [], 'no real group in code: the admin picks them');
  assert.match(texts.notice, /\{מספר\}/);
  const d = cleanBotConfig({ selfreg: { groups: '15800, x, 15800, -3', pollMinutes: 1, hasPhone: 'nope', altTaken: 'note', confidence: 'strict', channels: ['fax'], perPoll: 9999, texts: { notice: '  ' } } });
  assert.deepEqual(d.selfreg.groups, [15800]);
  assert.equal(d.selfreg.pollMinutes, 15);
  assert.equal(d.selfreg.hasPhone, 'extra');
  assert.equal(d.selfreg.altTaken, 'note');
  assert.equal(d.selfreg.confidence, 'strict');
  assert.deepEqual(d.selfreg.channels, ['email']);
  assert.equal(d.selfreg.perPoll, 50);
  assert.equal(d.selfreg.texts.notice, c.selfreg.texts.notice, 'an empty text falls back to the default');
  assert.ok(selfregMin('strict') > selfregMin('normal') && selfregMin('normal') > selfregMin('loose'));
  const names = botMcpTools().map(x => x.name);
  for (const n of ['bot_selfreg_list', 'bot_selfreg_apply', 'bot_selfreg_undo', 'bot_selfreg_dismiss', 'bot_selfreg_check']) assert.ok(names.includes(n), n);
  // round 15: no system switch any more (the bot screen's own "enabled" is the switch)
  const { FEATURES, ALWAYS_ON } = await import('../src/features.mjs');
  assert.ok(!FEATURES.some(f => f.key === 'evant_selfreg') && ALWAYS_ON.includes('evant_selfreg'));
  const help = (await import('../public/screens/help-r11-bot.mjs')).default.text;
  assert.match(help, /## הרשמה עצמית באיבנט \{perm: settings\.manage\}/);
  assert.match(help, /קבוצה וישיבה/);
});

// ===================================================================================================================================
const R = [
  { id: 'a', last_name: 'גולדברג', first_name: 'מנחם מענדל', yeshiva_id: 'y0', yeshiva_name: 'צפת', group_id: 'g1', group_name: 'קבוצת הרב פרידמן', kvutza_year: 'תשפ"ז' },
  { id: 'b', last_name: 'גולדברג', first_name: 'מנחם מענדל', yeshiva_id: 'y3', yeshiva_name: 'לוד', group_id: 'g1', group_name: 'קבוצת הרב פרידמן', kvutza_year: 'תשפ"ז' },
  { id: 'c', last_name: 'ליברמן', first_name: 'שנ"ז', first_name_full: 'שניאור זלמן', yeshiva_id: 'y3', yeshiva_name: 'לוד', group_id: 'g2', group_name: 'קבוצת הרב ארשינוב', kvutza_year: 'תשפ"ז' },
  { id: 'd', last_name: 'כהן', first_name: 'יוסף יצחק', yeshiva_id: 'y1', yeshiva_name: 'כפר חב"ד', group_id: 'g2', group_name: 'קבוצת הרב ארשינוב', kvutza_year: 'תשפ"ז' },
  { id: 'e', last_name: 'כהן', first_name: 'מנחם מענדל', yeshiva_id: 'y1', yeshiva_name: 'כפר חב"ד', group_id: 'g2', group_name: 'קבוצת הרב ארשינוב', kvutza_year: 'תשפ"ז' },
  { id: 'f', last_name: 'שוורץ', first_name: 'שמואל', yeshiva_id: 'y2', yeshiva_name: 'קרית גת', group_id: 'g1', group_name: 'קבוצת הרב פרידמן', kvutza_year: 'תשפ"ז' },
  { id: 'g', last_name: 'שוורץ', first_name: 'שמואל', yeshiva_id: 'y2', yeshiva_name: 'קרית גת', group_id: 'bog', group_name: 'בוגרי קבוצה', kvutza_year: 'תשפ"ו' },
  { id: 'h', last_name: 'פרידמן', first_name: 'דוד', yeshiva_id: 'y4', yeshiva_name: 'טבריה', group_id: 'g2', group_name: 'קבוצת הרב ארשינוב', kvutza_year: 'תשפ"ז' },
];
const M = (name, extra = {}) => matchContact(name, R, { min: selfregMin('normal'), ignore: SELFREG_IGNORE, ...extra });

test('matching an Evant name: initials, abbreviations, nicknames, a place or a year in the name; one clear student or nothing', () => {
  // the place written in the name decides between two identical names; "קבוצה" and the year are not name words
  assert.equal(M('מענדי גולדברג קבוצה פ״ז צפת').studentId, 'a');
  assert.equal(M('גולדברג מ"מ מלוד').studentId, 'b', 'a place with a prefix letter');
  let r = M('גולדברג מ"מ');
  assert.equal(r.studentId, null);
  assert.equal(r.reason, 'ambiguous');
  assert.deepEqual(r.candidates.slice(0, 2).map(c => c.studentId).sort(), ['a', 'b']);
  // abbreviations and nicknames
  assert.equal(M('שנ"ז ליברמן').studentId, 'c');
  assert.equal(M('זלמן ליברמן').studentId, 'c');
  assert.equal(M('יוסי כהן').studentId, 'd');
  assert.equal(M('מענדי כהן').studentId, 'e');
  assert.equal(M('כהן מ"מ').studentId, 'e', 'an abbreviation of the first name');
  assert.equal(M('Mendy Cohen').studentId, 'e', 'a name typed in English');
  // the year breaks a tie; the registration group too
  assert.equal(M('שמוליק שוורץ').reason, 'ambiguous');
  assert.equal(M('שמוליק שוורץ קבוצה פ״ו').studentId, 'g');
  assert.equal(M('שמוליק שוורץ בוגרי קבוצה').studentId, 'g');
  assert.equal(M('שמוליק שוורץ תשפ"ז').studentId, 'f');
  // a place that is not his: never chosen without a person, but shown (marked) in the review list
  r = M('ליברמן שנ"ז צפת');
  assert.equal(r.studentId, null);
  assert.equal(r.reason, 'place');
  assert.equal(r.candidates[0].studentId, 'c');
  assert.equal(r.candidates[0].mismatch, true);
  // a surname that is also the name of a registration group ("קבוצת הרב פרידמן") is still a surname
  assert.equal(M('פרידמן דוד').studentId, 'h');
  // nobody, or a surname alone: not without a person (unless the setting is "loose")
  assert.equal(M('פלוני אלמוני').studentId, null);
  assert.equal(M('ליברמן').reason, 'weak');
  assert.equal(M('ליברמן', { min: selfregMin('loose') }).studentId, 'c');
  // aliases of the setting: more words for a place
  assert.equal(M('מענדי גולדברג עיה"ק').studentId, null);
  assert.equal(M('מענדי גולדברג עיה"ק', { aliases: 'עיה"ק = צפת' }).studentId, 'a');
});

// ===================================================================================================================================
test('the poll: a new member with initials, a nickname or a place suffix is matched and his card updated once; the members already there are a baseline', async () => {
  const t = await world();
  try {
    // contact 101 (s004 גולדברג מנחם מענדל, his own phone) was in the group before it was watched
    await t.evant.addGroupMembers(WATCH, [101]);
    let r = await poll(t);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.result.baseline, 1);
    assert.equal(r.body.result.handled, 0);
    assert.equal((await rowOf(t, 101))[0].state, 'baseline');

    // s001 כהן מנחם מענדל (צפת), no phone: "מענדי כהן קבוצה פ״ז צפת" → his phone
    const a = await joins(t, 'מענדי כהן קבוצה פ״ז צפת', '6465550201');
    // s004 גולדברג מנחם מענדל has a phone and no extra phone: the abbreviation → his extra phone (the default policy)
    const b = await joins(t, 'גולדברג מ"מ', '6465550202');
    // s026 רוזן יוסף יצחק (רמת אביב): a nickname and a suffix
    const c = await joins(t, 'יוסי רוזן - רמת אביב', '6465550203');
    const before004 = await card(t, 's004');
    r = await poll(t);
    assert.equal(r.status, 200);
    assert.equal(r.body.result.handled, 3);
    assert.equal(r.body.result.applied, 3);
    assert.deepEqual(await card(t, 's001'), { phone: '+16465550201', phone_alt: null });
    assert.deepEqual(await card(t, 's004'), { phone: before004.phone, phone_alt: '+16465550202' });
    assert.equal((await card(t, 's026')).phone, '+16465550203');
    const [row] = await rowOf(t, a.id);
    assert.equal(row.state, 'applied');
    assert.equal(row.student_id, 's001');
    assert.equal(row.decided_by, null, 'by itself');
    const log = await audits(t, 's001');
    assert.equal(log.length, 1);
    assert.deepEqual([log[0].before.phone, log[0].after.phone, log[0].after.contact], [null, '+16465550201', a.id]);
    assert.equal((await rowOf(t, b.id))[0].detail.field, 'phone_alt');
    assert.equal((await rowOf(t, c.id))[0].detail.field, 'phone');

    // the next poll does not handle anybody twice
    r = await poll(t);
    assert.equal(r.body.result.handled, 0);
    assert.equal((await audits(t, 's001')).length, 1);
    assert.equal((await rowOf(t, a.id)).length, 1);
    assert.equal(r.body.recent.length, 3);
    assert.equal(aiCalls(t).length, 0, 'the code matched all of them: the model is never asked');

    // "also who was already there": the baseline member is handled now (his phone is already on his card)
    await t.config({ selfreg: { existing: 'handle' } });
    r = await poll(t);
    assert.equal(r.body.result.handled, 1);
    assert.equal(r.body.result.same, 1);
    assert.equal((await rowOf(t, 101))[0].state, 'same');
    assert.equal((await rowOf(t, 101))[0].student_id, 's004');

    // only managers see the list
    assert.equal((await t.call('GET', '/api/bot/selfreg', null, MASHGIACH.id)).status, 403);
    assert.equal((await t.call('POST', '/api/bot/selfreg/poll', {}, MASHGIACH.id)).status, 403);
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('review: an ambiguous name waits with its candidates (and a notice to the managers) and is applied by one click; a number of someone else is never applied', async () => {
  const t = await world();
  try {
    await poll(t);                                                     // the (empty) baseline
    // a second קליין מנחם מענדל (s007 is from טבריה), without a phone
    await addStudent(t, 's900', 'קליין', 'מנחם מענדל', 'y2', 'friedman');
    const c = await joins(t, 'מענדי קליין', '6465550301');
    let r = await poll(t);
    assert.equal(r.body.result.review, 1);
    let [row] = await rowOf(t, c.id);
    assert.equal(row.state, 'review');
    assert.equal(row.reason, 'ambiguous');
    const item = r.body.review.find(x => x.id === Number(row.id));
    assert.deepEqual(item.candidates.map(x => x.id).sort(), ['s007', 's900']);
    assert.equal(item.reasonLabel, 'כמה תלמידים מתאימים לשם');
    assert.equal((await card(t, 's900')).phone, null);
    // the notice to the managers (e-mail by default): one for the check
    const mails = t.transports.log.filter(m => m.channel === 'email' && m.to === DEMO_USERS.admin.email && /הרשמה עצמית/.test(m.subject));
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /מענדי קליין/);
    assert.match(mails[0].text, /\/bot\/staff\?section=selfreg/);

    // one click: to s900
    r = await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's900' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await card(t, 's900')).phone, '+16465550301');
    [row] = await rowOf(t, c.id);
    assert.equal(row.state, 'applied');
    assert.equal(row.decided_by, 'u-admin');
    assert.equal((await audits(t, 's900'))[0].after.manual, true);
    assert.equal((await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's007' })).status, 409, 'handled already');

    // a number of a parent (s010's father): review, and never applied, not even by a click
    const father = (await t.db.query('SELECT f.father_phone FROM families f JOIN student_families sf ON sf.family_id = f.id WHERE sf.student_id = $1', ['s010'])).rows[0].father_phone;
    const before013 = await card(t, 's013');
    const p = await joins(t, 'מענדי זילבר', father);
    r = await poll(t);
    [row] = await rowOf(t, p.id);
    assert.equal(row.state, 'review');
    assert.equal(row.reason, 'owned');
    assert.match(row.detail.owner, /הורה של/);
    r = await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's013' });
    assert.equal(r.status, 409);
    assert.match(r.body.error ?? r.body.message ?? JSON.stringify(r.body), /שייך/);
    assert.deepEqual(await card(t, 's013'), before013);
    // a staff member's number: the same
    const s = await joins(t, 'דוד שוורץ', '6465550399');
    await t.db.query('UPDATE users SET extra_phones = $2 WHERE id = $1', [MASHGIACH.id, ['+16465550399']]);
    await poll(t);
    assert.equal((await rowOf(t, s.id))[0].reason, 'owned');

    // dismiss: nothing changes, and the number is not handled again
    r = await t.call('POST', '/api/bot/selfreg/dismiss', { id: Number(row.id) });
    assert.equal(r.status, 200);
    assert.equal((await rowOf(t, p.id))[0].state, 'dismissed');
    r = await poll(t);
    assert.equal(r.body.result.handled, 0);
    assert.equal((await rowOf(t, p.id)).length, 1);

    // other candidates by a typed name
    const n = await joins(t, 'פלוני אלמוני', '6465550302');
    await poll(t);
    const [nr] = await rowOf(t, n.id);
    assert.equal(nr.state, 'review');
    r = await t.call('GET', `/api/bot/selfreg/candidates?id=${nr.id}&q=${encodeURIComponent('קליין מענדי')}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.candidates.some(x => x.id === 's007'));
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('the card already has a phone: the extra phone by default, "the new one primary", "to review", both taken → review or a note; the same number → nothing', async () => {
  const t = await world();
  try {
    await poll(t);
    // primary: s018 ביטון מנחם מענדל has a phone, no extra phone
    await t.config({ selfreg: { hasPhone: 'primary' } });
    const old018 = (await card(t, 's018')).phone;
    await joins(t, 'מענדי ביטון', '6465550401');
    await poll(t);
    assert.deepEqual(await card(t, 's018'), { phone: '+16465550401', phone_alt: old018 });
    // review: s022 לוי יוסף יצחק stays as he is; one click puts the number as the extra phone
    await t.config({ selfreg: { hasPhone: 'review' } });
    const old022 = await card(t, 's022');
    const g = await joins(t, 'יוסי לוי', '6465550402');
    await poll(t);
    const [gr] = await rowOf(t, g.id);
    assert.deepEqual([gr.state, gr.reason, gr.student_id], ['review', 'policy', 's022']);
    assert.deepEqual(await card(t, 's022'), old022);
    assert.equal((await t.call('POST', '/api/bot/selfreg/apply', { id: Number(gr.id), studentId: 's022' })).status, 200);
    assert.deepEqual(await card(t, 's022'), { phone: old022.phone, phone_alt: '+16465550402' });
    // both phones taken (s007): review by default, a note in the file with altTaken "note"; never overwritten
    await t.config({ selfreg: { hasPhone: 'extra' } });
    await t.db.query("UPDATE students SET phone_alt = '+19295559901' WHERE id = 's007'");
    await fresh(t);
    const old007 = await card(t, 's007');
    const k1 = await joins(t, 'מענדי קליין טבריה', '6465550403');
    await poll(t);
    assert.equal((await rowOf(t, k1.id))[0].reason, 'slots');
    await t.config({ selfreg: { altTaken: 'note' } });
    const notes = async () => (await t.db.query("SELECT body_enc FROM student_notes WHERE student_id = 's007' AND visibility = 'internal'")).rows;
    const n0 = (await notes()).length;
    const k2 = await joins(t, 'קליין מנחם מענדל', '6465550404');
    await poll(t);
    assert.equal((await rowOf(t, k2.id))[0].state, 'noted');
    const after = await notes();
    assert.equal(after.length, n0 + 1);
    assert.match(cipher.decrypt(after.at(-1).body_enc), /\+1-646-555-0404/);
    assert.deepEqual(await card(t, 's007'), old007);
    // the same number (contact 104 = s013's own phone): nothing to change
    await t.evant.addGroupMembers(WATCH, [104]);
    await poll(t);
    const [same] = await rowOf(t, 104);
    assert.deepEqual([same.state, same.student_id], ['same', 's013']);
    assert.equal((await audits(t, 's013')).length, 0);
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('the webhook: Evant\'s "Join Organization" is checked against Evant itself and handled; a payload that names another number is dropped', async () => {
  const t = await world({ existing: 'handle' });
  try {
    const hook = new URL((await t.call('GET', '/api/evant/webhook')).body.url).pathname;
    const post = body => fetch(t.base + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const c = await joins(t, 'יוסי רוזן רמת אביב', '6465550501');
    let res = await post({ userID: c.id, orgID: 456, name: 'יוסי רוזן רמת אביב', phone_number: '+16465550501', email: 'x@example.test' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok');
    const [row] = await waitFor(async () => { const r = await rowOf(t, c.id); return r[0]?.state === 'applied' ? r : null; }, 'the webhook row');
    assert.equal(row.source, 'webhook');
    assert.equal((await card(t, 's026')).phone, '+16465550501');
    // the poll does not handle him again
    const r = await poll(t);
    assert.equal(r.body.result.handled, 0);
    assert.equal((await audits(t, 's026')).length, 1);
    // forged: the payload's number is not the contact's → nothing
    const d = await joins(t, 'מענדי כהן צפת', '6465550502');
    res = await post({ userID: d.id, orgID: 456, name: 'מענדי כהן צפת', phone_number: '+16465550999' });
    assert.equal(await res.text(), 'ok');
    await sleep(300);
    assert.equal((await rowOf(t, d.id)).length, 0);
    assert.equal((await card(t, 's001')).phone, null);
    // other Evant webhook types are still ignored, and a message still goes the old way
    res = await post({ userID: 3, eventID: 9, user_name: 'x', user_phone_number: '+16465550503', amount: 0 });
    assert.equal(await res.text(), 'ignored');
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('switched off: the system switch, the bot setting, or no watched group → no check, the webhook ignored, no change', async () => {
  const t = await world();
  try {
    const hook = new URL((await t.call('GET', '/api/evant/webhook')).body.url).pathname;
    const c = await joins(t, 'מענדי כהן קבוצה צפת', '6465550601');
    await t.config({ selfreg: { enabled: false } });
    assert.equal((await poll(t)).status, 409);
    const res = await fetch(t.base + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userID: c.id, orgID: 1, name: c.name, phone_number: '+16465550601' }) });
    assert.equal(await res.text(), 'ignored');
    await t.config({ selfreg: { enabled: true } });
    await t.config({ selfreg: { enabled: true, groups: [] } });
    assert.equal((await poll(t)).status, 409);
    assert.equal((await rowOf(t, c.id)).length, 0);
    assert.equal((await card(t, 's001')).phone, null);
  } finally { await t.close(); }
});

// ===================================================================================================================================
const RULES = [{ by: 'all', key: '', groups: [1] }, { by: 'yeshiva', key: 'y3', groups: [LOD_NOW] }, { by: 'yeshiva', key: 'y6', groups: [660] }, { by: 'group+yeshiva', key: 'bogrim|y3', groups: [LOD_ALUMNI] }, { by: 'group', key: 'bogrim', groups: [630] }];

test('B, the mapping: an alumnus gets the alumni group of his origin and not the current-year group; a current student is unchanged; old settings unchanged', () => {
  const alumnus = { yeshiva_id: 'y3', group_id: 'bogrim' }, current = { yeshiva_id: 'y3', group_id: 'friedman' };
  assert.deepEqual(groupsFor(RULES, alumnus), { groups: [1, LOD_ALUMNI, 630], hasYeshiva: true });
  assert.deepEqual(groupsFor(RULES, current), { groups: [1, LOD_NOW], hasYeshiva: true });
  // an alumnus whose yeshiva has no row in the alumni group: no current-year group (a question when the mapping is required) ...
  assert.deepEqual(groupsFor(RULES, { yeshiva_id: 'y6', group_id: 'bogrim' }), { groups: [1, 630], hasYeshiva: false });
  // ... unless "pairStrict" is off; "pairAll" off: "כל התלמידים" not for whom a pair row fits
  assert.deepEqual(groupsFor(RULES, { yeshiva_id: 'y6', group_id: 'bogrim' }, { pairStrict: false }), { groups: [1, 660, 630], hasYeshiva: true });
  assert.deepEqual(groupsFor(RULES, alumnus, { pairAll: false }), { groups: [LOD_ALUMNI, 630], hasYeshiva: true });
  // settings without pair rows: exactly as before
  const old = RULES.filter(r => r.by !== 'group+yeshiva');
  assert.deepEqual(groupsFor(old, alumnus), { groups: [1, LOD_NOW, 630], hasYeshiva: true });
  // the cleaning of a pair row: "group|yeshiva", or group + yeshiva; a half or a broken key is dropped
  const c = cleanBotConfig({ staff: { phones: { rules: [{ by: 'group+yeshiva', group: 'bogrim', yeshiva: 'y3', groups: [LOD_ALUMNI] }, { by: 'group+yeshiva', key: 'bogrim', groups: [5] }, { by: 'group+yeshiva', key: 'a|b|c', groups: [5] }, { by: 'group+yeshiva', key: 'bogrim|y3', groups: '621' }] } } });
  assert.deepEqual(c.staff.phones.rules, [{ by: 'group+yeshiva', key: 'bogrim|y3', groups: [LOD_ALUMNI, 621] }]);
  assert.equal(c.staff.phones.pairAll, true);
  assert.equal(c.staff.phones.pairStrict, true);
});

test('B, end to end: the phone update of the staff channel and the self-registration mapping put an alumnus in the alumni group, a current student in the current-year group', async () => {
  const rules = [{ by: 'yeshiva', key: 'y3', groups: [LOD_NOW] }, { by: 'group+yeshiva', key: 'bogrim|y3', groups: [LOD_ALUMNI] }];
  const t = await world({ mapping: true }, { staff: { phones: { rules } } });
  try {
    // the phone update (planPhones): s024 גולדברג יוסף יצחק is an alumnus from לוד, s004 גולדברג מנחם מענדל a current student from לוד
    const cfg = await botConfig(t.db);
    const admin = await loadPrincipal(t.db, 'u-admin');
    const plan = await planPhones({ db: t.db, me: admin, evant: t.evant, cfg, pairs: [{ studentId: 's024', phone: '6465550701' }, { studentId: 's004', phone: '6465550702' }] });
    assert.deepEqual(plan.questions, []);
    assert.deepEqual(plan.items.find(i => i.studentId === 's024').groups, [LOD_ALUMNI]);
    assert.deepEqual(plan.items.find(i => i.studentId === 's004').groups, [LOD_NOW]);
    // the self-registration with the mapping on: the contact itself goes to its mapped groups
    await poll(t);
    const a = await joins(t, 'יוסי גולדברג בוגרי קבוצה', '6465550703');
    const b = await joins(t, 'מענדי גולדברג לוד', '6465550704');
    const r = await poll(t);
    assert.equal(r.body.result.applied, 2);
    const ids = async id => (await t.evant.contactGroups(id)).groups.map(g => g.id).sort((x, y) => x - y);
    assert.deepEqual(await ids(a.id), [LOD_ALUMNI, WATCH]);
    assert.deepEqual(await ids(b.id), [LOD_NOW, WATCH]);
    assert.equal((await rowOf(t, a.id))[0].detail.mapping.state, 'done');
    assert.equal((await rowOf(t, a.id))[0].student_id, 's024');
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('AI fallback: no single match by the code → the model chooses from a short list (no phones); its match is applied, written as "התאמה של AI", and undone in one click', async () => {
  const t = await world();
  try {
    await poll(t);
    await addStudent(t, 's900', 'קליין', 'מנחם מענדל', 'y2', 'friedman');      // two קליין מנחם מענדל: the code cannot choose
    answers(t, () => '<match id="s900" confidence="0.93">כתב יבנה, שם גר רק הוא</match>');
    const c = await joins(t, 'מענדי קליין', '6465550801');
    let r = await poll(t);
    assert.equal(r.body.result.applied, 1);
    assert.equal(r.body.result.ai, 1);
    assert.equal((await card(t, 's900')).phone, '+16465550801');
    let [row] = await rowOf(t, c.id);
    assert.deepEqual([row.state, row.student_id, row.detail.match, row.detail.ai.confidence], ['applied', 's900', 'ai', 0.93]);
    // what the model saw: the editable instructions, the safety core, the Evant name and a short list with both candidates; never a phone
    const [call] = aiCalls(t);
    assert.ok(call.system.startsWith(SELFREG_AI_PROMPT.slice(0, 40)));
    assert.match(call.user, /«מענדי קליין»/);
    assert.match(call.user, /id=s007/);
    assert.match(call.user, /id=s900/);
    assert.ok(call.user.split('\n').filter(l => l.startsWith('id=')).length <= 8, 'a short list, never the whole yeshiva');
    assert.doesNotMatch(call.user, /\d{3}\D?\d{3}\D?\d{4}|\+1/, 'no phone number goes to the model');
    // the audit log: the phone, and the match under its own label with the reasoning
    const log = await audits(t, 's900');
    assert.equal(log[0].after.match, 'ai');
    const match = (await t.db.query("SELECT after FROM audit_log WHERE action = 'evant.selfreg.match' AND entity_id = 's900'")).rows[0].after;
    assert.deepEqual([match.label, match.reason, match.confidence], ['התאמה של AI', 'כתב יבנה, שם גר רק הוא', 0.93]);
    const shown = (await t.call('GET', '/api/logs?type=audit&size=50')).body.rows;
    assert.match(shown.find(x => x.action === 'evant.selfreg.match' && x.entityId === 's900').summary, /^התאמה של AI: "מענדי קליין" \(93%\) · כתב יבנה/);
    assert.doesNotMatch(shown.find(x => x.action === 'student.update' && x.entityId === 's900').summary, /source|evantName/);
    // "recent automatic updates", with undo
    const item = r.body.recent.find(x => x.id === Number(row.id));
    assert.deepEqual([item.match, item.canUndo, item.auto], ['ai', true, true]);
    r = await t.call('POST', '/api/bot/selfreg/undo', { id: Number(row.id) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await card(t, 's900')).phone, null, 'the card is back to what it was');
    [row] = await rowOf(t, c.id);
    assert.deepEqual([row.state, row.reason], ['review', 'undone']);
    assert.ok(r.body.review.some(x => x.id === Number(row.id)), 'back in the review list, for another student or dismiss');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'evant.selfreg.undo'")).rows[0].n, 1);
    assert.equal((await t.call('POST', '/api/bot/selfreg/undo', { id: Number(row.id) })).status, 409, 'nothing to undo any more');
    // an update whose card changed since is not undone (s001 by the code, then a person changes his phone)
    const k = await joins(t, 'מענדי כהן קבוצה צפת', '6465550802');
    await poll(t);
    const [kr] = await rowOf(t, k.id);
    assert.equal(kr.state, 'applied');
    await t.db.query("UPDATE students SET phone = '+16465550899' WHERE id = 's001'");
    assert.equal((await t.call('POST', '/api/bot/selfreg/undo', { id: Number(kr.id) })).status, 409);
    assert.equal((await card(t, 's001')).phone, '+16465550899');
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('AI below the threshold, "none", an id outside the short list, or a broken answer: not applied; the review list and / or the alert, as the setting says', async () => {
  const t = await world();
  try {
    await poll(t);
    await addStudent(t, 's900', 'קליין', 'מנחם מענדל', 'y2', 'friedman');
    // below the threshold (80%): both (the default) = the review list (the model's choice marked) + an alert
    answers(t, () => '<match id="s900" confidence="0.6">אולי</match>');
    const a = await joins(t, 'מענדי קליין', '6465550811');
    let r = await poll(t);
    let [row] = await rowOf(t, a.id);
    assert.deepEqual([row.state, row.reason], ['review', 'ambiguous']);
    assert.equal((await card(t, 's900')).phone, null);
    const item = r.body.review.find(x => x.id === Number(row.id));
    assert.deepEqual([item.candidates[0].id, item.candidates[0].ai], ['s900', true]);
    assert.equal(mailsTo(t).length, 1);
    assert.equal(r.body.result.notified, 2, 'the managers (admin and manager)');
    // an id that is not in the short list: rejected
    answers(t, () => '<match id="s030" confidence="0.99">שוורץ</match>');
    const b = await joins(t, 'קליין מענדל', '6465550812');
    await poll(t);
    [row] = await rowOf(t, b.id);
    assert.equal(row.state, 'review');
    assert.match(row.detail.aiAsked.error, /אינו ברשימת המועמדים/);
    assert.equal((await card(t, 's030')).phone_alt, null);
    // a broken answer: the same
    answers(t, () => 'בטח, זה s900');
    const b2 = await joins(t, 'מנחם קליין', '6465550817');
    await poll(t);
    assert.match((await rowOf(t, b2.id))[0].detail.aiAsked.error, /בפורמט/);
    // "none" with the setting "alert only": no list item; an alert, and the number is kept in the recent list with "back to review"
    await t.config({ selfreg: { noMatch: 'alert' } });
    answers(t, () => '<none>שני תלמידים באותו שם, ואין סימן מזהה</none>');
    const mails = mailsTo(t).length;
    const c = await joins(t, 'מענדי קליין 2', '6465550813');
    r = await poll(t);
    [row] = await rowOf(t, c.id);
    assert.deepEqual([row.state, row.detail.alertOnly], ['dismissed', true]);
    assert.equal(mailsTo(t).length, mails + 1);
    assert.ok(!r.body.review.some(x => x.id === Number(row.id)));
    assert.ok(r.body.recent.some(x => x.id === Number(row.id) && x.alertOnly));
    r = await t.call('POST', '/api/bot/selfreg/reopen', { id: Number(row.id) });
    assert.equal(r.status, 200);
    assert.ok(r.body.review.some(x => x.id === Number(row.id)), 'back to the list, for one-click apply');
    assert.equal((await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's007' })).status, 200);
    // the list only: no alert
    await t.config({ selfreg: { noMatch: 'review' } });
    const m2 = mailsTo(t).length;
    const d = await joins(t, 'קליין מ"מ', '6465550814');
    await poll(t);
    assert.equal((await rowOf(t, d.id))[0].state, 'review');
    assert.equal(mailsTo(t).length, m2);
    // the model off (or failing): straight to the list, never asked
    await t.config({ selfreg: { ai: false } });
    const n = aiCalls(t).length;
    const e = await joins(t, 'מענדי קליין 3', '6465550815');
    await poll(t);
    assert.equal(aiCalls(t).length, n);
    assert.equal((await rowOf(t, e.id))[0].state, 'review');
    await t.config({ selfreg: { ai: true } });
    t.out.student = () => { throw new Error('the model is down'); };
    const f = await joins(t, 'מענדי קליין 4', '6465550816');
    await poll(t);
    [row] = await rowOf(t, f.id);
    assert.equal(row.state, 'review');
    assert.match(row.detail.aiAsked.error, /המודל לא ענה/);
  } finally { await t.close(); }
});

// ===================================================================================================================================
test('shared numbers: a number already on another student\'s card is applied (his card unchanged, the audit log says so); a parent\'s number goes to review; the setting can forbid sharing', async () => {
  const t = await world();
  try {
    await poll(t);
    await t.db.query("UPDATE students SET phone_alt = '+16465550901' WHERE id = 's010'");
    await t.db.query("UPDATE students SET phone_alt = '+16465550902' WHERE id = 's013'");
    await fresh(t);
    const before010 = await card(t, 's010');
    const a = await joins(t, 'מענדי כהן קבוצה צפת', '6465550901');
    let r = await poll(t);
    let [row] = await rowOf(t, a.id);
    assert.deepEqual([row.state, row.student_id], ['applied', 's001']);
    assert.equal((await card(t, 's001')).phone, '+16465550901');
    assert.deepEqual(await card(t, 's010'), before010, 'the other student\'s card is not touched');
    assert.deepEqual((await audits(t, 's001'))[0].after.sharedWith, ['s010']);
    assert.deepEqual(r.body.recent.find(x => x.id === Number(row.id)).shared, ['שוורץ מנחם מענדל']);
    // a parent's number: review, and never applied by a click either
    const father = (await t.db.query('SELECT f.father_phone FROM families f JOIN student_families sf ON sf.family_id = f.id WHERE sf.student_id = $1', ['s019'])).rows[0].father_phone;
    const b = await joins(t, 'יוסי רוזן רמת אביב', father);
    await poll(t);
    [row] = await rowOf(t, b.id);
    assert.deepEqual([row.state, row.reason], ['review', 'owned']);
    assert.match(row.detail.owner, /הורה של/);
    assert.equal((await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's026' })).status, 409);
    // sharing forbidden: another student's number goes to review, and a click is refused too
    await t.config({ selfreg: { shared: false } });
    const c = await joins(t, 'יוסי רוזן', '6465550902');
    await poll(t);
    [row] = await rowOf(t, c.id);
    assert.deepEqual([row.state, row.reason], ['review', 'owned']);
    assert.match(row.detail.owner, /תלמיד אחר: זילבר/);
    assert.equal((await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's026' })).status, 409);
    // allowed again: the click applies it
    await t.config({ selfreg: { shared: true } });
    assert.equal((await t.call('POST', '/api/bot/selfreg/apply', { id: Number(row.id), studentId: 's026' })).status, 200);
    assert.equal((await card(t, 's026')).phone, '+16465550902');
  } finally { await t.close(); }
});
