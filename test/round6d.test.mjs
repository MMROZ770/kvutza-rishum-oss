// סבב 6, חלק רביעי: הבוט. טיוטה לכל הודעה נכנסת, שליחה רק למספרי הבדיקה, ולכל שולח רק הנתונים שמותר לו לדעת.
// סבב 11: שני ערוצים (תלמידים, צוות), ההגדרות ב־/api/bot/config, הבדיקה מהמסך ב־/api/bot/simulate, ותלמיד צריך גישה לבוט.
// שינויים מכוונים: מספר לא מזוהה לא מקבל שום תשובה (כמו בבוט הישן); פעולה של איש צוות מוצעת דרך כלי העוזר, ולא בתגית <action>.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { intlPhone } from '../src/phones.mjs';
import { cleanReply } from '../src/bot.mjs';

const cipher = internalCipher('34'.repeat(32));
const calendar = { restAt: () => false, nextAllowed: t => t };

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const prompts = [];
  const out = { text: 'הנוכחות שלך החודש 80%.' };
  const ai = { configured: true, errorText: () => null,
    run: async ({ system, messages, tools }) => { prompts.push({ system, user: messages.at(-1).content, messages, tools }); return { content: [{ type: 'text', text: out.text }], usage: { input_tokens: 900, output_tokens: 30 } }; } };
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports, ai, botCalendar: calendar }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });
  const config = patch => call('POST', '/api/bot/config', { patch, confirmLive: true });
  return { db, base, call, config, prompts, out, transports, close: async () => { server.close(); await db.close(); } };
}

test('הבוט: כל שולח מקבל רק את הנתונים שלו; מספר לא מזוהה לא מקבל שום תשובה', async () => {
  const t = await setup();
  try {
    const [a, b] = (await t.db.query("SELECT id, last_name, first_name, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 2")).rows;
    await t.config({ students: { enabled: true, quiet: { enabled: false } } });
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'open' });
    const r = await t.call('POST', '/api/bot/simulate', { phone: a.phone, text: 'כמה נוכחות יש לי?' });
    assert.equal(r.status, 200);
    assert.equal(r.body.who, 'student');
    assert.ok(r.body.reply.includes('הנוכחות שלך החודש 80%.'));
    assert.ok(r.body.reply.startsWith('הת׳ '), 'a session opens with the full name of the student');
    const again = await t.call('POST', '/api/bot/simulate', { phone: a.phone, text: 'ומה היום?', history: [{ q: 'כמה נוכחות יש לי?', a: r.body.reply }] });
    assert.ok(!again.body.reply.startsWith('הת׳ '), 'a follow-up has no opening');
    const sent = t.prompts.at(-1);
    assert.deepEqual(sent.tools, [], 'המודל לא מקבל כלים');
    assert.match(sent.user, /<data>[\s\S]*מתחילת השנה[\s\S]*<\/data>/);
    assert.ok(sent.user.includes(a.last_name));
    assert.ok(!sent.user.includes(b.phone) && !sent.user.includes(a.phone), 'מספרי טלפון לא נמסרים למודל');
    assert.match(sent.system, /ענה רק מתוך הנתונים/);
    // מספר שאינו במערכת: אין תשובה, ואין קריאה למודל
    const calls = t.prompts.length;
    const unknown = await t.call('POST', '/api/bot/simulate', { phone: '+12125550000', text: 'מה הנוכחות של ישראל?' });
    assert.equal(unknown.body.who, 'unknown');
    assert.equal(unknown.body.outcome, 'outsider');
    assert.equal(unknown.body.reply, '');
    assert.equal(t.prompts.length, calls);
    // תלמיד בלי גישה: גם הוא לא מקבל תשובה
    assert.equal((await t.call('POST', '/api/bot/simulate', { phone: b.phone, text: 'כמה נוכחות יש לי?' })).body.outcome, 'outsider');
    assert.equal((await t.call('POST', '/api/bot/simulate', { phone: 'x', text: 'a' })).status, 400);
  } finally { await t.close(); }
});

