// round 11, P3 of the staff channel: a student's phone updated from the rabbis' channel, with the Evant contact and its groups
// (the old bot's prepare_student_phones / applyStudentPhonePlan_ / "המשך עדכון טלפונים"). End to end through the Evant webhook,
// with a fake model and the in-memory Evant client. Phones in incoming test messages are written without separators, so no
// 3-digit group in them can be read as a confirmation code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, toolUse, endTurn, codeOf, ADMIN_PHONE, MASHGIACH } from './bot-setup.mjs';
import { cleanBotConfig, fillText, PHONES_GUIDE, STAFF_TOPICS } from '../public/bot-shared.mjs';
import { planPhones, typedNumbers, groupsFor, mayUsePhones } from '../src/evant-sync.mjs';
import { botConfig } from '../src/bot-config.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { cacheFor } from '../src/cache.mjs';
import { hashPassword } from '../src/security.mjs';

const ALL_YESHIVOT = Array.from({ length: 10 }, (_, i) => `y${i}`);
/** every student joins 501 (the class group), and his origin yeshiva's group 777 (in the old bot: class + origin + Kuti) */
const RULES = [{ by: 'all', groups: [501] }, ...ALL_YESHIVOT.map(key => ({ by: 'yeshiva', key, groups: [777] }))];
const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false }, phones: { rules: RULES } };
const toolResult = (t, back = 1) => JSON.parse(t.calls.at(-back).messages.at(-1).content.find(x => x.type === 'tool_result').content[0].text);
const studentRow = async (t, id) => (await t.db.query('SELECT phone, phone_alt FROM students WHERE id = $1', [id])).rows[0];
const contactsOf = async (t, phone) => (await t.evant.searchContacts(phone.slice(2), { deleted: true })).filter(c => c.phone === phone);
const groupIdsOf = async (t, id) => (await t.evant.contactGroups(id, { includeDeleted: true })).groups.map(g => g.id).sort();
const requestsCount = async t => (await t.db.query('SELECT count(*)::int AS n FROM bot_requests')).rows[0].n;
const fresh = async t => { cacheFor(t.db).noteWrite(); await cacheFor(t.db).students(await loadPrincipal(t.db, 'u-admin')); };

async function world() {
  const t = await setupBot();
  // the mashgiach sees only his own group (scope_all false), so scope is really tested
  await t.db.query('UPDATE users SET scope_all = false WHERE id = $1', [MASHGIACH.id]);
  await t.config({ testPhones: [ADMIN_PHONE, MASHGIACH.phone], staff: STAFF });
  // the six test students of group friedman (s004 גולדברג, s007 קליין, ...), each an Evant contact (101..106) in group 501
  const [a, b, c] = t.students;
  return { t, a, b, c };
}

test('settings: on by default with the old bot\'s values (10 pairs, keep the old phone, Evant contact and groups, delete the old contact, origin mapping required); the mapping starts empty and is cleaned', () => {
  const c = cleanBotConfig({});
  assert.ok(STAFF_TOPICS.some(([k]) => k === 'phones') && c.staff.topics.phones === true, 'the capability is a staff topic, on');
  assert.deepEqual({ ...c.staff.phones, texts: undefined, commands: undefined },
    { who: 'all', users: [], maxPairs: 10, keepOld: true, altTaken: 'note', evant: true, deleteOld: true, needMapping: true, rules: [], pairAll: true, pairStrict: true, texts: undefined, commands: undefined });
  assert.equal(c.staff.phones.commands.resume, 'המשך עדכון טלפונים');
  assert.match(c.staff.phones.texts.ambiguous, /\{אפשרויות\}/);
  const d = cleanBotConfig({ staff: { phones: { maxPairs: 99, who: 'x', rules: [
    { by: 'yeshiva', key: 'y1', groups: '14004, 15682' }, { by: 'yeshiva', key: 'y1', groups: [14004, 14005] }, { by: 'yeshiva', groups: [1] }, { by: 'all', groups: [] }, { by: 'nope', key: 'a', groups: [1] }, { by: 'all', key: 'ignored', groups: [13010] }],
  texts: { notFound: '  ' }, commands: { resume: 'המשך, המשך טלפונים' } } } });
  assert.equal(d.staff.phones.maxPairs, 10);
  assert.equal(d.staff.phones.who, 'all');
  assert.deepEqual(d.staff.phones.rules, [{ by: 'yeshiva', key: 'y1', groups: [14004, 15682, 14005] }, { by: 'all', key: '', groups: [13010] }]);
  assert.equal(d.staff.phones.texts.notFound, c.staff.phones.texts.notFound, 'an empty text falls back to the default');
  assert.equal(d.staff.phones.commands.resume, 'המשך, המשך טלפונים');
  assert.equal(fillText('ל״{שם}״ {לא_ידוע}', { 'שם': 'כהן' }), 'ל״כהן״ {לא_ידוע}');
  assert.deepEqual(groupsFor(d.staff.phones.rules, { yeshiva_id: 'y1', group_id: 'g' }), { groups: [13010, 14004, 15682, 14005], hasYeshiva: true });
  assert.deepEqual(groupsFor(d.staff.phones.rules, { yeshiva_id: 'y2' }), { groups: [13010], hasYeshiva: false });
  // the model's rules are plain text for the editable guide, not code
  assert.match(PHONES_GUIDE, /propose_student_phones/);
  assert.match(PHONES_GUIDE, /לעולם אל תשלים קידומת/);
});

