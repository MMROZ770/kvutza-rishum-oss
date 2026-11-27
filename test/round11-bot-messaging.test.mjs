// round 11, P1 + P2 of the staff channel (and the students' WP7): messages from the rabbis' channel to students by filter or list,
// to Evant groups of the admin-kept allowlist, to self / staff / a typed phone, scheduling (Evant-native for groups, rishum-side for
// personal messages, with a tick), cancelling by code, the Shabbat warning, the dictated wording and permissions.
// End to end through the Evant webhook, with a fake model and the in-memory Evant client. Nothing leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, toolUse, endTurn, codeOf, nyToday, waitFor, ADMIN_PHONE, MASHGIACH } from './bot-setup.mjs';
import { cleanBotConfig, messagingAllowed } from '../public/bot-shared.mjs';
import { nyStamp, nyWallTime, explicitDraft, verbatimSpan, signatureFor, signatureBody, applySignature, resolveGroups, lessonRoute } from '../src/staff-messaging.mjs';
import { MESSAGING_GUIDE } from '../src/staff-tools/messages.mjs';
import { STAFF_RULES } from '../src/bot-staff.mjs';
import { restAt } from '../src/tracking-core.mjs';

const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false } };
const GROUPS = [{ id: 501, name: 'שיעור פרידמן', aliases: ['לקבוצה', 'הקבוצה'] }, { id: 601, name: 'שיעור משותף' }];
const SIGNED = /\nTomchei Tmimim Lubavitch$/;
/** the tool result the model got for the last tool call */
const lastResult = t => t.calls.at(-1).messages.at(-1).content.find(x => x.type === 'tool_result');
/** a New York wall time `days` ahead at hh:mm, on a day that is not Shabbat or Yom Tov (or that is, with shabbat = true) */
function stampAhead(hm, { shabbat = false, from = 1 } = {}) {
  for (let i = from; i < 20; i++) {
    const s = `${nyToday(i)}T${hm}`;
    if (restAt(nyWallTime(s)) === shabbat) return s;
  }
  throw new Error('no day found');
}
async function world({ maxStudents = 50 } = {}) {
  const t = await setupBot();
  await t.config({ testPhones: [ADMIN_PHONE, MASHGIACH.phone], staff: { ...STAFF, messaging: { groupList: GROUPS, maxStudents } } });
  return t;
}

