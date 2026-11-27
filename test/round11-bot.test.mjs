// סבב 11: הבוט בשני ערוצים, מקצה לקצה. הודעות נכנסות דרך ה־webhook של איבנט (עם מחבר מדומה שמאמת אותן),
// המודל מדומה, וכל הודעה יוצאת נרשמת ב־demoTransports. שום הודעה אמיתית לא נשלחת.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { intlPhone } from '../src/phones.mjs';
import { cleanBotConfig, inQuiet } from '../public/bot-shared.mjs';
import { fromOldSetting } from '../src/bot-config.mjs';
import { isGreeting, isReaction, unsupportedScript, parashaWeeks } from '../src/bot-students.mjs';
import { smsText, STAFF_TOOLS } from '../src/bot-staff.mjs';
import { cleanBotSchedule, nextBotRun } from '../src/bot-schedule.mjs';
import { botMcpTools } from '../src/bot-tools.mjs';
import { asksQuestion } from '../src/attendance-text.mjs';

const cipher = internalCipher('b1'.repeat(32));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what = 'condition', ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await sleep(30); }
};
const nyHm = (offsetMin = 0) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() + offsetMin * 60_000));
const PASSWORD = 'mashgiach-pass-1234';
const MASHGIACH = { id: 'u-ma', name: 'הרב אהרוני', phone: '+12125550101', email: 'ma@example.test' };
const ADMIN_PHONE = '+12125550199';

/** הכנה: מסד עם תלמידים, משגיח לקבוצת פרידמן, מודל מדומה, מחבר איבנט מדומה וה־webhook */
async function setup({ shabbat = false } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('default_threshold', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ kind: 'count', value: 1 })]);
  await db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ($1,$2,$3,$4,'mashgiach',$5)", [MASHGIACH.id, MASHGIACH.name, MASHGIACH.email, MASHGIACH.phone, await hashPassword(PASSWORD)]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman')", [MASHGIACH.id]);
  await db.query('UPDATE users SET phone = $1 WHERE id = $2', [ADMIN_PHONE, 'u-admin']);
  const students = (await db.query("SELECT id, first_name, last_name, phone, group_id FROM students WHERE phone IS NOT NULL AND group_id = 'friedman' ORDER BY id LIMIT 6")).rows.map(s => ({ ...s, phone: intlPhone(s.phone) }));
  const calls = [];
  const out = { student: () => '<reply>הנוכחות שלך מתחילת השנה 80%.</reply><kind>attendance</kind><followup>no</followup><lang>he</lang>', staff: [] };
  const ai = { configured: true, errorText: () => null, run: async ({ system, messages, tools }) => {
    const last = messages.at(-1);
    calls.push({ system, messages, tools: (tools ?? []).map(t => t.name), user: typeof last.content === 'string' ? last.content : '' });
    if (!tools?.length) return { content: [{ type: 'text', text: out.student(typeof last.content === 'string' ? last.content : '') }], usage: { input_tokens: 800, output_tokens: 40 } };
    const step = out.staff.shift();
    return typeof step === 'function' ? step({ messages, tools }) : step ?? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'IGNORE' }], usage: {} };
  } };
  // מחבר איבנט מדומה: כל הודעה שנשלחת ל־webhook "קיימת" אצל איבנט, וקבוצה 777 היא קבוצת הניסיון
  const evantInbox = new Map();
  const groupPhones = [];
  const evantContacts = [];
  const evant = { conversation: async userId => ({ items: (evantInbox.get(Number(userId)) ?? []).map(message => ({ received: true, message })) }), groupMembers: async gid => (gid === 777 ? groupPhones : []), contactPhones: async () => evantContacts };
  const transports = demoTransports();
  const calendar = { rest: shabbat, restAt: () => calendar.rest, nextAllowed: t => (calendar.rest ? new Date(new Date(t).getTime() + 26 * 3_600_000) : new Date(t)) };
  const server = createApp({ db, demo: true, cipher, transports, ai, sms: evant, botCalendar: calendar }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }, 'admin');
  await call('POST', '/api/login/password', { email: MASHGIACH.email, password: PASSWORD }, MASHGIACH.id);
  const hook = new URL((await call('POST', '/api/evant/webhook/new', {})).body.url).pathname;
  let n = 0;
  /** הודעה נכנסת מאיבנט; מחזיר את שורת היומן של הבוט אחרי שהטיפול הסתיים */
  const sms = async (phone, text) => {
    const id = ++n;
    const userId = 9000 + id;
    evantInbox.set(userId, [text]);
    const res = await fetch(base + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inboxID: id, userID: userId, phone_number: phone, message: text, date: Math.floor(Date.now() / 1000) }) });
    assert.equal(res.status, 200);
    return waitFor(async () => (await db.query('SELECT l.* FROM bot_log l JOIN sms_incoming i ON i.id = l.sms_id WHERE i.inbox_id = $1', [id])).rows[0] ?? (await db.query('SELECT 1 AS waiting FROM sms_incoming WHERE inbox_id = $1 AND draft_state IN (\'sent\', \'ready\', \'dismissed\', \'failed\')', [id])).rows[0]?.x, `bot log for ${id}`);
  };
  const smsTo = (phone, re) => transports.log.filter(m => m.channel === 'sms' && m.to === phone && (!re || re.test(m.text)));
  const config = patch => call('POST', '/api/bot/config', { patch, confirmLive: true });
  return { db, students, calls, out, transports, calendar, groupPhones, evantContacts, call, sms, smsTo, config, base, close: async () => { server.close(); await db.close(); } };
}

