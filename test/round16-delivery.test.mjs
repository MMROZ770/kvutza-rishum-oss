// סבב 16: מצב המסירה של סמס (איבנט): בתור / נמסר / לא נמסר, לכל נמען. הבדיקה רק להודעות שעוד לא נמסרו, בהתחלה כל כמה שניות.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { sentMessageId, deliveryOf } from '../src/integrations/evant.mjs';

test('the id of a sent message and its delivery, from the shapes the connector and the API answer with', () => {
  assert.equal(sentMessageId({ structuredContent: { id: 77313 } }), '77313');
  assert.equal(sentMessageId({ content: [{ type: 'text', text: '{"message_id": 12}' }] }), '12');
  assert.equal(sentMessageId({ data: { id: 9 } }), '9');
  assert.equal(sentMessageId({ simulated: true }), null);
  assert.equal(sentMessageId(null), null);
  assert.equal(deliveryOf({ stats: { delivered: 1, undelivered: 0 } }), 'delivered');
  assert.equal(deliveryOf({ stats: { delivered: 0, undelivered: 1 } }), 'failed');
  assert.equal(deliveryOf({ stats: {} }), 'queued');
  assert.equal(deliveryOf({ stats: { delivered: 238, undelivered: 7 } }), 'delivered', 'a group message counts as delivered once some were');
});

test('a bulk SMS follows its delivery: queued at once, then delivered or not delivered; final ones are not asked about again', async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 6 });
  let next = 100;
  const states = new Map();
  const asked = [];
  const transports = { ...demoTransports(), sms: async () => ({ structuredContent: { id: ++next } }), smsStatus: async ref => { asked.push(ref); return states.get(ref) ?? 'queued'; } };
  const server = createApp({ db, demo: true, cipher: internalCipher('5d'.repeat(32)), transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });
    const ids = (await db.query("SELECT id FROM students ORDER BY id LIMIT 2")).rows.map(r => r.id);
    await db.query("UPDATE students SET phone = '+19295550' || lpad((row_number)::text, 3, '0') FROM (SELECT id, row_number() OVER (ORDER BY id) FROM students) x WHERE students.id = x.id");
    const send = await call('POST', '/api/messages/send', { body: 'בדיקת מסירה', idempotencyKey: crypto.randomUUID(), choices: Object.fromEntries(ids.map(id => [id, { smsStudent: true }])) });
    assert.equal(send.status, 200, JSON.stringify(send.body));
    const msgId = send.body.id;
    // the send is in the background: wait for it
    for (let i = 0; i < 50 && (await db.query("SELECT count(*)::int AS n FROM message_recipients WHERE message_id = $1 AND status = 'sent'", [msgId])).rows[0].n < 2; i++) await new Promise(r => setTimeout(r, 100));
    let rows = (await db.query('SELECT provider_ref, delivery FROM message_recipients WHERE message_id = $1 ORDER BY id', [msgId])).rows;
    assert.deepEqual(rows.map(r => r.delivery), ['queued', 'queued']);
    assert.ok(rows.every(r => /^\d+$/.test(r.provider_ref)), 'Evant\'s message id is kept');
    // not yet time to ask (5 seconds after the send): nobody is asked
    await server.runJob('watchDelivery');
    assert.equal(asked.length, 0);
    await db.query("UPDATE message_recipients SET delivery_next_at = now() - interval '1 second' WHERE message_id = $1", [msgId]);
    states.set(rows[0].provider_ref, 'delivered');
    states.set(rows[1].provider_ref, 'queued');
    await server.runJob('watchDelivery');
    rows = (await db.query('SELECT provider_ref, delivery, delivery_next_at FROM message_recipients WHERE message_id = $1 ORDER BY id', [msgId])).rows;
    assert.deepEqual(rows.map(r => r.delivery), ['delivered', 'queued']);
    assert.equal(rows[0].delivery_next_at, null, 'a final one is never asked about again');
    assert.ok(new Date(rows[1].delivery_next_at).getTime() - Date.now() <= 6_000, 'a queued one is asked again in a few seconds');
    // the second is not delivered
    await db.query("UPDATE message_recipients SET delivery_next_at = now() - interval '1 second' WHERE message_id = $1 AND delivery = 'queued'", [msgId]);
    states.set(rows[1].provider_ref, 'failed');
    asked.length = 0;
    await server.runJob('watchDelivery');
    assert.deepEqual(asked, [rows[1].provider_ref], 'only the one still queued was asked about');
    const detail = await call('GET', `/api/message?id=${msgId}`);
    assert.deepEqual(detail.body.recipients.map(r => r.delivery), ['delivered', 'failed']);
  } finally { server.close(); await db.close(); }
});