test('typed numbers: full US numbers in any common form; a 7-digit number or a guessed prefix is not "typed"', () => {
  const s = typedNumbers(['גולדברג +1 (718) 555-0101 וקליין 718.555.0102', 'שוורץ 17185550103; זילבר 5550104', 'ישראלי 0521234567']);
  assert.deepEqual([...s].sort(), ['+17185550101', '+17185550102', '+17185550103']);
  assert.equal(typedNumbers(['7185550101 3475550100']).size, 2, 'two numbers on one line');
});

test('names: an ambiguous or identical name is a question with the origins, an origin (given or inside the name) decides, outside his scope is unknown; numbers are checked before anything', async () => {
  const { t, a } = await world();
  try {
    // a second "גולדברג מנחם מענדל", from another origin yeshiva (y5 רמת אביב), in the same group
    await t.db.query("INSERT INTO students (id, last_name, first_name, yeshiva_id, group_id, phone) VALUES ('s900', 'גולדברג', 'מנחם מענדל', 'y5', 'friedman', '9295559900')");
    await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s900', 'active', '2026-10-12')");
    await fresh(t);
    const cfg = await botConfig(t.db);
    const admin = await loadPrincipal(t.db, 'u-admin');
    const plan = pairs => planPhones({ db: t.db, me: admin, evant: t.evant, cfg, pairs });
    let r = await plan([{ name: 'גולדברג מנחם מענדל', phone: '7185550911' }]);
    assert.equal(r.items.length, 0);
    assert.match(r.questions[0], /^יש כמה בחורים בשם ״גולדברג מנחם מענדל״\. למי הכוונה\? .*\(רמת אביב, קבוצת הרב פרידמן\) \/ .*\(לוד, קבוצת הרב פרידמן\)\. אפשר לציין ישיבה/);
    r = await plan([{ name: 'גולדברג מנחם מענדל', origin: 'רמת אביב', phone: '7185550911' }]);
    assert.deepEqual(r.items.map(i => i.studentId), ['s900']);
    r = await plan([{ name: 'גולדברג מ"מ מלוד', phone: '7185550911' }]);
    assert.deepEqual(r.items.map(i => i.studentId), [a.id], 'an origin written inside the name');
    r = await plan([{ name: 'גולדברג מנחם מענדל', origin: 'צפת', phone: '7185550911' }]);
    assert.match(r.questions[0], /^יש כמה בחורים/, 'an origin that fits nobody: a question, never the first one');
    r = await plan([{ name: 'קליין', phone: '7185550912' }]);
    assert.match(r.questions[0], /יש כמה בחורים בשם ״קליין״/);
    r = await plan([{ name: 'גולדברג מנחם מענדל', origin: 'לוד', phone: '7185550911' }, { name: 'קליין', phone: '7185550912' }]);
    assert.equal(r.items.length, 0, 'one unclear name: nothing of the batch is prepared');
    r = await plan([{ name: 'פלוני אלמוני', phone: '7185550913' }]);
    assert.equal(r.questions[0], 'לא מצאתי בחור תואם ל״פלוני אלמוני״.');
    // numbers: only full US numbers; the same number twice; too many pairs
    r = await plan([{ name: 'גולדברג מ"מ מלוד', phone: '5550913' }]);
    assert.match(r.questions[0], /אינו מספר אמריקאי מלא/);
    r = await plan([{ name: 'גולדברג מ"מ מלוד', phone: '7185550914' }, { name: 'שוורץ מ"מ', phone: '7185550914' }]);
    assert.match(r.questions[0], /המספר \+1-718-555-0914 מופיע עבור כמה בחורים/);
    r = await plan(Array.from({ length: 11 }, (_, i) => ({ name: 'שוורץ', phone: `71855509${20 + i}` })));
    assert.equal(r.questions[0], 'אפשר לעדכן עד 10 מספרים בהודעה אחת. אפשר לפצל את הבקשה.');
    // scope: the mashgiach of group friedman never finds (or hears about) a student of another group
    const ma = await loadPrincipal(t.db, MASHGIACH.id);
    const other = (await t.db.query("SELECT last_name, first_name FROM students WHERE group_id = 'bogrim' AND last_name = 'פרידמן'")).rows[0];
    r = await planPhones({ db: t.db, me: ma, evant: t.evant, cfg, pairs: [{ name: `${other.last_name} ${other.first_name}`, phone: '7185550915' }] });
    assert.match(r.questions[0], /^לא מצאתי בחור תואם/);
    assert.equal(mayUsePhones(cfg, ma), true, 'a mashgiach edits his students by default');
  } finally { await t.close(); }
});

