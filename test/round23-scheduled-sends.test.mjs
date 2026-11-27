// Task 4.13, stage 1 (25.11.2026): scheduled sends, the one queue for every channel (src/send-queue.mjs). The send routes take
// sendAt (checked in full without sending, kept, sent at its time through the same route in the name of the one who scheduled it);
// the list, edit, cancel, send now and duplicate routes; Shabbat; the switch to and from daylight saving time; the WhatsApp window;
// the key (a double click schedules once, the message goes once); a permission taken away; a restart in the middle (the queue, and
// a bulk message that goes on from the next recipient: the plan's question 9); a late message; the opt-out by the time of sending
// (the exception of question 2); attachments kept encrypted and emptied after 7 days; the assistant and MCP. Nothing leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { openSeededDb } from './seeded-db.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { createDemoMailService } from '../src/integrations/mail-service.mjs';
import { nyStamp } from '../src/staff-messaging.mjs';
import { parseSendAt, attemptKey, classify, cleanScheduleSettings } from '../src/send-queue.mjs';
import { reconcileInterruptedSends } from '../src/messages.mjs';
import { createMemoryEvant } from '../src/integrations/evant.mjs';

const cipher = internalCipher('5c'.repeat(32));
const MASHGIACH = { id: 'u-ma', email: 'ma@example.test', password: 'mashgiach-pass-1234' };
/** New York wall time `minutes` from now (rounded down to the minute) */
const inMinutes = minutes => nyStamp(new Date(Date.now() + minutes * 60_000));

/** transports that log, and fail on demand: 'fail' = certain (nothing went out), 'uncertain' = maybe went out */
function transportsOf() {
  const t = { log: [], mode: null };
  t.sms = async (phone, text) => {
    if (t.mode === 'fail') throw Object.assign(new Error('הספק לא זמין'), { status: 503 });
    if (t.mode === 'uncertain') throw Object.assign(new Error('החיבור נותק'), { uncertain: true });
    t.log.push({ channel: 'sms', to: phone, text });
    return { simulated: true };
  };
  t.email = async (to, subject, text, opts = {}) => { t.log.push({ channel: 'email', to, subject, text, cc: opts.cc ?? [] }); return { simulated: true }; };
  return t;
}

/** a model that calls the next queued tool once, then answers in text */
function fakeAi() {
  const queue = [];
  return { queue, configured: true, demo: false, errorText: () => 'תקלה',
    async run({ messages }) {
      const last = messages.at(-1);
      if (typeof last.content === 'string' && queue.length) { const next = queue.shift(); return { stop_reason: 'tool_use', usage: {}, content: [{ type: 'tool_use', id: `tu-${queue.length}`, name: next.name, input: next.input }] }; }
      return { stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: 'ממתין לאישורך.' }] };
    } };
}
const events = res => String(res.body).split('\n\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));

async function world({ ai = null, now = null, calendar = null, sms: evant = null, transports: given = null } = {}) {
  const db = await openSeededDb({ students: 24 });
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ($1, 'הרב בדיקה', $2, 'mashgiach', $3)", [MASHGIACH.id, MASHGIACH.email, await hashPassword(MASHGIACH.password)]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman')", [MASHGIACH.id]);
  const transports = given ?? transportsOf();
  const mail = createDemoMailService([]);
  const server = createApp({ db, demo: true, cipher, transports, mail, ...(ai ? { ai } : {}), ...(now ? { now } : {}), ...(calendar ? { botCalendar: calendar } : {}), ...(evant ? { sms: evant } : {}) }).listen(0, '127.0.0.1');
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
  for (const who of ['admin', 'manager', 'registrar']) await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  await call('POST', '/api/login/password', { email: MASHGIACH.email, password: MASHGIACH.password }, 'ma');
  const row = async id => (await db.query('SELECT * FROM scheduled_sends WHERE id = $1', [id])).rows[0];
  /** make a scheduled message due `ago` ago */
  const due = (id, ago = '5 seconds') => db.query(`UPDATE scheduled_sends SET send_at = now() - interval '${ago}' WHERE id = $1`, [id]);
  const tick = (who = 'admin') => call('POST', '/api/scheduled-sends/tick', {}, who);
  const sms = (body, who = 'admin') => call('POST', '/api/sms/reply', { idempotencyKey: randomUUID(), ...body }, who);
  const notices = async () => (await db.query("SELECT user_id, title, body, context FROM reminders WHERE kind = 'notice' ORDER BY id")).rows;
  return { db, server, transports, mail, call, row, due, tick, sms, notices, close: async () => { server.close(); await db.close(); } };
}