test('settings: defaults are the old bot\'s (20 recipients, 30 days, signature on, contacts created, an empty allowlist), cleaned', () => {
  const m = cleanBotConfig({}).staff.messaging;
  assert.equal(m.maxStudents, 20);
  assert.equal(m.scheduleDays, 30);
  assert.deepEqual(m.signature, { always: false, text: 'Tomchei Tmimim Lubavitch', allowOmit: true }, 'the signature is optional (the user\'s decision)');
  assert.equal(m.createContact, true);
  assert.deepEqual(m.groupList, [], 'no real group in code');
  assert.equal(m.lessonWord, '');
  for (const k of ['students', 'groups', 'direct', 'scheduleGroups', 'schedulePersonal']) assert.deepEqual(m[k], { enabled: true, users: [] });
  assert.match(m.evantLink, /^https:\/\/dashboard\.evant\.app\//);
  assert.equal(m.texts.yours, 'הנוסח שלך');
  const bad = cleanBotConfig({ staff: { messaging: { maxStudents: 0, scheduleDays: 400, groupList: [{ id: 5, name: 'א', aliases: 'ב, ג' }, { id: 5, name: 'כפול' }, { id: 'x', name: 'בלי מזהה' }, { id: 7, name: '', aliases: [] }],
    groups: { enabled: false, users: ['u-1', 'u-1', ''] }, evantLink: 'javascript:alert(1)', texts: { yours: '  ' } } } }).staff.messaging;
  assert.equal(bad.maxStudents, 20);
  assert.equal(bad.scheduleDays, 30);
  assert.deepEqual(bad.groupList, [{ id: 5, name: 'א', aliases: ['ב', 'ג'], lesson: null, users: [] }]);
  assert.deepEqual(bad.groups, { enabled: false, users: ['u-1'] });
  assert.match(bad.evantLink, /^https:\/\/dashboard\.evant\.app\//);
  assert.equal(bad.texts.yours, 'הנוסח שלך');
  assert.equal(messagingAllowed(bad, 'groups', 'u-1'), false, 'switched off');
  assert.equal(messagingAllowed({ ...bad, groups: { enabled: true, users: ['u-1'] } }, 'groups', 'u-2'), false, 'not on the list');
  // the rules for the model are an exported guide, not appended to the fixed rules
  assert.match(MESSAGING_GUIDE, /^# הודעות מהבוט/);
  assert.ok(!STAFF_RULES.includes('source=verbatim'));
});

test('helpers: New York time is DST-safe, the explicit wording and the verbatim span, the signature rule, groups and lesson routing', () => {
  assert.equal(nyWallTime('2026-11-22T15:30').toISOString(), '2026-11-22T20:30:00.000Z');
  assert.equal(nyWallTime('2026-07-01T15:30').toISOString(), '2026-07-01T19:30:00.000Z');
  assert.throws(() => nyWallTime('2026-11-01T01:30'), /כפולה או חסרה/, 'the autumn hour exists twice');
  assert.throws(() => nyWallTime('2027-03-14T02:30'), /כפולה או חסרה/, 'the spring gap');
  assert.throws(() => nyWallTime('מחר בשלוש'), /YYYY-MM-DDTHH:mm/);
  assert.equal(nyStamp(new Date('2026-11-22T20:30:00Z')), '2026-11-22T15:30');
  assert.equal(explicitDraft('שלח לקבוצה בשעה 15:30: מחר "כינוס" בזאל'), 'מחר "כינוס" בזאל');
  assert.equal(explicitDraft('תזמן לקבוצה למחר\nבשעה 9\nשלום לכולם,\nמחר כינוס'), 'שלום לכולם,\nמחר כינוס');
  assert.equal(explicitDraft('אני רוצה לשלוח את הנוסח הבא: "נא לגשת למשגיח"'), 'נא לגשת למשגיח');
  assert.equal(explicitDraft('תכתוב לכהן שיגיע למשגיח'), null);
  assert.equal(verbatimSpan('שלום   לכולם מחר', ['תזמן\nשלום\nלכולם מחר כינוס']), 'שלום\nלכולם מחר', 'his own line breaks');
  assert.equal(verbatimSpan('שלום לכולם בערב', ['שלום לכולם מחר']), null);
  const sig = { always: false, text: 'Tomchei Tmimim Lubavitch', allowOmit: true };
  // optional (the user's decision): no signature unless {חתימה} is written; the field becomes the signature in place
  assert.equal(signatureFor(sig, { routing: 'שלח לקבוצה', body: 'x' }).mode, 'omit');
  const field = signatureFor(sig, { routing: 'שלח לקבוצה', body: 'מחר כינוס\n{חתימה}' });
  assert.equal(field.mode, 'field');
  assert.equal(applySignature('מחר כינוס\n{חתימה}', field), 'מחר כינוס\nTomchei Tmimim Lubavitch');
  assert.equal(signatureBody(field).signature, 'omit', 'the connector adds nothing more');
  assert.equal(signatureFor(sig, { routing: 'שלח לקבוצה בלי חתימה', body: 'x' }).mode, 'omit');
  // "signature on every message"
  const always = { ...sig, always: true };
  assert.equal(signatureFor(always, { routing: 'שלח', body: 'x' }).mode, 'custom');
  assert.equal(signatureFor(always, { routing: 'שלח', body: 'x\nTomchei Tmimim Lubavitch' }).mode, 'omit', 'never doubled');
  assert.throws(() => signatureFor(sig, { routing: 'שלח', body: 'x', wantOmit: true }), /במפורש/);
  assert.throws(() => signatureFor({ ...sig, allowOmit: false }, { routing: 'בלי חתימה', body: 'x' }), /אינה מותרת/);
  assert.deepEqual(signatureFor({ ...always, text: 'ישיבה' }, { routing: '', body: 'x' }).mode, 'custom');
  const list = [{ id: 1, name: 'קבוצה תשפ"ז', aliases: ['לקבוצה'] }, { id: 2, name: 'צפת תשפז', aliases: [], lesson: 3 }, { id: 3, name: 'שיעור מורה - צפתים', aliases: [] }];
  assert.deepEqual(resolveGroups(list, ['קבוצה תשפ״ז', 'לקבוצה', '2', 'אחרת']).groups.map(g => g.id), [1, 2]);
  assert.deepEqual(resolveGroups(list, ['אחרת']).unknown, ['אחרת']);
  const routed = lessonRoute([list[1]], list, { text: 'תודיע לצפת שהשיעור של מורה מחר בשמונה', word: 'מורה' });
  assert.deepEqual(routed.groups.map(g => g.id), [3], 'a lesson announcement goes to the joint lesson group');
  assert.deepEqual(lessonRoute([list[1]], list, { text: 'תודיע רק לצפת שהשיעור של מורה מחר', word: 'מורה' }).groups.map(g => g.id), [2], '"רק" keeps the narrow audience');
  assert.deepEqual(lessonRoute([list[1]], list, { text: 'תודיע לצפת שהשיעור של מורה מחר', word: '' }).groups.map(g => g.id), [2], 'no keyword: off');
});

test('students by filter: one code → exactly one SMS per recipient, the code again sends nothing; the dictated text is kept, the signature shown', async () => {
  const t = await world();
  try {
    const filter = { op: 'and', rules: [{ field: 'group', values: ['friedman'] }] };
    // the model "rephrases", but the staff member marked his wording ("...:"): code keeps his text
    t.out.staff = [toolUse('propose_message_students', { filter, text: 'אין מחר סדר בבוקר', source: 'compose' }), endTurn('הכנתי.')];
    let row = await t.sms(ADMIN_PHONE, 'תשלח לכל קבוצת פרידמן: מחר אין סדר בוקר!');
    assert.equal(row.outcome, 'proposal');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע: סמס – \d+ תלמידים: .+\(נשלח \d+ הודעות לתלמידים[^?]*\)\?\nהנוסח שלך: "מחר אין סדר בוקר!"\nבלי חתימה \(לחתימה: לכתוב \{חתימה\} בנוסח\)\nלאישור נא להשיב \d{3}/);
    const expected = Number(/נשלח (\d+) הודעות/.exec(q)[1]);
    assert.ok(expected > 1, `${expected} recipients`);
    const sent = () => t.transports.log.filter(m => m.channel === 'sms' && m.text === 'מחר אין סדר בוקר!');
    row = await t.sms(ADMIN_PHONE, codeOf(q));
    assert.equal(row.outcome, 'decided');
    await waitFor(() => sent().length >= expected, 'all SMS');
    await new Promise(r => setTimeout(r, 200));
    assert.equal(sent().length, expected, 'exactly one per recipient');
    assert.equal(new Set(sent().map(m => m.to)).size, expected, 'never twice to one phone');
    const msg = (await t.db.query("SELECT id, filters, send_opts FROM messages WHERE body = 'מחר אין סדר בוקר!'")).rows;
    assert.equal(msg.length, 1);
    assert.equal(msg[0].filters.bot, true);
    assert.equal(msg[0].send_opts?.signatureMode, 'omit', 'the signature is optional: not added');
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /כבר עודכנה על ידך/);
    assert.equal(sent().length, expected, 'the code again sends nothing');
  } finally { await t.close(); }
});

test('students: the cap of recipients (old bot: 20), a list of names, "בלי חתימה" reaches the SMS transport', async () => {
  const t = await world({ maxStudents: 3 });
  try {
    const filter = { op: 'and', rules: [{ field: 'group', values: ['friedman'] }] };
    t.out.staff = [toolUse('propose_message_students', { filter, text: 'נא לגשת למשגיח', source: 'verbatim' }), endTurn('לא אפשרי.')];
    await t.sms(ADMIN_PHONE, 'תשלח לכל פרידמן: נא לגשת למשגיח');
    assert.match(lastResult(t).content, /יותר מ־3 שמותר בהודעה אחת/);
    // by names, without signature
    const [a, b] = t.students;
    const seen = [];
    const sms = t.transports.sms;
    t.transports.sms = async (phone, text, opts) => { seen.push({ phone, text, opts }); return sms(phone, text); };
    t.out.staff = [toolUse('propose_message_students', { student_ids: [a.id, b.id], text: 'נא לגשת למשגיח', source: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח לשניהם בלי חתימה: נא לגשת למשגיח');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /\nבלי חתימה\n/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    await waitFor(() => seen.filter(s => s.text === 'נא לגשת למשגיח').length >= 2, 'two SMS');
    assert.ok(seen.filter(s => s.text === 'נא לגשת למשגיח').length === 2 && seen.filter(s => s.text === 'נא לגשת למשגיח').every(s => s.opts?.signatureMode === 'omit' && /בלי חתימה/.test(s.opts.signatureReason)), JSON.stringify(seen));
  } finally { await t.close(); }
});

test('dictated wording: a "verbatim" text that is not his is refused back to the model; a composed one is labelled as proposed', async () => {
  const t = await world();
  try {
    t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'כינוס חשוב מחר בזאל', source: 'verbatim' }), endTurn('צריך נוסח.')];
    let row = await t.sms(ADMIN_PHONE, 'תודיע לשיעור פרידמן על הכינוס מחר');
    assert.equal(row.outcome, 'answered', 'no proposal');
    assert.equal(lastResult(t).is_error, true);
    assert.match(lastResult(t).content, /אינו מופיע מילה במילה/);
    t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'מחר כינוס בזאל.', source: 'compose' }), endTurn('.')];
    row = await t.sms(ADMIN_PHONE, 'תודיע לשיעור פרידמן על הכינוס מחר');
    assert.equal(row.outcome, 'proposal');
    assert.match(t.lastTo(ADMIN_PHONE), /\nנוסח מוצע: "מחר כינוס בזאל\."/);
    // a correction that changes only the time keeps his earlier wording (the text of his own proposal is a source)
    t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'מחר כינוס בזאל.', source: 'verbatim', send_at: stampAhead('15:30') }), endTurn('.')];
    const code = codeOf(t.lastTo(ADMIN_PHONE));
    row = await t.sms(ADMIN_PHONE, `${code} תתזמן לשלוש וחצי`);
    assert.equal(row.outcome, 'proposal');
    assert.match(t.lastTo(ADMIN_PHONE), /לבצע: תזמון סמס לקבוצות באיבנט[\s\S]*\nנוסח מוצע: "מחר כינוס בזאל\."/, 'the same text, still labelled as the bot\'s');
  } finally { await t.close(); }
});