test('shared settings: defaults, cleaning, quiet hours over midnight, and moving the old single-channel setting', () => {
  const c = cleanBotConfig({});
  assert.equal(c.students.enabled, false);
  assert.equal(c.students.live, false);
  assert.equal(c.students.access.mode, 'list');
  assert.deepEqual(c.students.languages, ['he', 'en', 'yi', 'ru', 'fr', 'es']);
  // the old bot's quotas: 6 new questions a day (follow-ups free) and 30 model calls a day
  assert.deepEqual(c.students.limits, { newPerDay: 6, aiPerDay: 30, burst: 12, maxIn: 1200, maxChars: 1600, repeatNotice: true });
  assert.equal(c.students.quiet.from, '00:00');
  assert.equal(c.staff.topics.mail, false, 'the mailbox is off by default');
  assert.equal(c.staff.model, 'claude-haiku-5-5', 'round 22: Haiku in both channels by default');
  assert.equal(c.staff.effort, 'medium');
  assert.equal(c.students.effort, 'medium');
  assert.equal(cleanBotConfig({ students: { effort: 'high' }, staff: { effort: 'bogus' } }).staff.effort, 'medium');
  const bad = cleanBotConfig({ students: { model: 'gpt', limits: { newPerDay: -3 }, languages: ['ar', 'en'], quiet: { from: '25:00', mode: 'x' } }, testPhones: ['abc', '929-555-0100'] });
  assert.equal(bad.students.model, 'claude-haiku-5-5');
  assert.equal(bad.students.limits.newPerDay, 6);
  assert.deepEqual(bad.students.languages, ['he', 'en'], 'Hebrew always, unknown languages dropped');
  assert.equal(bad.students.quiet.from, '00:00');
  assert.deepEqual(bad.testPhones, ['+19295550100']);
  assert.equal(inQuiet({ enabled: true, from: '23:00', to: '06:00' }, '02:10'), true);
  assert.equal(inQuiet({ enabled: true, from: '23:00', to: '06:00' }, '12:00'), false);
  assert.equal(inQuiet({ enabled: false, from: '00:00', to: '05:00' }, '01:00'), false);
  const moved = cleanBotConfig(fromOldSetting({ enabled: true, model: 'claude-opus-5-5', autoReplyPhones: ['+12125550111'], instructions: 'פנימייה: למשרד', channels: { students: true, parents: false, staff: false }, blockedPhones: ['+12125550112'], requests: false, autoSendAll: false, encourage: { late: 'לך לישון' } }));
  assert.equal(moved.students.enabled, true);
  assert.equal(moved.staff.enabled, false);
  assert.equal(moved.students.model, 'claude-opus-5-5');
  assert.equal(moved.students.instructions, 'פנימייה: למשרד');
  assert.equal(moved.students.topics.requests, undefined, 'round 22: no requests through the bot, so no switch for them');
  assert.equal(moved.students.texts.night, 'לך לישון');
  assert.deepEqual(moved.testPhones, ['+12125550111']);
});

test('small pieces: greeting or own name, reactions, other scripts, clean SMS text, parasha weeks, schedules', () => {
  const st = { first_name: 'חנינא', last_name: 'כהן' };
  assert.equal(isGreeting('שלום!', st), true);
  assert.equal(isGreeting('חנינא', st), true);
  assert.equal(isGreeting('היי חנינא כהן', st), false, 'the own full name is a summary request (old bot 15.5), not a greeting');
  assert.equal(isGreeting('מה הנוכחות שלי?', st), false);
  assert.equal(isGreeting('שלום, מה הנוכחות?', st), false);
  assert.equal(isReaction('Liked “הנוכחות שלך 80%”'), true);
  assert.equal(isReaction('👍'), true);
  assert.equal(isReaction('מה המצב?'), false);
  assert.equal(unsupportedScript('ما هو الحضور'), true);
  assert.equal(unsupportedScript('Какая посещаемость?'), false);
  assert.equal(smsText('## כותרת\n**[כהן משה](student:s1)**: 80%\n| a | b |\n|---|---|\n| 1 | 2 |'), 'כותרת\nכהן משה: 80%\na · b\n1 · 2');
  const weeks = parashaWeeks('2026-11-20');
  assert.ok(weeks.some(w => /פרשת ויצא/.test(w) && /השבוע הנוכחי/.test(w)), weeks.join('\n'));
  assert.ok(weeks.every(w => !/[֑-ׇ]/.test(w)), 'no nikud');
  assert.deepEqual(cleanBotSchedule({ every: 'once', date: '2026-12-01', time: '09:30' }), { every: 'once', date: '2026-12-01', times: ['09:30'], days: [] });
  assert.equal(nextBotRun({ every: 'once', date: '2020-01-01', times: ['09:00'] }, new Date()), null, 'a past one-time message has no next run');
  assert.ok(nextBotRun({ every: 'daily', days: [0, 1, 2, 3, 4, 5, 6], times: ['09:00'] }, new Date()) > new Date());
  // a rabbi's question that names a day or a seder goes to the bot, not to the attendance-list parser
  assert.equal(asksQuestion('מי לא נכח היום בחסידות בוקר?'), true);
  assert.equal(asksQuestion('כמה נכחו אתמול'), true);
  assert.equal(asksQuestion('נוכחים היום בחסידות: כהן, לוי'), false);
  assert.equal(asksQuestion('כהן לוי שפירא'), false);
  assert.equal(asksQuestion('בלי כהן'), false);
  assert.ok(STAFF_TOOLS.approvals.includes('propose_approval') && !Object.values(STAFF_TOOLS).flat().includes('read_document'), 'documents stay in the app');
});

test('students channel end to end: access, outsiders, blocked, test number vs draft, greeting, reaction, unrelated, follow-up', async () => {
  const t = await setup();
  try {
    const [a, b, c, d] = t.students;
    assert.equal((await t.config({ testPhones: [a.phone], students: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } })).status, 200);
    assert.equal((await t.call('POST', '/api/bot/access', { ids: [a.id, d.id], state: 'open' })).body.changed, 2);
    assert.equal((await t.call('POST', '/api/bot/access', { ids: [c.id], state: 'blocked', note: 'בדיקה' })).body.changed, 1);

    // a: access + test number → the bot answers by itself, with the opening, and the model saw only a's data
    let row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'answered');
    const sent = t.smsTo(a.phone);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /^הת׳ /);
    assert.match(sent[0].text, /הנוכחות שלך מתחילת השנה 80%/);
    const call = t.calls.at(-1);
    assert.deepEqual(call.tools, [], 'the students channel gives the model no tools');
    assert.match(call.user, /<data>[\s\S]*מתחילת השנה[\s\S]*<\/data>/);
    assert.ok(call.user.includes(a.last_name));
    assert.ok(!call.user.includes(b.phone.slice(2)) && !call.user.includes(a.phone.slice(2)), 'no phone numbers of students reach the model');
    assert.match(call.system, /ניתן לקבל מידע על נתוני הנוכחות שלך בלבד/);
    assert.match(call.system, /לא נרשמה נוכחות/);
    assert.ok(!/בקשה לפעולה|<request>/.test(call.system), 'round 22: no requests through the bot');
    assert.match(call.system, /# הפניה למשגיח/, 'the referral to the mashgiach is always in');
    const modelCalls = t.calls.length;

    // b: no access → no answer and no model call; the SMS inbox keeps it without a draft
    row = await t.sms(b.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'outsider');
    assert.equal(row.reason, 'no-access');
    assert.equal(t.calls.length, modelCalls);
    assert.equal(t.smsTo(b.phone).length, 0);
    // a number that is nobody's → silence
    row = await t.sms('+12125559876', 'מה הנוכחות של ישראל?');
    assert.equal(row.outcome, 'outsider');
    assert.equal(row.channel, 'none');
    // c: blocked
    row = await t.sms(c.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'blocked');
    assert.equal(t.calls.length, modelCalls);
    // d: access, not a test number → a draft next to the message, nothing sent
    row = await t.sms(d.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'draft');
    assert.equal(t.smsTo(d.phone).length, 0);
    const draft = (await t.call('GET', '/api/sms/incoming')).body.messages.find(m => m.phone === d.phone);
    assert.equal(draft.draftState, 'ready');
    assert.match(draft.draft, /80%/);

    // greeting: the fixed question, no model; reaction: nothing
    const before = t.calls.length;
    row = await t.sms(a.phone, 'שלום');
    assert.equal(row.outcome, 'greeting');
    assert.equal(t.smsTo(a.phone).at(-1).text, 'מה תרצה לבדוק ברישומי הנוכחות שלך?');
    row = await t.sms(a.phone, 'Liked “הנוכחות שלך 80%”');
    assert.equal(row.outcome, 'reaction');
    assert.equal(t.calls.length, before);

    // unrelated: IGNORE → no SMS
    t.out.student = () => 'IGNORE';
    const count = t.smsTo(a.phone).length;
    row = await t.sms(a.phone, 'תמליץ לי על סרט');
    assert.equal(row.outcome, 'ignored');
    assert.equal(t.smsTo(a.phone).length, count);

    // follow-up: the earlier turns reach the model, and the opening is not repeated
    t.out.student = () => '<reply>היום נרשמת בחסידות בוקר.</reply><kind>attendance</kind><followup>yes</followup><lang>he</lang>';
    row = await t.sms(a.phone, 'ומה היום?');
    assert.ok(t.calls.at(-1).messages.length >= 3, 'history reaches the model');
    assert.ok(!t.smsTo(a.phone).at(-1).text.startsWith('הת׳'), 'no opening in a follow-up');

    // the log shows all of it, with readable reasons
    const log = (await t.call('GET', '/api/bot/log?limit=50')).body.log;
    assert.ok(log.some(l => l.outcome === 'outsider' && l.reason === 'אין לתלמיד גישה לבוט'));
    assert.ok(log.some(l => l.outcome === 'blocked'));
    const ov = (await t.call('GET', '/api/bot/overview')).body;
    assert.ok(ov.students.outcomes.answered.today >= 2);
    assert.ok(ov.outsiders >= 1);
  } finally { await t.close(); }
});