test('helpers: New York time across the clock changes, the attempt keys, what a failure means, the settings', () => {
  // spring forward (14.3.2027): 02:30 does not exist; autumn (1.11.2026): 01:30 happens twice. Both refused, never guessed
  assert.throws(() => parseSendAt('2027-03-14T02:30'), e => e.status === 400 && /כפולה או חסרה ביום החלפת השעון/.test(e.message));
  assert.throws(() => parseSendAt('2026-11-01T01:30'), e => e.status === 400);
  assert.equal(parseSendAt('2027-03-14T03:30').toISOString(), '2027-03-14T07:30:00.000Z', 'after the change: EDT (UTC-4)');
  assert.equal(parseSendAt('2027-03-14T01:30').toISOString(), '2027-03-14T06:30:00.000Z', 'before it: EST (UTC-5)');
  assert.equal(parseSendAt('2026-11-01T02:30').toISOString(), '2026-11-01T07:30:00.000Z');
  assert.equal(parseSendAt('2026-11-25T15:00:00Z').toISOString(), '2026-11-25T15:00:00.000Z', 'an instant with a zone is taken as it is');
  assert.throws(() => parseSendAt('מחר בשלוש'), e => e.status === 400 && /YYYY-MM-DDTHH:mm/.test(e.message));
  // every call of the route has its own fixed key, never the scheduling key itself (it cannot meet a key the route already saw)
  const k = randomUUID();
  assert.notEqual(attemptKey(k, 1), k);
  assert.equal(attemptKey(k, 1), attemptKey(k, 1));
  assert.equal(attemptKey(k, 2), attemptKey(k, 2));
  assert.notEqual(attemptKey(k, 2), attemptKey(k, 3));
  assert.match(attemptKey(k, 2), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  // only a certain failure of the provider is tried again; uncertain never; a refusal is final
  assert.equal(classify({ uncertain: true, status: 502 }), 'uncertain');
  assert.equal(classify({ status: 502 }), 'retry');
  assert.equal(classify({ status: 503 }), 'retry');
  assert.equal(classify({ status: 409 }), 'final');
  assert.equal(classify(new Error('db')), 'uncertain', 'an error with no known point is uncertain, to be safe');
  assert.deepEqual(cleanScheduleSettings({}), { lateMinutes: 30, maxDays: 90 });
  assert.deepEqual(cleanScheduleSettings({ lateMinutes: 0, maxDays: 9999 }), { lateMinutes: 30, maxDays: 90 });
});

test('schedule an SMS: checked and kept, nothing sent; the data is fixed now; one key = one message; the list by permission; edit only by its owner; cancel', async () => {
  const t = await world();
  try {
    const key = randomUUID();
    const r = await t.sms({ phone: '+12125550150', text: 'שלום, השיעור מחר', idempotencyKey: key, sendAt: inMinutes(20) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.scheduled, true);
    assert.equal(r.body.channel, 'sms');
    assert.equal(r.body.source, 'screen');
    assert.match(r.body.when, /\(שעון ניו יורק\)$/);
    assert.match(r.body.frozenNote, /^הנמענים, הכתובות והשדות האישיים נלקחו ברגע התזמון: יום .+ בשעה \d\d:\d\d \(שעון ניו יורק\)\.$/);
    assert.match(r.body.notice, /מי שיבקש הסרה עד המועד לא יקבל אותה\. אפשר לערוך ולבטל עד רגע השליחה\./);
    assert.equal(t.transports.log.length, 0, 'nothing is sent when scheduling');
    // a double click: the same key schedules once
    const again = await t.sms({ phone: '+12125550150', text: 'שלום, השיעור מחר', idempotencyKey: key, sendAt: inMinutes(20) });
    assert.equal(again.body.repeated, true);
    assert.equal(again.body.id, r.body.id);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM scheduled_sends')).rows[0].n, 1);
    assert.equal((await t.sms({ phone: '+12125550150', text: 'אחר', idempotencyKey: key, sendAt: inMinutes(20) }, 'manager')).status, 409, 'the key of someone else');
    // checked in full now: a bad number, the past, too far ahead (90 days), a time that is not a time
    assert.equal((await t.sms({ phone: '123', text: 'x', sendAt: inMinutes(20) })).status, 400);
    assert.match((await t.sms({ phone: '+12125550150', text: 'x', sendAt: inMinutes(-5) })).body.error, /כבר עבר או קרוב מדי/);
    assert.match((await t.sms({ phone: '+12125550150', text: 'x', sendAt: nyStamp(new Date(Date.now() + 95 * 86_400_000)) })).body.error, /עד 90 ימים קדימה/);
    assert.equal((await t.sms({ phone: '+12125550150', text: 'x', sendAt: 'מחר' })).status, 400);
    // who sees it: its owner; the admin and the manager everyone's; a mashgiach only his; the registrar nothing
    const mine = (await t.call('GET', '/api/scheduled-sends')).body;
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0].mine, true);
    assert.equal(mine.timeZone, 'America/New_York');
    assert.equal((await t.call('GET', '/api/scheduled-sends', null, 'manager')).body.items.length, 1, 'the manager sees everyone\'s');
    assert.equal((await t.call('GET', '/api/scheduled-sends?scope=mine', null, 'manager')).body.items.length, 0);
    assert.equal((await t.call('GET', '/api/scheduled-sends', null, 'ma')).body.items.length, 0, 'a mashgiach sees only his own');
    assert.equal((await t.call('GET', '/api/scheduled-sends', null, 'registrar')).status, 403);
    assert.equal((await t.sms({ phone: '+12125550150', text: 'x', sendAt: inMinutes(20) }, 'registrar')).status, 403, 'the registrar does not schedule');
    assert.equal((await t.call('GET', `/api/scheduled-sends/item?id=${r.body.id}`, null, 'ma')).status, 404);
    // edit: only the one who scheduled it (it goes in his name); the manager may cancel, not edit
    const edit = await t.call('POST', '/api/scheduled-sends/update', { id: r.body.id, body: { phone: '+12125550150', text: 'נוסח מתוקן' } }, 'manager');
    assert.equal(edit.status, 403);
    assert.match(edit.body.error, /רק מי שתזמן/);
    const ok = await t.call('POST', '/api/scheduled-sends/update', { id: r.body.id, sendAt: inMinutes(40), body: { phone: '+12125550150', text: 'נוסח מתוקן' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.edited, true);
    assert.equal(ok.body.preview, 'נוסח מתוקן');
    assert.ok(new Date(ok.body.frozenAt) >= new Date(r.body.frozenAt), 'the data is taken again at the edit');
    const item = (await t.call('GET', `/api/scheduled-sends/item?id=${r.body.id}`)).body;
    assert.equal(item.request.route, 'POST /api/sms/reply');
    assert.equal(item.request.body.text, 'נוסח מתוקן');
    assert.equal(item.request.body.sendAt, undefined);
    // cancel: the manager may; then nothing goes out
    assert.equal((await t.call('POST', '/api/scheduled-sends/cancel', { id: r.body.id }, 'manager')).status, 200);
    assert.equal((await t.call('POST', '/api/scheduled-sends/cancel', { id: r.body.id })).body.repeated, true);
    await t.due(r.body.id);
    await t.tick();
    assert.equal(t.transports.log.length, 0, 'a cancelled message is never sent');
    assert.equal((await t.call('POST', '/api/scheduled-sends/update', { id: r.body.id, sendAt: inMinutes(50) })).status, 409, 'a cancelled message is not edited');
    const audit = (await t.db.query("SELECT action FROM audit_log WHERE action LIKE 'message.schedule%' ORDER BY id")).rows.map(x => x.action);
    assert.deepEqual(audit, ['message.schedule', 'message.schedule_edit', 'message.schedule_cancel']);
  } finally { await t.close(); }
});

test('at its time: sent once through the same route and key (two ticks at once send once); Shabbat does not hold it; send now; duplicate', async () => {
  const calendar = { rest: false, restAt: () => calendar.rest, nextAllowed: x => new Date(new Date(x).getTime() + 26 * 3_600_000) };
  const t = await world({ calendar });
  try {
    calendar.rest = true;
    const key = randomUUID();
    const r = await t.sms({ phone: '+12125550151', text: 'גוט שבת', idempotencyKey: key, sendAt: inMinutes(30) });
    assert.equal(r.status, 200);
    assert.match(r.body.shabbat.note, /המועד בשבת קודש או ביום טוב\. ההודעה תישלח בשבת, כפי שבחרת\./);
    assert.ok(r.body.shabbat.afterNy, 'and the time after Shabbat, for the button "להעביר למוצאי שבת"');
    await t.due(r.body.id);
    const [a, b] = await Promise.all([t.tick(), t.tick()]);
    assert.equal(a.body.sent + b.body.sent, 1, 'taken once');
    assert.deepEqual(t.transports.log.map(x => x.text), ['גוט שבת'], 'sent on Shabbat, as it was scheduled (the user\'s decision)');
    const sent = await t.row(r.body.id);
    assert.equal(sent.status, 'sent');
    assert.ok(sent.message_ref);
    assert.equal((await t.db.query('SELECT id FROM messages WHERE idempotency_key = $1', [attemptKey(key, 1)])).rows[0].id, sent.message_ref, 'the fixed key of this call in the send route');
    await t.tick();
    assert.equal(t.transports.log.length, 1);
    assert.equal((await t.call('POST', '/api/scheduled-sends/send-now', { id: r.body.id })).status, 409, 'sent already');
    calendar.rest = false;
    // send now, by the admin, of a message of the mashgiach: in the mashgiach's name
    const m = await t.sms({ phone: '+12125550152', text: 'עכשיו במקום אחר כך', sendAt: inMinutes(60) }, 'ma');
    const now = await t.call('POST', '/api/scheduled-sends/send-now', { id: m.body.id });
    assert.equal(now.status, 200, JSON.stringify(now.body));
    assert.equal(now.body.ok, true);
    assert.equal(now.body.item.status, 'sent');
    assert.equal((await t.db.query('SELECT created_by FROM messages WHERE id = $1', [now.body.item.messageRef])).rows[0].created_by, MASHGIACH.id);
    // duplicate: a new message of the one who asks, for the time he gives; the original does not change
    const dup = await t.call('POST', '/api/scheduled-sends/duplicate', { id: r.body.id, idempotencyKey: randomUUID() }, 'manager');
    assert.equal(dup.status, 400, 'the original time is gone: asks for a time');
    assert.match(dup.body.error, /לאיזה תאריך ושעה/);
    const same = await t.call('POST', '/api/scheduled-sends/duplicate', { id: m.body.id, idempotencyKey: randomUUID() }, 'manager');
    assert.equal(same.status, 200, 'its time is still ahead: the same time');
    assert.equal(same.body.sendAt, (await t.row(m.body.id)).send_at.toISOString());
    const dup2 = await t.call('POST', '/api/scheduled-sends/duplicate', { id: m.body.id, sendAt: inMinutes(90), idempotencyKey: randomUUID() }, 'manager');
    assert.equal(dup2.status, 200, JSON.stringify(dup2.body));
    assert.equal(dup2.body.by, 'u-manager');
    assert.equal(dup2.body.preview, 'עכשיו במקום אחר כך');
    assert.equal((await t.row(m.body.id)).status, 'sent', 'the original does not change');
  } finally { await t.close(); }
});

test('a bulk message: the recipients, addresses and personal fields as they were when scheduled; who asked to stop or is unreliable by then is skipped, per recipient', async () => {
  const t = await world();
  try {
    const choices = { s002: { smsStudent: true }, s004: { emailParents: true }, s003: { waStudent: true } };
    const body = { body: 'שלום {שם פרטי}', subject: 'עדכון', choices, whatsapp: { template: 'hodaa_klalit', language: 'he', params: ['{שם פרטי}', 'הודעה'] }, idempotencyKey: randomUUID(), sendAt: inMinutes(15) };
    const r = await t.call('POST', '/api/messages/send', body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.channel, 'bulk');
    assert.equal(r.body.recipients, 3);
    assert.deepEqual([...r.body.studentIds].sort(), ['s002', 's003', 's004']);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM messages')).rows[0].n, 0, 'no message yet');
    const stored = await t.row(r.body.id);
    assert.equal(stored.plan.recipients.length, 3);
    assert.ok(!('sendAt' in stored.body) && !('idempotencyKey' in stored.body));
    // after scheduling: the first name and the phone change on the card, s003 writes "הסר" in WhatsApp, s004's father's mailbox is full
    const first = (await t.db.query("SELECT first_name FROM students WHERE id = 's002'")).rows[0].first_name;
    await t.db.query("UPDATE students SET first_name = 'שם חדש', phone = '9295559999' WHERE id = 's002'");
    await t.db.query("INSERT INTO wa_optouts (phone, source) VALUES ('+19295551002', 'message')");
    await t.db.query("INSERT INTO mail_unreliable (address, reason) VALUES ('parent3@example.test', 'mailbox_full')");
    await t.due(r.body.id);
    assert.equal((await t.tick()).body.sent, 1);
    const msg = (await t.db.query('SELECT * FROM messages WHERE scheduled_send_id = $1', [r.body.id])).rows[0];
    assert.ok(msg, 'the message is linked to its schedule ("נשלחה בתזמון")');
    const recips = (await t.db.query('SELECT student_id, channel, address, status, error, body FROM message_recipients WHERE message_id = $1 ORDER BY student_id', [msg.id])).rows;
    assert.deepEqual(recips.map(x => [x.student_id, x.channel, x.status]), [['s002', 'sms', 'sent'], ['s003', 'whatsapp', 'skipped'], ['s004', 'email', 'skipped']]);
    assert.equal(recips[0].address, '9295551001', 'the phone of the moment it was scheduled');
    assert.equal(recips[0].body, `שלום ${first}`, 'the personal field of that moment');
    assert.deepEqual(t.transports.log, [{ channel: 'sms', to: '9295551001', text: `שלום ${first}` }]);
    assert.match(recips[1].error, /ביקש להפסיק לקבל הודעות בוואטסאפ/);
    assert.match(recips[2].error, /לא אמינה/);
    const done = await t.row(r.body.id);
    assert.equal(done.status, 'sent');
    assert.equal(done.result.skipped.length, 2, 'written on the scheduled message, per recipient');
    assert.ok((await t.notices()).some(n => n.user_id === 'u-admin' && /חלק מהנמענים לא קיבלו/.test(n.title) && n.context.path === `/sms?tab=scheduled&id=${r.body.id}`));
    const listed = (await t.call('GET', '/api/messages')).body.messages.find(m => m.id === msg.id);
    assert.equal(Number(listed.scheduled_send_id), r.body.id);
    // everyone skipped: not sent, and its owner is told
    const all = await t.call('POST', '/api/messages/send', { body: 'רק להם', choices: { s003: { waStudent: true } }, whatsapp: { template: 'hodaa_klalit', language: 'he', params: ['א', 'ב'] }, idempotencyKey: randomUUID(), sendAt: inMinutes(15) });
    await t.due(all.body.id);
    await t.tick();
    const failed = await t.row(all.body.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.result.code, 'E_ALL_SKIPPED');
  } finally { await t.close(); }
});

test('WhatsApp: free text only if the 24-hour window is open at the time; otherwise E_WA_WINDOW with what to do; "הסר" by then: not sent, written', async () => {
  const t = await world();
  try {
    const phone = '+12125550160';
    await t.db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, at) VALUES ('in-1', 'in', $1, 'text', $2, now() - interval '23 hours')", [phone, cipher.encrypt('שלום')]);
    const wa = (body, who = 'admin') => t.call('POST', '/api/wa/send', { idempotencyKey: randomUUID(), ...body }, who);
    const open = await wa({ phone, text: 'בעוד חצי שעה', sendAt: inMinutes(30) });
    assert.equal(open.status, 200, JSON.stringify(open.body));
    assert.equal(open.body.window.openAtSendTime, true);
    const closed = await wa({ phone, text: 'בעוד שעתיים', sendAt: inMinutes(120) });
    assert.equal(closed.status, 409);
    assert.equal(closed.body.code, 'E_WA_WINDOW');
    assert.ok(closed.body.windowClosesAt);
    assert.deepEqual(closed.body.suggest, ['template', 'sms', 'earlier']);
    const never = await wa({ phone: '+12125550161', text: 'שלום', sendAt: inMinutes(30) });
    assert.equal(never.body.code, 'E_WA_WINDOW');
    assert.deepEqual(never.body.suggest, ['template', 'sms']);
    assert.equal((await wa({ phone, template: 'hodaa_klalit', params: ['א', 'ב'], sendAt: inMinutes(120) })).status, 200, 'a template is never limited by the window');
    // at its time: sent as free text (the window only grows)
    await t.due(open.body.id);
    await t.tick();
    assert.equal((await t.row(open.body.id)).status, 'sent');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM wa_messages WHERE direction = 'out' AND phone = $1 AND kind = 'text' AND status = 'sent'", [phone])).rows[0].n, 1);
    // the opt-out by the time of sending (the exception of the plan's question 2)
    const later = await wa({ phone: '+12125550162', template: 'hodaa_klalit', params: ['א', 'ב'], sendAt: inMinutes(60) });
    await t.db.query("INSERT INTO wa_optouts (phone, source) VALUES ('+12125550162', 'message')");
    await t.due(later.body.id);
    await t.tick();
    const r = await t.row(later.body.id);
    assert.equal(r.status, 'failed');
    assert.equal(r.result.code, 'E_OPTED_OUT');
    assert.equal(r.result.skipped[0].to, '+12125550162');
    assert.ok((await t.notices()).some(n => /לא נשלחה/.test(n.title) && /הסר/.test(n.body)));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM wa_messages WHERE phone = '+12125550162'")).rows[0].n, 0, 'nothing went to him');
  } finally { await t.close(); }
});

test('a permission taken away by the time of sending: not sent; its owner and the admins are told; the readonly and registrar never see the queue', async () => {
  const t = await world();
  try {
    const r = await t.sms({ phone: '+12125550170', text: 'מהרב', sendAt: inMinutes(30) }, 'ma');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'messages.send', false)", [MASHGIACH.id]);
    await t.due(r.body.id);
    await t.tick();
    const row = await t.row(r.body.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.result.code, 'E_SCHED_PERMISSION');
    assert.equal(t.transports.log.length, 0);
    const told = (await t.notices()).filter(n => n.title === 'הודעה מתוזמנת לא נשלחה').map(n => n.user_id).sort();
    assert.deepEqual(told, ['u-admin', 'u-ma']);
    assert.ok((await t.db.query("SELECT 1 FROM faults WHERE details->>'code' = 'E_SCHED_PERMISSION'")).rows.length);
  } finally { await t.close(); }
});