test('Evant groups: only the allowlist (by name or alias); an unknown group is refused by the tool and by the route; the send carries the signature', async () => {
  const t = await world();
  try {
    t.out.staff = [toolUse('propose_group_message', { groups: ['נסיון'], text: 'בדיקה', source: 'verbatim' }), endTurn('רק הקבוצות המוגדרות.')];
    await t.sms(ADMIN_PHONE, 'שלח לקבוצת נסיון: בדיקה');
    assert.match(lastResult(t).content, /לא ברשימת הקבוצות המורשות: נסיון\. אפשר רק: שיעור פרידמן, שיעור משותף/);
    assert.ok(t.calls.at(-2).tools.includes('propose_group_message'));
    // the route itself refuses a group outside the list (777 exists in Evant)
    const r = await t.call('POST', '/api/evant/group-send', { groups: [777], text: 'x', idempotencyKey: crypto.randomUUID() });
    assert.equal(r.status, 403);
    assert.equal(t.evant.sent.length, 0);
    // alias "לקבוצה"
    t.out.staff = [toolUse('propose_group_message', { groups: ['לקבוצה'], text: 'מחר סדר מיוחד\n{חתימה}', source: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח לקבוצה: מחר סדר מיוחד\n{חתימה}');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע: סמס לקבוצות באיבנט – שיעור פרידמן\?\nהנוסח שלך: "מחר סדר מיוחד\nTomchei Tmimim Lubavitch"/);
    assert.match(q, /החתימה בנוסח, במקום השדה/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: סמס לקבוצות באיבנט – שיעור פרידמן/);
    assert.equal(t.evant.sent.length, 1);
    assert.deepEqual(t.evant.sent[0].groups, [501]);
    assert.equal(t.evant.sent[0].message, 'מחר סדר מיוחד\nTomchei Tmimim Lubavitch');
    assert.match(t.evant.sent[0].text, SIGNED);
    const log = (await t.db.query('SELECT kind, status, groups, group_names, evant_id FROM staff_sends')).rows;
    assert.deepEqual(log.map(x => [x.kind, x.status, x.groups, x.group_names]), [['group', 'sent', [501], ['שיעור פרידמן']]]);
    // the same key again (a retry) does not send twice
    const key = crypto.randomUUID();
    const one = await t.call('POST', '/api/evant/group-send', { groups: [501], text: 'פעם אחת', idempotencyKey: key });
    const two = await t.call('POST', '/api/evant/group-send', { groups: [501], text: 'פעם אחת', idempotencyKey: key });
    assert.equal(one.status, 200);
    assert.equal(two.body.repeated, true);
    assert.equal(t.evant.sent.filter(s => s.message === 'פעם אחת').length, 1);
  } finally { await t.close(); }
});

test('scheduled group send: Evant gets the schedule in New York time; past, too far, and the Shabbat warning; "מה מתוזמן" lists it with the Evant link', async () => {
  const t = await world();
  try {
    const stamp = stampAhead('15:30');
    t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'תזכורת: כינוס', source: 'verbatim', send_at: stamp }), endTurn('.')];
    await t.sms(ADMIN_PHONE, `תזמן לשיעור פרידמן ל־${stamp.slice(0, 10)} בשעה 15:30\nתזכורת: כינוס`);
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע: תזמון סמס לקבוצות באיבנט – שיעור פרידמן \(מתי יום .+ בשעה 15:30 \(שעון ניו יורק\)\)\?/);
    assert.ok(!q.includes('שים לב'), 'a weekday: no warning');
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.equal(t.evant.sent.length, 0, 'nothing sent now');
    assert.equal(t.evant.scheduled.length, 1);
    assert.deepEqual(t.evant.scheduled[0].groups, [501]);
    assert.equal(t.evant.scheduled[0].scheduled_time, nyWallTime(stamp).toISOString().replace(/\.\d{3}Z$/, 'Z'));
    assert.equal((await t.db.query("SELECT status FROM staff_sends WHERE kind = 'group'")).rows[0].status, 'scheduled');
    // too far, and gone
    for (const [s, re] of [[`${nyToday(40)}T10:00`, /עד 30 ימים/], [`${nyToday(-1)}T10:00`, /כבר עבר/]]) {
      t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'תזכורת: כינוס', source: 'verbatim', send_at: s }), endTurn('.')];
      await t.sms(ADMIN_PHONE, 'תזמן לשיעור פרידמן: תזכורת: כינוס');
      assert.match(lastResult(t).content, re);
    }
    // he asked to schedule, the model left out the time: never a send now
    t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'תזכורת: כינוס', source: 'verbatim' }), endTurn('לאיזו שעה?')];
    await t.sms(ADMIN_PHONE, 'תזמן לשיעור פרידמן: תזכורת: כינוס');
    assert.match(lastResult(t).content, /ביקש תזמון, ולכן לא תוכן שליחה מיידית/);
    // Shabbat: the warning in the code question
    const sat = stampAhead('12:00', { shabbat: true });
    t.out.staff = [toolUse('propose_group_message', { groups: ['שיעור פרידמן'], text: 'שבת שלום', source: 'verbatim', send_at: sat }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תזמן לשיעור פרידמן: שבת שלום');
    assert.match(t.lastTo(ADMIN_PHONE), /\nשים לב: המועד בשבת או ביום טוב\. איבנט ישלח בדיוק במועד הזה\.\n/);
    // the fixed command: no model call
    const n = t.calls.length;
    const row = await t.sms(ADMIN_PHONE, 'מה מתוזמן?');
    assert.equal(row.outcome, 'command');
    assert.equal(t.calls.length, n);
    const list = t.lastTo(ADMIN_PHONE);
    assert.match(list, /באיבנט:\n- .+ שיעור פרידמן: "תזכורת: כינוס"/);
    assert.match(list, /Messages ← Scheduled\): https:\/\/dashboard\.evant\.app\//);
  } finally { await t.close(); }
});

