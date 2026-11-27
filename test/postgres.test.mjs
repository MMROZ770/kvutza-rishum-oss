// בדיקת עשן מול PostgreSQL אמיתי (כמו בייצור), ולא רק מול המסד שבזיכרון.
// רצה רק כשמוגדר RISHUM_TEST_DATABASE_URL, ורק על מסד ששמו כולל "test": היא מוחקת את הסכמה rishum ובונה אותה מחדש.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { webcrypto, randomUUID } from 'node:crypto';
import { openPostgres } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, signingPayload } from '../src/security.mjs';

const url = process.env.RISHUM_TEST_DATABASE_URL;
// In CI the shard of this test must have the database (scripts/ci-shards.mjs sets this): then a missing URL fails, not skips
const required = process.env.RISHUM_TEST_DATABASE_REQUIRED === '1';

test('PostgreSQL אמיתי: סכמה, כניסה, תלמידים, נוכחות, תמונה, מסמך, רישום חתום, יומנים', { skip: !url && !required && 'RISHUM_TEST_DATABASE_URL לא מוגדר', timeout: 120_000 }, async () => {
  assert.ok(url, 'RISHUM_TEST_DATABASE_URL לא מוגדר, וב־CI הבדיקה חייבת לרוץ (החלק שלה הוא היחיד עם PostgreSQL)');
  assert.match(new URL(url).pathname, /test/, 'הבדיקה רצה רק על מסד בדיקות');
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS rishum CASCADE');
  await admin.end();

  const db = await openPostgres(url);               // מריץ את כל ה־migrations
  const now = new Date('2026-11-17T18:00:00Z');     // יום שלישי, באמצע נגלה בוקר
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher: internalCipher('ef'.repeat(32)), transports, now: () => now }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') };
  };
  try {
    await seedDemo(db, { students: 30 });
    const ok = async (method, path, body) => { const r = await call(method, path, body); assert.equal(r.status, 200, `${method} ${path}: ${JSON.stringify(r.body).slice(0, 200)}`); return r.body; };
    const login = await ok('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });

    assert.equal((await ok('GET', '/api/students?att=1')).students.length, 30);
    await ok('GET', '/api/dashboard');
    await ok('GET', '/api/lookups');
    await ok('GET', '/api/attendance?from=2026-11-15&to=2026-11-17');
    await ok('GET', '/api/student?id=s001');

    // פרטי תלמיד, פנימייה, תמונה ומסמך מוצפן
    await ok('POST', '/api/dorms/save', { dorms: [{ name: 'בניין 1414' }] });
    const dormId = (await ok('GET', '/api/lookups')).dorms[0].id;
    await ok('POST', '/api/student/save', { id: 's001', changes: { phone: '9295550142', birthHebrew: '23|כסלו|5766', kvutzaYear: 'תשפ״ז', dormId } });
    await ok('POST', '/api/family/save', { studentId: 's001', changes: { father: 'אברהם', fatherPhone: '0581234501' } });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photo = await ok('POST', '/api/student/photo', { id: 's001', full: png, thumb: png });
    const img = await call('GET', `/api/student/photo?id=s001&v=${photo.photoV}`);
    assert.equal(img.type, 'image/png');
    assert.equal(img.body.length, 70);
    const doc = await ok('POST', '/api/documents/upload', { studentId: 's001', title: 'המלצה', category: 'המלצת ראש ישיבה', visibility: 'internal', dataUrl: 'data:text/plain;base64,' + Buffer.from('תלמיד מתמיד').toString('base64') });
    assert.equal((await call('GET', `/api/document?id=${doc.id}`)).body.toString('utf8'), 'תלמיד מתמיד');   // נשמר מוצפן, ונקרא בחזרה כמות שהוא

    // רישום חתום מטאבלט, אישור, הודעה, מעקב מכשיר, העדפה
    const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const { deviceId } = await ok('POST', '/api/devices/enroll', { label: 'טאבלט בדיקה', publicKey: await webcrypto.subtle.exportKey('jwk', pair.publicKey) });
    await db.query("UPDATE sessions SET created_at = '2026-11-17T15:00:00Z' WHERE id = $1", [login.sessionId]);   // החיבור "נפתח" בבוקר יום הבדיקה
    const event = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'late', lateMinutes: 20, deviceTime: '2026-11-17T17:59:00Z', clockOffsetMs: 0, deviceId, userId: 'u-admin', sessionId: login.sessionId, studentId: 's001' };
    event.signature = Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(signingPayload(event)))).toString('base64');
    const ingested = (await ok('POST', '/api/marks', { events: [event] })).results;
    assert.deepEqual(ingested.map(r => r.result), ['applied'], JSON.stringify(ingested));
    assert.equal((await ok('POST', '/api/marks/confirm', { ids: [event.id] })).stored[0].outcome, 'applied');
    await ok('POST', '/api/attendance/set', { studentId: 's002', sederId: 'nb', date: '2026-11-17', status: 'absent' });
    await ok('POST', '/api/approvals', { studentIds: ['s002', 's003'], reason: 'medical', startsOn: '2026-11-17', startSeder: 'chb', endsOn: '2026-11-18', endSeder: 'che', noteInternal: 'בדיקה' });
    await ok('GET', '/api/approvals');
    await ok('POST', '/api/messages/send', { body: 'שלום {שם פרטי}', choices: { s002: { smsStudent: true } }, idempotencyKey: randomUUID() });

    // task 4.13: scheduled sends on real PostgreSQL: the new columns, jsonb (a bulk message's plan), bytea (an encrypted attachment),
    // and the claim with FOR UPDATE SKIP LOCKED by two servers at once (a second app on the same database): each message goes once
    const sms = await ok('POST', '/api/sms/reply', { phone: '+12125550150', text: 'מתוזמנת', idempotencyKey: randomUUID(), sendAt: '2026-11-17T13:30' });
    assert.equal(sms.scheduled, true);
    assert.equal(sms.sendAt, '2026-11-17T18:30:00.000Z', 'New York time');
    const att = await ok('POST', '/api/mail/send', { to: ['parent9@example.test'], subject: 'קובץ', text: 'מצורף', idempotencyKey: randomUUID(), sendAt: '2026-11-17T13:30',
      attachments: [{ name: 'a.txt', dataUrl: `data:text/plain;base64,${Buffer.from('תוכן הקובץ').toString('base64')}` }] });
    const enc = (await db.query('SELECT content_enc FROM scheduled_send_files WHERE scheduled_send_id = $1', [att.id])).rows[0].content_enc;
    assert.ok(enc?.length > 28 && !Buffer.from(enc).includes(Buffer.from('תוכן הקובץ')), 'kept encrypted');
    const bulk = await ok('POST', '/api/messages/send', { body: 'שלום {שם פרטי}', choices: { s002: { smsStudent: true } }, idempotencyKey: randomUUID(), sendAt: '2026-11-17T13:30' });
    assert.equal(bulk.recipients, 1);
    await db.query("UPDATE scheduled_sends SET send_at = '2026-11-17T17:59:00Z'");
    const second = createApp({ db, demo: true, cipher: internalCipher('ef'.repeat(32)), transports, now: () => now }).listen(0, '127.0.0.1');
    await once(second, 'listening');
    try {
      const tickOn = async b => (await (await fetch(`${b}/api/scheduled-sends/tick`, { method: 'POST', headers: { 'content-type': 'application/json', origin: b, cookie }, body: '{}' })).json()).sent;
      const sent = await Promise.all([tickOn(base), tickOn(`http://127.0.0.1:${second.address().port}`)]);
      assert.equal(sent[0] + sent[1], 3, `each message once (${sent})`);
    } finally { second.close(); }
    assert.deepEqual((await db.query('SELECT DISTINCT status FROM scheduled_sends')).rows.map(r => r.status), ['sent']);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM messages WHERE scheduled_send_id IS NOT NULL")).rows[0].n, 1);
    assert.equal((await ok('GET', '/api/scheduled-sends?history=1')).items.length, 3);
    await ok('POST', '/api/smart/save', { studentId: 's002', changes: { hasSmart: 'smart', parentApproval: 'received', filterInstalled: true, notes: 'בדיקה' } });
    await ok('POST', '/api/smart/check', { studentId: 's002', kind: 'whatsapp', result: 'positive', checkedOn: '2026-11-17' });
    assert.equal((await ok('GET', '/api/smart/student?id=s002')).record.stage, 'done');
    await ok('GET', '/api/smart');
    await ok('POST', '/api/prefs', { key: 'dayCardsPerRow', value: 5, asDefault: true });
    assert.equal((await ok('GET', '/api/prefs')).defaults.dayCardsPerRow, 5);
    await ok('POST', '/api/student/note', { id: 's001', text: 'הערה פנימית' });
    await ok('POST', '/api/student/status', { id: 's003', status: 'suspended', startsOn: '2026-11-10', reason: 'בדיקה' });
    await ok('POST', '/api/settings/save', { parentSmsEnabled: false, lateAfterMinutes: 15 });
    await ok('GET', '/api/settings');
    await ok('GET', '/api/users');
    await ok('GET', '/api/devices');
    await ok('GET', '/api/system/status');
    for (const type of ['audit', 'logins', 'faults', 'marks', 'messages']) await ok('GET', `/api/logs?type=${type}&q=${encodeURIComponent('בדיקה')}&from=2026-11-01&to=2026-12-01`);
    await ok('GET', '/api/mail/threads?account=hanhala');
    await ok('GET', '/api/sms/inbox');
    const chat = await fetch(base + '/api/ai/chat', { method: 'POST', headers: { 'content-type': 'application/json', origin: base, cookie }, body: JSON.stringify({ message: 'סכם', context: { studentIds: ['s001'] } }) });
    assert.match(await chat.text(), /"type":"done"/);
    await ok('GET', '/api/ai/conversations');

    // יומן הפעולות אינו ניתן לשינוי גם ב־PostgreSQL אמיתי
    await assert.rejects(db.query('DELETE FROM audit_log'), /append-only/);
  } finally {
    server.close();
    await db.close();
  }
});
