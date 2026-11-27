// Round 12, admissions, part F: correspondence with the applicants.
// Permissions on every route, sending on each channel, failures that are never marked "sent", the bulk preview that equals the send,
// no double sending on a retried request, merge fields (also the empty ones), automatic templates once per trigger,
// incoming messages (one applicant, brothers, an unknown number), the waiting mark, the merged thread, and the daily task.
import test from 'node:test';
import assert from 'node:assert/strict';
import { admApp, cipher } from './adm-helpers.mjs';
import { createApplicant } from '../src/adm-core.mjs';
import { admMessages, mergeText, unknownFields, smsSegments, contactsOf, DEFAULT_TEMPLATES, FIELDS, seedDemo } from '../src/adm-messages.mjs';
import { remindersModule } from '../src/reminders.mjs';
import { createDemoMailService } from '../src/integrations/mail-service.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const key = n => `batch-test-${String(n).padStart(4, '0')}`;

/** A WhatsApp client that records what was sent. One approved template with two variables (name, text), as in production. */
function fakeWhatsApp({ templates = [{ name: 'hodaa_klalit', language: 'he', category: 'UTILITY', body: 'שלום {{1}}, הודעה מהנהלת הישיבה: {{2}}', params: 2 }] } = {}) {
  const sent = [];
  let n = 0;
  return { sent, fail: null, configured: true, demo: true, hasSecret: true, verifyToken: 'verify', validSignature: () => true, markRead: async () => null,
    allTemplates: async () => templates, templates: async () => templates,
    async sendText(to, text) { if (this.fail) throw this.fail; sent.push({ to, text, kind: 'text' }); return { id: `wa-out-${++n}` }; },
    async sendButtons(to, text) { sent.push({ to, text, kind: 'buttons' }); return { id: `wa-out-${++n}` }; },
    async sendTemplate(to, name, language, params) { if (this.fail) throw this.fail; sent.push({ to, name, language, params, kind: 'template' }); return { id: `wa-out-${++n}` }; } };
}
/** A mailbox that is not connected: e-mail then goes through the demo transport, which logs it */
const noMailbox = () => ({ demo: true, accounts: async () => [], listThreads: async () => ({ threads: [] }), getThread: async () => ({ messages: [] }), send: async () => { throw new Error('no mailbox'); } });

async function app(options = {}) {
  const wa = options.whatsapp ?? fakeWhatsApp();
  const t = await admApp({ mail: noMailbox(), ...options, whatsapp: wa });
  await t.login('admin'); await t.login('manager'); await t.login('registrar'); await t.mashgiach();
  // the manager chose the approved template that carries a first WhatsApp message (outside the 24-hour window)
  if (options.waTemplate !== false) assert.equal((await t.call('POST', '/api/admissions/message/config', { waTemplate: { name: 'hodaa_klalit', language: 'he' } })).status, 200);
  let no = 0;
  /** A new applicant. Phones and e-mails are invented. */
  t.applicant = async (fields = {}) => {
    const i = ++no;
    const a = await createApplicant(t.db, { season: '5788', ident: { firstName: `תלמיד${i}`, lastName: 'בדיקה', ...fields } });
    return a;
  };
  t.wa = wa;
  t.row = async id => (await t.db.query('SELECT * FROM adm_applicants WHERE id = $1', [id])).rows[0];
  t.messages = async id => (await t.db.query('SELECT * FROM adm_messages WHERE applicant_id = $1 ORDER BY id', [id])).rows;
  t.waIn = async (phone, text, at = new Date(), waId = `wamid.test-${Math.random().toString(36).slice(2)}`) => t.db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, at) VALUES ($1,'in',$2,'text',$3,$4)", [waId, phone, cipher.encrypt(text), at]);
  t.grant = (userId, permission, granted = true) => t.db.query(`INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, $2, $3)
    ON CONFLICT (user_id, permission) DO UPDATE SET granted = EXCLUDED.granted`, [userId, permission, granted]);
  /** The module on the same database, for the functions other parts call (incoming, siteMessage, onEvent, the daily task) */
  t.module = (extra = {}) => {
    const events = [];
    const m = admMessages({ db: t.db, cipher, transports: t.transports, whatsapp: () => wa, mail: options.mail ?? noMailbox(), demo: true, now: () => new Date(), publicBase: () => 'https://talmidim.example.test',
      emit: async (kind, id, data) => { events.push({ kind, id, data }); }, reminders: remindersModule({ db: t.db, transports: t.transports }), ...extra });
    m.events = events;
    return m;
  };
  t.waitBatch = async (batchId, who = 'admin') => {
    for (let i = 0; i < 200; i++) {
      const r = await t.call('GET', `/api/admissions/message/batch?id=${batchId}`, null, who);
      if (r.status === 200 && !r.body.sending) return r.body;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('the batch did not finish');
  };
  return t;
}
const noServerFaults = async t => assert.deepEqual((await t.db.query("SELECT summary, details FROM faults WHERE kind = 'server'")).rows, []);

const GETS = ['/api/admissions/thread?id=x', '/api/admissions/message/waiting', '/api/admissions/message/outbox', '/api/admissions/message/batch?id=batch-test-0001',
  '/api/admissions/message/people', '/api/admissions/message/config', '/api/admissions/templates'];
const POSTS = ['/api/admissions/message/preview', '/api/admissions/message/send', '/api/admissions/message/retry', '/api/admissions/message/handled', '/api/admissions/message/waiting',
  '/api/admissions/message/note', '/api/admissions/message/remind', '/api/admissions/message/config', '/api/admissions/templates/save', '/api/admissions/templates/delete', '/api/admissions/templates/defaults'];

test('adm messages: every route refuses a registrar, a plain mashgiach and a grade-only user; a view-only user reads and cannot send', async () => {
  const t = await app();
  try {
    const a = await t.applicant({ email: 'one@example.test', emails: ['one@example.test'] });
    for (const who of ['registrar', 'mashgiach']) {
      for (const p of GETS) assert.equal((await t.call('GET', p, null, who)).status, 403, `${who} GET ${p}`);
      for (const p of POSTS) assert.equal((await t.call('POST', p, { ids: [a.id], id: a.id, applicantId: a.id, body: 'x', text: 'x' }, who)).status, 403, `${who} POST ${p}`);
    }
    // not signed in at all
    assert.equal((await t.call('GET', '/api/admissions/message/waiting', null, 'nobody')).status, 401);
    assert.equal((await t.call('POST', '/api/admissions/message/send', { ids: [a.id], body: 'x' }, 'nobody')).status, 401);
    // grading only: sees the grading screen, nothing of the correspondence
    await t.grant('u-mash', 'admissions.grade');
    assert.equal((await t.call('GET', '/api/admissions/me', null, 'mashgiach')).status, 200);
    for (const p of GETS) assert.equal((await t.call('GET', p, null, 'mashgiach')).status, 403, `grade-only GET ${p}`);
    for (const p of POSTS) assert.equal((await t.call('POST', p, { ids: [a.id], id: a.id, applicantId: a.id, body: 'x', text: 'x' }, 'mashgiach')).status, 403, `grade-only POST ${p}`);
    // view only: reads the thread and the queue, writes nothing
    await t.grant('u-mash', 'admissions.view');
    const thread = await t.call('GET', `/api/admissions/thread?id=${a.id}`, null, 'mashgiach');
    assert.equal(thread.status, 200);
    assert.equal(thread.body.can.send, false);
    assert.equal((await t.call('GET', '/api/admissions/message/waiting', null, 'mashgiach')).status, 200);
    assert.equal((await t.call('GET', '/api/admissions/templates', null, 'mashgiach')).status, 200);
    for (const p of POSTS) assert.equal((await t.call('POST', p, { ids: [a.id], id: a.id, applicantId: a.id, body: 'x', text: 'x' }, 'mashgiach')).status, 403, `view-only POST ${p}`);
    assert.equal(t.transports.log.length, 0);
    assert.equal((await t.messages(a.id)).length, 0);
    // the manager may do everything
    assert.equal((await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'email', body: 'שלום וברכה' }, 'manager')).status, 200);
  } finally { await t.close(); }
});