test('late: more than 30 minutes (the setting) after its time it is not sent, and its owner is told; send now still sends it; the setting changes it', async () => {
  const t = await world();
  try {
    const late = await t.sms({ phone: '+12125550180', text: 'מאוחר', sendAt: inMinutes(30) });
    const soon = await t.sms({ phone: '+12125550181', text: 'קצת באיחור', sendAt: inMinutes(30) });
    await t.due(late.body.id, '45 minutes');
    await t.due(soon.body.id, '10 minutes');
    await t.tick();
    assert.equal((await t.row(late.body.id)).status, 'late');
    assert.equal((await t.row(late.body.id)).result.code, 'E_SCHED_LATE');
    assert.equal((await t.row(soon.body.id)).status, 'sent', 'a small delay is sent');
    assert.deepEqual(t.transports.log.map(x => x.text), ['קצת באיחור']);
    assert.ok((await t.notices()).some(n => n.title === 'הודעה מתוזמנת לא נשלחה בזמן' && /אפשר לשלוח עכשיו או לבטל/.test(n.body)));
    const item = (await t.call('GET', `/api/scheduled-sends/item?id=${late.body.id}`)).body.item;
    assert.equal(item.canSendNow, true);
    assert.equal(item.canEdit, false);
    assert.equal((await t.call('POST', '/api/scheduled-sends/send-now', { id: late.body.id }, 'manager')).body.item.status, 'sent');
    assert.deepEqual(t.transports.log.map(x => x.text), ['קצת באיחור', 'מאוחר']);
    // the settings: the manager reads them, the admin saves; 60 minutes: 45 minutes late is sent
    assert.deepEqual((await t.call('GET', '/api/scheduled-sends/settings', null, 'ma')).body.lateMinutes, 30);
    assert.equal((await t.call('POST', '/api/scheduled-sends/settings', { lateMinutes: 60 }, 'ma')).status, 403);
    assert.equal((await t.call('POST', '/api/scheduled-sends/settings', { lateMinutes: 5000 })).status, 400);
    assert.equal((await t.call('POST', '/api/scheduled-sends/settings', { lateMinutes: 60, maxDays: 120 })).body.lateMinutes, 60);
    const again = await t.sms({ phone: '+12125550182', text: 'עוד אחד', sendAt: inMinutes(30) });
    await t.due(again.body.id, '45 minutes');
    await t.tick();
    assert.equal((await t.row(again.body.id)).status, 'sent');
    assert.equal((await t.sms({ phone: '+12125550183', text: 'רחוק', sendAt: nyStamp(new Date(Date.now() + 100 * 86_400_000)) })).status, 200, '120 days ahead now');
  } finally { await t.close(); }
});

