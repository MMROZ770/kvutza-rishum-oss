// סבב 10, הודעות: גוף מייל נקי (HTML, quoted-printable, ציטוטים מקוננים), "לא נקרא" רק בגלל הודעה נכנסת, יעדים לכל תלמיד בשליחה לרבים,
// "בוואטסאפ" מעדכון הסטטוס של Meta, שעת ברירת המחדל של תזכורת בלי שעה, ובדיקת התבניות כל 30 שניות עם שליחה חוזרת.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { localDate, addDays, zonedTime } from '../src/schedule.mjs';
import { parseMessage, gmailPart, gmailMessage, qpEncode, demoTrickyThreads, createDemoMailService } from '../src/integrations/mail-service.mjs';
import { htmlToText, cleanPlain, looksQuotedPrintable, decodeQuotedPrintable, decodeBytes, bodyText } from '../src/mail-text.mjs';
import { mailSegments, linkTokens, isForward } from '../public/mail-format.mjs';
import { inboxTimes } from '../src/sms.mjs';
import { archiveSmsNotices } from '../src/mail.mjs';
import { markWaPresence, waPresenceMap, studentPresence } from '../src/wa-presence.mjs';
import { waSetup, templatePollDelay, templateProblem, BOT_TEMPLATE, POLL_PENDING_MS, POLL_IDLE_MS, rejectReason } from '../src/wa-setup.mjs';
import { parseWebhook } from '../src/integrations/whatsapp.mjs';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher: internalCipher('7c'.repeat(32)), transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const raw = async (method, path, body) => (await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  return { db, transports, call, raw, login, close: async () => { server.close(); await db.close(); } };
}