test('duplicates: a number of another student, a parent or a staff member is a question (no name outside his scope); Evant contact problems and a missing origin mapping are questions too', async () => {
  const { t, a, b, c } = await world();
  try {
    const cfg = await botConfig(t.db);
    const admin = await loadPrincipal(t.db, 'u-admin');
    const ma = await loadPrincipal(t.db, MASHGIACH.id);
    const plan = (pairs, me = admin, conf = cfg) => planPhones({ db: t.db, me, evant: t.evant, cfg: conf, pairs });
    const g = 'גולדברג מ"מ מלוד';
    let r = await plan([{ name: g, phone: b.phone }]);
    assert.match(r.questions[0], /^המספר של גולדברג מנחם מענדל משויך כבר לתלמיד אחר: קליין מנחם מענדל\./);
    const father = (await t.db.query("SELECT f.father_phone FROM families f JOIN student_families sf ON sf.family_id = f.id WHERE sf.student_id = $1", [b.id])).rows[0].father_phone;
    r = await plan([{ name: g, phone: father }]);
    assert.match(r.questions[0], /משויך כבר להורה של קליין/);
    r = await plan([{ name: g, phone: MASHGIACH.phone }]);
    assert.match(r.questions[0], /משויך כבר לאיש צוות במערכת/);
    // a student of another group owns it: the mashgiach of friedman hears "another student", without the name
    const outside = (await t.db.query("SELECT phone FROM students WHERE group_id = 'bogrim' AND phone IS NOT NULL LIMIT 1")).rows[0].phone;
    r = await plan([{ name: 'גולדברג מ"מ', phone: outside }], ma);
    assert.match(r.questions[0], /משויך כבר לתלמיד אחר\./);
    // Evant: the new number belongs to a contact under another name / a blocked contact / two contacts
    await t.evant.createContact({ name: 'מישהו אחר לגמרי', phone: '+17185550931' });
    r = await plan([{ name: g, phone: '7185550931' }]);
    assert.match(r.questions[0], /משויך באיבנט לאיש קשר אחר/);
    // no groups for his origin yeshiva: a question (the old "missing origin mapping"), unless the admin turned that off
    const noY3 = cleanBotConfig({ staff: { phones: { rules: RULES.filter(x => x.key !== 'y3') } } });
    r = await plan([{ name: g, phone: '7185550932' }], admin, noY3);
    assert.match(r.questions[0], /^לגולדברג מנחם מענדל \(לוד\) עדיין אין קבוצות באיבנט/);
    r = await plan([{ name: g, phone: '7185550932' }], admin, cleanBotConfig({ staff: { phones: { needMapping: false, rules: [{ by: 'all', groups: [501] }] } } }));
    assert.deepEqual(r.items[0].groups, [501]);
    // an existing correct phone with every group is a no-op; one group missing is work (no new contact)
    r = await plan([{ name: g, phone: a.phone }], admin, cleanBotConfig({ staff: { phones: { rules: [{ by: 'yeshiva', key: 'y3', groups: [501] }] } } }));
    assert.equal(r.items[0].current, true);
    r = await plan([{ name: 'שוורץ מ"מ', phone: c.phone }]);
    assert.deepEqual([r.items[0].current, r.items[0].contactId, r.items[0].missing], [false, 103, [777]]);
    // Evant switched off: no Evant check at all, only the phone
    r = await plan([{ name: g, phone: '7185550931' }], admin, cleanBotConfig({ staff: { phones: { evant: false } } }));
    assert.deepEqual([r.questions.length, r.items[0].evant, r.items[0].oldContactId], [0, false, null]);
  } finally { await t.close(); }
});