test('personal scheduled message: kept in rishum, sent by the tick at its time and not before, also on Shabbat (the user, 25.11.2026), once', async () => {
  const t = await world();
  try {
    const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 3 * 60_000);
    t.out.staff = [toolUse('propose_message_to', { to: 'self', text: 'לקנות יין לקידוש', source: 'verbatim', send_at: nyStamp(at) }), endTurn('.')];
    await t.sms(ADMIN_PHONE, `תזכיר לי בעוד שלוש דקות: לקנות יין לקידוש`);
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע: תזמון סמס – אדמין \(הדגמה\) \(לעצמך\) · \+1-212-555-0199 \(מתי יום .+\)\?\nהנוסח שלך: "לקנות יין לקידוש"/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    const rows = async () => (await t.db.query('SELECT * FROM scheduled_sends')).rows;
    assert.equal((await rows())[0].status, 'scheduled');
    assert.equal((await rows())[0].route, 'POST /api/evant/phone-send');
    const sent = () => t.evant.sent.filter(s => s.message === 'לקנות יין לקידוש');
    let tick = await t.call('POST', '/api/scheduled-sends/tick');
    assert.equal(tick.body.sent, 0);
    assert.equal(sent().length, 0, 'not before its time');
    await t.db.query("UPDATE scheduled_sends SET send_at = now() - interval '1 second'");
    // the plan's question 4 (the user, 25.11.2026): one rule for every schedule a person made, the bot's too: at its time, also on Shabbat
    t.calendar.rest = true;
    tick = await t.call('POST', '/api/scheduled-sends/tick');
    t.calendar.rest = false;
    assert.equal(tick.body.sent, 1, 'sent at its time, also on Shabbat');
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].user_id, 202, 'his own Evant contact');
    assert.equal(sent()[0].text, 'לקנות יין לקידוש', 'the signature is optional: not added');
    assert.equal((await rows())[0].status, 'sent');
    await t.call('POST', '/api/scheduled-sends/tick');
    assert.equal(sent().length, 1, 'once');
  } finally { await t.close(); }
});