test('a failure: certain → tried again after 1, 5, 15 minutes with its own key, then failed; uncertain → never sent again by itself', async () => {
  const t = await world();
  try {
    t.transports.mode = 'fail';
    const r = await t.sms({ phone: '+12125550190', text: 'ניסיון', sendAt: inMinutes(30) });
    await t.due(r.body.id);
    await t.tick();
    let row = await t.row(r.body.id);
    assert.equal(row.status, 'scheduled', 'back to the queue');
    assert.equal(row.attempts, 1);
    const wait = new Date(row.next_attempt_at).getTime() - Date.now();
    assert.ok(wait > 30_000 && wait <= 61_000, `a minute later (${wait})`);
    assert.match(row.error, /ניסיון 1 נכשל \(שום דבר לא יצא\)/);
    const retry = () => t.db.query("UPDATE scheduled_sends SET next_attempt_at = now() - interval '1 second' WHERE id = $1", [r.body.id]);
    await retry(); await t.tick();
    row = await t.row(r.body.id);
    assert.equal(row.attempts, 2);
    assert.ok(new Date(row.next_attempt_at).getTime() - Date.now() > 4 * 60_000, 'then 5 minutes');
    t.transports.mode = null;
    await retry(); await t.tick();
    row = await t.row(r.body.id);
    assert.equal(row.status, 'sent');
    assert.deepEqual(t.transports.log.map(x => x.text), ['ניסיון']);
    assert.equal(row.send_seq, 3);
    assert.ok((await t.db.query('SELECT 1 FROM messages WHERE idempotency_key = $1', [attemptKey(row.idempotency_key, 3)])).rows.length, 'the third attempt went with its own key');
    // all the attempts fail: failed, its owner told, a fault with its code
    t.transports.mode = 'fail';
    const f = await t.sms({ phone: '+12125550191', text: 'לא יעבור', sendAt: inMinutes(30) });
    await t.due(f.body.id);
    for (let i = 0; i < 4; i++) { await t.db.query("UPDATE scheduled_sends SET next_attempt_at = now() - interval '1 second' WHERE id = $1 AND status = 'scheduled'", [f.body.id]); await t.tick(); }
    row = await t.row(f.body.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 4);
    assert.equal(row.result.code, 'E_SCHED_FAILED');
    // uncertain: never again by itself, and not by "send now" either
    t.transports.mode = 'uncertain';
    const u = await t.sms({ phone: '+12125550192', text: 'אולי יצא', sendAt: inMinutes(30) });
    await t.due(u.body.id);
    await t.tick();
    assert.equal((await t.row(u.body.id)).status, 'uncertain');
    t.transports.mode = null;
    await t.tick();
    assert.equal((await t.call('POST', '/api/scheduled-sends/send-now', { id: u.body.id })).status, 409);
    assert.ok(!t.transports.log.some(x => x.text === 'אולי יצא'));
  } finally { await t.close(); }
});

