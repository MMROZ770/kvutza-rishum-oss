// round 11, P4 of the staff channel: e-mail. propose_email to families (father / mother / both / the student) with the per-family
// fields, a reply inside a thread, typed addresses; search by direction with paging and reading a thread; the scope of a staff member
// limited to his groups; permissions; one code = exactly one e-mail per recipient (a repeat sends nothing). End to end through the Evant
// webhook with a fake model and a FAKE mail client (nothing leaves the process; every address is @example.test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setupBot, toolUse, endTurn, codeOf, ADMIN_PHONE, MASHGIACH } from './bot-setup.mjs';
import { cleanBotConfig, STAFF_MAIL_DEFAULT, EMAIL_GUIDE } from '../public/bot-shared.mjs';
import { dictatedText, keptWording, familyRows, MAIL_GUIDE } from '../src/staff-tools/mail.mjs';
import { STAFF_TOOLS, STAFF_RULES } from '../src/bot-staff.mjs';
import { itemKey } from '../src/mail.mjs';
import { cacheFor } from '../src/cache.mjs';

const OFFICE = 'office@example.test';
const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false }, topics: { mail: true } };

/** a fake mail client with the methods the routes and the bot use; threads: [{ account, id, messages }] */
function fakeMail(threads = []) {
  const sent = [];
  const lists = [];
  const fake = {
    sent, lists, threads, failWhen: null,
    accounts: async () => [{ key: 'hanhala', address: OFFICE, connected: true }, { key: 'hanhalakvutza', address: 'office2@example.test', connected: true }],
    listThreads: async (account, { q = '', label = 'INBOX', pageToken, max = 20 } = {}) => {
      lists.push({ account, q, label, pageToken: pageToken ?? null, max });
      const addrs = q.match(/[^\s"(){}]+@[^\s"(){}]+/g) ?? [];
      const words = q.replace(/\{[^}]*\}|\([^)]*\)|"[^"]*"/g, ' ').split(/\s+/).filter(w => w && !w.includes(':') && !w.startsWith('-') && w !== 'OR');
      let list = threads.filter(t => t.account === account);
      if (label === 'SENT') list = list.filter(t => t.messages.some(m => m.sent));
      if (label === 'INBOX') list = list.filter(t => t.messages.some(m => !m.sent));
      if (addrs.length) {
        const hit = /^in:sent/.test(q) ? m => m.sent && m.to.some(a => addrs.includes(a.email))
          : /^from:\(/.test(q) ? m => !m.sent && addrs.includes(m.from.email)
            : m => [m.from, ...m.to, ...m.cc].some(a => addrs.includes(a.email));
        list = list.filter(t => t.messages.some(hit));
      }
      if (words.length) list = list.filter(t => words.every(w => JSON.stringify(t.messages).includes(w)));
      const start = Number(pageToken ?? 0);
      const page = list.slice(start, start + max).map(t => {
        const last = t.messages.at(-1);
        return { id: t.id, subject: t.messages[0].subject, snippet: last.text.slice(0, 90), at: last.at, count: t.messages.length, unread: t.messages.some(m => m.unread),
          participants: [...new Map(t.messages.flatMap(m => [m.from, ...m.to, ...m.cc]).map(a => [a.email, a])).values()], lastFrom: last.from };
      });
      return { threads: page, nextPageToken: start + max < list.length ? String(start + max) : null };
    },
    getThread: async (account, id) => {
      const t = threads.find(x => x.account === account && x.id === id);
      if (!t) throw Object.assign(new Error('השרשור לא נמצא'), { status: 404 });
      return t;
    },
    send: async (account, message) => {
      if (fake.failWhen?.(message)) { fake.failWhen = null; throw new Error('Gmail עמוס כרגע'); }
      const id = `sent-${sent.length + 1}`;
      sent.push({ account, ...message, id });
      return { id, threadId: message.threadId ?? `t-${id}` };
    },
    markRead: async () => true,
  };
  return fake;
}
let seq = 0;
const at = hoursAgo => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
const msg = (from, to, subject, text, { sent = false, hoursAgo = 1 } = {}) => {
  const id = `m${++seq}`;
  return { id, at: at(hoursAgo), from: { name: '', email: from }, to: [{ name: '', email: to }], cc: [], subject, messageId: `<${id}@example.test>`, references: null, sent, unread: !sent, text, attachments: [] };
};
const thread = (id, messages, account = 'hanhala') => ({ account, id, messages: messages.map(m => ({ ...m, threadId: id })) });