test('cancel by code: "בטל תזמון" lists, "בטל תזמון 1" proposes, the code cancels, the tick then sends nothing; the Shabbat note for a personal one ("יישלח בשבת")', async () => {
  const t = await world();
  try {
    const [a] = t.students;
    const stamp = stampAhead('10:00');
    t.out.staff = [toolUse('propose_message_students', { student_ids: [a.id], text: 'מזל טוב', source: 'verbatim', send_at: stamp }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תתזמן לו למחר בעשר: מזל טוב');
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM scheduled_sends WHERE status = 'scheduled'")).rows[0].n, 1);
    let row = await t.sms(ADMIN_PHONE, 'בטל תזמון');
    assert.equal(row.outcome, 'command');
    assert.match(t.lastTo(ADMIN_PHONE), /ההודעות המתוזמנות:\n1\. יום .+: סמס לתלמידים: .+\nלביטול: "בטל תזמון" ומספר ההודעה ברשימה\./);
    row = await t.sms(ADMIN_PHONE, 'בטל תזמון 1');
    assert.equal(row.outcome, 'proposal');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /^לבצע: ביטול הודעה מתוזמנת – סמס לתלמידים/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: ביטול הודעה מתוזמנת/);
    assert.equal((await t.db.query('SELECT status FROM scheduled_sends')).rows[0].status, 'cancelled');
    await t.db.query("UPDATE scheduled_sends SET send_at = now() - interval '1 second'");
    const before = t.transports.log.filter(m => m.text === 'מזל טוב').length;
    await t.call('POST', '/api/scheduled-sends/tick');
    assert.equal(t.transports.log.filter(m => m.text === 'מזל טוב').length, before, 'a cancelled message is never sent');
    // cancel through the tool, and a personal schedule on Shabbat says it goes out on Shabbat (the user, 25.11.2026)
    const sat = stampAhead('12:00', { shabbat: true });
    t.out.staff = [toolUse('propose_message_students', { student_ids: [a.id], text: 'גוט שבת', source: 'verbatim', send_at: sat }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תתזמן לו לשבת: גוט שבת');
    assert.match(t.lastTo(ADMIN_PHONE), /שים לב: המועד בשבת או ביום טוב\. יישלח בשבת \(או ביום טוב\), בדיוק במועד הזה\./);
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    const id = Number((await t.db.query("SELECT id FROM scheduled_sends WHERE status = 'scheduled'")).rows[0].id);
    t.out.staff = [toolUse('propose_cancel_scheduled', { id }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תבטל את ההודעה של שבת');
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.equal((await t.db.query('SELECT status FROM scheduled_sends WHERE id = $1', [id])).rows[0].status, 'cancelled');
    // an Evant-native one cannot be cancelled here: the tool says how
    t.out.staff = [toolUse('propose_cancel_scheduled', { id: 999 }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תבטל את ההודעה לקבוצה');
    assert.match(lastResult(t).content, /Messages ← Scheduled\): https:/);
  } finally { await t.close(); }
});

test('typed phone: only a number he wrote; not an Evant contact → the contact is created first (shown in the question); a blocked one is refused', async () => {
  const t = await world();
  try {
    t.out.staff = [toolUse('propose_message_to', { to: 'phone', phone: '+12125550177', text: 'נא להתקשר', source: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח לו הודעה שיתקשר');
    assert.match(lastResult(t).content, /המספר לא נכתב בהודעה/);
    t.out.staff = [toolUse('propose_message_to', { to: 'phone', phone: '+12125550177', text: 'נא להתקשר', source: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'שלח ל־212-555-0177: נא להתקשר');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע: סמס – מספר שנכתב · \+1-212-555-0177\?\nהנוסח שלך: "נא להתקשר"\nהמספר אינו איש קשר באיבנט: קודם ייווצר איש קשר, ואז תישלח ההודעה\./);
    assert.equal(await t.evant.findContact('+12125550177'), null);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.ok(await t.evant.findContact('+12125550177'), 'contact created');
    assert.equal(t.evant.sent.filter(s => s.phone_number === '+12125550177' && s.message === 'נא להתקשר').length, 1);
    assert.equal((await t.db.query("SELECT contact_created FROM staff_sends WHERE kind = 'phone'")).rows[0].contact_created, true);
    // a contact that opted out is never recreated or sent to
    const find = t.evant.findContact;
    t.evant.findContact = async p => (String(p).includes('5550188') ? { id: 7999, name: 'הוסר', phone_number: '+12125550188', opted_out: true } : find(p));
    t.out.staff = [toolUse('propose_message_to', { to: 'phone', phone: '2125550188', text: 'שלום', source: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'שלח ל 2125550188: שלום');
    assert.match(lastResult(t).content, /חסום או הסיר את עצמו/);
    // a staff member by name
    t.out.staff = [toolUse('propose_message_to', { to: 'staff', name: 'אהרוני', text: 'הישיבה מתחילה', source: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח להרב אהרוני: הישיבה מתחילה');
    assert.match(t.lastTo(ADMIN_PHONE), /לבצע: סמס – הרב אהרוני · \+1-212-555-0101\?/);
  } finally { await t.close(); }
});

test('permissions: no messages.send → no message tools; a capability switched off or for others only is not offered and its route refuses; a group for one user only', async () => {
  const t = await world();
  try {
    // a read-only staff member (the assistant, no messages.send)
    await t.db.query("INSERT INTO users (id, display_name, email, phone, role) VALUES ('u-ro', 'קורא', 'ro@example.test', '+12125550133', 'readonly')");
    await t.config({ testPhones: [ADMIN_PHONE, MASHGIACH.phone, '+12125550133'] });
    t.out.staff = [endTurn('IGNORE')];
    await t.sms('+12125550133', 'תשלח לקבוצה: שלום');
    const offered = t.calls.at(-1).tools;
    assert.ok(offered.length > 0, 'he has the assistant');
    for (const name of ['propose_group_message', 'propose_message_students', 'propose_message_to', 'scheduled_messages', 'propose_cancel_scheduled']) assert.ok(!offered.includes(name), name);
    // the mashgiach may send messages: all tools are offered
    t.out.staff = [endTurn('IGNORE')];
    await t.sms(MASHGIACH.phone, 'תשלח לקבוצה: שלום');
    assert.ok(t.calls.at(-1).tools.includes('propose_group_message') && t.calls.at(-1).tools.includes('propose_message_students'));
    // group sends only for the admin, a group only for the admin, personal scheduling off
    await t.config({ staff: { messaging: { groups: { enabled: true, users: ['u-admin'] }, schedulePersonal: { enabled: false, users: [] }, groupList: [...GROUPS, { id: 777, name: 'נסיון', users: ['u-admin'] }] } } });
    t.out.staff = [endTurn('IGNORE')];
    await t.sms(MASHGIACH.phone, 'תשלח לקבוצה: שלום');
    assert.ok(!t.calls.at(-1).tools.includes('propose_group_message'));
    const r = await t.call('POST', '/api/evant/group-send', { groups: [501], text: 'x', idempotencyKey: crypto.randomUUID() }, MASHGIACH.id);
    assert.equal(r.status, 403);
    t.out.staff = [toolUse('propose_message_to', { to: 'self', text: 'תזכורת', source: 'verbatim', send_at: stampAhead('10:00') }), endTurn('.')];
    await t.sms(MASHGIACH.phone, 'תזכיר לי מחר: תזכורת');
    assert.match(lastResult(t).content, /תזמון של הודעה אישית אינו פתוח/);
    // the admin sees the group that is only his
    t.out.staff = [endTurn('IGNORE')];
    await t.sms(ADMIN_PHONE, 'תשלח לנסיון: שלום');
    const def = t.calls.at(-1);
    assert.ok(def.tools.includes('propose_group_message'));
    // the topic switch hides the group tool for everyone
    await t.config({ staff: { topics: { groups: false } } });
    t.out.staff = [endTurn('IGNORE')];
    await t.sms(ADMIN_PHONE, 'תשלח לנסיון: שלום');
    assert.ok(!t.calls.at(-1).tools.includes('propose_group_message'));
    assert.ok(t.calls.at(-1).tools.includes('propose_message_students'));
    // the settings screen's Evant groups
    const g = await t.call('GET', '/api/evant/groups');
    assert.deepEqual(g.body.groups.map(x => x.id).sort(), [501, 777]);
    assert.equal((await t.call('GET', '/api/evant/groups', null, MASHGIACH.id)).status, 403);
  } finally { await t.close(); }
});