test('full job: a batch of two pairs, one code; the phone saved in rishum (old primary kept as the extra phone), a new Evant contact in the mapped groups, the old contact soft-deleted', async () => {
  const { t, a, b } = await world();
  try {
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'גולדברג מנחם מענדל', phone: '7185550901' }, { name: 'קליין מ"מ', phone: '7185550902' }] }), endTurn('מכין את העדכון.')];
    let row = await t.sms(ADMIN_PHONE, 'תעדכן טלפונים:\nגולדברג מנחם מענדל 7185550901\nקליין מ"מ 7185550902');
    assert.equal(row.outcome, 'proposal');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע 2 פעולות \(עדכון טלפונים\), בקוד אחד ולפי הסדר:\n1\. שמירת הטלפונים במערכת – גולדברג מנחם מענדל, קליין מנחם מענדל/);
    assert.match(q, /גולדברג מנחם מענדל \(לוד\): \+1-718-555-0901 במקום \+1-929-555-1003; טלפון נוסף: \+1-929-555-1003; איש קשר חדש באיבנט; קבוצות: שיעור פרידמן, נסיון; איש הקשר הישן יימחק/);
    assert.match(q, /2\. איש קשר וקבוצות באיבנט – גולדברג מנחם מענדל, קליין מנחם מענדל/);
    assert.equal((await studentRow(t, a.id)).phone, a.phone.replace('+1', ''), 'nothing is written before the code');
    const before = (await t.evant.searchContacts('', { limit: 500, deleted: true })).length;
    row = await t.sms(ADMIN_PHONE, codeOf(q));
    assert.equal(row.outcome, 'decided');
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: עדכון טלפונים: 1\) שמירת הטלפונים במערכת/);
    assert.deepEqual(await studentRow(t, a.id), { phone: '+17185550901', phone_alt: '+19295551003' });
    assert.deepEqual(await studentRow(t, b.id), { phone: '+17185550902', phone_alt: '+19295551006' });
    for (const [s, phone, oldId] of [[a, '+17185550901', 101], [b, '+17185550902', 102]]) {
      const list = await contactsOf(t, phone);
      assert.equal(list.length, 1, 'exactly one new contact');
      assert.equal(list[0].deleted, false);
      assert.deepEqual(await groupIdsOf(t, list[0].id), [501, 777]);
      assert.equal((await t.evant.getContact(oldId)).deleted, true, `old contact of ${s.id} soft-deleted`);
    }
    assert.equal((await t.evant.searchContacts('', { limit: 500, deleted: true })).length, before + 2);
    const job = (await t.db.query('SELECT * FROM evant_sync_jobs')).rows[0];
    assert.equal(job.state, 'done');
    const items = (await t.db.query('SELECT stage, state, steps FROM evant_sync_items ORDER BY pos')).rows;
    assert.deepEqual(items.map(i => [i.stage, i.state]), [['done', 'done'], ['done', 'done']]);
    assert.deepEqual(items[0].steps.map(s => s.step), ['saved', 'contact-created', 'group-added', 'group-added', 'groups-verified', 'old-deleted']);
    const audit = (await t.db.query("SELECT before, after FROM audit_log WHERE action = 'student.update' AND entity_id = $1", [a.id])).rows.at(-1);
    assert.deepEqual(audit.after, { phone: '+17185550901', phone_alt: '+19295551003' });
    // the status command (no model call)
    const n = t.calls.length;
    row = await t.sms(ADMIN_PHONE, 'מצב עדכון טלפונים');
    assert.equal(row.outcome, 'command');
    assert.match(t.lastTo(ADMIN_PHONE), /^הושלם: גולדברג מנחם מענדל \+1-718-555-0901: הושלם; קליין/);
    assert.equal(t.calls.length, n);
    // the same phone again: nothing to do (no proposal)
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'גולדברג מנחם מענדל', phone: '7185550901' }] }), endTurn('הכל מעודכן.')];
    const reqs = await requestsCount(t);
    row = await t.sms(ADMIN_PHONE, 'גולדברג מנחם מענדל 7185550901');
    assert.equal(toolResult(t).status, 'nothing');
    assert.equal(await requestsCount(t), reqs);
  } finally { await t.close(); }
});