test('a restart in the middle: a message taken and not started goes back; started with no record of its key goes back; started with a record: uncertain', async () => {
  const t = await world();
  try {
    const a = await t.sms({ phone: '+12125550200', text: 'נתפסה ולא התחילה', sendAt: inMinutes(30) });
    const b = await t.sms({ phone: '+12125550201', text: 'התחילה בלי רישום', sendAt: inMinutes(30) });
    const c = await t.sms({ phone: '+12125550202', text: 'התחילה עם רישום', sendAt: inMinutes(30) });
    for (const x of [a, b, c]) await t.due(x.body.id);
    // as a server that stopped: taken three minutes ago; b and c had called their route
    await t.db.query("UPDATE scheduled_sends SET status = 'sending', attempts = 1, send_seq = 1, claimed_at = now() - interval '3 minutes', started_at = NULL WHERE id = $1", [a.body.id]);
    await t.db.query("UPDATE scheduled_sends SET status = 'sending', attempts = 1, send_seq = 1, claimed_at = now() - interval '3 minutes', started_at = now() - interval '3 minutes' WHERE id = ANY($1::bigint[])", [[b.body.id, c.body.id]]);
    const ck = attemptKey((await t.row(c.body.id)).idempotency_key, 1);
    await t.db.query("INSERT INTO messages (id, body, kind, filters, created_by, status, idempotency_key) VALUES ('m-cut', 'התחילה עם רישום', 'message', '{}', 'u-admin', 'done', $1)", [ck]);
    await t.tick();
    assert.equal((await t.row(a.body.id)).status, 'sent');
    assert.equal((await t.row(a.body.id)).send_seq, 1, 'back with the same call number: its key was never used');
    assert.equal((await t.row(b.body.id)).status, 'sent');
    const cut = await t.row(c.body.id);
    assert.equal(cut.status, 'uncertain');
    assert.equal(cut.result.code, 'E_SCHED_UNCERTAIN');
    assert.deepEqual(t.transports.log.map(x => x.text).sort(), ['התחילה בלי רישום', 'נתפסה ולא התחילה'].sort());
    // a server that is stopping (SIGTERM) takes nothing new
    const d = await t.sms({ phone: '+12125550203', text: 'אחרי העצירה', sendAt: inMinutes(30) });
    await t.due(d.body.id);
    t.server.stopClaiming();
    assert.equal((await t.tick()).body.sent, 0);
    assert.equal((await t.row(d.body.id)).status, 'scheduled', 'left for the next server');
  } finally { await t.close(); }
});