test('adm messages: bad input is a 400 (or 404), never a server fault', async () => {
  const t = await app();
  try {
    const a = await t.applicant({ email: 'two@example.test', emails: ['two@example.test'] });
    const bad = async (method, p, body, status = 400) => { const r = await t.call(method, p, body); assert.equal(r.status, status, `${method} ${p} ${JSON.stringify(body ?? null)} → ${JSON.stringify(r.body)}`); assert.ok(r.body.error); };
    await bad('GET', '/api/admissions/thread');
    await bad('GET', '/api/admissions/thread?id=nope', null, 404);
    await bad('GET', `/api/admissions/thread?id=${'x'.repeat(200)}`);
    await bad('GET', '/api/admissions/message/batch');
    await bad('GET', '/api/admissions/message/batch?id=a b');
    await bad('GET', '/api/admissions/message/batch?id=batch-test-9999', null, 404);
    await bad('GET', '/api/admissions/message/outbox?status=bogus');
    await bad('GET', '/api/admissions/message/outbox?batch=%27');
    for (const p of ['/api/admissions/message/preview', '/api/admissions/message/send']) {
      await bad('POST', p, null);
      await bad('POST', p, { ids: 'x', body: 'שלום' });
      await bad('POST', p, { ids: [], body: 'שלום' });
      await bad('POST', p, { ids: [5, null], body: 'שלום' });
      await bad('POST', p, { ids: [a.id], channel: 'pigeon', body: 'שלום' });
      await bad('POST', p, { ids: [a.id], to: 'everyone', body: 'שלום' });
      await bad('POST', p, { ids: [a.id], body: { a: 1 } });
      await bad('POST', p, { ids: [a.id], templateId: 'no-such-template' }, 404);
      await bad('POST', p, { ids: [a.id, 'other'], address: 'two@example.test', body: 'שלום' });
      await bad('POST', p, { filter: {} });
      await bad('POST', p, { filter: 'all' });
      await bad('POST', p, { ids: Array.from({ length: 501 }, (_, i) => `ap-${i}`), body: 'שלום' });
    }
    await bad('POST', '/api/admissions/message/send', { ids: [a.id], body: '' });
    await bad('POST', '/api/admissions/message/send', { ids: [a.id], body: 'שלום {שם האב}' });
    await bad('POST', '/api/admissions/message/send', { ids: [a.id], body: 'האסיפה ב[יום ושעה]' });
    await bad('POST', '/api/admissions/message/send', { ids: [a.id], body: 'שלום', batchId: 'x' });
    await bad('POST', '/api/admissions/message/send', { ids: [a.id], body: 'שלום', batchId: { $ne: 1 } });
    await bad('POST', '/api/admissions/message/retry', {});
    await bad('POST', '/api/admissions/message/retry', { ids: ['abc'] });
    await bad('POST', '/api/admissions/message/handled', {});
    await bad('POST', '/api/admissions/message/handled', { id: 'nope' }, 404);
    await bad('POST', '/api/admissions/message/handled', { id: 999999 }, 404);
    await bad('POST', '/api/admissions/message/handled', { id: { a: 1 } });
    await bad('POST', '/api/admissions/message/waiting', {});
    await bad('POST', '/api/admissions/message/waiting', { applicantId: a.id, since: 'yesterday' });
    await bad('POST', '/api/admissions/message/note', { id: a.id, text: '  ' });
    await bad('POST', '/api/admissions/message/note', { id: a.id, text: 5 });
    await bad('POST', '/api/admissions/message/note', { text: 'x' });
    await bad('POST', '/api/admissions/message/note', { id: 'nope', text: 'x' }, 404);
    await bad('POST', '/api/admissions/message/config', {});
    await bad('POST', '/api/admissions/message/config', { waTemplate: { name: 'DROP TABLE' } });
    await bad('POST', '/api/admissions/message/config', { waTemplate: { name: 'not_approved' } });
    await bad('POST', '/api/admissions/message/config', { slaUsers: 'me' });
    await bad('POST', '/api/admissions/templates/save', {});
    await bad('POST', '/api/admissions/templates/save', { title: 'x', body: 'שלום', trigger: 'bogus' });
    await bad('POST', '/api/admissions/templates/save', { title: 'x', body: 'שלום', channels: [] });
    await bad('POST', '/api/admissions/templates/save', { title: 'x', body: 'שלום {שדה שלא קיים}' });
    await bad('POST', '/api/admissions/templates/save', { title: 'x', body: 'שלום', trigger: 'arrival', auto: true });
    await bad('POST', '/api/admissions/templates/save', { id: 'nope', title: 'x', body: 'שלום' }, 404);
    await bad('POST', '/api/admissions/templates/delete', {});
    await bad('POST', '/api/admissions/templates/delete', { id: 'nope' }, 404);
    assert.equal(t.transports.log.length, 0, 'nothing was sent by a bad request');
    assert.equal((await t.messages(a.id)).length, 0);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: merge fields, also when they are empty', () => {
  const values = { 'שם פרטי': 'יוסף', 'שם משפחה': 'לוי', 'שם מלא': 'יוסף לוי', 'מספר פנייה': '1004', 'ישיבה': '', 'מה חסר': ['תמונה', 'המלצה מראש הישיבה'], 'בקשות השלמה': [], 'תנאים': [],
    'החלטה': '', 'מחזור': 'קבוצה תשפ״ח', 'קישור לאזור האישי': 'https://talmidim.example.test/sheli' };
  const none = { ...values, 'שם פרטי': '', 'שם משפחה': '', 'שם מלא': '', 'מה חסר': [] };
  // a list that stands alone on its line becomes lines; inside a sentence it is joined with commas
  assert.equal(mergeText('{שם פרטי} שלום וברכה,\n\nעדיין חסר בתיק:\n{מה חסר}\n\nתודה', values).text, 'יוסף שלום וברכה,\n\nעדיין חסר בתיק:\n• תמונה\n• המלצה מראש הישיבה\n\nתודה');
  assert.equal(mergeText('חסרים אצלך {מה חסר}. נא להשלים.', values).text, 'חסרים אצלך תמונה, המלצה מראש הישיבה. נא להשלים.');
  // an empty name leaves no hole
  assert.equal(mergeText('{שם פרטי} שלום וברכה,', none).text, 'שלום וברכה,');
  assert.equal(mergeText('שלום {שם פרטי}, הטופס התקבל.', none).text, 'שלום, הטופס התקבל.');
  assert.equal(mergeText('שלום וברכה {שם פרטי} {שם משפחה} ,', none).text, 'שלום וברכה,');
  assert.deepEqual(mergeText('שלום {שם פרטי},', none).empty, ['שם פרטי']);
  // an empty list takes its line and the heading above it; a line that held only empty fields disappears
  const r = mergeText('{שם פרטי} שלום וברכה,\n\nעדיין חסר בתיק:\n{מה חסר}\n\nנדרשת השלמה: {בקשות השלמה}\n\n{ישיבה}\n\nבברכה', none);
  assert.equal(r.text, 'שלום וברכה,\n\nבברכה');
  assert.deepEqual(r.empty.sort(), ['בקשות השלמה', 'ישיבה', 'מה חסר', 'שם פרטי'].sort());
  // a subject is one line; the old {שם} still works; an unknown field is reported and left as it is
  assert.equal(mergeText('התקבלת ל{מחזור}\n', values, { flat: true }).text, 'התקבלת לקבוצה תשפ״ח');
  assert.equal(mergeText('שלום {שם}', values).text, 'שלום יוסף לוי');
  assert.deepEqual(unknownFields('שלום {שם האב} ו{שם פרטי} {1} {json: true}'), ['{שם האב}']);
  assert.equal(mergeText('שלום {שם האב}', values).text, 'שלום {שם האב}');
  assert.equal(mergeText('האזור האישי: {קישור לאזור האישי}', values).text, 'האזור האישי: https://talmidim.example.test/sheli');
  // every default template uses only known fields
  for (const tpl of DEFAULT_TEMPLATES) assert.deepEqual(unknownFields(`${tpl.subject}\n${tpl.body}`), [], tpl.id);
  assert.ok(FIELDS.length >= 9);
  // SMS parts: 70 Hebrew characters in one message, 67 per part after that
  assert.equal(smsSegments('א'.repeat(70)), 1);
  assert.equal(smsSegments('א'.repeat(71)), 2);
  assert.equal(smsSegments('a'.repeat(160)), 1);
  // the contacts of an applicant: no duplicates, and each address knows whose it is
  const c = contactsOf({ email: 'A@Example.test', fatherEmail: 'a@example.test', motherEmail: 'ima@example.test', emails: ['a@example.test', 'x@example.test', 'not an address'],
    phone: '0585551234', fatherPhone: '+972585551234', phones: ['+19295550100'] });
  assert.deepEqual(c.map(x => [x.kind, x.value, x.roles]), [['email', 'a@example.test', ['student', 'father', 'other']], ['email', 'ima@example.test', ['mother']], ['email', 'x@example.test', ['other']],
    ['phone', '+972585551234', ['student', 'father']], ['phone', '+19295550100', ['other']]]);
});

test('adm messages: sending on each channel is logged, and a personal answer clears the waiting mark', async () => {
  const t = await app();
  try {
    const m = t.module();
    const a = await t.applicant({ phone: '+19295550101', email: 'talmid101@example.test', emails: ['talmid101@example.test'], phones: ['+19295550101'] });
    for (const [n, channel] of [[1, 'email'], [2, 'sms'], [3, 'whatsapp']]) {
      await m.siteMessage(a.id, `שאלה מספר ${n}`);
      assert.ok((await t.row(a.id)).waiting_since, 'the question marks him as waiting');
      const r = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel, to: 'student', subject: 'תשובה', body: '{שם פרטי} שלום וברכה,\nקיבלנו את השאלה שלך.', batchId: key(n) });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual([r.body.total, r.body.sent, r.body.failed], [1, 1, 0], `${channel}: ${JSON.stringify(r.body)}`);
      const row = await t.row(a.id);
      assert.equal(row.waiting_since, null, `${channel}: the answer clears the waiting mark`);
      assert.ok(row.last_out_at);
      const msgs = await t.messages(a.id);
      const out = msgs.filter(x => x.direction === 'out').at(-1);
      assert.deepEqual([out.channel, out.status, out.error, out.sent_by, out.body], [channel, 'sent', null, 'u-admin', `${a.firstName} שלום וברכה,\nקיבלנו את השאלה שלך.`]);
      assert.ok(msgs.filter(x => x.direction === 'in').every(x => x.handled_at && x.handled_by === 'u-admin'), 'the questions are marked as handled');
    }
    // what really went out
    const mail = t.transports.log.filter(x => x.channel === 'email');
    assert.deepEqual(mail.map(x => [x.to, x.subject]), [['talmid101@example.test', 'תשובה']]);
    assert.deepEqual(t.transports.log.filter(x => x.channel === 'sms').map(x => x.to), ['+19295550101']);
    // WhatsApp: nobody wrote to us there in the last 24 hours, so it went inside the approved template, and is also in the general WhatsApp log
    assert.deepEqual(t.wa.sent.map(x => [x.kind, x.to, x.name, x.params[0]]), [['template', '+19295550101', 'hodaa_klalit', a.firstName]]);
    assert.ok(!t.wa.sent[0].params[1].includes('\n'), 'a template variable has no line breaks');
    const waRow = (await t.db.query("SELECT * FROM wa_messages WHERE direction = 'out'")).rows;
    assert.deepEqual(waRow.map(x => [x.phone, x.kind, x.template, x.status]), [['+19295550101', 'template', 'hodaa_klalit', 'sent']]);
    // the history of the applicant, and the event for the other parts
    const kinds = (await t.db.query("SELECT kind, actor, user_id FROM adm_events WHERE applicant_id = $1 AND kind LIKE 'message.%' ORDER BY id", [a.id])).rows;
    assert.equal(kinds.filter(k => k.kind === 'message.sent' && k.user_id === 'u-admin').length, 3);
    assert.equal(kinds.filter(k => k.kind === 'message.in' && k.actor === 'applicant').length, 3);
    // inside the 24-hour window the same send is free text
    await t.waIn('+19295550101', 'תודה');
    const r2 = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'whatsapp', to: 'student', body: 'בשמחה', batchId: key(9) });
    assert.equal(r2.body.sent, 1);
    assert.deepEqual([t.wa.sent.at(-1).kind, t.wa.sent.at(-1).text], ['text', 'בשמחה']);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: a message that failed says so with the reason, is never marked sent, and a retry sends it once', async () => {
  const t = await app();
  try {
    const m = t.module();
    const a = await t.applicant({ phone: '+19295550102', email: 'talmid102@example.test', emails: ['talmid102@example.test'], phones: ['+19295550102'] });
    await m.siteMessage(a.id, 'מתי תהיה תשובה?');
    const since = (await t.row(a.id)).waiting_since;
    const okSms = t.transports.sms;
    t.transports.sms = async () => { throw new Error('הספק דחה את ההודעה: מספר חסום'); };
    const r = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'sms', to: 'student', body: 'שלום וברכה', batchId: key(1) });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.sent, r.body.failed, r.body.results[0].status, r.body.results[0].error], [0, 1, 'failed', 'הספק דחה את ההודעה: מספר חסום']);
    let row = (await t.messages(a.id)).find(x => x.direction === 'out');
    assert.deepEqual([row.status, row.error], ['failed', 'הספק דחה את ההודעה: מספר חסום']);
    assert.deepEqual((await t.row(a.id)).waiting_since, since, 'a failed answer does not clear the waiting mark');
    assert.equal((await t.row(a.id)).last_out_at, null);
    assert.equal((await t.messages(a.id)).find(x => x.direction === 'in').handled_at, null);
    // the thread shows it as failed, with the reason
    const thread = (await t.call('GET', `/api/admissions/thread?id=${a.id}`)).body;
    const item = thread.items.find(x => x.direction === 'out');
    assert.deepEqual([item.status, item.error, item.channel], ['failed', 'הספק דחה את ההודעה: מספר חסום', 'sms']);
    assert.ok(thread.waitingSince);
    // and the outbox counts it
    const box = (await t.call('GET', '/api/admissions/message/outbox?status=failed')).body;
    assert.deepEqual([box.counts.failed, box.rows.length, box.rows[0].error], [1, 1, 'הספק דחה את ההודעה: מספר חסום']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_events WHERE applicant_id = $1 AND kind = 'message.failed'", [a.id])).rows[0].n, 1);
    // the same request again (the screen retried): nothing new is sent or written
    const again = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'sms', to: 'student', body: 'שלום וברכה', batchId: key(1) });
    assert.deepEqual([again.body.total, again.body.already, again.body.results[0].status], [1, 1, 'failed']);
    assert.equal((await t.messages(a.id)).filter(x => x.direction === 'out').length, 1);
    // the provider works again: "try again" sends the same message, once
    t.transports.sms = okSms;
    const retry = await t.call('POST', '/api/admissions/message/retry', { id: Number(row.id) });
    assert.deepEqual([retry.status, retry.body.sent, retry.body.failed], [200, 1, 0]);
    row = (await t.messages(a.id)).find(x => x.direction === 'out');
    assert.deepEqual([row.status, row.error], ['sent', null]);
    assert.equal((await t.row(a.id)).waiting_since, null, 'it was a personal answer: now that it went out, the waiting mark is cleared');
    assert.deepEqual(t.transports.log.filter(x => x.channel === 'sms').map(x => [x.to, x.text]), [['+19295550102', 'שלום וברכה']]);
    const second = await t.call('POST', '/api/admissions/message/retry', { id: Number(row.id) });
    assert.equal(second.body.results[0].status, 'skipped');
    assert.equal(t.transports.log.filter(x => x.channel === 'sms').length, 1, 'a sent message is not sent again');

    // an error that leaves it unknown whether the message went out is said as such
    const b = await t.applicant({ phone: '+19295550103', phones: ['+19295550103'] });
    t.wa.fail = Object.assign(new Error('החיבור נותק'), { uncertain: true });
    const u = await t.call('POST', '/api/admissions/message/send', { ids: [b.id], channel: 'whatsapp', body: 'שלום', batchId: key(2) });
    assert.match(u.body.results[0].error, /^לא ברור אם ההודעה יצאה: החיבור נותק/);
    assert.equal((await t.messages(b.id))[0].status, 'failed');
    t.wa.fail = null;

    // WhatsApp reports later that a "sent" message was not delivered: it becomes failed, and the applicant is waiting again
    const c = await t.applicant({ phone: '+19295550104', phones: ['+19295550104'] });
    await m.siteMessage(c.id, 'שאלה');
    const before = (await t.row(c.id)).waiting_since;
    await t.call('POST', '/api/admissions/message/send', { ids: [c.id], channel: 'whatsapp', body: 'תשובה', batchId: key(3) });
    assert.equal((await t.row(c.id)).waiting_since, null);
    await t.db.query("UPDATE wa_messages SET status = 'failed', error = 'המספר לא רשום בוואטסאפ' WHERE phone = '+19295550104' AND direction = 'out'");
    const late = (await t.call('GET', `/api/admissions/thread?id=${c.id}`)).body;
    assert.deepEqual([late.items.at(-1).status, late.items.at(-1).error], ['failed', 'המספר לא רשום בוואטסאפ']);
    assert.deepEqual((await t.row(c.id)).waiting_since, before, 'the answer never arrived, so he is still waiting since his question');
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: the bulk preview is exactly what the bulk send does, a retried request sends nothing twice, and a bulk message does not hide a question', async () => {
  const t = await app();
  try {
    const m = t.module();
    const list = {
      mail: await t.applicant({ firstName: 'אברהם', email: 'talmid201@example.test', emails: ['talmid201@example.test'] }),
      parents: await t.applicant({ firstName: 'יצחק', fatherEmail: 'abba202@example.test', motherEmail: 'ima202@example.test', emails: ['abba202@example.test', 'ima202@example.test'] }),
      israel: await t.applicant({ firstName: 'יעקב', phone: '+972585550203', phones: ['+972585550203'] }),
      usa: await t.applicant({ firstName: 'משה', phone: '+19295550204', phones: ['+19295550204'] }),
      landline: await t.applicant({ firstName: 'אהרן', phone: '+97235550205', phones: ['+97235550205'] }),
      nothing: await t.applicant({ firstName: 'דוד' }),
      noName: await t.applicant({ firstName: '', lastName: '', email: 'talmid207@example.test', emails: ['talmid207@example.test'] }),
      shared: await t.applicant({ firstName: 'שלמה', email: 'same208@example.test', fatherEmail: 'same208@example.test', emails: ['same208@example.test'] }),
    };
    const ids = [...Object.values(list).map(a => a.id), 'ap-does-not-exist'];
    await m.siteMessage(list.mail.id, 'יש לי שאלה שעוד לא נענתה');
    const request = { ids, channel: 'auto', to: 'reach', subject: 'עדכון מ{מחזור}', body: '{שם פרטי} שלום וברכה,\n\nמספר הפנייה שלך: {מספר פנייה}.\n\nעדיין חסר בתיק:\n{מה חסר}\n\nבברכה,\nהנהלת הישיבה' };
    const pre = await t.call('POST', '/api/admissions/message/preview', request);
    assert.equal(pre.status, 200, JSON.stringify(pre.body));
    const by = id => pre.body.rows.find(r => r.applicant.id === id);
    const plan = id => by(id).deliveries.map(d => [d.channel, d.address, d.who]);
    assert.deepEqual(plan(list.mail.id), [['email', 'talmid201@example.test', 'student']]);
    assert.deepEqual(plan(list.parents.id), [['email', 'abba202@example.test', 'father'], ['email', 'ima202@example.test', 'mother']], 'no address of his own: the parents');
    assert.deepEqual(plan(list.israel.id), [['sms', '+972585550203', 'student']]);
    assert.equal(by(list.israel.id).deliveries[0].oneWay, true, 'an Israeli SMS cannot be answered: the preview says so');
    assert.deepEqual(plan(list.usa.id), [['sms', '+19295550204', 'student']]);
    assert.equal(by(list.usa.id).deliveries[0].oneWay, false);
    assert.deepEqual(plan(list.shared.id), [['email', 'same208@example.test', 'student']], 'the same address for the student and the father: one message');
    assert.deepEqual([by(list.landline.id).deliveries.length, by(list.landline.id).skipped], [0, 'מספר קווי: אי אפשר לשלוח אליו SMS · מספר קווי: אין בו וואטסאפ']);
    assert.deepEqual([by(list.nothing.id).deliveries.length, by(list.nothing.id).skipped], [0, 'אין בתיק כתובת מייל או טלפון']);
    assert.equal(by('ap-does-not-exist').skipped, 'המועמד לא נמצא');
    // the merged text: no hole where the name is missing, and the empty "missing" list took its heading with it
    assert.equal(by(list.mail.id).text, `אברהם שלום וברכה,\n\nמספר הפנייה שלך: ${list.mail.no}.\n\nבברכה,\nהנהלת הישיבה`);
    assert.equal(by(list.noName.id).text, `שלום וברכה,\n\nמספר הפנייה שלך: ${list.noName.no}.\n\nבברכה,\nהנהלת הישיבה`);
    assert.ok(by(list.noName.id).emptyFields.includes('שם פרטי'));
    assert.equal(by(list.mail.id).subject, 'עדכון מקבוצה תשפ״ח');
    assert.deepEqual(pre.body.counts.byChannel, { email: 5, sms: 2, whatsapp: 0 });
    assert.deepEqual([pre.body.counts.messages, pre.body.counts.recipients, pre.body.counts.skipped, pre.body.counts.oneWay, pre.body.counts.waiting], [7, 6, 3, 1, 1]);
    assert.equal(pre.body.canSend, true);
    assert.equal(t.transports.log.length, 0, 'a preview sends nothing');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_messages WHERE direction = 'out'")).rows[0].n, 0, 'and writes nothing');

    // the send: more than five messages go on in the background, and the screen follows the batch
    const sent = await t.call('POST', '/api/admissions/message/send', { ...request, batchId: key(1) });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual([sent.body.total, sent.body.sending], [7, true]);
    assert.deepEqual(sent.body.skipped.map(s => s.reason).sort(), [by(list.landline.id).skipped, by(list.nothing.id).skipped, 'המועמד לא נמצא'].sort());
    const done = await t.waitBatch(key(1));
    assert.deepEqual([done.total, done.sent, done.failed, done.queued], [7, 7, 0, 0]);
    const rows = (await t.db.query("SELECT applicant_id, channel, address, subject, body, status FROM adm_messages WHERE direction = 'out' ORDER BY id")).rows;
    const expected = pre.body.rows.flatMap(r => r.deliveries.map(d => [r.applicant.id, d.channel, d.address, d.channel === 'email' ? d.subject : null, d.text, 'sent']));
    assert.deepEqual(rows.map(r => [r.applicant_id, r.channel, r.address, r.subject, r.body, r.status]), expected, 'the rows that were written are the rows of the preview');
    assert.deepEqual(t.transports.log.map(x => [x.channel, x.to, x.text]).sort(), expected.map(e => [e[1], e[2], e[4]]).sort(), 'and what went out is what the preview showed');
    // a bulk message is not an answer: whoever asked a question is still waiting
    assert.ok((await t.row(list.mail.id)).waiting_since, 'the bulk message did not clear the waiting mark');
    assert.equal((await t.messages(list.mail.id)).find(x => x.direction === 'in').handled_at, null);

    // the same request again, twice at once: nothing more goes out
    const [r1, r2] = await Promise.all([t.call('POST', '/api/admissions/message/send', { ...request, batchId: key(1) }), t.call('POST', '/api/admissions/message/send', { ...request, batchId: key(1), clearWaiting: true })]);
    assert.deepEqual([r1.body.total, r1.body.already, r2.body.already], [7, 7, 7]);
    assert.equal(t.transports.log.length, 7);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_messages WHERE direction = 'out'")).rows[0].n, 7);

    // a second, different batch that the sender marks as the answer does clear the mark; whoever was unticked gets nothing
    const answer = await t.call('POST', '/api/admissions/message/send', { ids: [list.mail.id, list.usa.id], exclude: [list.usa.id], channel: 'email', body: 'זו התשובה לשאלות שנשאלו.', batchId: key(2), clearWaiting: true });
    assert.deepEqual([answer.body.total, answer.body.sent], [1, 1]);
    assert.equal((await t.row(list.mail.id)).waiting_since, null);
    // two concurrent sends of a NEW batch: each message is written and sent once
    const both = await Promise.all([1, 2].map(() => t.call('POST', '/api/admissions/message/send', { ids: [list.usa.id], channel: 'sms', body: 'פעם אחת בלבד', batchId: key(3) })));
    assert.deepEqual(both.map(r => r.status), [200, 200]);
    assert.equal(t.transports.log.filter(x => x.text === 'פעם אחת בלבד').length, 1);

    // "skip whoever has an empty field": the one without a first name is left out, with the reason
    const skip = await t.call('POST', '/api/admissions/message/preview', { ids: [list.mail.id, list.noName.id], channel: 'email', body: '{שם פרטי} שלום', skipEmpty: true });
    assert.deepEqual(skip.body.rows.map(r => r.skipped), [null, 'שדה ריק אצלו: שם פרטי']);
    // by a filter instead of ids
    await t.db.query("UPDATE adm_applicants SET decision = 'accepted', stage = 'accepted' WHERE id = ANY($1)", [[list.mail.id, list.usa.id]]);
    const filtered = await t.call('POST', '/api/admissions/message/preview', { filter: { stage: ['accepted'] }, body: 'שלום' });
    assert.deepEqual(filtered.body.rows.map(r => r.applicant.id).sort(), [list.mail.id, list.usa.id].sort());
    // problems in the text itself are shown by the preview and block the send
    const hole = await t.call('POST', '/api/admissions/message/preview', { ids: [list.mail.id], body: 'האסיפה תתקיים ב[יום, שעה ומקום].' });
    assert.deepEqual([hole.body.canSend, hole.body.problems], [false, ['נשאר בהודעה מקום שלא מולא: [יום, שעה ומקום]']]);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: the address must be on the applicant\'s file; verified contacts; WhatsApp and Israeli SMS are shown honestly', async () => {
  const t = await app({ whatsapp: fakeWhatsApp() });
  try {
    const a = await t.applicant({ phone: '+972585550301', email: 'talmid301@example.test', fatherEmail: 'abba301@example.test', emails: ['talmid301@example.test', 'abba301@example.test'], phones: ['+972585550301'] });
    // a foreign address is refused, on every channel, and nothing is written
    for (const address of ['stranger@example.test', '+19295559999']) {
      const r = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'auto', address, body: 'שלום' });
      assert.deepEqual([r.status, r.body.total, r.body.skipped[0].reason], [200, 0, 'הכתובת הזאת לא רשומה בתיק של המועמד']);
    }
    assert.equal(t.transports.log.length + t.wa.sent.length, 0);
    assert.equal((await t.messages(a.id)).length, 0);
    // an address of the file, written differently, is accepted
    const ok = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'email', address: 'Abba301@Example.TEST', body: 'שלום' });
    assert.deepEqual([ok.body.sent, t.transports.log[0].to], [1, 'abba301@example.test']);

    // "verified only": nothing is verified yet
    let pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], to: 'verified', body: 'שלום' })).body;
    assert.equal(pre.rows[0].skipped, 'אין בתיק פרטי קשר שאומתו בקוד');
    await t.db.query("INSERT INTO adm_forms (id, kind, slug, title, draft, published, version) VALUES ('f-t', 'applicant', 'f-t', 'בדיקה', '{}', '{}', 1)");
    await t.db.query(`INSERT INTO adm_submissions (id, form_id, form_version, season, status, applicant_id, contacts) VALUES ('sub-t', 'f-t', 1, '5788', 'submitted', $1, $2)`,
      [a.id, JSON.stringify([{ kind: 'phone', value: '+972585550301', verifiedAt: new Date().toISOString(), via: 'code' }])]);
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], to: 'verified', body: 'שלום' })).body;
    assert.deepEqual(pre.rows[0].deliveries.map(d => [d.channel, d.address, d.verified, d.oneWay]), [['sms', '+972585550301', true, true]]);
    // automatic: the verified phone comes before an e-mail that nobody verified
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], to: 'student', body: 'שלום' })).body;
    assert.deepEqual(pre.rows[0].deliveries.map(d => [d.channel, d.address]), [['sms', '+972585550301']]);

    // WhatsApp: outside the 24-hour window it goes inside the approved template, and the preview shows the real text
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], channel: 'whatsapp', to: 'student', body: '{שם פרטי} שלום וברכה,\nהטופס התקבל.' })).body;
    assert.deepEqual([pre.rows[0].deliveries[0].via, pre.rows[0].deliveries[0].template, pre.counts.waTemplate], ['template', 'hodaa_klalit', 1]);
    assert.equal(pre.rows[0].deliveries[0].shown, `שלום ${a.firstName}, הודעה מהנהלת הישיבה: ${a.firstName} שלום וברכה, · הטופס התקבל.`);
    assert.equal(pre.channels.whatsapp.template.name, 'hodaa_klalit');
    // he wrote to us an hour ago: free text, and "automatic" answers where he wrote
    await t.waIn('+972585550301', 'שלום', new Date(Date.now() - HOUR));
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], to: 'student', body: 'שלום' })).body;
    assert.deepEqual(pre.rows[0].deliveries.map(d => [d.channel, d.via]), [['whatsapp', 'text']]);
    // he asked to stop: WhatsApp is refused with the reason, and "automatic" falls back
    await t.db.query("INSERT INTO wa_optouts (phone) VALUES ('+972585550301')");
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], channel: 'whatsapp', to: 'student', body: 'שלום' })).body;
    assert.deepEqual([pre.rows[0].deliveries.length, pre.rows[0].skipped], [0, 'ביקש להפסיק לקבל הודעות בוואטסאפ']);
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], to: 'student', body: 'שלום' })).body;
    assert.equal(pre.rows[0].deliveries[0].channel, 'sms');
    const refused = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'whatsapp', to: 'student', body: 'שלום' });
    assert.deepEqual([refused.body.total, t.wa.sent.length], [0, 0]);
    await t.db.query('DELETE FROM wa_optouts');
    await t.db.query("DELETE FROM wa_messages WHERE direction = 'in'");

    // no template was chosen: the first WhatsApp message is refused honestly, and SMS or e-mail is used instead
    await t.call('POST', '/api/admissions/message/config', { waTemplate: null });
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], channel: 'whatsapp', to: 'student', body: 'שלום' })).body;
    assert.match(pre.rows[0].skipped, /24 השעות האחרונות/);
    assert.equal(pre.channels.whatsapp.template, null);
    // an SMS provider for Israel is not set up on this server: say so, and use what works
    t.transports.smsIsrael = false;
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], channel: 'sms', to: 'student', body: 'שלום' })).body;
    assert.equal(pre.rows[0].skipped, 'שליחת SMS למספר ישראלי לא הוגדרה בשרת');
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], to: 'student', body: 'שלום' })).body;
    assert.deepEqual(pre.rows[0].deliveries.map(d => [d.channel, d.address]), [['email', 'talmid301@example.test']]);
    // an SMS that would be more than ten parts is refused
    t.transports.smsIsrael = true;
    pre = (await t.call('POST', '/api/admissions/message/preview', { ids: [a.id], channel: 'sms', to: 'student', body: 'א'.repeat(700) })).body;
    assert.match(pre.rows[0].skipped, /ארוכה מדי ל־SMS/);
    // the thread tells the composer the same things per address
    const thread = (await t.call('GET', `/api/admissions/thread?id=${a.id}`)).body;
    const phone = thread.contacts.find(c => c.kind === 'phone');
    assert.deepEqual([phone.who, phone.verified, phone.sms.ok, phone.sms.oneWay, phone.whatsapp.ok], ['student', true, true, true, false]);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: an automatic template goes out once per applicant per trigger', async () => {
  const t = await app();
  try {
    const m = t.module();
    const a = await t.applicant({ email: 'talmid401@example.test', emails: ['talmid401@example.test'] });
    const b = await t.applicant({ phone: '+19295550402', phones: ['+19295550402'] });
    // the defaults are seeded with no automatic sending at all
    const list = (await t.call('GET', '/api/admissions/templates')).body;
    assert.equal(list.templates.length, DEFAULT_TEMPLATES.length);
    assert.ok(list.templates.every(x => x.auto === false && x.active === true));
    assert.ok(list.fields.some(f => f.token === '{מה חסר}') && list.triggers.some(x => x.key === 'submitted'));
    await m.onEvent('submission.received', a.id, { formKind: 'applicant' });
    assert.equal(t.transports.log.length, 0, 'nothing is automatic until a manager turns it on');
    // "the form was received" is switched on
    const saved = await t.call('POST', '/api/admissions/templates/save', { id: 'tpl-submitted', auto: true });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.template.auto, true);
    await t.db.query("UPDATE adm_applicants SET missing = '{recommendation,photo,intro}' WHERE id = $1", [a.id]);
    await m.siteMessage(a.id, 'שאלה שנשאלה לפני ההודעה האוטומטית');
    await Promise.all([m.onEvent('submission.received', a.id, { formKind: 'applicant' }), m.onEvent('submission.received', a.id, { formKind: 'applicant' })]);
    await m.onEvent('submission.received', a.id, { formKind: 'applicant', submissionId: 'second-questionnaire' });
    await m.onEvent('submission.received', b.id, { formKind: 'applicant' });
    const mail = t.transports.log.filter(x => x.channel === 'email');
    assert.equal(mail.length, 1, 'once, also when the event fires again');
    assert.deepEqual([mail[0].to, mail[0].subject], ['talmid401@example.test', 'טופס הרישום שלך התקבל']);
    assert.match(mail[0].text, new RegExp(`מספר הפנייה שלך: ${a.no}\\.`));
    assert.match(mail[0].text, /עדיין חסר בתיק:\n• המלצה מראש הישיבה\n• תמונה\n\n/);
    assert.ok(!mail[0].text.includes('היכרות'), 'what is ours to do is not listed to the applicant');
    assert.match(mail[0].text, /https:\/\/talmidim\.example\.test\/sheli/);
    assert.deepEqual(t.transports.log.filter(x => x.channel === 'sms').map(x => x.to), ['+19295550402'], 'no e-mail: the template\'s next channel');
    const row = (await t.messages(a.id)).find(x => x.direction === 'out');
    assert.deepEqual([row.template_id, row.sent_by, row.status], ['tpl-submitted', null, 'sent']);
    assert.ok((await t.row(a.id)).waiting_since, 'an automatic message is not an answer to his question');
    assert.equal((await t.db.query("SELECT actor FROM adm_events WHERE applicant_id = $1 AND kind = 'message.sent'", [a.id])).rows[0].actor, 'system');
    // a recommendation is another trigger, with its own template (off), so nothing goes out
    await m.onEvent('submission.received', a.id, { formKind: 'recommendation' });
    await m.onEvent('grade.set', a.id, { grade: 'א' });
    assert.equal(t.transports.log.filter(x => x.channel === 'email').length, 1);
    // a decision template: once per decision
    await t.call('POST', '/api/admissions/templates/save', { id: 'tpl-accepted', auto: true });
    await m.onEvent('decision.set', a.id, { decision: 'accepted' });
    await m.onEvent('decision.set', a.id, { decision: 'accepted' });
    assert.deepEqual(t.transports.log.filter(x => x.channel === 'email').map(x => x.subject), ['טופס הרישום שלך התקבל', 'התקבלת לקבוצה תשפ״ח']);
    // a completion request: once per request
    await t.call('POST', '/api/admissions/templates/save', { id: 'tpl-request', auto: true });
    await t.db.query(`UPDATE adm_applicants SET requests = $2 WHERE id = $1`, [a.id, JSON.stringify([{ id: 'r1', text: 'תמונה ברורה יותר', at: new Date().toISOString() }])]);
    await m.onEvent('request.added', a.id, { id: 'r1' });
    await m.onEvent('request.added', a.id, { id: 'r1' });
    await m.onEvent('request.added', a.id, { id: 'r2' });
    const req = t.transports.log.filter(x => x.subject === 'נדרשת השלמה לטופס הרישום');
    assert.equal(req.length, 2);
    assert.match(req[0].text, /נבקש להשלים:\n• תמונה ברורה יותר\n/);
    // a template that is not active, or whose text cannot be sent, sends nothing and breaks nothing
    await t.call('POST', '/api/admissions/templates/save', { id: 'tpl-accepted', active: false });
    const c = await t.applicant({ email: 'talmid403@example.test', emails: ['talmid403@example.test'] });
    await m.onEvent('decision.set', c.id, { decision: 'accepted' });
    assert.equal((await t.messages(c.id)).length, 0);
    assert.equal((await t.call('POST', '/api/admissions/templates/save', { id: 'tpl-assembly', trigger: 'approved', auto: true })).status, 400, 'a text with a place to fill in cannot be automatic');
    // templates: create, edit, delete, restore the defaults
    const made = await t.call('POST', '/api/admissions/templates/save', { title: 'תזכורת קצרה', trigger: '', channels: ['sms', 'bogus'], body: '{שם פרטי} שלום, נא להשלים את התיק.' });
    assert.deepEqual([made.status, made.body.template.channels, made.body.template.trigger], [200, ['sms'], '']);
    assert.equal((await t.call('POST', '/api/admissions/templates/delete', { id: made.body.id })).status, 200);
    assert.equal((await t.call('POST', '/api/admissions/templates/delete', { id: 'tpl-waitlist' })).status, 200);
    assert.equal((await t.call('GET', '/api/admissions/templates')).body.missingDefaults, 1);
    assert.equal((await t.call('POST', '/api/admissions/templates/defaults', {})).body.added, 1);
    assert.equal((await t.call('GET', '/api/admissions/templates')).body.templates.find(x => x.id === 'tpl-submitted').auto, true, 'restoring does not overwrite what was changed');
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: an incoming message goes to the applicant, to each brother once, and an unknown number stores nothing', async () => {
  const t = await app();
  try {
    const m = t.module();
    const one = await t.applicant({ firstName: 'יחיד', phone: '+19295550501', phones: ['+19295550501'] });
    const brotherA = await t.applicant({ firstName: 'אח א', phone: '+972585550502', fatherPhone: '+972525550500', phones: ['+972585550502', '+972525550500'] });
    const brotherB = await t.applicant({ firstName: 'אח ב', fatherPhone: '052-555-0500', phones: ['+972525550500'] });
    const student = await t.applicant({ firstName: 'כבר תלמיד', phone: '+19295550504', phones: ['+19295550504'] });
    await t.db.query("UPDATE adm_applicants SET student_id = 's001', handed_at = now() WHERE id = $1", [student.id]);
    const other = await t.applicant({ firstName: 'מחזור אחר', phone: '+19295550505', phones: ['+19295550505'] });
    await t.db.query("UPDATE adm_applicants SET season = '5787' WHERE id = $1", [other.id]);
    const at = new Date(Date.now() - 3 * HOUR);

    // one applicant, by SMS
    let r = await m.incoming('sms', { id: 11, inboxId: 7001, phone: '(929) 555-0501', text: 'When will I get an answer?', at });
    assert.deepEqual(r.applicants, [one.id]);
    let msgs = await t.messages(one.id);
    assert.deepEqual(msgs.map(x => [x.direction, x.channel, x.address, x.body, x.status, x.handled_at]), [['in', 'sms', '+19295550501', 'When will I get an answer?', 'received', null]]);
    let row = await t.row(one.id);
    assert.equal(new Date(row.waiting_since).getTime(), at.getTime(), 'waiting since the moment he wrote');
    assert.equal(new Date(row.last_in_at).getTime(), at.getTime());
    assert.deepEqual(m.events.map(e => [e.kind, e.id, e.data.channel]), [['message.in', one.id, 'sms']]);
    // the provider delivers the same message again: stored once
    r = await m.incoming('sms', { id: 11, inboxId: 7001, phone: '+19295550501', text: 'When will I get an answer?', at });
    assert.deepEqual(r.applicants, []);
    assert.equal((await t.messages(one.id)).length, 1);
    // a second message does not move "waiting since"
    await m.incoming('sms', { id: 12, inboxId: 7002, phone: '+19295550501', text: 'Hello?', at: new Date() });
    row = await t.row(one.id);
    assert.equal(new Date(row.waiting_since).getTime(), at.getTime());
    assert.ok(new Date(row.last_in_at).getTime() > at.getTime());

    // the father's number is on the files of two brothers: each of them gets it, once
    r = await m.incoming('whatsapp', { waId: 'wamid.father-1', phone: '+972525550500', kind: 'text', text: 'שלום, אני האבא של שני הבחורים. מה מצב הרישום?', at: new Date() });
    assert.deepEqual(r.applicants.sort(), [brotherA.id, brotherB.id].sort());
    r = await m.incoming('whatsapp', { waId: 'wamid.father-1', phone: '+972525550500', kind: 'text', text: 'שלום, אני האבא של שני הבחורים. מה מצב הרישום?', at: new Date() });
    assert.deepEqual(r.applicants, []);
    for (const b of [brotherA, brotherB]) {
      msgs = await t.messages(b.id);
      assert.deepEqual(msgs.map(x => [x.channel, x.address, x.external_ref]), [['whatsapp', '+972525550500', `wamid.father-1#${b.id}`]]);
      assert.ok((await t.row(b.id)).waiting_since);
    }
    // the father is answered once, on one brother's file: his question is closed on both files (it is one message from one person)
    await m.incoming('sms', { id: 20, inboxId: 7020, phone: '+972585550502', text: 'שאלה אחרת של אח א בלבד', at: new Date() });
    await m.siteMessage(brotherB.id, 'שאלה של אח ב מהאזור האישי');
    await t.waIn('+972525550500', 'שלום, אני האבא של שני הבחורים. מה מצב הרישום?', new Date(), 'wamid.father-1');
    const answer = await t.call('POST', '/api/admissions/message/send', { ids: [brotherA.id], channel: 'whatsapp', to: 'parents', body: 'הרישום של שניהם התקבל.' });
    assert.deepEqual([answer.body.sent, t.wa.sent.at(-1).kind, t.wa.sent.at(-1).to], [1, 'text', '+972525550500']);
    assert.equal((await t.row(brotherA.id)).waiting_since, null);
    const openB = (await t.messages(brotherB.id)).filter(x => !x.handled_at);
    assert.deepEqual(openB.map(x => x.channel), ['site'], 'the message of the father is closed on the file of the brother too; the own question of the brother is still open');
    assert.equal(new Date((await t.row(brotherB.id)).waiting_since).getTime(), new Date(openB[0].at).getTime());
    // opening the other brother's thread does not copy onto it the answer that was sent about the first
    const threadB = (await t.call('GET', `/api/admissions/thread?id=${brotherB.id}`)).body;
    assert.deepEqual(threadB.items.map(x => [x.direction, x.channel, x.handled]), [['in', 'whatsapp', true], ['in', 'site', false]]);
    assert.equal(threadB.items[0].who, 'father');
    // "no answer needed" on a message that two brothers share closes it on both
    r = await m.incoming('whatsapp', { waId: 'wamid.father-2', phone: '+972525550500', kind: 'text', text: 'תודה רבה!', at: new Date() });
    assert.equal(r.applicants.length, 2);
    await t.call('POST', '/api/admissions/message/handled', { id: Number((await t.messages(brotherA.id)).at(-1).id) });
    assert.equal((await t.messages(brotherB.id)).find(x => x.body === 'תודה רבה!').handled_at != null, true);
    assert.equal((await t.row(brotherA.id)).waiting_since, null);

    // an unknown number, an applicant of another season, a reaction, a broken message: nothing is stored
    const before = (await t.db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n;
    assert.deepEqual((await m.incoming('sms', { id: 13, inboxId: 7003, phone: '+19295559999', text: 'wrong number', at: new Date() })).applicants, []);
    assert.deepEqual((await m.incoming('whatsapp', { waId: 'wamid.x', phone: '+19295550505', kind: 'text', text: 'last year', at: new Date() })).applicants, []);
    assert.deepEqual((await m.incoming('whatsapp', { waId: 'wamid.y', phone: '+19295550501', kind: 'reaction', text: '👍', at: new Date() })).applicants, []);
    assert.deepEqual((await m.incoming('whatsapp', null)).applicants, []);
    assert.deepEqual((await m.incoming('telegram', { phone: '+19295550501', text: 'x' })).applicants, []);
    assert.deepEqual((await m.incoming('sms', { phone: '12', text: 'x' })).applicants, []);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n, before);
    // an applicant who is already a student: kept in the thread, but he is not put in the waiting queue
    await m.incoming('sms', { id: 14, inboxId: 7004, phone: '+19295550504', text: 'I will be late today', at: new Date() });
    assert.equal((await t.messages(student.id)).length, 1);
    assert.equal((await t.row(student.id)).waiting_since, null);
    // a picture with no text
    await m.incoming('whatsapp', { waId: 'wamid.pic', phone: '+19295550501', kind: 'image', text: '', at: new Date() });
    assert.equal((await t.messages(one.id)).at(-1).body, '(תמונה)');

    // the real wiring: a WhatsApp message that reaches the server's webhook enters the applicant's thread
    const res = await fetch(`${t.base}/api/wa/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=test' },
      body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '19295550501', profile: { name: 'x' } }], messages: [{ id: 'wamid.hook-1', from: '19295550501', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'נשלח דרך השרת' } }] } }] }] }) });
    assert.equal(res.status, 200);
    for (let i = 0; i < 100 && !(await t.messages(one.id)).some(x => x.body === 'נשלח דרך השרת'); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await t.messages(one.id)).filter(x => x.body === 'נשלח דרך השרת').length, 1);
    // and opening the thread afterwards does not add it a second time
    const thread = (await t.call('GET', `/api/admissions/thread?id=${one.id}`)).body;
    assert.equal(thread.items.filter(x => x.body === 'נשלח דרך השרת').length, 1);

    // the waiting queue: the longest wait first, with the last message
    const q = (await t.call('GET', '/api/admissions/message/waiting')).body;
    assert.deepEqual(q.rows.map(x => x.id), [one.id, brotherB.id]);
    assert.deepEqual([q.rows[0].last.channel, q.rows[0].last.who, q.counts.total, q.rows[1].last.channel], ['whatsapp', 'student', 2, 'site']);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: a question from the personal area marks him as waiting, "no answer needed" clears it, and it can be undone', async () => {
  const t = await app();
  try {
    const m = t.module();
    const a = await t.applicant({ email: 'talmid601@example.test', emails: ['talmid601@example.test'] });
    await assert.rejects(m.siteMessage(a.id, '   '), e => e.status === 400);
    await assert.rejects(m.siteMessage('nope', 'שלום'), e => e.status === 404);
    const QUESTION = 'האם אפשר לעדכן את הטלפון שכתבתי בטופס?';
    const first = await m.siteMessage(a.id, `  ${QUESTION}\r\n `);
    assert.ok(first.ok && first.id);
    await m.siteMessage(a.id, 'x'.repeat(5000));
    const msgs = await t.messages(a.id);
    assert.deepEqual(msgs.map(x => [x.direction, x.channel, x.status, x.body.length]), [['in', 'site', 'received', QUESTION.length], ['in', 'site', 'received', 2000]]);
    assert.equal(msgs[0].body, QUESTION);
    const since = (await t.row(a.id)).waiting_since;
    assert.ok(since);
    assert.deepEqual(m.events.map(e => [e.kind, e.data.channel]), [['message.in', 'site'], ['message.in', 'site']]);
    let q = (await t.call('GET', '/api/admissions/message/waiting')).body;
    assert.deepEqual([q.rows.length, q.rows[0].id, q.rows[0].open, q.rows[0].tone, q.rows[0].last.channel], [1, a.id, 2, 'fresh', 'site']);
    // one message is marked: he still waits for the other
    let r = await t.call('POST', '/api/admissions/message/handled', { id: Number(msgs[0].id) });
    assert.deepEqual([r.status, r.body.marked], [200, 1]);
    assert.ok((await t.row(a.id)).waiting_since);
    // "no answer needed" for the applicant: cleared, and written in his history
    r = await t.call('POST', '/api/admissions/message/handled', { applicantId: a.id });
    assert.deepEqual([r.status, r.body.waitingSince], [200, null]);
    assert.equal((await t.row(a.id)).waiting_since, null);
    assert.ok((await t.messages(a.id)).every(x => x.handled_at && x.handled_by === 'u-admin'));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM adm_events WHERE applicant_id = $1 AND kind = 'message.handled'", [a.id])).rows[0].n, 1);
    assert.equal((await t.call('GET', '/api/admissions/message/waiting')).body.rows.length, 0);
    // undo: waiting again since the same moment
    r = await t.call('POST', '/api/admissions/message/waiting', { applicantId: a.id, since: new Date(since).toISOString() });
    assert.equal(r.status, 200);
    assert.equal(new Date((await t.row(a.id)).waiting_since).getTime(), new Date(since).getTime());
    assert.equal((await t.messages(a.id)).filter(x => !x.handled_at).length, 1);
    // an internal note is not an answer
    r = await t.call('POST', '/api/admissions/message/note', { id: a.id, text: 'דיברתי עם אביו בטלפון' });
    assert.equal(r.status, 200);
    assert.ok((await t.row(a.id)).waiting_since);
    const thread = (await t.call('GET', `/api/admissions/thread?id=${a.id}`)).body;
    assert.deepEqual(thread.items.at(-1), { ...thread.items.at(-1), channel: 'note', who: 'note', by: 'אדמין (הדגמה)', body: 'דיברתי עם אביו בטלפון' });
    assert.equal(t.transports.log.length, 0, 'a note is sent to nobody');
    // a mark by hand, for someone who did not write (a promise on the phone)
    const b = await t.applicant({});
    assert.equal((await t.call('POST', '/api/admissions/message/waiting', { applicantId: b.id })).status, 200);
    q = (await t.call('GET', '/api/admissions/message/waiting')).body;
    assert.deepEqual(q.rows.map(x => [x.id, x.last]).find(x => x[0] === b.id), [b.id, null]);
    // the colours of the queue follow the setting
    await t.db.query("UPDATE adm_applicants SET waiting_since = now() - interval '30 hours' WHERE id = $1", [a.id]);
    await t.db.query("UPDATE adm_applicants SET waiting_since = now() - interval '5 days' WHERE id = $1", [b.id]);
    q = (await t.call('GET', '/api/admissions/message/waiting')).body;
    assert.deepEqual(q.rows.map(x => [x.id, x.tone, x.days]), [[b.id, 'late', 5], [a.id, 'warn', 1]]);
    assert.deepEqual([q.counts.late, q.slaDays], [1, 2]);
    assert.deepEqual((await t.call('GET', '/api/admissions/message/waiting?late=1')).body.rows.map(x => x.id), [b.id]);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: the thread merges every channel, oldest first, with no duplicates', async () => {
  // the demo mailbox: one letter from each of these people (the first two also get the demo's "difficult" letters, so the father is third)
  const mail = createDemoMailService([{ name: 'משפחה אחרת', email: 'other1@example.test' }, { name: 'עוד משפחה', email: 'other2@example.test' }, { name: 'משפחת בדיקה', email: 'abba701@example.test' }, { name: 'משפחת לא נענו', email: 'abba704@example.test' }]);
  const t = await app({ mail });
  try {
    const m = t.module({ mail });
    const a = await t.applicant({ firstName: 'מנחם', phone: '+19295550701', email: 'talmid701@example.test', fatherEmail: 'abba701@example.test', emails: ['talmid701@example.test', 'abba701@example.test'], phones: ['+19295550701'] });
    const ago = h => new Date(Date.now() - h * HOUR);
    // a WhatsApp message and an SMS that arrived before the file existed (they are only in the general stores)
    await t.waIn('+19295550701', 'שלום, רציתי לשאול על הרישום', ago(50));
    await t.db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, status, at) VALUES ('wamid.staff-1','out','+19295550701','text',$1,'delivered',$2)", [cipher.encrypt('ענינו ממסך הוואטסאפ הכללי'), ago(49)]);
    await t.db.query("INSERT INTO sms_incoming (inbox_id, phone, body_enc, received_at) VALUES (9001, '+19295550701', $1, $2)", [cipher.encrypt('An old SMS'), ago(48)]);
    // the demo mailbox holds one letter from the father (16 hours ago)
    await m.siteMessage(a.id, 'שאלה מהאזור האישי');
    // our answer by e-mail goes from the mailbox, into the father's thread
    const first = (await t.call('GET', `/api/admissions/thread?id=${a.id}`)).body;
    assert.deepEqual(first.replies, [{ address: 'abba701@example.test', subject: 'Re: שאלה לגבי הנוכחות' }]);
    const sent = await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'email', address: 'abba701@example.test', body: 'קיבלנו, תודה.', batchId: key(1) });
    assert.deepEqual([sent.body.sent, sent.body.results[0].address], [1, 'abba701@example.test']);
    assert.deepEqual([mail.sent.length, mail.sent[0].threadId, mail.sent[0].subject, mail.sent[0].inReplyTo], [1, 'demo-t3', 'Re: שאלה לגבי הנוכחות', '<demo-3@example.test>']);
    assert.equal(t.transports.log.length, 0, 'with the mailbox connected the e-mail goes from it, so the answer stays in one thread');
    await t.call('POST', '/api/admissions/message/send', { ids: [a.id], channel: 'sms', to: 'student', body: 'תזכורת קצרה', batchId: key(2) });

    const thread = (await t.call('GET', `/api/admissions/thread?id=${a.id}&fresh=1`)).body;
    const shape = thread.items.map(x => [x.direction, x.channel, x.who, x.body.split('\n')[0].slice(0, 26)]);
    assert.deepEqual(shape, [
      ['in', 'whatsapp', 'student', 'שלום, רציתי לשאול על הרישו'],
      ['out', 'whatsapp', 'us', 'ענינו ממסך הוואטסאפ הכללי'],
      ['in', 'sms', 'student', 'An old SMS'],
      ['in', 'email', 'father', 'שלום,'],
      ['in', 'site', 'student', 'שאלה מהאזור האישי'],
      ['out', 'email', 'us', 'קיבלנו, תודה.'],
      ['out', 'sms', 'us', 'תזכורת קצרה'],
    ]);
    const times = thread.items.map(x => new Date(x.at).getTime());
    assert.deepEqual(times, [...times].sort((x, y) => x - y), 'oldest first');
    assert.deepEqual(thread.items.map(x => x.by), [null, 'נשלח ממסך אחר', null, null, null, 'אדמין (הדגמה)', 'אדמין (הדגמה)']);
    assert.deepEqual([thread.items[1].delivery, thread.items[1].to, thread.items[5].to, thread.items[3].subject], ['delivered', 'student', 'father', 'שאלה לגבי הנוכחות']);
    assert.match(thread.items[3].link, /^\/mail\?account=hanhala&label=ALL&thread=demo-t3$/);
    assert.equal(thread.waitingSince, null, 'he was answered');
    assert.ok(thread.items.filter(x => x.direction === 'in').every(x => x.handled === true));
    // reading again (and again with a forced refresh of the mailbox) adds nothing: the e-mail we sent is in the mailbox too, and appears once
    const again = (await t.call('GET', `/api/admissions/thread?id=${a.id}&fresh=1`)).body;
    assert.deepEqual(again.items.map(x => x.id), thread.items.map(x => x.id));
    assert.equal((await t.messages(a.id)).length, 7);

    // a new letter from the father, answered from the general mail screen: both appear, and he is not left "waiting"
    await mail.send('hanhala', { to: ['hanhala@example.test'], subject: 'x', text: 'x' });        // unrelated mail: not his
    const b = await t.applicant({ firstName: 'לוי', email: 'talmid702@example.test', emails: ['talmid702@example.test'] });
    await mail.send('hanhala', { to: ['talmid702@example.test'], cc: [], subject: 'בעניין הרישום', text: 'נשלח ממסך המייל הכללי' });
    const tb = (await t.call('GET', `/api/admissions/thread?id=${b.id}`)).body;
    assert.deepEqual(tb.items.map(x => [x.direction, x.channel, x.by, x.body]), [['out', 'email', 'נשלח ממסך אחר', 'נשלח ממסך המייל הכללי']]);
    assert.equal(tb.waitingSince, null);
    // his brother's file gets the father's letter too. The answer went to the father from the first file, so the letter is not left open here.
    const c = await t.applicant({ firstName: 'שמעון', fatherEmail: 'abba701@example.test', emails: ['abba701@example.test'] });
    const tc = (await t.call('GET', `/api/admissions/thread?id=${c.id}`)).body;
    assert.deepEqual(tc.items.map(x => [x.direction, x.channel, x.handled]), [['in', 'email', true]]);
    assert.equal(tc.waitingSince, null);
    // a letter that nobody answered, seen for the first time when the file is opened: he is waiting since the letter (23 hours), not since now
    const d = await t.applicant({ firstName: 'נפתלי', fatherEmail: 'abba704@example.test', emails: ['abba704@example.test'] });
    const td = (await t.call('GET', `/api/admissions/thread?id=${d.id}`)).body;
    assert.deepEqual(td.items.map(x => [x.direction, x.channel, x.handled, x.subject]), [['in', 'email', false, 'תור לרופא']]);
    assert.ok(Math.abs(Date.now() - new Date(td.waitingSince).getTime() - 23 * HOUR) < 60_000, td.waitingSince);
    assert.equal((await t.call('GET', '/api/admissions/message/waiting')).body.rows[0].id, d.id);
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: the daily task goes only to the responsible users, with their applicants', async () => {
  const t = await app();
  try {
    const m = t.module();
    const mk = async (name, fields, hoursAgo) => { const a = await t.applicant({ firstName: name }); await t.db.query('UPDATE adm_applicants SET waiting_since = $2, assigned_to = $3 WHERE id = $1', [a.id, new Date(Date.now() - hoursAgo * HOUR), fields.assigned ?? null]); return a; };
    const late1 = await mk('ראובן', { assigned: 'u-manager' }, 5 * 24);
    const late2 = await mk('שמעון', { assigned: 'u-manager' }, 3 * 24);
    await mk('לוי', { assigned: 'u-admin' }, 2);                       // waits two hours: not late
    const orphan = await mk('יהודה', {}, 4 * 24);                      // nobody is responsible
    const gone = await mk('יששכר', { assigned: 'u-registrar' }, 6 * 24);   // his "responsible" has no access to admissions
    const tasks = async () => (await t.db.query("SELECT id, user_id, kind, title, note, status, context FROM reminders WHERE kind = 'task' ORDER BY user_id")).rows;

    const r = await m.slaRun();
    assert.deepEqual([r.ran, r.users, r.applicants], [true, 2, 4]);
    let rows = await tasks();
    assert.deepEqual(rows.map(x => x.user_id), ['u-admin', 'u-manager'], 'only who is responsible: not the mashgiach, not the registrar');
    const admin = rows.find(x => x.user_id === 'u-admin');
    const manager = rows.find(x => x.user_id === 'u-manager');
    // the manager: his two, and the two that have nobody (they go to whoever manages admissions)
    assert.match(manager.title, /^קבלת תלמידים: 4 מועמדים ממתינים לתשובה יותר מיומיים$/);
    for (const a of [late1, late2, orphan, gone]) assert.ok(manager.note.includes(a.firstName), a.firstName);
    assert.ok(!manager.note.includes('לוי'));
    assert.match(manager.note, /ראובן \(5 ימים\)/);
    // the admin: only the two that have nobody. The one that is his waits two hours, so he is not listed.
    assert.match(admin.title, /2 מועמדים ממתינים/);
    assert.ok(admin.note.includes('יהודה') && admin.note.includes('יששכר') && !admin.note.includes('ראובן') && !admin.note.includes('לוי'));
    assert.deepEqual(admin.context, { type: 'link', path: '/admissions/messages?tab=waiting&who=mine', label: 'ממתינים לתשובה שלנו' });
    // once a day
    assert.deepEqual(await m.slaRun(), { ran: false, reason: 'done-today' });
    assert.equal((await tasks()).length, 2);
    // the next run (forced here) updates the open task instead of adding one, and closes a task that has nobody left
    await t.db.query('UPDATE adm_applicants SET waiting_since = NULL WHERE id = ANY($1)', [[orphan.id, gone.id, late2.id]]);
    const again = await t.call('POST', '/api/admissions/message/remind', {});
    assert.deepEqual([again.status, again.body.users, again.body.applicants], [200, 1, 1]);
    rows = await tasks();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(x => [x.user_id, x.status]), [['u-admin', 'done'], ['u-manager', 'open']]);
    assert.equal(rows.find(x => x.user_id === 'u-manager').id, manager.id, 'the same task, updated');
    assert.match(rows.find(x => x.user_id === 'u-manager').title, /ראובן בדיקה|בדיקה ראובן/);
    // a named fallback: applicants with nobody go only to him
    await t.db.query("UPDATE adm_applicants SET waiting_since = now() - interval '9 days' WHERE id = $1", [orphan.id]);
    assert.equal((await t.call('POST', '/api/admissions/message/config', { slaUsers: ['u-manager', 'u-registrar', 'nobody'] })).body.slaUsers.join(), 'u-manager');
    await m.slaRun({ force: true });
    rows = await tasks();
    assert.deepEqual(rows.filter(x => x.status === 'open').map(x => x.user_id), ['u-manager']);
    assert.ok(rows.find(x => x.user_id === 'u-manager').note.includes('יהודה'));
    // switched off in the settings: nothing runs
    await t.call('POST', '/api/admissions/settings', { settings: { slaRemind: false } });
    assert.deepEqual(await m.slaRun({ force: true }), { ran: false, reason: 'off' });
    await noServerFaults(t);
  } finally { await t.close(); }
});

test('adm messages: sendTo for people who are not applicants, send() for the other parts, and the demo seed', async () => {
  const t = await app({ seed: true });
  try {
    const m = t.module();
    // a recommender: e-mail first, the reason when nothing can be sent, no row on any applicant
    const before = (await t.db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n;
    assert.deepEqual(await m.sendTo({ email: 'Rosh@Example.TEST', phone: '+972535552001', name: 'הרב בדיקה' }, { subject: 'בקשה להמלצות', body: 'שלום וברכה,\nנבקש למלא המלצה.' }), { ok: true, channel: 'email', address: 'rosh@example.test' });
    assert.deepEqual(await m.sendTo('+19295550801', { text: 'שלום', channel: 'sms' }), { ok: true, channel: 'sms', address: '+19295550801' });
    assert.deepEqual(await m.sendTo('+97235550802', { text: 'שלום', channel: 'sms' }), { ok: false, error: 'מספר קווי: אי אפשר לשלוח אליו SMS' });
    assert.deepEqual(await m.sendTo({}, { body: 'שלום' }), { ok: false, error: 'אין כתובת מייל או מספר טלפון תקינים' });
    assert.deepEqual(await m.sendTo('rosh@example.test', { body: '' }), { ok: false, error: 'צריך לכתוב את ההודעה' });
    assert.equal((await m.sendTo('+19295550803', { body: 'שלום', channel: 'whatsapp' })).ok, true);
    assert.equal(t.wa.sent.at(-1).kind, 'template');
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n, before);

    // send(): one applicant, the result as one object
    const a = await t.applicant({ email: 'talmid801@example.test', emails: ['talmid801@example.test'] });
    const ok = await m.send({ id: 'u-manager', name: 'מנהל' }, { applicantId: a.id, channel: 'email', subject: 'בדיקה', body: 'שלום {שם פרטי}' });
    assert.deepEqual([ok.ok, ok.status, ok.channel, ok.address], [true, 'sent', 'email', 'talmid801@example.test']);
    const none = await m.send(null, { applicantId: a.id, channel: 'sms', body: 'שלום' });
    assert.deepEqual([none.ok, none.status, none.error], [false, 'skipped', 'אין מספר טלפון בתיק']);
    await assert.rejects(m.send(null, { body: 'x' }), e => e.status === 400);
    assert.deepEqual(await m.counts(), { waiting: (await t.db.query("SELECT count(*)::int AS n FROM adm_applicants WHERE waiting_since IS NOT NULL AND season = '5788' AND merged_into IS NULL")).rows[0].n,
      late: (await t.db.query("SELECT count(*)::int AS n FROM adm_applicants WHERE waiting_since <= now() - interval '2 days' AND season = '5788' AND merged_into IS NULL")).rows[0].n });

    // the demo seed: templates, threads on every channel, failures, and a waiting queue from an hour to twelve days
    const q = (await t.call('GET', '/api/admissions/message/waiting')).body;
    assert.ok(q.rows.length >= 9, `waiting: ${q.rows.length}`);
    assert.ok(q.rows.every(x => x.last), 'everyone who waits has the message he waits on');
    assert.ok(q.rows[0].hours >= 11 * 24 && q.rows.at(-1).hours <= 2, `from ${q.rows.at(-1).hours} hours to ${q.rows[0].hours} hours`);
    assert.deepEqual(q.rows.map(x => x.hours), [...q.rows.map(x => x.hours)].sort((x, y) => y - x), 'the longest wait first');
    const channels = new Set((await t.db.query('SELECT DISTINCT channel FROM adm_messages')).rows.map(x => x.channel));
    assert.deepEqual([...channels].sort(), ['email', 'note', 'site', 'sms', 'whatsapp']);
    const box = (await t.call('GET', '/api/admissions/message/outbox?status=failed')).body;
    assert.ok(box.rows.length >= 3 && box.rows.every(x => x.error));
    const tpl = (await t.call('GET', '/api/admissions/templates')).body.templates;
    assert.deepEqual(tpl.filter(x => x.auto).map(x => x.id), ['tpl-submitted']);
    // seeding twice changes nothing
    const count = (await t.db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n;
    await seedDemo(t.db, cipher, { applicants: [] });
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM adm_messages')).rows[0].n, count);
    // no real-looking data: only example.test addresses and 555 numbers
    const addresses = (await t.db.query('SELECT DISTINCT address FROM adm_messages WHERE address IS NOT NULL')).rows.map(x => x.address);
    assert.ok(addresses.every(x => /@example\.test$/.test(x) || /^\+(1\d{3}555\d{4}|9725\d555\d{4})$/.test(x)), addresses.filter(x => !/@example\.test$/.test(x) && !/555/.test(x)).join());
    // people search for the recipients picker
    const people = (await t.call('GET', `/api/admissions/message/people?q=${encodeURIComponent(String(q.rows[0].no))}`)).body;
    assert.ok(people.rows.some(x => x.id === q.rows[0].id));
    assert.equal((await t.call('GET', `/api/admissions/message/people?ids=${q.rows[0].id},${q.rows[1].id}`)).body.rows.length, 2);
    await noServerFaults(t);
  } finally { await t.close(); }
});