test('a failure in the middle stops the job where it is, says what is done and what is left, blocks a second update of that student, and resumes with the command without doing anything twice', async () => {
  const { t, a } = await world();
  try {
    const add = t.evant.addGroupMembers;
    let fails = 1;
    t.evant.addGroupMembers = async (g, ids) => { if (g === 777 && fails-- > 0) throw Object.assign(new Error('EVANT did not add the group members: timeout'), { uncertain: false }); return add(g, ids); };
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'גולדברג מנחם מענדל', phone: '7185550941' }] }), endTurn('מכין.')];
    await t.sms(ADMIN_PHONE, 'גולדברג מנחם מענדל 7185550941');
    let row = await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.equal(row.outcome, 'decided');
    const reply = t.lastTo(ADMIN_PHONE);
    assert.match(reply, /^בוצע חלקית \(1 מתוך 2\):\n✓ 1\. שמירת הטלפונים במערכת/);
    assert.match(reply, /✗ 2\. איש קשר וקבוצות באיבנט – גולדברג מנחם מענדל: העדכון נעצר\. גולדברג מנחם מענדל: נעצר בשלב הוספה לקבוצות באיבנט \(קבוצה 777: איבנט: did not add the group members: timeout\); נשאר: הוספה לקבוצות באיבנט, מחיקת איש הקשר הישן/);
    assert.match(reply, /להמשך אפשר לכתוב "המשך עדכון טלפונים"/);
    assert.equal((await studentRow(t, a.id)).phone, '+17185550941', 'the saved phone stays');
    const item = (await t.db.query('SELECT stage, state, contact_id FROM evant_sync_items')).rows[0];
    assert.deepEqual([item.stage, item.state], ['groups', 'stopped']);
    const contact = Number(item.contact_id);
    assert.deepEqual(await groupIdsOf(t, contact), [501]);
    assert.equal((await t.evant.getContact(101)).deleted, false, 'the old contact is not touched before the new one is complete');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'bot'")).rows[0].n > 0, true, 'recorded in the faults log');
    // a new update of the same student waits for this one
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'גולדברג מנחם מענדל', phone: '7185550942' }] }), endTurn('יש עדכון פתוח.')];
    await t.sms(ADMIN_PHONE, 'גולדברג מנחם מענדל 7185550942');
    assert.match(toolResult(t).question, /עדכון הטלפון הקודם של גולדברג מנחם מענדל עוד לא הושלם\. אפשר לכתוב "המשך עדכון טלפונים" או "בטל עדכון טלפונים"/);
    // the simulator only describes
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'המשך עדכון טלפונים' });
    assert.match(sim.body.reply, /^\(סימולציה: לא בוצע דבר\) היה ממשיך: גולדברג/);
    assert.equal((await t.db.query('SELECT state FROM evant_sync_jobs')).rows[0].state, 'stopped');
    // Evant maintenance switched off meanwhile: a resume does no Evant step (as the old bot checked its switch at execution)
    await t.config({ staff: { phones: { evant: false } } });
    await t.sms(ADMIN_PHONE, 'המשך עדכון טלפונים');
    assert.match(t.lastTo(ADMIN_PHONE), /^העדכון נעצר\. גולדברג מנחם מענדל: נעצר בשלב הוספה לקבוצות באיבנט \(תחזוקת איש הקשר באיבנט כבויה בהגדרות הבוט\)/);
    assert.deepEqual(await groupIdsOf(t, contact), [501]);
    await t.config({ staff: { phones: { evant: true } } });
    // resume: the rest is done, the contact is not created again
    row = await t.sms(ADMIN_PHONE, 'המשך עדכון טלפונים');
    assert.equal(row.outcome, 'command');
    assert.match(t.lastTo(ADMIN_PHONE), /^העדכון הושלם\. גולדברג מנחם מענדל: הושלם/);
    assert.equal((await contactsOf(t, '+17185550941')).length, 1);
    assert.deepEqual(await groupIdsOf(t, contact), [501, 777]);
    assert.equal((await t.evant.getContact(101)).deleted, true);
    assert.equal((await t.db.query('SELECT state FROM evant_sync_jobs')).rows[0].state, 'done');
    row = await t.sms(ADMIN_PHONE, 'המשך עדכון טלפונים');
    assert.equal(t.lastTo(ADMIN_PHONE), 'אין עדכון טלפונים שממתין להמשך.');
  } finally { await t.close(); }
});