test('students channel (round 22): no requests through the bot; a student who asks for an approval is referred to the mashgiach, and a <request> from the model is never carried out', async () => {
  const t = await setup();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [a.phone], students: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } });
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'open' });
    t.out.student = () => '<reply>אין לי אפשרות לתת אישור. אפשר לפנות למשגיח.</reply><kind>refer</kind><followup>no</followup><lang>he</lang>';
    const row = await t.sms(a.phone, 'אני חולה, אפשר אישור לחסידות בוקר?');
    assert.equal(row.outcome, 'answered');
    assert.equal(t.smsTo(a.phone).at(-1).text, 'אין לי אפשרות לתת אישור. אפשר לפנות למשגיח.');
    // the referral is a fixed rule (not only in the editable instructions), and the model is never told of a <request> format
    const system = t.calls.at(-1).system;
    assert.match(system, /אין בקשות דרך הבוט: בקשת אישור/);
    assert.match(system, /הפנה את השולח למשגיח/);
    assert.ok(!/<request>/.test(system));
    // an old saved guide could still make the model write a <request>: nothing is saved, sent or carried out
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    t.out.student = () => `<request>{"type":"approval","from":"${today}","fromSeder":"chb","to":"${today}","toSeder":"chb","reason":"medical"}</request>`;
    assert.notEqual((await t.sms(a.phone, 'אפשר אישור?')).outcome, 'request');
    assert.ok(!t.smsTo(a.phone).some(m => /הועברה למשגיח/.test(m.text)), 'nothing tells the student his request was forwarded');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM bot_requests')).rows[0].n, 0);
    assert.equal(t.smsTo(MASHGIACH.phone).length, 0, 'no message to the mashgiach');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1', [a.id])).rows[0].n, 0);
  } finally { await t.close(); }
});

test('students channel: live, burst and daily limits, quiet hours (hold until the end, or silent), Shabbat hold, other languages', async () => {
  const t = await setup();
  try {
    const [a, b] = t.students;
    await t.call('POST', '/api/bot/access', { ids: [a.id, b.id], state: 'open' });
    // going live needs the explicit confirmation
    assert.equal((await t.call('POST', '/api/bot/config', { patch: { students: { enabled: true, live: true } } })).status, 400);
    assert.equal((await t.config({ students: { enabled: true, live: true, shabbat: 'answer', quiet: { enabled: false }, limits: { burst: 3, newPerDay: 5 } } })).status, 200);
    // live: b (not a test number) gets the answer
    assert.equal((await t.sms(b.phone, 'מה הנוכחות שלי?')).outcome, 'answered');
    assert.equal(t.smsTo(b.phone).length, 1);
    // burst: three in a minute are fine, the fourth gets one notice, the fifth nothing
    await t.sms(b.phone, 'ומה השבוע?');
    await t.sms(b.phone, 'ומה החודש?');
    let row = await t.sms(b.phone, 'ומה אתמול?');
    assert.equal(row.outcome, 'limited');
    assert.equal(row.reason, 'burst-notice');
    assert.match(t.smsTo(b.phone).at(-1).text, /כמה הודעות ברצף/);
    row = await t.sms(b.phone, 'ומה היום?');
    assert.equal(row.reason, 'burst');
    assert.equal(t.smsTo(b.phone).filter(m => /ברצף/.test(m.text)).length, 1, 'the notice goes out once');
    // daily: after newPerDay new questions, the old bot's notice (more in test/round11-bot-students.test.mjs)
    await t.db.query("UPDATE bot_log SET at = now() - interval '2 minutes' WHERE phone = $1", [b.phone]);
    await t.config({ students: { limits: { burst: 50, newPerDay: 3 } } });
    row = await t.sms(b.phone, 'מה הנוכחות שלי?');
    assert.equal(row.reason, 'limit-new-notice');
    assert.match(t.smsTo(b.phone).at(-1).text, /הגעת למכסת 3 השאלות החדשות להיום/);

    // quiet hours, "hold": the answer is written now and waits in the queue until the quiet hours end
    await t.config({ students: { quiet: { enabled: true, from: nyHm(-60), to: nyHm(60), mode: 'hold' } } });
    const sentBefore = t.smsTo(a.phone).length;
    row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'held');
    assert.equal(t.smsTo(a.phone).length, sentBefore);
    const waiting = (await t.db.query("SELECT * FROM bot_outbox WHERE phone = $1 AND status = 'waiting'", [a.phone])).rows;
    assert.equal(waiting.length, 1);
    assert.ok(new Date(waiting[0].send_after) > new Date(Date.now() + 30 * 60_000), 'waits until the quiet hours end');
    await t.call('POST', '/api/bot/tick', {});
    assert.equal(t.smsTo(a.phone).length, sentBefore, 'not yet');
    await t.db.query("UPDATE bot_outbox SET send_after = now() - interval '1 minute' WHERE id = $1", [waiting[0].id]);
    assert.equal((await t.call('POST', '/api/bot/tick', {})).body.sent, 1);
    assert.match(t.smsTo(a.phone).at(-1).text, /80%/);
    assert.equal((await t.db.query('SELECT outcome FROM bot_log WHERE id = $1', [row.id])).rows[0].outcome, 'answered');
    // "note": answered at once, with the night sentence on the first reply of a session
    await t.db.query("UPDATE bot_log SET at = now() - interval '3 hours' WHERE phone = $1", [a.phone]);
    await t.config({ students: { quiet: { mode: 'note' } } });
    await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.match(t.smsTo(a.phone).at(-1).text, /כבר מאוחר!/);
    // "silent": no answer at all
    await t.config({ students: { quiet: { mode: 'silent' } } });
    const calls = t.calls.length;
    row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'quiet');
    assert.equal(t.calls.length, calls);

    // Shabbat with "hold": the answer waits in the queue; the queue does not send on Shabbat
    await t.config({ students: { quiet: { enabled: false }, shabbat: 'hold' } });
    t.calendar.rest = true;
    await t.db.query("UPDATE bot_log SET at = now() - interval '3 hours' WHERE phone = $1", [a.phone]);
    row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'held');
    assert.equal((await t.call('POST', '/api/bot/tick', {})).body.sent, 0);
    t.calendar.rest = false;

    // a language outside the list: no answer, no model call
    row = await t.sms(a.phone, 'ما هو الحضور');
    assert.equal(row.outcome, 'language');
  } finally { await t.close(); }
});

