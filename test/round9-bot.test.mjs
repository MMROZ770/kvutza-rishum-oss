// סבב 9: אישור בקוד של שלוש ספרות, ותשובה במייל. (סבב 22: הבקשות של תלמידים והורים דרך הבוט הוסרו, ואיתן הבדיקות שלהן; מה
// שנשאר מהן נבדק ב־test/round22-no-requests.test.mjs. כאן נשאר מה שמשותף להצעות של אנשי הצוות: תשובה עם הקוד במייל.)
// הכל דרך לקוחות מדומים: שום מייל לא נשלח באמת.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { botRequests, freshText, codesIn } from '../src/bot-requests.mjs';

const cipher = internalCipher('9a'.repeat(32));
const A = { id: 'u-ma', name: 'הרב אהרוני', phone: '+12125550101', email: 'ma@example.test' };

/** mailbox for tests: the threads the test puts in it */
function fakeMail() {
  const threads = [];
  return { threads, demo: true, accounts: async () => [{ key: 'hanhala', address: 'hanhala@example.test', connected: true, canMarkRead: true }],
    listThreads: async () => ({ nextPageToken: null, threads: threads.map(t => ({ id: t.id, subject: t.messages[0].subject, at: t.messages.at(-1).at, count: t.messages.length,
      participants: t.messages.map(m => m.from), lastFrom: t.messages.at(-1).from })) }),
    getThread: async (_account, id) => threads.find(t => t.id === id) };
}
const message = (id, from, subject, text) => ({ id: `t-${id}`, messages: [{ id: `m-${id}`, threadId: `t-${id}`, at: new Date(Date.now() + 1000).toISOString(),
  from: { name: 'x', email: from }, to: [], cc: [], subject, text, sent: false }] });

test('staff proposals by e-mail: a reply from the staff member\'s own address is found in the mailbox, with the code in the subject or in the body; "לא" cancels; once only', async () => {
  assert.equal(freshText('מאשר\n\nבתאריך יום ה׳, 19 בנוב׳ 2026 מאת הנהלה:\n> לאישור נא להשיב 344'), 'מאשר');
  assert.equal(freshText('344 תודה\nOn Thu, Nov 19, 2026 at 7:50 AM Hanhala wrote:\n> 512'), '344 תודה');
  assert.deepEqual(codesIn('07:44 344 +19295551001 558'), ['344', '558']);

  const db = await openMemoryDb();
  await seedDemo(db, { students: 10 });
  await db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ($1,$2,$3,$4,'mashgiach',$5)", [A.id, A.name, A.email, A.phone, await hashPassword('mashgiach-pass-1234')]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman')", [A.id]);
  const calls = [];
  const routes = { 'POST /api/test/step': async ({ me, body }) => { calls.push({ by: me.id, body }); return { ok: true }; } };
  const transports = demoTransports();
  const mail = fakeMail();
  const bot = botRequests({ db, cipher, transports, routes, mail });
  const propose = n => bot.createAssistant({ channel: 'sms', phone: A.phone, userId: A.id, kind: 'note', exec: { route: 'POST /api/test/step', body: { n } }, card: { title: `פעולה ${n}` } });
  const mailTo = (to, re) => transports.log.filter(m => m.channel === 'email' && m.to === to && (!re || re.test(m.text)));
  try {
    // the code in the subject only (a reply to the bot's e-mail), and the words "מאשר" over the quoted message
    const one = await propose(1);
    mail.threads.push(message('other', 'someone@example.test', `Re: הצעה ${one.code}`, one.code),
      message('a', A.email, `Re: הצעה ${one.code}`, `מאשר\n\nבתאריך יום ה׳ מאת הנהלה:\n> ${one.question.replace(/\n/g, '\n> ')}`));
    assert.equal(await bot.checkMail({ force: true }), 1);
    assert.deepEqual(calls, [{ by: A.id, body: { n: 1 } }], 'carried out once, in the name of the staff member who answered');
    assert.match(mailTo(A.email)[0].text, /^בוצע: פעולה 1/);
    assert.match(mailTo(A.email)[0].subject, /^Re: הצעה \d{3}/);
    assert.equal(mailTo('someone@example.test').length, 0, 'an unknown address is ignored');

    // the code in the body, with "לא": cancelled, nothing runs
    const two = await propose(2);
    mail.threads.push(message('b', A.email, 'תשובה', `${two.code} לא\nOn Thu, Nov 19, 2026 at 7:50 AM Hanhala wrote:\n> ${two.code}`));
    assert.equal(await bot.checkMail({ force: true }), 1);
    assert.equal(calls.length, 1);
    assert.equal((await db.query('SELECT status FROM bot_requests WHERE id = $1', [two.id])).rows[0].status, 'dismissed');
    assert.ok(mailTo(A.email, /^בוטל/).length === 1);

    // checking again does not handle the same e-mail twice
    assert.equal(await bot.checkMail({ force: true }), 0);
    assert.equal(calls.length, 1);
    assert.deepEqual((await db.query('SELECT message_id FROM bot_mail_seen ORDER BY message_id')).rows.map(r => r.message_id), ['m-a', 'm-b']);
  } finally { await db.close(); }
});