test('the code confirms only what was shown: a phone changed in the app before the code → nothing is done; a guessed prefix is refused; drop frees a stopped student', async () => {
  const { t, a, b } = await world();
  try {
    // the model "completes" a number the rabbi wrote without an area code
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'קליין מ"מ', phone: '7185550951' }] }), endTurn('צריך מספר מלא.')];
    await t.sms(ADMIN_PHONE, 'קליין מ"מ 5550951');
    assert.match(toolResult(t).question, /^המספר 7185550951 לא נכתב במלואו בהודעה, ולא אנחש קידומת/);
    // a number from his earlier message in the conversation counts as typed
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'קליין מנחם מענדל', phone: '7185550952' }] }), endTurn('מכין.')];
    await t.sms(ADMIN_PHONE, 'קליין 7185550952');
    const code = codeOf(t.lastTo(ADMIN_PHONE));
    assert.ok(code);
    // meanwhile someone edits the phone in the student card
    assert.equal((await t.call('POST', '/api/student/update', { id: b.id, changes: { phone: '+17185550953' } })).status, 200);
    await t.sms(ADMIN_PHONE, code);
    assert.match(t.lastTo(ADMIN_PHONE), /^לא עודכן: הפרטים של קליין מנחם מענדל השתנו מאז ההצעה, ולכן לא בוצע דבר/);
    assert.equal((await studentRow(t, b.id)).phone, '+17185550953');
    assert.equal((await contactsOf(t, '+17185550952')).length, 0);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM evant_sync_jobs')).rows[0].n, 0);

    // a stopped job can be given up: what was done stays, the student is free again
    const create = t.evant.createContact;
    t.evant.createContact = async () => { throw new Error('EVANT unreachable'); };
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'גולדברג מנחם מענדל', phone: '7185550954' }] }), endTurn('מכין.')];
    await t.sms(ADMIN_PHONE, 'גולדברג מנחם מענדל 7185550954');
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.match(t.lastTo(ADMIN_PHONE), /נעצר בשלב איש הקשר באיבנט/);
    t.evant.createContact = create;
    await t.sms(ADMIN_PHONE, 'בטל עדכון טלפונים');
    assert.match(t.lastTo(ADMIN_PHONE), /^העדכון שנעצר בוטל, ומה שכבר בוצע נשאר\. גולדברג מנחם מענדל: בוטל \(בוצע: שמירת הטלפון במערכת\)/);
    assert.equal((await studentRow(t, a.id)).phone, '+17185550954');
    const r = await planPhones({ db: t.db, me: await loadPrincipal(t.db, 'u-admin'), evant: t.evant, cfg: await botConfig(t.db), pairs: [{ studentId: a.id, phone: '7185550955' }] });
    assert.equal(r.questions.length, 0, 'not busy any more');
  } finally { await t.close(); }
});