test('הבוט: טיוטה פנימית לכל הודעה נכנסת, ושליחה אוטומטית רק למספר בדיקה', async () => {
  const t = await setup();
  try {
    const students = (await t.db.query("SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 2")).rows;
    await t.call('POST', '/api/bot/access', { ids: students.map(s => s.id), state: 'open' });
    const path = new URL((await t.call('POST', '/api/evant/webhook/new', {})).body.url).pathname;
    const push = (n, phone) => fetch(t.base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inboxID: n, userID: 100 + n, phone_number: phone, message: 'כמה נוכחות יש לי?', date: 1_730_000_000 + n }) });
    const state = async n => (await t.db.query('SELECT draft_state, draft_enc FROM sms_incoming WHERE inbox_id = $1', [n])).rows[0];
    const settle = async n => { for (let i = 0; i < 80; i++) { const s = await state(n); if (s && !['none', 'pending'].includes(s.draft_state)) return s; await new Promise(r => setTimeout(r, 50)); } return state(n); };
    // כבוי: ההודעה נשמרת, בלי טיוטה
    await push(1, students[0].phone);
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await state(1)).draft_state, 'none');
    // פעיל: טיוטה, בלי שליחה
    assert.equal((await t.config({ testPhones: [students[1].phone], students: { enabled: true, quiet: { enabled: false }, instructions: 'שאלות על הפנימייה: להפנות למשרד.' } })).status, 200);
    await push(2, students[0].phone);
    const draft = await settle(2);
    assert.equal(draft.draft_state, 'ready');
    assert.ok(cipher.decrypt(draft.draft_enc).includes('הנוכחות שלך החודש 80%.'));
    assert.equal(t.transports.log.filter(m => m.channel === 'sms').length, 0, 'לתלמיד רגיל הבוט לא שולח');
    assert.match(t.prompts.at(-1).system, /להפנות למשרד/);
    const listed = (await t.call('GET', '/api/sms/incoming')).body.messages.find(m => m.draftState === 'ready');
    assert.ok(listed.draft.includes('הנוכחות שלך החודש 80%.'));
    assert.equal((await t.call('POST', '/api/bot/draft', { id: listed.id, state: 'dismissed' })).status, 200);
    assert.equal((await state(2)).draft_state, 'dismissed');
    // מספר בדיקה: הבוט שולח בעצמו
    await push(3, students[1].phone);
    assert.equal((await settle(3)).draft_state, 'sent');
    const sms = t.transports.log.filter(m => m.channel === 'sms');
    assert.equal(sms.length, 1);
    assert.equal(sms[0].to, intlPhone(students[1].phone));
    assert.ok(sms[0].text.includes('הנוכחות שלך החודש 80%.'));
    const s = (await t.call('GET', '/api/bot/config')).body.config;
    assert.deepEqual(s.testPhones, [intlPhone(students[1].phone)]);
    const ov = (await t.call('GET', '/api/bot/overview')).body;
    assert.equal(ov.students.outcomes.answered.today, 1);
    assert.equal(ov.students.outcomes.draft.today, 1);
  } finally { await t.close(); }
});

test('the bot: an unrelated question gets no answer (IGNORE), and the conversation history reaches the model', async () => {
  const t = await setup();
  try {
    const st = (await t.db.query('SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1')).rows[0];
    await t.config({ students: { enabled: true, quiet: { enabled: false } } });
    await t.call('POST', '/api/bot/access', { ids: [st.id], state: 'open' });
    t.out.text = 'IGNORE';
    const r = await t.call('POST', '/api/bot/simulate', { phone: st.phone, text: 'bake me an apple pie' });
    assert.equal(r.body.outcome, 'ignored');
    assert.equal(r.body.reply, '');
    t.out.text = 'answer';
    await t.call('POST', '/api/bot/simulate', { phone: st.phone, text: 'and today?', history: [{ q: 'how many?', a: '80%' }] });
    assert.equal(t.prompts.at(-1).messages.length, 3, 'two earlier turns and the new question');
  } finally { await t.close(); }
});