/** every tool result the model got in its last call, parsed */
const results = t => t.calls.at(-1).messages.filter(m => m.role === 'user' && Array.isArray(m.content)).flatMap(m => m.content.filter(c => c.type === 'tool_result'))
  .map(r => (r.is_error ? { error: String(r.content) } : JSON.parse(r.content[0].text)));
async function family(t, id, { father = null, mother = null, student = null, fatherName = null, motherName = null } = {}) {
  await t.db.query('UPDATE families SET father_email = $2, mother_email = $3, father_name = COALESCE($4, father_name), mother_name = COALESCE($5, mother_name) WHERE id = $1', [`fam-${id}`, father, mother, fatherName, motherName]);
  await t.db.query('UPDATE students SET email = $2 WHERE id = $1', [id, student]);
  cacheFor(t.db).noteWrite();
}
const nameOf = s => `${s.first_name} ${s.last_name}`;
const outbox = async t => (await t.db.query("SELECT key, to_addr, status FROM mail_outbox ORDER BY created_at, key")).rows;

test('settings: the old bot\'s defaults, cleaned; the rules for the model are one editable text (EMAIL_GUIDE), not in STAFF_RULES; the helpers', () => {
  const m = cleanBotConfig({}).staff.mail;
  assert.equal(m.send, true);
  assert.deepEqual([m.maxStudents, m.maxAddresses, m.maxBody, m.pageSize, m.readChars], [60, 5, 1200, 10, 6000]);
  assert.deepEqual([m.scope, m.addressWho, m.defaultFamily, m.account, m.subject, m.signature], ['scope', 'readers', 'both', 'hanhala', 'הודעה מהנהלת הישיבה', '']);
  assert.deepEqual(m.fields, [{ token: 'בחור', value: 'student' }, { token: 'הורה', value: 'parents' }]);
  assert.deepEqual(m.kinds, { family: true, reply: true, address: true });
  assert.deepEqual([m.readers, m.senders], [{ mode: 'perm', users: [] }, { mode: 'perm', users: [] }]);
  assert.equal(m.texts.verbatim, 'הנוסח שלך');
  assert.equal(cleanBotConfig({}).staff.topics.mail, false, 'the capability stays off until the admin turns it on');
  const bad = cleanBotConfig({ staff: { mail: { maxStudents: 900, scope: 'x', account: 'bad key!', readers: { mode: 'list', users: ['u1', 'u1'] }, fields: [{ token: '{שם}', value: 'first' }, { token: 'שם', value: 'first' }, { token: 'x', value: 'nope' }], kinds: { address: false } } } }).staff.mail;
  assert.deepEqual([bad.maxStudents, bad.scope, bad.account], [60, 'scope', 'hanhala']);
  assert.deepEqual(bad.readers, { mode: 'list', users: ['u1'] });
  assert.deepEqual(bad.fields, [{ token: 'שם', value: 'first' }], 'braces stripped, duplicates and unknown values dropped');
  assert.deepEqual(bad.kinds, { family: true, reply: true, address: false });
  assert.deepEqual(cleanBotConfig({ staff: { mail: { fields: [] } } }).staff.mail.fields, [], 'no fields at all is allowed');
  assert.ok(STAFF_MAIL_DEFAULT.maxStudents === 60);
  assert.match(EMAIL_GUIDE, /propose_email/);
  assert.equal(MAIL_GUIDE, EMAIL_GUIDE, 'the same text under the module\'s name');
  assert.ok(!STAFF_RULES.includes('propose_email') && !STAFF_RULES.includes('search_mail'), 'not appended to the fixed rules');
  assert.deepEqual(STAFF_TOOLS.mail, ['search_mail', 'read_mail_thread', 'propose_email']);

  // the dictated wording (the old extractExplicitDraft_), never the colon of a time
  assert.equal(dictatedText('שלח מייל להורים של כהן: נא להתקשר למשגיח בשעה 10:30'), 'נא להתקשר למשגיח בשעה 10:30');
  assert.equal(dictatedText('תכתוב להורים את הנוסח הבא: "שלום, בנכם לא הגיע"'), 'שלום, בנכם לא הגיע');
  assert.equal(dictatedText('מתי שלחנו מייל להורים של כהן?'), null);
  assert.equal(dictatedText('שלח בשעה 10:30 מייל להורים'), null);
  // his own words: a part of what he wrote; a field stands for a short text, nothing else may change
  assert.ok(keptWording('שלום {הורה}, בנכם לא הגיע', ['תכתוב: שלום, בנכם לא הגיע היום'], ['הורה']));
  assert.ok(keptWording('בנכם לא  הגיע', ['תכתוב: בנכם לא הגיע'], []));
  assert.ok(!keptWording('בנכם לא הגיע מחר', ['תכתוב: בנכם לא הגיע היום'], []));
  assert.ok(!keptWording('בנכם לא הגיע', ['תכתוב: בנכם לא הגיע היום'], [], { whole: true }));

  // family rows (the old familyRecipients_): one per student, addresses of the wanted members, who was skipped and why
  const s = { id: 's1', first_name: 'משה', last_name: 'כהן', f_father: 'יוסף', f_mother: 'שרה', father_email: 'f@example.test', mother_email: 'M@example.test', email: null };
  const both = familyRows([s, { ...s, id: 's2', father_email: null, mother_email: null, email: 'kid@example.test' }], 'both');
  assert.deepEqual(both.rows[0].to, ['f@example.test', 'm@example.test']);
  assert.equal(both.rows[0].values.parents, 'יוסף ושרה');
  assert.match(both.skipped[0].reason, /^אין מייל של אבא ושל אמא; רשום מייל של הבחור$/);
  assert.deepEqual(familyRows([s], 'mother').rows[0].to, ['m@example.test']);
  assert.match(familyRows([{ ...s, mother_email: null }], 'both').rows[0].label, /\(אין מייל של אמא\)$/);
});