test('permissions and scope: no tool without students.edit or when "who" leaves him out; the route checks scope; a read-only user cannot write even directly', async () => {
  const { t, a } = await world();
  try {
    // a read-only staff member with a phone: the assistant, but no phone tool
    await t.db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ('u-ro', 'צופה', 'ro@example.test', '+12125550177', 'readonly', $1)", [await hashPassword('readonly-pass-1234')]);
    await t.config({ testPhones: [ADMIN_PHONE, MASHGIACH.phone, '+12125550177'] });
    t.out.staff = [endTurn('IGNORE')];
    await t.sms('+12125550177', 'תעדכן את הטלפון של גולדברג 7185550961');
    assert.ok(t.calls.at(-1).tools.includes('find_students') && !t.calls.at(-1).tools.includes('propose_student_phones'));
    assert.equal((await t.call('POST', '/api/login/password', { email: 'ro@example.test', password: 'readonly-pass-1234' }, 'u-ro')).status, 200);
    const direct = await t.call('POST', '/api/student/phones', { key: '11111111-2222-4333-8444-555555555555', phase: 'all', items: [{ studentId: a.id, phone: '7185550961' }] }, 'u-ro');
    assert.equal(direct.status, 403);
    // "who": only chosen staff members (the admin chooses the mashgiach only)
    await t.config({ staff: { phones: { who: 'chosen', users: [MASHGIACH.id] } } });
    t.out.staff = [endTurn('בסדר.')];
    await t.sms(ADMIN_PHONE, 'תעדכן טלפון');
    assert.ok(!t.calls.at(-1).tools.includes('propose_student_phones'), 'not chosen: no tool');
    t.out.staff = [endTurn('בסדר.')];
    await t.sms(MASHGIACH.phone, 'תעדכן טלפון');
    assert.ok(t.calls.at(-1).tools.includes('propose_student_phones'), 'chosen: the tool');
    // the route itself: the mashgiach cannot touch a student outside his group
    const outside = (await t.db.query("SELECT id FROM students WHERE group_id = 'bogrim' LIMIT 1")).rows[0].id;
    const r = await t.call('POST', '/api/student/phones', { key: '11111111-2222-4333-8444-555555555556', phase: 'all', items: [{ studentId: outside, phone: '7185550962' }] }, MASHGIACH.id);
    assert.equal(r.status, 404);
    // the capability switched off (topic): no tool, and the commands stay silent (go to the model)
    await t.config({ staff: { topics: { phones: false }, phones: { who: 'all' } } });
    t.out.staff = [endTurn('IGNORE')];
    await t.sms(ADMIN_PHONE, 'תעדכן טלפון');
    assert.ok(!t.calls.at(-1).tools.includes('propose_student_phones') && !t.calls.at(-1).tools.includes('phone_job_status'));
    t.out.staff = [endTurn('IGNORE')];
    const row = await t.sms(ADMIN_PHONE, 'המשך עדכון טלפונים');
    assert.notEqual(row.outcome, 'command');
  } finally { await t.close(); }
});

test('switch off: Evant maintenance off saves only the phone in rishum (one step, Evant untouched); keeping the old phone can be switched off; the simulator saves nothing', async () => {
  const { t, a, b } = await world();
  try {
    await t.config({ staff: { phones: { evant: false } } });
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'גולדברג מנחם מענדל', phone: '7185550971' }] }), endTurn('מכין.')];
    await t.sms(ADMIN_PHONE, 'גולדברג מנחם מענדל 7185550971');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /\nלבצע: עדכון טלפונים במערכת – גולדברג מנחם מענדל\?\nהפירוט: "גולדברג מנחם מענדל \(לוד\): \+1-718-555-0971 במקום \+1-929-555-1003; טלפון נוסף: \+1-929-555-1003"/);
    assert.ok(!/איבנט/.test(q));
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: עדכון טלפונים במערכת/);
    assert.deepEqual(await studentRow(t, a.id), { phone: '+17185550971', phone_alt: '+19295551003' });
    assert.equal((await contactsOf(t, '+17185550971')).length, 0, 'no Evant contact made');
    assert.equal((await t.evant.getContact(101)).deleted, false, 'the old contact is untouched');
    assert.equal((await t.db.query('SELECT state, evant FROM evant_sync_jobs')).rows[0].state, 'done');
    // without keeping the old phone: the extra phone stays as it was
    await t.config({ staff: { phones: { keepOld: false } } });
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'קליין מנחם מענדל', phone: '7185550972' }] }), endTurn('מכין.')];
    await t.sms(ADMIN_PHONE, 'קליין מנחם מענדל 7185550972');
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.deepEqual(await studentRow(t, b.id), { phone: '+17185550972', phone_alt: null });
    // the simulator: ### instead of a code, nothing saved
    const jobs = (await t.db.query('SELECT count(*)::int AS n FROM evant_sync_jobs')).rows[0].n;
    t.out.staff = [toolUse('propose_student_phones', { pairs: [{ name: 'קליין מנחם מענדל', phone: '7185550973' }] }), endTurn('מכין.')];
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'קליין מנחם מענדל 7185550973' });
    assert.match(sim.body.reply, /לאישור נא להשיב ###/);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM evant_sync_jobs')).rows[0].n, jobs);
    assert.equal((await studentRow(t, b.id)).phone, '+17185550972');
    // the bot screen's lists for the mapping
    const setup = await t.call('GET', '/api/bot/phones');
    assert.equal(setup.status, 200);
    assert.ok(setup.body.yeshivot.length === 10 && setup.body.groups.length === 3 && setup.body.evantGroups.some(g => g.id === 777) && setup.body.jobs.length === 2);
  } finally { await t.close(); }
});