test('the bot: only the text inside <reply> goes out; leaked reasoning is never used', async () => {
  const t = await setup();
  try {
    const st = (await t.db.query('SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1')).rows[0];
    await t.config({ students: { enabled: true, quiet: { enabled: false } } });
    await t.call('POST', '/api/bot/access', { ids: [st.id], state: 'open' });
    const history = [{ q: 'hi', a: 'hello' }];
    t.out.text = 'wait, the request is for an approval.\n\nDraft:\n\n<reply>Please contact your mashgiach.</reply>';
    let r = await t.call('POST', '/api/bot/simulate', { phone: st.phone, text: 'what is my attendance?', history });
    assert.equal(r.body.reply, 'Please contact your mashgiach.');
    // reasoning without the tag: nothing of it goes out, only the fixed failure sentence
    t.out.text = 'wait, the request: student asks for approval.\n\nDraft:\n\nPlease contact your mashgiach.';
    r = await t.call('POST', '/api/bot/simulate', { phone: st.phone, text: 'what is my attendance?', history });
    assert.equal(r.body.outcome, 'error');
    assert.doesNotMatch(r.body.reply, /wait|Draft/);
    assert.equal(cleanReply('Your attendance this week is 75%.'), 'Your attendance this week is 75%.');
    assert.equal(cleanReply('IGNORE'), 'IGNORE');
    assert.equal(cleanReply('wait, I should answer'), null);
  } finally { await t.close(); }
});

test('the bot, staff channel: access per channel and per staff member, blocked numbers, and going live needs an explicit confirmation', async () => {
  const t = await setup();
  try {
    const target = (await t.db.query('SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1')).rows[0];
    await t.db.query("UPDATE users SET phone = '+12125550111' WHERE id = 'u-manager'");
    await t.config({ students: { enabled: true, quiet: { enabled: false } }, staff: { enabled: true, users: { 'u-manager': { enabled: true } } } });
    await t.call('POST', '/api/bot/access', { ids: [target.id], state: 'open' });
    const cfg = (await t.call('GET', '/api/bot/config')).body;
    assert.ok(cfg.staffUsers.some(u => u.id === 'u-manager' && u.enabled && u.can.approvals));
    t.out.text = 'אין כרגע בקשות פתוחות.';
    let r = await t.call('POST', '/api/bot/simulate', { phone: '+12125550111', text: 'מה ממתין לי?' });
    assert.equal(r.body.channel, 'staff');
    assert.equal(r.body.outcome, 'answered');
    assert.ok(t.prompts.at(-1).tools.some(x => x.name === 'find_students'), 'the staff channel works with the assistant tools');
    // a staff member switched off, the students channel off, a blocked number
    await t.config({ staff: { users: { 'u-manager': { enabled: false } } } });
    r = await t.call('POST', '/api/bot/simulate', { phone: '+12125550111', text: 'מי חסר היום?' });
    assert.equal(r.body.outcome, 'blocked');
    await t.config({ students: { enabled: false } });
    r = await t.call('POST', '/api/bot/simulate', { phone: target.phone, text: 'כמה נוכחות יש לי?' });
    assert.equal(r.body.outcome, 'closed');
    await t.config({ students: { enabled: true }, blockedPhones: [target.phone] });
    r = await t.call('POST', '/api/bot/simulate', { phone: target.phone, text: 'כמה נוכחות יש לי?' });
    assert.equal(r.body.outcome, 'blocked');
    // going live needs an explicit confirmation
    assert.equal((await t.call('POST', '/api/bot/config', { patch: { students: { live: true } } })).status, 400);
    assert.equal((await t.call('POST', '/api/bot/config', { patch: { students: { live: true } }, confirmLive: true })).status, 200);
    assert.equal((await t.call('GET', '/api/bot/config')).body.config.students.live, true);
  } finally { await t.close(); }
});