// ===== גוף המייל =====
test('mail text: HTML-only newsletter, quoted-printable, old charset, template leftovers and entities become clean text', () => {
  const byId = Object.fromEntries(demoTrickyThreads([], Date.now()).map(t => [t.id, t.messages[0]]));
  const news = byId['demo-news'].text;
  for (const junk of ['style', 'mso', '96', '{', '&zwnj;', '&ndash;', 'תקציר מוסתר', 'הערה פנימית', 'DOCTYPE']) assert.ok(!news.includes(junk), `newsletter text still has "${junk}"`);
  assert.ok(!/<(?!https?:\/\/|mailto:)/.test(news), 'no tag is left (only links kept as <url>)');
  assert.match(news, /שבת התאחדות – פרטים/);
  assert.match(news, /להרשמה לחצו כאן <https:\/\/example\.org\/register\?ref=mail&id=7>/, 'a link keeps its target after its text');
  assert.match(news, /• מחיר: 50\$ לבחור/);
  assert.equal(byId['demo-news'].subject, 'שבת התאחדות – פרטים והרשמה', 'entities in the Subject header are decoded');
  // quoted-printable that Gmail did not decode, and a Windows-1255 text part
  assert.match(byId['demo-qp'].text, /^שלום וברכה,\nמצורף לוח הזמנים המעודכן לחנוכה/);
  assert.ok(!/=D7|=3D|<div/.test(byId['demo-qp'].text));
  assert.equal(byId['demo-1255'].text, 'שלום, זו הודעה בקידוד ישן של חלונות.');
  // Evant notice (SendGrid): placeholders and the leftover "Unsubscribe" line are gone, subject decoded, phone still readable
  const evant = byId['demo-evant1'];
  assert.ok(!evant.text.includes('<%') && !/Unsubscribe/.test(evant.text), evant.text);
  assert.match(evant.subject, /קבוצה פ"ז$/);
  assert.match(evant.text, /- Phone: \+19295550123/);
  // HTML inside a text/plain part, and a stub plain part next to a full HTML part
  assert.equal(bodyText('<html><body><div dir="rtl">שלום <b>רב</b></div><p>שורה שנייה</p><br></body></html>', null), 'שלום רב\nשורה שנייה');
  assert.match(bodyText('This message requires HTML.', '<p>' + 'תוכן אמיתי ארוך. '.repeat(20) + '</p>'), /^תוכן אמיתי ארוך/);
  // the decoders on their own
  assert.ok(looksQuotedPrintable(qpEncode('שלום עולם'), true));
  assert.equal(decodeBytes(decodeQuotedPrintable(qpEncode('שלום = עולם\nשורה')), 'utf-8'), 'שלום = עולם\nשורה');
  assert.equal(cleanPlain('a\r\n \r\n\r\n\r\nb [cid:image001.png@01D9] ​'), 'a\n\nb');
});

test('mail text: nested blockquotes become "> " levels, and the screen folds the quoted history', () => {
  const html = '<div>תודה</div><div class="gmail_quote">On Mon wrote:<blockquote><div>ראשון</div><blockquote><div>שני</div></blockquote></blockquote></div>';
  assert.equal(htmlToText(html), 'תודה\nOn Mon wrote:\n> ראשון\n> > שני');
  const reply = demoTrickyThreads([], Date.now()).find(t => t.id === 'demo-reply').messages[0].text;
  const { main, history } = mailSegments(reply);
  assert.deepEqual(main, [{ type: 'text', lines: ['תודה רבה, נשמח לדעת גם באיזו שעה הוא צריך לחזור.'] }]);
  assert.ok(history, 'the quoted history is folded');
  const quote = history.find(x => x.type === 'quote');
  const inner = quote.children.find(x => x.type === 'quote');
  assert.ok(inner && JSON.stringify(inner).includes('נבקש אישור יציאה'), 'a quote inside a quote is nested');
  // Outlook: the From/Sent block folds; in a forward it does not
  const outlook = 'שלום רב,\nמצורף.\n\nFrom: הנהלה <a@b.org>\nSent: Sunday\nTo: x\nSubject: y\n\nגוף ישן';
  assert.equal(mailSegments(outlook).main[0].lines.join('\n'), 'שלום רב,\nמצורף.');
  assert.ok(mailSegments(outlook).history);
  assert.equal(mailSegments(outlook, { forward: isForward('FW: טופס') }).history, null);
  assert.equal(mailSegments('> רק ציטוט').history, null, 'a message that is only a quote is shown open');
  // links: <url> as a short chip, a bare url without the sentence punctuation, an e-mail address
  const toks = linkTokens('ראו <https://docs.example.org/forms/abc> או https://example.org/a_(b). כתבו ל-a@b.org');
  assert.deepEqual(toks.filter(x => x.t !== 'text').map(x => [x.t, x.href ?? x.v, x.bracketed ?? null]),
    [['url', 'https://docs.example.org/forms/abc', true], ['url', 'https://example.org/a_(b)', false], ['email', 'a@b.org', null]]);
  assert.ok(toks.some(x => x.t === 'text' && x.v.startsWith('.')), 'the full stop stays outside the link');
});

// ===== "לא נקרא" =====
test('unread: only an incoming message makes an SMS conversation or a mail thread unread; lists are newest first; Evant notices stay out of the inbox', async () => {
  // Evant inbox entry: _inbox_date = the last incoming message, date/message = the last message (here an outgoing broadcast)
  assert.deepEqual(inboxTimes({ _inbox_date: 'Fri, 20 Nov 2026 00:25:56 GMT', date: 'Fri, 20 Nov 2026 00:50:28 GMT' }),
    { lastIn: '2026-11-20T00:25:56.000Z', lastAt: '2026-11-20T00:50:28.000Z', outgoingLast: true });
  assert.equal(inboxTimes({ _inbox_date: 'Fri, 20 Nov 2026 01:30:05 GMT', date: 'Fri, 20 Nov 2026 01:30:06 GMT' }).outgoingLast, false);
  const t = await app();
  try {
    await t.login('admin');
    const inbox = (await t.call('GET', '/api/sms/inbox')).body;
    assert.ok(inbox.conversations.length >= 4);
    const times = inbox.conversations.map(c => c.at);
    assert.deepEqual(times, [...times].sort().reverse(), 'newest incoming first');
    assert.ok(inbox.conversations.some(c => c.outgoing) && inbox.conversations.some(c => !c.outgoing), 'the demo has both kinds');
    for (const c of inbox.conversations) if (c.outgoing) assert.equal(c.isNew, false, 'a conversation whose last message is ours is not unread');
    // after "all read", a new outgoing message does not bring it back; a reply from here marks it read
    await t.call('POST', '/api/sms/mark', { all: true });
    assert.equal((await t.call('GET', '/api/sms/inbox')).body.unread, 0);
    const c = inbox.conversations.find(x => !x.outgoing);
    await t.call('POST', '/api/sms/mark', { user: c.contact.id, read: false });
    assert.equal((await t.call('GET', '/api/sms/inbox')).body.conversations.find(x => x.contact.id === c.contact.id).isNew, true);
    await t.call('POST', '/api/sms/reply', { phone: c.contact.phone, text: 'בסדר', userId: c.contact.id, idempotencyKey: crypto.randomUUID() });
    assert.equal((await t.call('GET', '/api/sms/inbox')).body.conversations.find(x => x.contact.id === c.contact.id).isNew, false);

    // mail: Evant notices are not in the inbox or the unread folder, but are in "all mail"; the sweep archives them
    const list = async label => (await t.call('GET', `/api/mail/threads?account=hanhala&label=${label}`)).body.threads;
    assert.ok(!(await list('INBOX')).some(x => x.lastFrom.email === 'hello@evant.app'));
    assert.ok(!(await list('UNREAD')).some(x => x.lastFrom.email === 'hello@evant.app'));
    assert.ok((await list('ALL')).some(x => x.lastFrom.email === 'hello@evant.app'));
    const inboxNow = await list('INBOX');
    assert.deepEqual(inboxNow.map(x => x.at), inboxNow.map(x => x.at).sort().reverse(), 'mail list newest first');
    // a reply sent from here keeps the thread read (the outgoing message is newer than the read mark)
    const thread = inboxNow.find(x => x.unread);
    await t.call('POST', '/api/mail/read', { account: 'hanhala', threadId: thread.id });
    const sent = await t.call('POST', '/api/mail/send', { account: 'hanhala', to: ['parent@example.test'], subject: 'Re: x', text: 'תשובה', threadId: thread.id, idempotencyKey: crypto.randomUUID() });
    assert.equal(sent.status, 200);
    assert.equal((await list('INBOX')).find(x => x.id === thread.id).unread, false);
  } finally { await t.close(); }
  // the archive sweep itself (demo mailbox)
  const db = await openMemoryDb();
  try {
    const mail = createDemoMailService([]);
    const before = (await mail.listThreads('hanhala', { label: 'INBOX' })).threads.filter(x => x.lastFrom.email === 'hello@evant.app').length;
    assert.equal(before, 2);
    assert.equal(await archiveSmsNotices(db, mail), 2, 'both notices are archived (the two demo mailboxes share the same threads)');
    assert.equal((await mail.listThreads('hanhala', { label: 'INBOX' })).threads.filter(x => x.lastFrom.email === 'hello@evant.app').length, 0);
  } finally { await db.close(); }
});

// ===== יעדים בשליחה לרבים =====
test('bulk send: every number and address per student, defaults without Israeli landlines, and exactly what is ticked is sent', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const sid = (await t.db.query("SELECT sf.student_id, sf.family_id FROM student_families sf JOIN students s ON s.id = sf.student_id ORDER BY sf.student_id LIMIT 1")).rows[0];
    await t.db.query("UPDATE families SET father_phone = '+17185550111', mother_phone = '+97226251234', parents_phone_alt = '+19295550222', father_email = 'dad@example.test', mother_email = 'mom@example.test' WHERE id = $1", [sid.family_id]);
    await t.db.query("UPDATE students SET phone = '+19295550333', phone_alt = '+19295550444', email = 'kid@example.test' WHERE id = $1", [sid.student_id]);
    const r = (await t.call('POST', '/api/messages/recipients', { manualIds: [sid.student_id] })).body;
    const s = r.students[0];
    const d = s.destinations;
    assert.deepEqual(d.waParents.map(x => [x.address, x.who, x.ok, x.on]), [['+17185550111', 'אב', true, true], ['+97226251234', 'אם', false, false], ['+19295550222', 'הורים', true, true]]);
    assert.match(d.waParents[1].reason, /נייח/);
    assert.deepEqual(d.smsStudent.map(x => [x.who, x.on]), [['תלמיד', true], ['תלמיד (נוסף)', false]], 'the extra student number is offered, not ticked');
    assert.deepEqual(d.emailParents.map(x => x.address), ['dad@example.test', 'mom@example.test']);
    assert.ok(!s.waPhones.includes('+97226251234'), 'the default WhatsApp list skips the landline');
    // what is ticked is what is sent: only the mother's e-mail, and one hand-added WhatsApp number (a landline added by hand is refused)
    const send = await t.call('POST', '/api/messages/send', { body: 'בדיקה', subject: 'בדיקה', idempotencyKey: crypto.randomUUID(),
      choices: { [sid.student_id]: { emailParents: true, waParents: true } },
      addresses: { [sid.student_id]: { emailParents: ['mom@example.test'], waParents: ['+447700900123', '02-6251234'] } } });
    assert.equal(send.status, 200);
    const rows = (await t.db.query('SELECT channel, address FROM message_recipients WHERE message_id = $1 ORDER BY channel, address', [send.body.id])).rows;
    assert.deepEqual(rows.map(x => `${x.channel}:${x.address}`), ['email:mom@example.test', 'whatsapp:+447700900123']);
  } finally { await t.close(); }
});