test('staff channel: the assistant tools with the rabbi\'s own permissions; an action only after the 3-digit code; a correction asks again; topics, switches', async () => {
  const t = await setup();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: { enabled: true, shabbat: 'answer' } });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    const toolUse = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t-${Math.random()}`, name, input }], usage: { input_tokens: 1000, output_tokens: 50 } });
    t.out.staff = [toolUse('find_students', { query: a.last_name }), toolUse('propose_approval', { student_ids: [a.id], reason: 'medical', starts_on: today, ends_on: today }),
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'מכין את האישור.' }], usage: {} }];
    let row = await t.sms(ADMIN_PHONE, `אפשר אישור ל${a.first_name} ${a.last_name} היום? רופא`);
    assert.equal(row.outcome, 'proposal');
    const offered = t.calls.at(-1).tools;
    assert.ok(offered.includes('propose_approval') && offered.includes('find_students'));
    assert.ok(!offered.includes('read_document') && !offered.includes('search_mail'), 'documents never, mail only when switched on');
    const msg = t.smsTo(ADMIN_PHONE).at(-1).text;
    assert.match(msg, /^(בוקר טוב|שלום) /, 'greeting at the start of a conversation');
    assert.match(msg, /מתן אישור/);
    const code = /לאישור נא להשיב (\d{3})/.exec(msg)?.[1];
    assert.ok(code, msg);
    const count = async () => (await t.db.query('SELECT count(*)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1', [a.id])).rows[0].n;
    assert.equal(await count(), 0, 'nothing before the code');

    // a correction with the code: back to the assistant (with the conversation), a new proposal with a new code
    t.out.staff = [toolUse('propose_approval', { student_ids: [a.id], reason: 'home', starts_on: today, ends_on: today }), { stop_reason: 'end_turn', content: [{ type: 'text', text: 'תוקן.' }], usage: {} }];
    row = await t.sms(ADMIN_PHONE, `${code} תשנה לנסיעה הביתה`);
    assert.equal(row.outcome, 'proposal');
    assert.match(t.calls.at(-1).messages.find(m => m.role === 'user' && typeof m.content === 'string' && /תיקון להצעה/.test(m.content))?.content ?? '', /נסיעה הביתה/);
    const code2 = /לאישור נא להשיב (\d{3})/.exec(t.smsTo(ADMIN_PHONE).at(-1).text)[1];
    assert.notEqual(code2, code);
    assert.equal((await t.db.query("SELECT status FROM bot_requests WHERE code = $1 AND requested_by = 'u-admin'", [code])).rows[0].status, 'closed');
    // the new code: done, as the admin
    row = await t.sms(ADMIN_PHONE, code2);
    assert.equal(row.outcome, 'decided');
    assert.match(t.smsTo(ADMIN_PHONE).at(-1).text, /^בוצע: מתן אישור/);
    assert.equal(await count(), 1);
    const made = (await t.db.query('SELECT created_by, reason FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1', [a.id])).rows[0];
    assert.deepEqual([made.created_by, made.reason], ['u-admin', 'home']);
    // the same code again does nothing more
    row = await t.sms(ADMIN_PHONE, code2);
    assert.match(t.smsTo(ADMIN_PHONE).at(-1).text, /כבר/);
    assert.equal(await count(), 1);

    // off-topic: IGNORE → silence
    t.out.staff = [{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'IGNORE' }], usage: {} }];
    const n = t.smsTo(ADMIN_PHONE).length;
    row = await t.sms(ADMIN_PHONE, 'מה מזג האוויר מחר בניו יורק?');
    assert.equal(row.outcome, 'ignored');
    assert.equal(t.smsTo(ADMIN_PHONE).length, n);

    // topics: approvals off → the tool is not offered
    await t.config({ staff: { topics: { approvals: false } } });
    t.out.staff = [{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'אפשר לתת אישור במערכת.' }], usage: {} }];
    await t.sms(ADMIN_PHONE, 'תן אישור לכולם מחר?');
    assert.ok(!t.calls.at(-1).tools.includes('propose_approval'));
    // a staff member switched off → no answer; the channel off → no answer
    await t.config({ staff: { users: { 'u-admin': { enabled: false } } } });
    assert.equal((await t.sms(ADMIN_PHONE, 'מי חסר היום?')).reason, 'staff-off');
    await t.config({ staff: { users: {}, enabled: false } });
    assert.equal((await t.sms(ADMIN_PHONE, 'מי חסר היום?')).outcome, 'closed');
  } finally { await t.close(); }
});

test('simulator: the same path without sending; an action in another staff member\'s name is shown and not saved; a student who asks for an approval is referred', async () => {
  const t = await setup();
  try {
    const [a, b] = t.students;
    await t.config({ students: { enabled: true, shabbat: 'answer', quiet: { enabled: false } }, staff: { enabled: true, shabbat: 'answer' } });
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'open' });
    let r = await t.call('POST', '/api/bot/simulate', { studentId: a.id, text: 'מה הנוכחות שלי?' });
    assert.equal(r.status, 200);
    assert.equal(r.body.outcome, 'answered');
    assert.equal(r.body.sent, 'draft', 'not live and not a test number');
    assert.equal(r.body.channelLabel, 'ערוץ התלמידים');
    r = await t.call('POST', '/api/bot/simulate', { studentId: b.id, text: 'מה הנוכחות שלי?' });
    assert.equal(r.body.outcome, 'outsider');
    assert.equal(r.body.reason, 'אין לתלמיד גישה לבוט');
    // round 22: no requests through the bot; the student is referred to the mashgiach
    t.out.student = () => '<reply>אפשר לפנות למשגיח.</reply><kind>refer</kind><followup>no</followup><lang>he</lang>';
    r = await t.call('POST', '/api/bot/simulate', { studentId: a.id, text: 'אני צריך אישור' });
    assert.equal(r.body.outcome, 'answered');
    assert.equal(r.body.request, undefined);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM bot_requests')).rows[0].n, 0, 'nothing saved in a simulation');
    // as another staff member: the proposal is a preview with ###
    t.out.staff = [{ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x1', name: 'propose_note', input: { student_id: a.id, text: 'שוחחנו' } }], usage: {} }, { stop_reason: 'end_turn', content: [{ type: 'text', text: '.' }], usage: {} }];
    r = await t.call('POST', '/api/bot/simulate', { userId: MASHGIACH.id, text: 'תוסיף הערה' });
    assert.equal(r.body.outcome, 'proposal');
    assert.match(r.body.reply, /###/);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM bot_requests')).rows[0].n, 0);
    assert.equal(t.transports.log.filter(m => m.channel === 'sms').length, 0, 'the simulator never sends');
    // simulations stay out of the counters and are shown in the log only on request
    assert.equal((await t.call('GET', '/api/bot/log')).body.log.length, 0);
    assert.ok((await t.call('GET', '/api/bot/log?sim=1')).body.log.length >= 4);
    // permissions
    assert.equal((await t.call('POST', '/api/bot/simulate', { studentId: a.id, text: 'x' }, MASHGIACH.id)).status, 403);
    assert.equal((await t.call('GET', '/api/bot/config', null, MASHGIACH.id)).status, 403);
  } finally { await t.close(); }
});

test('access: open, block and remove with a log; modes list / filter / all; import by phones and from an Evant group (read only); parents', async () => {
  const t = await setup();
  try {
    const [a, b, c, d, e] = t.students;
    await t.config({ students: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } });
    let list = (await t.call('GET', '/api/bot/access')).body;
    assert.equal(list.mode, 'list');
    assert.equal(list.counts.allowed, 0, 'nobody by default until the list is opened');
    // by phones (pasted), with an unknown number reported
    let r = await t.call('POST', '/api/bot/access/phones', { phones: `${a.phone}\n${b.phone.slice(2)}\n+12125550000` });
    assert.equal(r.body.opened, 2);
    assert.equal(r.body.unmatched.length, 1);
    // from an Evant group (fake connector): read only
    t.groupPhones.push(c.phone, '+12125550001');
    r = await t.call('POST', '/api/bot/access/evant', { groupId: 777 });
    assert.equal(r.status, 200);
    assert.equal(r.body.opened, 1);
    assert.equal((await t.call('POST', '/api/bot/access/evant', { groupId: 778 })).status, 404);
    // block and remove
    await t.call('POST', '/api/bot/access', { ids: [b.id], state: 'blocked' });
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'remove' });
    list = (await t.call('GET', '/api/bot/access')).body;
    const of = id => list.students.find(s => s.id === id);
    assert.equal(of(a.id).allowed, false);
    assert.equal(of(b.id).state, 'blocked');
    assert.equal(of(c.id).source, 'evant');
    const log = (await t.call('GET', '/api/bot/access/log')).body.log;
    assert.deepEqual(log.filter(l => l.studentId).map(l => l.action).sort(), ['block', 'open', 'open', 'open', 'remove']);
    assert.ok(log.some(l => l.action === 'import' && l.detail.groupId === 777));
    // mode "filter": everyone in the group matches (but the blocked one stays blocked)
    await t.config({ students: { access: { mode: 'filter', filter: { op: 'and', rules: [{ field: 'group', cmp: 'in', values: ['friedman'] }] } } } });
    list = (await t.call('GET', '/api/bot/access')).body;
    assert.equal(list.students.find(s => s.id === d.id).allowed, true);
    assert.equal(list.students.find(s => s.id === b.id).allowed, false);
    assert.equal((await t.sms(e.phone, 'מה הנוכחות שלי?')).outcome, 'draft');
    // mode "all"
    await t.config({ students: { access: { mode: 'all', filter: null } } });
    const other = (await t.db.query("SELECT id, phone FROM students WHERE phone IS NOT NULL AND group_id <> 'friedman' AND deleted_at IS NULL ORDER BY id LIMIT 1")).rows[0];
    assert.equal((await t.call('GET', '/api/bot/access')).body.students.find(s => s.id === other.id).allowed, true);
    // parents: off by default (silence), on → answered about the son
    const fam = (await t.db.query('SELECT f.father_phone, sf.student_id FROM families f JOIN student_families sf ON sf.family_id = f.id WHERE f.father_phone IS NOT NULL LIMIT 1')).rows[0];
    if (fam) {
      const dad = intlPhone(fam.father_phone);
      assert.equal((await t.sms(dad, 'מה הנוכחות של הבן שלי?')).reason, 'parents-off');
      await t.config({ students: { parents: true } });
      const row = await t.sms(dad, 'מה הנוכחות של הבן שלי?');
      assert.equal(row.channel, 'students');
      assert.equal(row.who, 'father');
    }
    // permissions
    assert.equal((await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'open' }, MASHGIACH.id)).status, 403);
  } finally { await t.close(); }
});

test('automatic messages: preview, test numbers before going live, placeholders, filter audience, run on time, once, staff audience, feature switch', async () => {
  const t = await setup();
  try {
    const [a, b, c] = t.students;
    await t.config({ testPhones: [a.phone], students: { enabled: true } });
    await t.call('POST', '/api/bot/access', { ids: [a.id, b.id], state: 'open' });
    const body = '{פתיחה}\nהנוכחות שלך השבוע: {נוכחות_שבוע}. שבוע טוב, {שם}!';
    let r = await t.call('POST', '/api/bot/schedules/save', { title: 'סיכום שבועי', body, schedule: { every: 'weekly', days: [0], times: ['20:30'] }, audience: { kind: 'access' } });
    assert.equal(r.status, 200);
    const id = r.body.id;
    assert.ok(r.body.nextRun);
    r = await t.call('POST', '/api/bot/schedules/preview', { id });
    assert.equal(r.body.count, 2);
    assert.equal(r.body.testCount, 1);
    assert.match(r.body.sample[0].text, /^הת׳ /);
    assert.ok(!/\{/.test(r.body.sample[0].text), 'every placeholder is filled');
    // before going live: only the test number gets it; the other is recorded as "test"
    r = await t.call('POST', '/api/bot/schedules/run', { id });
    assert.deepEqual([r.body.matched, r.body.queued, r.body.live], [2, 1, false]);
    assert.equal(t.smsTo(a.phone).length, 1);
    assert.match(t.smsTo(a.phone)[0].text, new RegExp(`שבוע טוב, ${a.first_name.split(' ')[0]}`));
    assert.equal(t.smsTo(b.phone).length, 0);
    const runs = (await t.call('GET', `/api/bot/schedules/runs?id=${id}`)).body;
    assert.deepEqual(runs.items.map(i => i.status).sort(), ['sent', 'test']);
    // live: everyone with access
    await t.config({ students: { live: true } });
    await t.call('POST', '/api/bot/schedules/run', { id });
    assert.equal(t.smsTo(b.phone).length, 1);
    // filter audience, also without bot access (c), and "or"
    r = await t.call('POST', '/api/bot/schedules/preview', { body: 'תזכורת', schedule: { every: 'daily', times: ['08:00'] },
      audience: { kind: 'filter', includeNoAccess: true, filter: { op: 'or', rules: [{ field: 'name', cmp: 'eq', value: c.last_name }, { field: 'name', cmp: 'eq', value: b.last_name }] } } });
    assert.ok(r.body.count >= 2, JSON.stringify(r.body));
    // on time: due → the tick sends it and moves to the next time
    await t.db.query("UPDATE bot_schedules SET next_run = now() - interval '1 minute' WHERE id = $1", [id]);
    const sentBefore = t.smsTo(b.phone).length;
    assert.equal((await t.call('POST', '/api/bot/tick', {})).body.schedules, 1);
    assert.equal(t.smsTo(b.phone).length, sentBefore + 1);
    assert.ok(new Date((await t.db.query('SELECT next_run FROM bot_schedules WHERE id = $1', [id])).rows[0].next_run) > new Date());
    // once: after it runs, it is switched off; a past date is refused
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + 86_400_000));
    r = await t.call('POST', '/api/bot/schedules/save', { title: 'הזמנה', body: 'חדש! אפשר לשאול את הבוט על הנוכחות.', schedule: { every: 'once', date: tomorrow, times: ['10:00'] }, audience: { kind: 'access' } });
    const once = r.body.id;
    assert.equal((await t.call('POST', '/api/bot/schedules/save', { title: 'x', body: 'y', schedule: { every: 'once', date: '2020-01-01', times: ['10:00'] }, audience: { kind: 'access' } })).status, 400);
    await t.db.query("UPDATE bot_schedules SET next_run = now() - interval '1 minute' WHERE id = $1", [once]);
    await t.call('POST', '/api/bot/tick', {});
    const o = (await t.db.query('SELECT enabled, next_run FROM bot_schedules WHERE id = $1', [once])).rows[0];
    assert.deepEqual([o.enabled, o.next_run], [false, null]);
    // staff audience
    await t.config({ staff: { live: true } });
    r = await t.call('POST', '/api/bot/schedules/save', { title: 'לצוות', body: 'שלום {שם}, תזכורת לעבור על הבקשות.', schedule: { every: 'daily', times: ['09:00'] }, audience: { kind: 'staff', userIds: [MASHGIACH.id] } });
    await t.call('POST', '/api/bot/schedules/run', { id: r.body.id });
    assert.match(t.smsTo(MASHGIACH.phone).at(-1).text, /שלום הרב אהרוני/);
    // feature switch off: nothing runs on time
    await t.call('POST', '/api/features', { key: 'bot_schedules', enabled: false });
    await t.db.query("UPDATE bot_schedules SET next_run = now() - interval '1 minute' WHERE id = $1", [id]);
    assert.equal((await t.call('POST', '/api/bot/tick', {})).body.schedules, 0);
    assert.equal((await t.call('GET', '/api/bot/schedules')).body.paused, true);
    // delete cancels what waits
    assert.equal((await t.call('POST', '/api/bot/schedules/delete', { id })).status, 200);
    assert.equal((await t.call('GET', '/api/bot/schedules')).body.schedules.some(s => s.id === id), false);
  } finally { await t.close(); }
});

test('connectors: MCP tools with the right annotations, and the internal assistant gets bot tools only when it may manage settings', async () => {
  const tools = botMcpTools();
  const by = Object.fromEntries(tools.map(x => [x.name, x]));
  for (const name of ['bot_status', 'bot_config_get', 'bot_log', 'bot_access_list', 'bot_schedules_list', 'bot_schedule_preview', 'bot_simulate']) assert.ok(by[name] && !by[name].write, name);
  for (const name of ['bot_config_set', 'bot_access_set', 'bot_access_by_filter', 'bot_schedule_save', 'bot_schedule_run', 'bot_schedule_delete']) assert.equal(by[name].write, true, name);
  assert.equal(by.bot_schedule_delete.destructive, true);
  assert.equal(by.bot_schedule_run.openWorld, true);
  assert.ok(tools.every(x => x.perm === 'settings.manage'));
  const t = await setup();
  try {
    const { botAiTools } = await import('../src/bot-tools.mjs');
    const { loadPrincipal } = await import('../src/store.mjs');
    const admin = await loadPrincipal(t.db, 'u-admin');
    const rabbi = await loadPrincipal(t.db, MASHGIACH.id);
    assert.equal(botAiTools({ me: rabbi, propose: () => null, routes: {} }).length, 0);
    assert.deepEqual(botAiTools({ me: admin, propose: () => null, routes: {} }).map(x => x.name), ['bot_overview', 'bot_simulate', 'propose_bot_access', 'propose_bot_schedule']);
  } finally { await t.close(); }
});

test('review fixes: a code typed in the simulator is never carried out; the queue checks again when it sends; a handled draft is not sent again; no notices or rabbi messages on Shabbat; shared phones; one-time sent by hand', async () => {
  const t = await setup();
  try {
    const [a, b, c] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], students: { enabled: true, live: true, shabbat: 'hold', quiet: { enabled: false } }, staff: { enabled: true, live: true, shabbat: 'answer' } });
    await t.call('POST', '/api/bot/access', { ids: [a.id, b.id, c.id], state: 'open' });
    // a real proposal by SMS, then the same code typed in the simulator: nothing is done, the request stays open
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    t.out.staff = [{ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'p1', name: 'propose_approval', input: { student_ids: [a.id], reason: 'medical', starts_on: today, ends_on: today } }], usage: {} }, { stop_reason: 'end_turn', content: [{ type: 'text', text: '.' }], usage: {} }];
    await t.sms(ADMIN_PHONE, `אישור ל${a.last_name} היום?`);
    const code = /לאישור נא להשיב (\d{3})/.exec(t.smsTo(ADMIN_PHONE).at(-1).text)[1];
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: code });
    assert.equal(sim.body.outcome, 'decided');
    assert.match(sim.body.reply, /סימולציה: לא בוצע דבר/);
    assert.equal((await t.db.query("SELECT status FROM bot_requests WHERE code = $1", [code])).rows[0].status, 'open');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1', [a.id])).rows[0].n, 0);
    // in the simulator even your own proposals are only shown (###)
    t.out.staff = [{ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'p2', name: 'propose_note', input: { student_id: a.id, text: 'שוחחנו' } }], usage: {} }, { stop_reason: 'end_turn', content: [{ type: 'text', text: '.' }], usage: {} }];
    assert.match((await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'תוסיף הערה' })).body.reply, /###/);

    // Shabbat ("hold"): the answer waits (round 22: a request for an approval is only referred to the mashgiach), and no rabbi is messaged
    t.calendar.rest = true;
    t.out.student = () => '<reply>לבקשת אישור אפשר לפנות למשגיח.</reply><kind>refer</kind><followup>no</followup><lang>he</lang>';
    let row = await t.sms(b.phone, 'אפשר אישור?');
    assert.equal(row.outcome, 'held');
    assert.equal(t.smsTo(MASHGIACH.phone).length, 0, 'no message to the mashgiach on Shabbat');
    assert.equal(t.smsTo(b.phone).length, 0, 'the student\'s answer waits');
    // a rate-limit notice on Shabbat is not sent either
    await t.config({ students: { limits: { burst: 2 } } });
    await t.sms(c.phone, 'מה הנוכחות?');
    await t.sms(c.phone, 'ומה השבוע?');
    row = await t.sms(c.phone, 'ומה החודש?');
    assert.equal(row.outcome, 'limited');
    assert.equal(t.smsTo(c.phone).length, 0);
    t.calendar.rest = false;
    // the queue checks again: c was blocked in the meantime → his waiting messages are cancelled
    await t.call('POST', '/api/bot/access', { ids: [c.id], state: 'blocked' });
    await t.db.query("UPDATE bot_outbox SET send_after = now() - interval '1 minute' WHERE status = 'waiting'");
    await t.call('POST', '/api/bot/tick', {});
    assert.equal(t.smsTo(c.phone).length, 0);
    assert.ok((await t.db.query("SELECT count(*)::int AS n FROM bot_outbox WHERE phone = $1 AND status = 'cancelled'", [c.phone])).rows[0].n >= 1);
    assert.equal(t.smsTo(b.phone).length, 1, 'b still gets the held answer after Shabbat');

    // a held reply handled by hand in the messages screen is not sent again by the queue
    await t.config({ students: { quiet: { enabled: true, from: nyHm(-60), to: nyHm(60), mode: 'hold' }, limits: { burst: 50 } } });
    t.out.student = () => '<reply>80%</reply>';
    row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'held');
    assert.equal((await t.call('POST', '/api/bot/draft', { id: Number(row.sms_id), state: 'sent' })).status, 200);
    await t.db.query("UPDATE bot_outbox SET send_after = now() - interval '1 minute' WHERE status = 'waiting'");
    await t.call('POST', '/api/bot/tick', {});
    assert.equal(t.smsTo(a.phone).length, 0, 'sent by hand, not twice');

    // a phone of two students gets no answer
    await t.db.query('UPDATE students SET phone_alt = $1 WHERE id = $2', [b.phone, a.id]);
    const { cacheFor } = await import('../src/cache.mjs');
    cacheFor(t.db).noteWrite?.();
    await t.config({ students: { quiet: { enabled: false } } });
    const shared = await t.call('POST', '/api/bot/simulate', { phone: b.phone, text: 'מה הנוכחות שלי?' });
    assert.equal(shared.body.outcome, 'outsider', JSON.stringify(shared.body));
    assert.equal(shared.body.reason, 'מספר של יותר מתלמיד אחד');

    // a one-time message sent by hand does not go out again on its date; blocked students never get automatic messages
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + 86_400_000));
    const once = (await t.call('POST', '/api/bot/schedules/save', { title: 'פעם אחת', body: 'שלום {שם}', schedule: { every: 'once', date: tomorrow, times: ['10:00'] },
      audience: { kind: 'filter', includeNoAccess: true, filter: { op: 'and', rules: [{ field: 'group', cmp: 'in', values: ['friedman'] }] } } })).body.id;
    const pv = (await t.call('POST', '/api/bot/schedules/preview', { id: once })).body;
    assert.ok(pv.skipped.blocked >= 1, 'c is blocked and skipped even with "also without access"');
    await t.call('POST', '/api/bot/schedules/run', { id: once });
    const o = (await t.db.query('SELECT enabled, next_run FROM bot_schedules WHERE id = $1', [once])).rows[0];
    assert.deepEqual([o.enabled, o.next_run], [false, null]);
  } finally { await t.close(); }
});

test('a student registrar (a user with the same phone, without the assistant) keeps the students\' channel; a staff user without the assistant gets nothing', async () => {
  const t = await setup();
  try {
    const [a] = t.students;
    assert.equal((await t.config({ testPhones: [a.phone], students: { enabled: true, shabbat: 'answer', quiet: { enabled: false } }, staff: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } })).status, 200);
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'open' });
    await t.db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ('u-reg', 'רשם תלמיד', 'reg@example.test', $1, 'registrar', 'x')", [a.phone]);
    await t.db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ('u-reg2', 'רשם אחר', 'reg2@example.test', '+12125550177', 'registrar', 'x')");
    let row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.channel, 'students');
    assert.equal(row.outcome, 'answered');
    assert.equal(row.student_id, a.id);
    row = await t.sms('+12125550177', 'מה שלומך?');
    assert.equal(row.outcome, 'outsider');
    assert.equal(row.reason, 'no-assistant');
    assert.equal(t.smsTo('+12125550177').length, 0);
    const overview = (await t.call('GET', '/api/bot/overview')).body;
    assert.ok(!JSON.stringify(overview).includes('רשם תלמיד'), 'registrars are not listed as staff of the bot');
  } finally { await t.close(); }
});

test('access by unique phone: every active student whose phone is his alone and is an Evant contact; a phone shared with a parent gets nothing; a number that is not an Evant contact gets nothing, also by SMS', async () => {
  const t = await setup();
  try {
    const [a, b, c, d] = t.students;
    t.evantContacts.push(a.phone, b.phone);   // d is not an Evant contact
    const fam = (await t.db.query('SELECT family_id FROM student_families WHERE student_id = $1', [c.id])).rows[0];
    assert.ok(fam, 'the demo student has a family');
    await t.db.query('UPDATE families SET father_phone = $1 WHERE id = $2', [b.phone, fam.family_id]);   // b's phone is also a father's phone
    assert.equal((await t.config({ testPhones: [a.phone, d.phone], students: { enabled: true, shabbat: 'answer', quiet: { enabled: false }, access: { mode: 'unique' } } })).status, 200);

    const list = (await t.call('GET', '/api/bot/access')).body;
    const of = id => list.students.find(s => s.id === id);
    assert.equal(list.mode, 'unique');
    assert.equal(of(a.id).allowed, true);
    assert.equal(of(a.id).source, 'unique');
    assert.equal(of(b.id).why, 'not-unique');
    assert.equal(of(d.id).why, 'not-in-evant');
    assert.ok(list.counts.notUnique >= 1 && list.counts.notInEvant >= 1);
    assert.equal(list.evantContacts.count, 2);

    let row = await t.sms(a.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'answered');
    row = await t.sms(b.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'outsider');
    assert.equal(row.reason, 'not-unique');
    assert.equal(t.smsTo(b.phone).length, 0);
    // d is not an active Evant contact (missing, deleted or blocked there): no answer, also when the message came by SMS (old bot: selfEvantStatus_)
    row = await t.sms(d.phone, 'מה הנוכחות שלי?');
    assert.equal(row.outcome, 'outsider');
    assert.equal(row.reason, 'not-in-evant');
    // a block still wins
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'blocked' });
    row = await t.sms(a.phone, 'ועכשיו?');
    assert.equal(row.outcome, 'blocked');
  } finally { await t.close(); }
});

test('saving a user drops invisible direction marks from the e-mail', async () => {
  const t = await setup();
  try {
    const r = await t.call('POST', '/api/users/save', { id: 'u-ma', displayName: 'הרב אהרוני', role: 'mashgiach', emails: ['‫ma@example.test'], phones: ['+12125550101'], scopeAll: false, scopes: [{ kind: 'group', id: 'friedman' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await t.db.query("SELECT email FROM users WHERE id = 'u-ma'")).rows[0].email, 'ma@example.test');
  } finally { await t.close(); }
});

test('Evant webhook: a message that shows in the Evant conversation only after the quick checks is still stored (checked again in the background); a forged one never is', async () => {
  const { evantHook } = await import('../src/evant-hook.mjs');
  const { setSecret } = await import('../src/secrets.mjs');
  const db = await openMemoryDb();
  await seedDemo(db, { students: 6 });
  try {
    await setSecret(db, cipher, 'evant_webhook', 'k'.repeat(43), null);
    let visible = false;
    const seen = [];
    const sms = { conversation: async () => ({ items: visible ? [{ received: true, message: 'מה מצב הנוכחות?' }] : [] }) };
    const hook = evantHook({ db, cipher, sms, onIncoming: row => seen.push(row), waits: { quick: [0, 20], later: [60, 120, 200] } });
    const post = body => {
      const res = { writeHead(status) { this.status = status; }, end(text) { this.text = text; } };
      return hook.handle({ method: 'POST', headers: {}, [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } }, res, new URL(`http://x/api/evant/hook/${'k'.repeat(43)}`)).then(() => res);
    };
    const s = (await db.query('SELECT phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1')).rows[0];
    setTimeout(() => { visible = true; }, 90);   // Evant lists it only after the quick checks
    const res = await post({ inboxID: 77, userID: 7, phone_number: s.phone, message: 'מה מצב הנוכחות?', date: Math.floor(Date.now() / 1000) });
    assert.equal(res.status, 200);
    assert.equal(res.text, 'ok');
    await waitFor(async () => (await db.query('SELECT 1 AS x FROM sms_incoming WHERE inbox_id = 77')).rows[0]?.x, 'late message stored', 3000);
    assert.equal(seen.length, 1, 'the bot is told once');

    const forged = await post({ inboxID: 78, userID: 7, phone_number: s.phone, message: 'זיוף', date: Math.floor(Date.now() / 1000) });
    assert.equal(forged.status, 200);
    await waitFor(async () => (await db.query("SELECT 1 AS x FROM faults WHERE kind = 'evant' AND details->>'inboxId' = '78'")).rows[0]?.x, 'fault for the forged message', 3000);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM sms_incoming WHERE inbox_id = 78')).rows[0].n, 0);
  } finally { await db.close(); }
});