test('a bulk message cut by a restart (the plan\'s question 9): only the recipient being sent is uncertain; the others go on from the next one, once', async () => {
  const t = await world();
  try {
    await t.db.query("INSERT INTO messages (id, body, kind, filters, created_by, status, resumable) VALUES ('m-big', 'הודעה לרבים', 'message', '{}', 'u-admin', 'sending', true)");
    // a message from before 058 (not resumable): what was not marked is uncertain, as before; never sent again by itself
    await t.db.query("INSERT INTO messages (id, body, kind, filters, created_by, status) VALUES ('m-old', 'ישנה', 'message', '{}', 'u-admin', 'sending')");
    await t.db.query("INSERT INTO message_recipients (message_id, student_id, channel, audience, address, body) VALUES ('m-old', 's002', 'sms', 'student', '9295553000', 'ישנה')");
    const ids = ['s002', 's003', 's004', 's005', 's007', 's008', 's009', 's010'];
    for (const [i, sid] of ids.entries()) {
      await t.db.query("INSERT INTO message_recipients (message_id, student_id, channel, audience, address, body, status) VALUES ('m-big', $1, 'sms', 'student', $2, $3, $4)",
        [sid, `92955520${String(i).padStart(2, '0')}`, `נמען ${i}`, i === 0 ? 'sent' : i === 1 ? 'sending' : 'queued']);
    }
    await reconcileInterruptedSends(t.db);
    const st = async () => Object.fromEntries((await t.db.query("SELECT body, status FROM message_recipients WHERE message_id = 'm-big'")).rows.map(r => [r.body, r.status]));
    assert.equal((await st())['נמען 1'], 'uncertain', 'the one in the middle of its send');
    assert.equal((await st())['נמען 2'], 'queued', 'the others wait to go on');
    assert.equal((await t.db.query("SELECT status FROM messages WHERE id = 'm-big'")).rows[0].status, 'sending');
    assert.equal((await t.db.query("SELECT status FROM message_recipients WHERE message_id = 'm-old'")).rows[0].status, 'uncertain');
    assert.equal((await t.db.query("SELECT status FROM messages WHERE id = 'm-old'")).rows[0].status, 'done');
    // two servers at once (a deploy): each recipient is taken once
    await Promise.all([t.server.runJob('resumeSends'), t.server.runJob('resumeSends')]);
    assert.deepEqual(t.transports.log.map(x => x.text).sort(), ['נמען 2', 'נמען 3', 'נמען 4', 'נמען 5', 'נמען 6', 'נמען 7']);
    assert.equal((await st())['נמען 1'], 'uncertain', 'never sent again by itself');
    assert.equal((await t.db.query("SELECT status FROM messages WHERE id = 'm-big'")).rows[0].status, 'done');
    // a regular bulk message now marks each recipient "sending" just before it is sent, and ends done
    const r = await t.call('POST', '/api/messages/send', { body: 'שלום', choices: { s002: { smsStudent: true }, s003: { smsStudent: true } }, idempotencyKey: randomUUID() });
    assert.equal(r.body.sent, 2);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM message_recipients WHERE message_id = $1 AND status = 'sent'", [r.body.id])).rows[0].n, 2);
  } finally { await t.close(); }
});

test('an e-mail with an attachment: kept encrypted until sent, sent as it was, the temporary copy emptied 7 days after (the name stays); an edit of the time keeps it', async () => {
  const t = await world();
  try {
    const secret = 'תוכן סודי של הקובץ';
    const dataUrl = `data:text/plain;base64,${Buffer.from(secret).toString('base64')}`;
    const mail = sendAt => t.call('POST', '/api/mail/send', { to: ['parent9@example.test'], subject: 'מצורף', text: 'שלום, מצורף קובץ', attachments: [{ name: 'קובץ.txt', dataUrl }], idempotencyKey: randomUUID(), sendAt });
    const r = await mail(inMinutes(30));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.channel, 'email');
    const stored = await t.row(r.body.id);
    assert.ok(!JSON.stringify(stored.body).includes('base64'), 'the request keeps a reference, not the file');
    assert.equal(stored.body.attachments[0].name, 'קובץ.txt');
    const file = (await t.db.query('SELECT * FROM scheduled_send_files WHERE scheduled_send_id = $1', [r.body.id])).rows[0];
    assert.equal(file.size, Buffer.byteLength(secret));
    assert.ok(file.content_enc && !Buffer.from(file.content_enc).includes(Buffer.from(secret)), 'encrypted');
    assert.equal(cipher.decryptBytes(file.content_enc).toString(), secret);
    // the time changes: the same stored copy
    assert.equal((await t.call('POST', '/api/scheduled-sends/update', { id: r.body.id, sendAt: inMinutes(45) })).status, 200);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM scheduled_send_files WHERE scheduled_send_id = $1', [r.body.id])).rows[0].n, 1);
    await t.due(r.body.id);
    await t.tick();
    assert.equal((await t.row(r.body.id)).status, 'sent');
    const out = t.mail.sent.at(-1);
    assert.deepEqual(out.to, ['parent9@example.test']);
    assert.equal(out.attachments[0].name, 'קובץ.txt');
    assert.equal(out.attachments[0].bytes.toString(), secret, 'sent as it was');
    // a cancelled one, 6 days ago: kept; the sent one, 8 days ago: emptied
    const c = await mail(inMinutes(30));
    await t.call('POST', '/api/scheduled-sends/cancel', { id: c.body.id });
    await t.db.query("UPDATE scheduled_sends SET finished_at = now() - interval '8 days' WHERE id = $1", [r.body.id]);
    await t.db.query("UPDATE scheduled_sends SET finished_at = now() - interval '6 days' WHERE id = $1", [c.body.id]);
    assert.equal(await t.server.runJob('purgeScheduledFiles'), 1);
    const after = (await t.db.query('SELECT scheduled_send_id, name, content_enc, purged_at FROM scheduled_send_files ORDER BY id')).rows;
    assert.equal(after[0].content_enc, null);
    assert.ok(after[0].purged_at);
    assert.equal(after[0].name, 'קובץ.txt', 'the name stays');
    assert.ok(after[1].content_enc, 'the cancelled one is kept until its 7 days');
    assert.equal((await t.call('GET', `/api/scheduled-sends/item?id=${r.body.id}`)).body.files[0].kept, false);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM scheduled_sends')).rows[0].n, 2, 'the rows stay');
  } finally { await t.close(); }
});