test('family e-mail: one code sends exactly one e-mail per family (father and mother together), the fields are filled per family, the dictated wording is kept; a repeat sends nothing', async () => {
  const mail = fakeMail();
  const t = await setupBot({ mail });
  try {
    const [a, b, c, d] = t.students;
    await family(t, a.id, { father: 'father-a@example.test', mother: 'mother-a@example.test', fatherName: 'יוסף', motherName: 'שרה' });
    await family(t, b.id, { father: 'father-b@example.test', fatherName: 'דוד' });
    await family(t, c.id, {});
    await family(t, d.id, { father: 'father-d@example.test', mother: 'mother-d@example.test', student: 'kid-d@example.test', motherName: 'רחל' });
    await t.config({ testPhones: [ADMIN_PHONE], staff: { ...STAFF, mail: { signature: 'הנהלת הישיבה' } } });

    const text = `שלח מייל להורים של ${a.last_name}, ${b.last_name} ו${c.last_name}: שלום, בנכם לא הגיע לסדר הבוקר.`;
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id, b.id, c.id], family: 'both', subject: 'נוכחות {בחור}', body: 'שלום {הורה}, בנכם {בחור} לא הגיע לסדר הבוקר.', body_mode: 'verbatim' }), endTurn('הכנתי.')];
    let row = await t.sms(ADMIN_PHONE, text);
    assert.equal(row.outcome, 'proposal', JSON.stringify(results(t)));
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /שליחת מייל – 2 משפחות, 3 כתובות \(מהתיבה office@example\.test; נושא: נוכחות \{בחור\}\)/);
    assert.match(q, /הנוסח שלך \(ממולא לכל משפחה: \{בחור\} = שם הבחור המלא, \{הורה\} = שמות ההורים שהמייל נשלח אליהם\): "שלום \{הורה\}, בנכם \{בחור\} לא הגיע לסדר הבוקר\.\n\nהנהלת הישיבה"/);
    assert.ok(q.includes(`לא יישלח ל: ${nameOf(c)} (אין מייל של אבא ושל אמא)`), q);
    assert.ok(q.includes(`אל: ${nameOf(a)} – father-a@example.test, mother-a@example.test; ${nameOf(b)} – father-b@example.test`), q);
    assert.equal(mail.sent.length, 0, 'nothing before the code');

    row = await t.sms(ADMIN_PHONE, codeOf(q));
    assert.equal(row.outcome, 'decided');
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: שליחת מייל – 2 משפחות/);
    assert.equal(mail.sent.length, 2, 'one e-mail per family');
    const [ma, mb] = mail.sent;
    assert.deepEqual([ma.account, ma.to, ma.subject], ['hanhala', ['father-a@example.test', 'mother-a@example.test'], `נוכחות ${nameOf(a)}`]);
    assert.equal(ma.text, `שלום יוסף ושרה, בנכם ${nameOf(a)} לא הגיע לסדר הבוקר.\n\nהנהלת הישיבה`);
    assert.deepEqual(mb.to, ['father-b@example.test']);
    assert.equal(mb.text, `שלום דוד, בנכם ${nameOf(b)} לא הגיע לסדר הבוקר.\n\nהנהלת הישיבה`);
    const keys = (await outbox(t)).map(r => r.key);
    assert.equal(new Set(keys).size, 2);
    assert.ok(keys.every(k => /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(k)), 'each e-mail has its own stable UUID key');

    // the same code again: nothing more
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /כבר עודכנה על ידך/);
    assert.equal(mail.sent.length, 2);
    // the route itself: a repeat of the same key sends nothing (each e-mail is found by its derived key)
    const key = randomUUID();
    const items = [{ to: ['father-b@example.test'], subject: 'בדיקה', text: 'שלום', studentId: b.id }];
    const r1 = await t.call('POST', '/api/mail/send-batch', { account: 'hanhala', idempotencyKey: key, items });
    const r2 = await t.call('POST', '/api/mail/send-batch', { account: 'hanhala', idempotencyKey: key, items });
    assert.deepEqual([r1.body.sent, r2.body.sent, r2.body.repeated], [1, 0, 1]);
    assert.equal(mail.sent.length, 3);
    assert.ok((await outbox(t)).some(r => r.key === itemKey(key, 0)));

    // father / mother / the student alone; one family: the card shows the filled text
    for (const [who, to] of [['father', ['father-d@example.test']], ['mother', ['mother-d@example.test']], ['student', ['kid-d@example.test']]]) {
      t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [d.id], family: who, body: 'שלום {הורה}, נא ליצור קשר עם המשגיח.', body_mode: 'compose' }), endTurn('.')];
      await t.sms(ADMIN_PHONE, `מייל ל${who === 'student' ? 'בחור' : who === 'father' ? 'אבא' : 'אמא'} של ${d.last_name}`);
      const qq = t.lastTo(ADMIN_PHONE);
      assert.match(qq, /נוסח מוצע: "שלום [^{]*, נא ליצור קשר עם המשגיח\./, 'compose label, fields filled for one family');
      assert.ok(qq.includes(`נושא: הודעה מהנהלת הישיבה`), 'the default subject');
      await t.sms(ADMIN_PHONE, codeOf(qq));
      assert.deepEqual(mail.sent.at(-1).to, to, who);
    }
    assert.equal(mail.sent.at(-2).text.startsWith('שלום רחל,'), true, 'mother: {הורה} = her name');
    assert.equal(mail.sent.length, 6);

    // "verbatim" that is not his wording: refused by code, nothing proposed
    const open = (await t.db.query("SELECT count(*)::int AS n FROM bot_requests WHERE status = 'open'")).rows[0].n;
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id], body: 'בנכם מצטיין מאוד.', body_mode: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, `תכתוב להורים של ${a.last_name} שהוא לא הגיע`);
    assert.match(results(t)[0].error, /אינו הנוסח המדויק/);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM bot_requests WHERE status = 'open'")).rows[0].n, open);
    // an unknown field is refused; more students than the limit is refused
    await t.config({ staff: { mail: { maxStudents: 2 } } });
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id, b.id, d.id], body: 'שלום {כתובת}', body_mode: 'compose' }), toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id], body: 'שלום {כתובת}', body_mode: 'compose' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל לכולם');
    const [tooMany, unknown] = results(t);
    assert.match(tooMany.error, /לעד 2 תלמידים/);
    assert.match(unknown.error, /שדות משתנים אפשריים: \{בחור\}, \{הורה\}/);

    // the address changed between the proposal and the code: nothing is sent (checked again before the first e-mail)
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id, b.id], family: 'father', body: 'עדכון קצר.', body_mode: 'compose' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל לאבות');
    const q2 = t.lastTo(ADMIN_PHONE);
    await family(t, b.id, { father: 'new-father-b@example.test' });
    await t.sms(ADMIN_PHONE, codeOf(q2));
    assert.match(t.lastTo(ADMIN_PHONE), /^לא עודכן: פרטי המייל של .* השתנו מאז ההצעה\. לא נשלח דבר/);
    assert.equal(mail.sent.length, 6);
  } finally { await t.close(); }
});