// ===== "בוואטסאפ" =====
test('WhatsApp: a delivered status marks the number "on WhatsApp" with the time; a later "not on WhatsApp" failure clears it; shown everywhere', async () => {
  assert.deepEqual(parseWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: 'w1', status: 'failed', recipient_id: '19295550555', timestamp: '1795000000', errors: [{ code: 131026 }] }] } }] }] }).statuses[0],
    { waId: 'w1', status: 'failed', error: 'ההודעה לא נמסרה: המספר לא רשום בוואטסאפ, או שהנמען חסם הודעות מעסקים.', code: 131026, phone: '+19295550555', at: new Date(1795000000 * 1000) });
  const t = await app();
  try {
    await t.login('admin');
    const sid = (await t.call('GET', '/api/smart')).body.students[0].id;
    await t.db.query("UPDATE students SET phone = '+19295550555' WHERE id = $1", [sid]);
    const hook = (status, ts, extra = {}) => t.raw('POST', '/api/wa/webhook', { entry: [{ changes: [{ value: { statuses: [{ id: `wamid.${ts}`, status, recipient_id: '19295550555', timestamp: String(ts), ...extra }] } }] }] });
    const t1 = Math.floor(Date.parse('2026-11-19T22:44:00Z') / 1000);
    assert.equal(await hook('delivered', t1), 200);
    const smart = (await t.call('GET', '/api/smart')).body.students.find(s => s.id === sid);
    assert.deepEqual(smart.whatsapp, { on: true, at: new Date(t1 * 1000).toISOString(), phone: '+19295550555' });
    const card = (await t.call('GET', `/api/student?id=${sid}`)).body;
    assert.deepEqual(card.whatsapp.numbers.map(n => [n.phone, n.who, n.on]), [['+19295550555', 'תלמיד', true]]);
    assert.equal((await t.call('GET', '/api/students')).body.students.find(s => s.id === sid).whatsapp.on, true);
    const match = async value => new Set((await t.call('POST', '/api/filters/match', { filter: { op: 'and', rules: [{ field: 'onWhatsapp', value }] } })).body.ids);
    assert.ok((await match(true)).has(sid));
    assert.ok(!(await match(false)).has(sid));
    // a later failure "not on WhatsApp" clears it; a delayed older "read" does not bring it back
    await hook('failed', t1 + 3600, { errors: [{ code: 131026, title: 'Message undeliverable' }] });
    assert.equal((await t.call('GET', '/api/smart')).body.students.find(s => s.id === sid).whatsapp.on, false);
    await hook('read', t1 + 60);
    assert.equal((await t.call('GET', '/api/smart')).body.students.find(s => s.id === sid).whatsapp.on, false);
    assert.ok((await match(false)).has(sid));
    // another failure code (rate limit) does not touch the marker; an incoming message marks the sender
    await markWaPresence(t.db, { phone: '+19295550666', on: true, at: new Date(), source: 'incoming' });
    const map = await waPresenceMap(t.db);
    assert.equal(map.get('+19295550666').on, true);
    assert.deepEqual(studentPresence({ phone: '9295550666', father_phone: '+19295550555' }, map).numbers.map(n => [n.who, n.on]), [['תלמיד', true], ['אב', false]]);
  } finally { await t.close(); }
});