test('the assistant: a message with a time is a card that says when; approved, it is scheduled (source ai); a past time asks for a day; list and cancel by card', async () => {
  const ai = fakeAi();
  const t = await world({ ai });
  try {
    const ask = async (name, input, message = 'תתזמן לו') => { ai.queue.push({ name, input }); return events(await t.call('POST', '/api/ai/chat', { message })); };
    const ev = await ask('propose_message', { student_id: 's002', channel: 'sms', recipient: 'student', text: 'מחר בשלוש יש מבחן', send_at: inMinutes(24 * 60) });
    const card = ev.find(e => e.type === 'action')?.action;
    assert.ok(card, JSON.stringify(ev.filter(e => e.type !== 'text')).slice(0, 400));
    assert.equal(card.title, 'תזמון: סמס');
    assert.equal(card.confirm, 'מאשר ומתזמן');
    assert.match(card.fields.find(([k]) => k === 'מתי')[1], /\(שעון ניו יורק\)$/);
    const ok = await t.call('POST', '/api/ai/action', { id: card.id, approve: true, text: card.text });
    assert.equal(ok.body.status, 'done', JSON.stringify(ok.body));
    assert.match(ok.body.result, /^ההודעה תוזמנה ל/);
    const row = (await t.db.query('SELECT * FROM scheduled_sends')).rows[0];
    assert.equal(row.source, 'ai');
    assert.equal(row.channel, 'sms');
    assert.equal(t.transports.log.length, 0);
    // a time that passed: no card (the tool asks for a day)
    const past = await ask('propose_message', { student_id: 's002', channel: 'sms', text: 'x', send_at: inMinutes(-60) });
    assert.ok(!past.some(e => e.type === 'action'));
    // the list, and a cancel card
    const list = await ask('scheduled_messages', {}, 'מה מתוזמן?');
    assert.ok(list.some(e => e.type === 'tool' && e.name === 'scheduled_messages'));
    const cancel = (await ask('propose_scheduled_cancel', { id: Number(row.id) }, 'בטל אותה')).find(e => e.type === 'action').action;
    assert.equal((await t.call('POST', '/api/ai/action', { id: cancel.id, approve: true })).body.status, 'done');
    assert.equal((await t.db.query('SELECT status FROM scheduled_sends WHERE id = $1', [row.id])).rows[0].status, 'cancelled');
  } finally { await t.close(); }
});

test('MCP: send_at on the send tools (source mcp), and the list, edit, send now and settings tools, with the same permissions', async () => {
  const t = await world();
  try {
    const token = (await t.call('POST', '/api/mcp/token', { name: 'Claude Code' })).body.token;
    const base = `http://127.0.0.1:${t.server.address().port}`;
    let n = 0;
    const tool = async (name, args = {}) => {
      const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) });
      const r = (await res.json()).result;
      return { error: r.isError ? r.content[0].text : null, data: r.structuredContent ?? null };
    };
    const s = await tool('sms_reply', { phone: '+12125550210', text: 'דרך MCP', send_at: inMinutes(30) });
    assert.equal(s.error, null);
    assert.equal(s.data.scheduled, true);
    assert.equal(s.data.source, 'mcp');
    assert.equal(t.transports.log.length, 0);
    const list = await tool('scheduled_list', {});
    assert.equal(list.data.items.length, 1);
    const up = await tool('scheduled_update', { id: s.data.id, text: 'דרך MCP, מתוקן' });
    assert.equal(up.error, null, up.error);
    assert.equal(up.data.preview, 'דרך MCP, מתוקן');
    const now = await tool('scheduled_send_now', { id: s.data.id });
    assert.equal(now.data.item.status, 'sent');
    assert.deepEqual(t.transports.log.map(x => x.text), ['דרך MCP, מתוקן']);
    assert.equal((await tool('scheduled_settings_get')).data.maxDays, 90);
    assert.match((await tool('wa_send', { phone: '+12125550211', text: 'שלום', send_at: inMinutes(30) })).error, /חלון 24 השעות|אין חלון פתוח/);
    const names = (await (await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/list' }) })).json()).result.tools.map(x => x.name);
    for (const x of ['scheduled_list', 'scheduled_get', 'scheduled_update', 'scheduled_cancel', 'scheduled_send_now', 'scheduled_duplicate', 'scheduled_settings_get', 'scheduled_settings_save']) assert.ok(names.includes(x), x);
  } finally { await t.close(); }
});