test('mail search by direction and in pages, reading a thread in parts, and a reply inside the thread', async () => {
  const mail = fakeMail();
  const t = await setupBot({ mail });
  try {
    const [a] = t.students;
    await family(t, a.id, { father: 'father-a@example.test', fatherName: 'יוסף' });
    const long = 'א'.repeat(1500);
    mail.threads.push(
      thread('t-in', [msg('father-a@example.test', OFFICE, 'שאלה על הנסיעה', 'שלום, מתי הבן חוזר?', { hoursAgo: 5 })]),
      thread('t-out', [msg(OFFICE, 'father-a@example.test', 'דוח נוכחות', 'מצורף הדוח.', { sent: true, hoursAgo: 3 })]),
      thread('t-long', [msg('father-a@example.test', OFFICE, 'מכתב ארוך', long, { hoursAgo: 8 }), msg(OFFICE, 'father-a@example.test', 'Re: מכתב ארוך', 'קיבלנו.', { sent: true, hoursAgo: 7 })]),
      ...Array.from({ length: 12 }, (_, i) => thread(`t-v${i}`, [msg(`vendor${i}@example.test`, OFFICE, `הצעת מחיר ${i}`, 'מחיר', { hoursAgo: 20 + i })])),
    );
    await t.config({ testPhones: [ADMIN_PHONE], staff: { ...STAFF, mail: { readChars: 1000 } } });

    // "did we e-mail his parents?": direction sent → only what we sent; received → only what they sent
    t.out.staff = [toolUse('search_mail', { student_id: a.id, direction: 'sent' }), toolUse('search_mail', { student_id: a.id, direction: 'received' }), toolUse('search_mail', { student_id: a.id }), endTurn('כן.')];
    await t.sms(ADMIN_PHONE, `האם שלחנו מייל להורים של ${a.last_name}?`);
    const [sent, received, both] = results(t);
    assert.deepEqual(sent.threads.map(x => x.thread_id).sort(), ['t-long', 't-out']);
    assert.equal(sent.found, true);
    assert.equal(sent.latest.subject, 'דוח נוכחות');
    assert.deepEqual(received.threads.map(x => x.thread_id).sort(), ['t-in', 't-long']);
    assert.equal(both.threads.length, 3);
    assert.equal(both.threads[0].students[0].student_id, a.id, 'tagged with the student');
    assert.match(mail.lists.find(l => l.q.startsWith('in:sent')).q, /to:\("father-a@example\.test"\)/);

    // pages: ten per page (the old bot), the next page by the token, only for the accounts that had more
    t.out.staff = [toolUse('search_mail', { account: 'hanhala' }), (({ messages }) => {
      const first = JSON.parse(messages.at(-1).content[0].content[0].text);
      return toolUse('search_mail', { account: 'hanhala', page_token: first.next_page_token });
    }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה הגיע למייל?');
    const [p1, p2] = results(t);
    assert.equal(p1.threads.length, 10);
    assert.ok(p1.next_page_token);
    assert.equal(p2.threads.length, 4, 'the inbox had 14 threads with mail from outside');
    assert.equal(p2.next_page_token, null);
    assert.equal(mail.lists.at(-1).pageToken, '10');

    // reading a long thread in parts of readChars characters
    t.out.staff = [toolUse('read_mail_thread', { account: 'hanhala', thread_id: 't-long' }), toolUse('read_mail_thread', { account: 'hanhala', thread_id: 't-long', offset: 0, char_offset: 1000 }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה כתוב במכתב הארוך?');
    const [r1, r2] = results(t);
    assert.equal(r1.messages[0].text.length, 1000);
    assert.equal(r1.messages[0].more_chars, 500);
    assert.equal(r1.messages[0].sender[0].student_id, a.id);
    assert.deepEqual([r1.next_offset, r1.next_char_offset], [0, 1000]);
    assert.equal(r2.messages[0].text.length, 500);
    assert.equal(r2.messages[1].text, 'קיבלנו.');
    assert.equal(r2.next_offset, undefined);
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'mail.read' AND entity_id = 't-long'")).rows.length, 'reading is in the audit log');

    // a reply in the thread: to the sender, "Re:", threadId and In-Reply-To, one code
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'reply', account: 'hanhala', thread_id: 't-in', body: 'הוא חוזר בקרוב.', body_mode: 'verbatim' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תענה לאבא שלו: הוא חוזר בקרוב.');
    const q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /שליחת מייל – father-a@example\.test \(מהתיבה office@example\.test; נושא: Re: שאלה על הנסיעה\)\?\nהנוסח שלך: "הוא חוזר בקרוב."/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    const r = mail.sent.at(-1);
    assert.deepEqual([r.to, r.subject, r.threadId, r.inReplyTo, r.text], [['father-a@example.test'], 'Re: שאלה על הנסיעה', 't-in', mail.threads[0].messages[0].messageId, 'הוא חוזר בקרוב.']);
    assert.equal(mail.sent.length, 1);

    // a typed address: only one the staff member wrote himself
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'address', addresses: ['vendor3@example.test'], subject: 'הזמנה', body: 'נא לשלוח הצעה.', body_mode: 'compose' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח לספק שכתב לנו מייל שישלח הצעה');
    assert.match(results(t)[0].error, /לא נכתבה על ידי איש הצוות/);
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'address', addresses: ['vendor3@example.test'], subject: 'הזמנה', body: 'נא לשלוח הצעה.', body_mode: 'compose' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשלח ל vendor3@example.test שישלח הצעה');
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.deepEqual(mail.sent.at(-1).to, ['vendor3@example.test']);
  } finally { await t.close(); }
});

test('scope: a staff member limited to his group sees and writes only to his families (the setting can open the whole mailbox); the route checks again', async () => {
  const mail = fakeMail();
  const t = await setupBot({ mail });
  try {
    const [a] = t.students;
    const out = (await t.db.query("SELECT id, first_name, last_name FROM students WHERE group_id = 'arshinov' ORDER BY id LIMIT 1")).rows[0];
    await family(t, a.id, { father: 'father-a@example.test' });
    await family(t, out.id, { father: 'father-out@example.test' });
    await t.db.query('UPDATE users SET scope_all = false WHERE id = $1', [MASHGIACH.id]);
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'mail.send', true)", [MASHGIACH.id]);
    mail.threads.push(
      thread('t-mine', [msg('father-a@example.test', OFFICE, 'מהמשפחה שלו', 'שלום')]),
      thread('t-other', [msg('father-out@example.test', OFFICE, 'ממשפחה אחרת', 'שלום')]),
      thread('t-vendor', [msg('vendor@example.test', OFFICE, 'מספק', 'שלום')]),
    );
    await t.config({ testPhones: [ADMIN_PHONE, MASHGIACH.phone], staff: STAFF });
    const as = async (text, steps) => { t.out.staff = [...steps, endTurn('.')]; await t.sms(MASHGIACH.phone, text); return results(t); };

    let [s] = await as('מה הגיע למייל?', [toolUse('search_mail', { account: 'hanhala' })]);
    assert.deepEqual(s.threads.map(x => x.thread_id), ['t-mine']);
    assert.ok(s.scope);
    let [r] = await as('תקרא את המייל', [toolUse('read_mail_thread', { account: 'hanhala', thread_id: 't-other' })]);
    assert.match(r.error, /אינו של משפחה מהתלמידים/);
    [r] = await as('תקרא', [toolUse('read_mail_thread', { account: 'hanhala', thread_id: 't-mine' })]);
    assert.equal(r.messages.length, 1);
    // writing: a student outside his scope, a reply to another family, a typed address that is not of his families
    const [fam, rep, adr] = await as('שלח מייל ל vendor@example.test ולמשפחות', [
      toolUse('propose_email', { recipient_kind: 'family', student_ids: [out.id], body: 'שלום', body_mode: 'compose' }),
      toolUse('propose_email', { recipient_kind: 'reply', account: 'hanhala', thread_id: 't-other', body: 'שלום', body_mode: 'compose' }),
      toolUse('propose_email', { recipient_kind: 'address', addresses: ['vendor@example.test'], body: 'שלום', body_mode: 'compose' })]);
    assert.match(fam.error, /אינם בהרשאות/);
    assert.match(rep.error, /השרשור לא נמצא|אינה של משפחה/);
    assert.match(adr.error, /רק לכתובות של משפחות התלמידים שלו/);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM bot_requests WHERE requested_by = $1', [MASHGIACH.id])).rows[0].n, 0);
    // his own family: fine, and the route is told to check every address again (onlyFamilies)
    await as(`תענה: שלום`, [toolUse('propose_email', { recipient_kind: 'reply', account: 'hanhala', thread_id: 't-mine', body: 'שלום', body_mode: 'verbatim' })]);
    const q = t.lastTo(MASHGIACH.phone);
    const action = (await t.db.query('SELECT action FROM bot_requests WHERE requested_by = $1 ORDER BY id DESC LIMIT 1', [MASHGIACH.id])).rows[0].action;
    assert.equal(action.body.onlyFamilies, true);
    await t.sms(MASHGIACH.phone, codeOf(q));
    assert.deepEqual(mail.sent.at(-1).to, ['father-a@example.test']);
    // the route: a limited batch with an address outside his families sends nothing
    await t.call('POST', '/api/login/password', { email: MASHGIACH.email, password: 'mashgiach-pass-1234' }, MASHGIACH.id);
    const bad = await t.call('POST', '/api/mail/send-batch', { account: 'hanhala', idempotencyKey: randomUUID(), onlyFamilies: true, items: [{ to: ['father-a@example.test'], subject: 'x', text: 'x' }, { to: ['vendor@example.test'], subject: 'x', text: 'x' }] }, MASHGIACH.id);
    assert.equal(bad.status, 403);
    const other = await t.call('POST', '/api/mail/send-batch', { account: 'hanhala', idempotencyKey: randomUUID(), items: [{ to: ['father-out@example.test'], subject: 'x', text: 'x', studentId: out.id }] }, MASHGIACH.id);
    assert.equal(other.status, 403, 'a student outside his scope');
    assert.equal(mail.sent.length, 1);

    // the setting "the whole mailbox": he sees every thread
    await t.config({ staff: { mail: { scope: 'all' } } });
    [s] = await as('מה הגיע למייל?', [toolUse('search_mail', { account: 'hanhala' })]);
    assert.deepEqual(s.threads.map(x => x.thread_id).sort(), ['t-mine', 't-other', 't-vendor']);
    assert.equal(s.scope, undefined);
  } finally { await t.close(); }
});

test('permissions and switches: reading needs mail.view, sending mail.send; the readers / senders lists, the kinds and the topic switch; a failed e-mail stops the batch and the same code continues without sending twice', async () => {
  const mail = fakeMail();
  const t = await setupBot({ mail });
  try {
    const [a, b] = t.students;
    await family(t, a.id, { father: 'father-a@example.test' });
    await family(t, b.id, { father: 'father-b@example.test' });
    await t.config({ testPhones: [ADMIN_PHONE, MASHGIACH.phone], staff: STAFF });
    const offered = () => t.calls.at(-1).tools;

    // a mashgiach by default: mail.view but not mail.send → he can search, the bot does not offer sending, and the route refuses
    t.out.staff = [endTurn('.')];
    await t.sms(MASHGIACH.phone, 'מה במייל?');
    assert.ok(offered().includes('search_mail') && offered().includes('read_mail_thread'));
    assert.ok(!offered().includes('propose_email'));
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id], body: 'שלום', body_mode: 'compose' }), endTurn('.')];
    await t.sms(MASHGIACH.phone, 'שלח מייל להורים');
    assert.match(results(t)[0].error, /הכלי אינו זמין בהודעות/);
    const denied = await t.call('POST', '/api/mail/send-batch', { account: 'hanhala', idempotencyKey: randomUUID(), items: [{ to: ['father-a@example.test'], subject: 'x', text: 'x' }] }, MASHGIACH.id);
    assert.equal(denied.status, 403);
    // without mail.view: no reading tools either
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'mail.view', false)", [MASHGIACH.id]);
    t.out.staff = [endTurn('.')];
    await t.sms(MASHGIACH.phone, 'מה במייל?');
    assert.ok(!offered().some(n => ['search_mail', 'read_mail_thread', 'propose_email'].includes(n)));

    // the admin: everything; the lists narrow it, the kinds and the switches too
    t.out.staff = [endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל');
    assert.ok(['search_mail', 'read_mail_thread', 'propose_email'].every(n => offered().includes(n)));
    await t.config({ staff: { mail: { senders: { mode: 'list', users: [MASHGIACH.id] }, readers: { mode: 'list', users: ['u-admin'] } } } });
    t.out.staff = [endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל');
    assert.ok(offered().includes('search_mail') && !offered().includes('propose_email'), 'not on the senders list');
    await t.config({ staff: { mail: { senders: { mode: 'perm', users: [] }, readers: { mode: 'list', users: [MASHGIACH.id] }, kinds: { reply: false, address: false } } } });
    t.out.staff = [endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל');
    assert.ok(!offered().includes('search_mail') && offered().includes('propose_email'), 'not on the readers list');
    const def = t.calls.at(-1).tools;
    assert.ok(def.includes('propose_email'));
    await t.config({ staff: { mail: { send: false, readers: { mode: 'perm', users: [] } } } });
    t.out.staff = [endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל');
    assert.ok(offered().includes('search_mail') && !offered().includes('propose_email'), 'sending switched off');
    await t.config({ staff: { topics: { mail: false } } });
    t.out.staff = [endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל');
    assert.ok(!offered().some(n => ['search_mail', 'read_mail_thread', 'propose_email'].includes(n)), 'the topic is off');
    await t.config({ staff: { topics: { mail: true }, mail: { send: true, kinds: { reply: true, address: true } } } });

    // the second e-mail fails: the first stays sent, the reply says so, and the same code sends only the missing one
    mail.failWhen = m => m.to.includes('father-b@example.test');
    t.out.staff = [toolUse('propose_email', { recipient_kind: 'family', student_ids: [a.id, b.id], family: 'father', body: 'עדכון.', body_mode: 'compose' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מייל לאבות');
    const code = codeOf(t.lastTo(ADMIN_PHONE));
    await t.sms(ADMIN_PHONE, code);
    assert.match(t.lastTo(ADMIN_PHONE), /^לא עודכן: נשלחו 1 מתוך 2 מיילים\. המייל ל־.* לא נשלח: Gmail עמוס כרגע\. ניסיון חוזר של אותה בקשה לא ישלח שוב את מה שכבר נשלח\./);
    assert.deepEqual(mail.sent.map(m => m.to[0]), ['father-a@example.test']);
    await t.sms(ADMIN_PHONE, code);
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: /);
    assert.deepEqual(mail.sent.map(m => m.to[0]), ['father-a@example.test', 'father-b@example.test'], 'father a was not e-mailed twice');
    assert.deepEqual((await outbox(t)).map(r => r.status), ['sent', 'sent']);
  } finally { await t.close(); }
});