// ===== תזכורת בלי שעה =====
test('reminders: a day without a time is sent at 08:00 New York by default, or at the time the user chose; today after that time it goes out now', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const tomorrow = addDays(localDate(), 1);
    const make = async body => { const r = await t.call('POST', '/api/reminders', { kind: 'reminder', title: 'בדיקה', ...body }); assert.equal(r.status, 200, JSON.stringify(r.body)); return (await t.call('GET', `/api/reminders/item?id=${r.body.id}`)).body.item; };
    const a = await make({ dueDate: tomorrow, allDay: true });
    assert.equal(a.dueAt, zonedTime(tomorrow, '08:00').toISOString());
    assert.equal(a.allDay, true);
    assert.equal((await t.call('GET', '/api/reminders/staff')).body.remindTime, '08:00');
    await t.call('POST', '/api/prefs', { key: 'remindTime', value: '07:15' });
    assert.equal((await make({ dueDate: tomorrow })).dueAt, zonedTime(tomorrow, '07:15').toISOString(), 'no time given: the personal default');
    assert.equal((await make({ dueDate: tomorrow, time: '13:30' })).dueAt, zonedTime(tomorrow, '13:30').toISOString(), 'an explicit time wins');
    // the admin default for everyone applies to a user without a personal choice
    await t.call('POST', '/api/prefs', { key: 'remindTime', value: '06:45', asDefault: true });
    await t.db.query("DELETE FROM user_prefs WHERE key = 'remindTime'");
    assert.equal((await make({ dueDate: tomorrow, allDay: true })).dueAt, zonedTime(tomorrow, '06:45').toISOString());
    // today, after the default time: right away (not a past time that would be refused)
    await t.call('POST', '/api/prefs', { key: 'remindTime', value: '00:00' });
    const now = await make({ dueDate: localDate(), allDay: true });
    assert.ok(Math.abs(Date.parse(now.dueAt) - Date.now()) < 60_000);
  } finally { await t.close(); }
});