test('a single SMS cut by a restart in the middle of the provider\'s call: uncertain, and the provider is called once (no resend by itself)', async () => {
  const transports = transportsOf();
  let release = null;
  const calls = [];
  transports.sms = (phone, text) => { calls.push({ phone, text }); return new Promise(resolve => { release = resolve; }); };
  const t = await world({ transports });
  try {
    // a phone of a student, so a recipient row exists (as in the reviewer's case)
    const pending = t.call('POST', '/api/sms/reply', { phone: '+19295551001', text: 'באמצע', idempotencyKey: randomUUID() });
    for (let i = 0; i < 200 && !calls.length; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(calls.length, 1);
    const status = async () => (await t.db.query("SELECT r.status FROM message_recipients r JOIN messages m ON m.id = r.message_id WHERE m.body = 'באמצע'")).rows.map(r => r.status);
    assert.deepEqual(await status(), ['sending'], 'marked just before the provider\'s call');
    // the server stops here: the next one reconciles and resumes (twice, as two servers would)
    await reconcileInterruptedSends(t.db);
    await t.server.runJob('resumeSends');
    await t.server.runJob('resumeSends');
    assert.equal(calls.length, 1, 'the provider was called once');
    assert.deepEqual(await status(), ['uncertain']);
    // the other channels' records of a call in the middle: uncertain too
    await t.db.query("INSERT INTO wa_messages (direction, phone, kind, status, client_key) VALUES ('out', '+12125550300', 'text', 'sending', $1)", [randomUUID()]);
    await t.db.query("INSERT INTO mail_outbox (key, account, to_addr, subject, user_id) VALUES ($1, 'hanhala', 'p@example.test', 'נושא', 'u-admin')", [randomUUID()]);
    await reconcileInterruptedSends(t.db);
    assert.equal((await t.db.query("SELECT status FROM wa_messages WHERE phone = '+12125550300'")).rows[0].status, 'uncertain');
    assert.equal((await t.db.query("SELECT status FROM mail_outbox WHERE to_addr = 'p@example.test'")).rows[0].status, 'uncertain');
    release({});
    await pending;
  } finally { await t.close(); }
});

test('edit after a certain failure: the next call has a key of its own, so the edited text goes out (never "sent" when nothing went); a key an immediate send failed with', async () => {
  const t = await world();
  try {
    const r = await t.sms({ phone: '+12125550310', text: 'גרסה 1', sendAt: inMinutes(20) });
    await t.due(r.body.id);
    t.transports.mode = 'fail';
    await t.tick();
    assert.equal((await t.row(r.body.id)).status, 'scheduled');
    t.transports.mode = null;
    const u = await t.call('POST', '/api/scheduled-sends/update', { id: r.body.id, sendAt: inMinutes(20), body: { phone: '+12125550310', text: 'גרסה 2' } });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    const edited = await t.row(r.body.id);
    assert.equal(edited.attempts, 0, 'an edit starts the retries again');
    assert.equal(edited.send_seq, 1, 'but the call number goes on');
    await t.due(r.body.id);
    await t.tick();
    const end = await t.row(r.body.id);
    assert.equal(end.status, 'sent');
    assert.deepEqual(t.transports.log.map(x => x.text), ['גרסה 2'], 'the edited text went out');
    assert.equal(end.send_seq, 2);
    // a key an immediate send already failed with: the scheduled message never takes its "already done" for sent
    t.transports.mode = 'fail';
    const key = randomUUID();
    assert.equal((await t.sms({ phone: '+12125550311', text: 'מיד', idempotencyKey: key })).status, 502);
    t.transports.mode = null;
    const s = await t.sms({ phone: '+12125550311', text: 'מתוזמנת', idempotencyKey: key, sendAt: inMinutes(20) });
    assert.equal(s.status, 200);
    await t.due(s.body.id);
    await t.tick();
    assert.equal((await t.row(s.body.id)).status, 'sent');
    assert.ok(t.transports.log.some(x => x.text === 'מתוזמנת'), 'it really went out');
  } finally { await t.close(); }
});

test('everyone\'s scheduled messages: the admin and the manager only, not whoever has the settings permission; the bot\'s switch off holds what the bot scheduled', async () => {
  const t = await world();
  try {
    await t.sms({ phone: '+12125550320', text: 'של האדמין', sendAt: inMinutes(30) });
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'settings.manage', true)", [MASHGIACH.id]);
    const ma = (await t.call('GET', '/api/scheduled-sends', null, 'ma')).body;
    assert.equal(ma.canSeeAll, false);
    assert.equal(ma.items.length, 0, 'a mashgiach with the settings permission still sees only his own');
    // the bot's switch "תזמון הודעות אישיות" off: what the bot scheduled waits; on again in time: sent; held past the delay: late
    const bot = body => t.call('POST', '/api/scheduled-sends', { route: 'POST /api/messages/send', body, sendAt: new Date(Date.now() + 30 * 60_000).toISOString(), summary: 'סמס מהבוט', idempotencyKey: randomUUID() });
    const one = await bot({ body: 'מהבוט', choices: { s002: { smsStudent: true } } });
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(one.body.source, 'bot');
    const switchTo = enabled => t.call('POST', '/api/bot/config', { patch: { staff: { messaging: { schedulePersonal: { enabled, users: [] } } } }, confirmLive: true });
    assert.equal((await switchTo(false)).status, 200);
    await t.due(one.body.id);
    await t.tick();
    let row = await t.row(one.body.id);
    assert.equal(row.status, 'scheduled', 'held');
    assert.match(row.error, /ממתינה: תזמון הודעות אישיות כבוי/);
    assert.equal(row.send_seq, 0);
    assert.equal(t.transports.log.length, 0);
    await switchTo(true);
    await t.db.query("UPDATE scheduled_sends SET next_attempt_at = now() - interval '1 second' WHERE id = $1", [one.body.id]);
    await t.tick();
    assert.equal((await t.row(one.body.id)).status, 'sent', 'on again in time: sent');
    const two = await bot({ body: 'מהבוט 2', choices: { s003: { smsStudent: true } } });
    await switchTo(false);
    await t.due(two.body.id, '45 minutes');
    await t.tick();
    row = await t.row(two.body.id);
    assert.equal(row.status, 'late', 'held past the allowed delay: not sent, its owner told');
    assert.deepEqual(t.transports.log.map(x => x.text), ['מהבוט']);
  } finally { await t.close(); }
});

test('SMS opt-out by the time of sending (asked Evant to stop): skipped, written, not tried at all; a single SMS and a bulk one', async () => {
  const sms = createMemoryEvant({ contacts: [{ name: 'הסיר את עצמו', phone: '+12125550330', optedOut: true }, { name: 'גולדברג', phone: '+19295551001', optedOut: true }, { name: 'פעיל', phone: '+19295551002' }] });
  const t = await world({ sms });
  try {
    const one = await t.sms({ phone: '+12125550330', text: 'לא יגיע', sendAt: inMinutes(30) });
    assert.equal(one.status, 200);
    await t.due(one.body.id);
    await t.tick();
    const row = await t.row(one.body.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.result.code, 'E_OPTED_OUT');
    assert.equal(row.attempts, 1, 'no retries');
    assert.match(row.result.skipped[0].reason, /להפסיק לקבל הודעות בסמס/);
    const bulk = await t.call('POST', '/api/messages/send', { body: 'שלום', choices: { s002: { smsStudent: true }, s003: { smsStudent: true } }, idempotencyKey: randomUUID(), sendAt: inMinutes(30) });
    assert.equal(bulk.status, 200, JSON.stringify(bulk.body));
    await t.due(bulk.body.id);
    await t.tick();
    const msg = (await t.db.query('SELECT id FROM messages WHERE scheduled_send_id = $1', [bulk.body.id])).rows[0];
    const recips = (await t.db.query('SELECT student_id, status, error FROM message_recipients WHERE message_id = $1 ORDER BY student_id', [msg.id])).rows;
    assert.deepEqual(recips.map(x => [x.student_id, x.status]), [['s002', 'skipped'], ['s003', 'sent']]);
    assert.match(recips[0].error, /להפסיק לקבל הודעות בסמס/);
    const b = await t.row(bulk.body.id);
    assert.equal(b.status, 'sent');
    assert.equal(b.result.skipped.length, 1, 'written on the scheduled message');
    assert.deepEqual(t.transports.log.map(x => x.to), ['9295551002']);
    // a regular (not scheduled) bulk message does not ask Evant first
    await t.call('POST', '/api/messages/send', { body: 'רגילה', choices: { s002: { smsStudent: true } }, idempotencyKey: randomUUID() });
    assert.ok(t.transports.log.some(x => x.text === 'רגילה'));
  } finally { await t.close(); }
});
