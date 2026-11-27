// סבב 13: מייל שחזר כי תיבת הנמען מלאה מסמן את הכתובת כלא אמינה, והמערכת לא שולחת אליה שוב (גם אחרי שנמחקה והוזנה מחדש).
// והחתימה של איבנט אופציונלית: לא נוספת לבד, ונוספת רק כשכותבים בהודעה את השדה {חתימה}.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../src/db.mjs';
import { mailboxFullRecipients, mailBounces, blockedOf } from '../src/mail-bounces.mjs';
import { createEvantViaConnector } from '../src/integrations/evant.mjs';

const notice = (text, extra = {}) => ({ id: 'm1', from: { email: 'mailer-daemon@googlemail.com' }, subject: 'Delivery Status Notification (Failure)', text, ...extra });

test('a bounce notice for a full mailbox names the recipient; other bounces and ordinary mail do not', () => {
  assert.deepEqual(mailboxFullRecipients(notice("Your message wasn't delivered to Parent.One@Example.test because the recipient's inbox is out of storage space.\n552-5.2.2 The email account that you tried to reach is over quota.")), ['parent.one@example.test']);
  assert.deepEqual(mailboxFullRecipients(notice('Mailbox full', { failedRecipients: 'a@example.test, b@example.test' })), ['a@example.test', 'b@example.test']);
  assert.deepEqual(mailboxFullRecipients(notice("Your message wasn't delivered to x@example.test because the address couldn't be found (550 5.1.1).")), [], 'unknown address: not "mailbox full"');
  assert.deepEqual(mailboxFullRecipients({ ...notice('mailbox full x@example.test'), from: { email: 'someone@example.test' } }), [], 'not from the mail system');
  assert.deepEqual(mailboxFullRecipients(notice('Delivery to hanhala@example.test failed: mailbox full for p@example.test'), ['hanhala@example.test']), ['p@example.test'], 'our own address is never marked');
});

test('the scan marks the address once per notice; blocked stays blocked until released, whatever the cards say', async () => {
  const db = await openMemoryDb();
  try {
    const threads = [{ id: 't1', messages: [notice("Your message wasn't delivered to full@example.test: mailbox is full")] }];
    const svc = { accounts: async () => [{ address: 'hanhala@example.test' }], listThreads: async () => ({ threads }), getThread: async (_a, id) => threads.find(t => t.id === id) };
    const b = mailBounces({ db, service: () => svc, accounts: ['hanhala'] });
    assert.deepEqual((await b.scan()).marked, ['full@example.test']);
    assert.deepEqual((await b.scan()).marked, [], 'a notice is read once');
    assert.ok((await blockedOf(db, ['FULL@example.test', 'ok@example.test'])).has('full@example.test'));
    // released by staff: may be sent to again; a new bounce marks it again
    const me = { id: 'u-admin', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() } };
    await b.routes['POST /api/mail/unreliable']({ me, body: { address: 'full@example.test', release: true } });
    assert.equal((await blockedOf(db, ['full@example.test'])).size, 0);
    threads.push({ id: 't2', messages: [{ ...notice('over quota: full@example.test'), id: 'm2' }] });
    await b.scan();
    assert.equal((await blockedOf(db, ['full@example.test'])).size, 1);
    const list = (await b.routes['GET /api/mail/unreliable']({ me })).addresses;
    assert.equal(list[0].count, 2);
  } finally { await db.close(); }
});

test('Evant: the signature is left out unless the text has the field {חתימה}', async () => {
  const calls = [];
  const fetchImpl = async (_url, opts) => { calls.push(JSON.parse(opts.body).params.arguments); return { ok: true, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ result: { content: [{ type: 'text', text: '{}' }] } }), text: async () => '{"result":{"content":[]}}' }; };
  const ev = createEvantViaConnector({ token: 't', fetchImpl });
  await ev.sendSms('929-555-0123', 'שלום').catch(() => {});
  await ev.sendSms('929-555-0123', 'שלום\n{חתימה}').catch(() => {});
  assert.equal(calls[0].signature_mode, 'omit');
  assert.equal(calls[0].message, 'שלום');
  assert.equal(calls[1].message, 'שלום\nTomchei Tmimim Lubavitch');
  assert.ok(calls[1].signature_override_reason.length > 10);
});