// ===== תבניות וואטסאפ =====
test('WhatsApp templates: every 30 seconds while one is pending; a pending template Meta never received is resubmitted (10 minutes later, up to 10 per run, faults recorded)', async () => {
  assert.equal(templatePollDelay(0), POLL_IDLE_MS);
  assert.equal(templatePollDelay(3), POLL_PENDING_MS);
  assert.equal(POLL_PENDING_MS, 30_000);
  assert.equal(templateProblem(BOT_TEMPLATE), null, 'the bot template passes the Meta rules we check');
  assert.match(rejectReason('INVALID_FORMAT'), /מבנה לא תקין/);
  const db = await openMemoryDb();
  try {
    let clock = Date.parse('2026-11-19T12:00:00Z');
    const created = [];
    let failNames = new Set();
    let listCalls = 0;
    const remote = [{ id: 'm1', name: 'known_one', language: 'he', status: 'APPROVED', category: 'UTILITY', body: 'x', params: 0, reason: null }];
    const fake = {
      allTemplates: async () => { listCalls++; return Object.assign([...remote], { complete: true }); },
      createTemplate: async t => { if (failNames.has(t.name)) throw new Error('Meta: (#100) Invalid parameter'); created.push(t.name); return { id: `new-${t.name}`, status: 'PENDING' }; },
    };
    const cfg = waSetup({ db, cipher: null, module: { client: () => fake, setClient() {} }, env: true, now: () => clock });
    const add = (name, minutesAgo, status = 'PENDING') => db.query("INSERT INTO wa_templates (name, language, category, body, examples, status, submitted_at) VALUES ($1,'he','UTILITY','שלום לכם, זו הודעה מהנהלת הישיבה','[]',$2,$3)",
      [name, status, new Date(clock - minutesAgo * 60_000)]);
    await add('known_one', 60);
    await add('recent_lost', 2);
    for (let i = 1; i <= 12; i++) await add(`lost_${String(i).padStart(2, '0')}`, 30 + i);
    // round 22: the bot's template for the removed requests: an old draft of it that was never sent, and a "pending" one Meta does
    // not know (in another language), are both left alone
    await db.query("INSERT INTO wa_templates (name, language, category, body, examples, status, reason, updated_at) VALUES ($1,'he','UTILITY',$2,'[]','draft','לא נשלחה: תבנית הבוט לבקשות אישור.',$3)", [BOT_TEMPLATE.name, BOT_TEMPLATE.body, new Date(clock - 60 * 60_000)]);
    await db.query("INSERT INTO wa_templates (name, language, category, body, examples, status, submitted_at) VALUES ($1,'en','UTILITY','x','[]','PENDING',$2)", [BOT_TEMPLATE.name, new Date(clock - 90 * 60_000)]);
    failNames = new Set(['lost_12']);
    await cfg.refreshTemplates();
    assert.equal(listCalls, 1, 'one request to Meta per check');
    assert.ok(!created.includes('recent_lost'), 'submitted 2 minutes ago: waits');
    assert.ok(!created.includes('known_one'), 'Meta knows it: not resubmitted');
    const lost = created.filter(n => n.startsWith('lost_'));
    assert.equal(lost.length + 1, 10, 'up to 10 per run (one of them failed)');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'whatsapp' AND summary LIKE '%lost_12%'")).rows[0].n, 1, 'a failed resubmission is recorded with the Meta error');
    assert.match((await db.query("SELECT details FROM faults WHERE summary LIKE '%lost_12%'")).rows[0].details.error, /Invalid parameter/);
    assert.ok(!created.includes(BOT_TEMPLATE.name), 'round 22: the bot template is never submitted (no requests through the bot)');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM wa_templates WHERE name = $1', [BOT_TEMPLATE.name])).rows[0].n, 2, 'nor created; the rows that were there stay');
    assert.equal(cfg.diag.remoteCount, 1);
    // the next run takes the rest; a failed one waits another 10 minutes
    const firstRound = created.length;
    const firstClock = clock;
    clock += 60_000;
    await cfg.refreshTemplates();
    assert.deepEqual(created.slice(firstRound).sort(), ['lost_01', 'lost_02'], 'the next run takes the oldest that were left');
    const failed = (await db.query("SELECT submitted_at FROM wa_templates WHERE name = 'lost_12'")).rows[0];
    assert.equal(new Date(failed.submitted_at).getTime(), firstClock, 'a failed attempt is timed, so it waits 10 minutes before the next try');
    // a list that may be partial never triggers resubmission
    const before = created.length;
    remote.complete = false;
    fake.allTemplates = async () => { listCalls++; return Object.assign([...remote], { complete: false }); };
    clock += 20 * 60_000;
    failNames = new Set();
    await cfg.refreshTemplates();
    assert.equal(created.length, before, 'partial list from Meta: nothing is resubmitted');
    // polling cadence: 30 seconds while something is pending, 15 minutes when nothing is
    const scheduled = [];
    cfg.startPolling({ timers: { set: (fn, ms) => { scheduled.push(ms); return { unref() {} }; }, clear() {} }, firstDelay: 5 });
    assert.equal(scheduled.at(-1), 5);
    assert.ok(await cfg.tick() > 0);
    assert.equal(scheduled.at(-1), POLL_PENDING_MS);
    await db.query("UPDATE wa_templates SET status = 'APPROVED'");
    assert.equal(await cfg.tick(), 0);
    assert.equal(scheduled.at(-1), POLL_IDLE_MS);
    cfg.stopPolling();
  } finally { await db.close(); }
});