test('a read-only user with an explicit grant: the assistant is told the grant wins (staff channel prompt too)', async () => {
  const { readonlyGrants } = await import('../src/permissions.mjs');
  assert.deepEqual(readonlyGrants({ role: 'readonly', overrides: new Map([['messages.send', true], ['ai.use', true]]) }), ['שליחת הודעות']);
  assert.deepEqual(readonlyGrants({ role: 'readonly', overrides: new Map() }), []);
  assert.deepEqual(readonlyGrants({ role: 'mashgiach', overrides: new Map() }), [], 'only read-only users get the note');
  const t = await setup();
  try {
    await t.config({ staff: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } });
    await t.db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ('u-ro', 'צופה', 'ro@example.test', '+12125550166', 'readonly', 'x')");
    await t.db.query("INSERT INTO user_permission_overrides VALUES ('u-ro', 'messages.send', true)");
    t.out.staff.push({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'בסדר.' }], usage: {} });
    const r = await t.call('POST', '/api/bot/simulate', { phone: '+12125550166', text: 'תשלח הודעה' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const call = t.calls.at(-1);
    assert.match(call.system, /קריאה בלבד; המנהל התיר לו במפורש: שליחת הודעות/);
    assert.ok(call.tools.includes('propose_message'), 'the message tool is offered');
  } finally { await t.close(); }
});