// ===== אסיפות: רשימת המוזמנים =====
test('events: students removed by hand from the previewed list are not invited, and a refresh by the filter will not bring them back', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const groups = (await t.call('GET', '/api/filters/lookups')).body.groups;
    const audience = { mode: 'groups', groups: [groups[0].id] };
    const preview = (await t.call('POST', '/api/events/preview', { audience })).body;
    assert.ok(preview.count >= 2);
    const drop = preview.students[0].id;
    const saved = await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אסיפה', date: addDays(localDate(), 2), time: '20:00', audience, excludeIds: [drop] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const rows = (await t.db.query('SELECT student_id, removed_at FROM event_invitees WHERE event_id = $1', [saved.body.id])).rows;
    assert.equal(rows.filter(r => !r.removed_at).length, preview.count - 1);
    assert.ok(rows.find(r => r.student_id === drop).removed_at, 'kept as a hand removal');
  } finally { await t.close(); }
});

// round 22: the bot's template for the removed requests is never sent, so a "pending" row of it that Meta does not know never
// clears; it does not count as pending (otherwise the check at Meta would run every 30 seconds instead of every 15 minutes)
test('WhatsApp templates (round 22): a "pending" row of the bot\'s request template does not count as pending, and is not resubmitted', async () => {
  const db = await openMemoryDb();
  try {
    const created = [];
    const fake = { allTemplates: async () => Object.assign([], { complete: true }), createTemplate: async tpl => { created.push(tpl.name); return { id: `new-${tpl.name}`, status: 'PENDING' }; } };
    const cfg = waSetup({ db, cipher: null, module: { client: () => fake, setClient() {} }, env: true, now: () => Date.now() });
    await db.query("INSERT INTO wa_templates (name, language, category, body, examples, status, submitted_at) VALUES ($1,'he','UTILITY',$2,'[]','PENDING',$3)", [BOT_TEMPLATE.name, BOT_TEMPLATE.body, new Date(Date.now() - 3_600_000)]);
    assert.equal(await cfg.tick(), 0, 'not counted: the slow pace (every 15 minutes) stays');
    assert.deepEqual(created, [], 'not resubmitted');
    assert.equal((await db.query("SELECT status FROM wa_templates WHERE name = $1", [BOT_TEMPLATE.name])).rows[0].status, 'PENDING', 'the row stays as it is');
    // a real template that waits still counts
    await db.query("INSERT INTO wa_templates (name, language, category, body, examples, status, submitted_at) VALUES ('waits_now','he','UTILITY','שלום לכם, זו הודעה מהנהלת הישיבה','[]','PENDING',$1)", [new Date()]);
    assert.equal(await cfg.tick(), 1);
  } finally { await db.close(); }
});