test('staff channel: a message proposed by the assistant is really sent after the code (the send key is a UUID), and only once', async () => {
  const t = await setup();
  try {
    const [a] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: { enabled: true, shabbat: 'answer', quiet: { enabled: false } } });
    const toolUse = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t-${Math.random()}`, name, input }], usage: { input_tokens: 1000, output_tokens: 50 } });
    t.out.staff = [toolUse('propose_message', { student_id: a.id, channel: 'sms', text: 'נא לגשת מחר בבוקר למשגיח.' }), { stop_reason: 'end_turn', content: [{ type: 'text', text: 'מכין.' }], usage: {} }];
    let row = await t.sms(ADMIN_PHONE, `תשלח ל${a.first_name} ${a.last_name} שיגש מחר למשגיח`);
    assert.equal(row.outcome, 'proposal');
    const code = /לאישור נא להשיב (\d{3})/.exec(t.smsTo(ADMIN_PHONE).at(-1).text)?.[1];
    assert.ok(code, t.smsTo(ADMIN_PHONE).at(-1).text);
    assert.equal(t.smsTo(a.phone, /לגשת מחר/).length, 0, 'nothing before the code');
    row = await t.sms(ADMIN_PHONE, code);
    assert.equal(row.outcome, 'decided');
    assert.match(t.smsTo(ADMIN_PHONE).at(-1).text, /^בוצע/, t.smsTo(ADMIN_PHONE).at(-1).text);
    assert.equal(t.smsTo(a.phone, /לגשת מחר/).length, 1, 'the student got the message');
    row = await t.sms(ADMIN_PHONE, code);
    assert.equal(t.smsTo(a.phone, /לגשת מחר/).length, 1, 'the same code again sends nothing more');
  } finally { await t.close(); }
});
