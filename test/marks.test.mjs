import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { webcrypto, randomUUID } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
const cipher = internalCipher('ab'.repeat(32));
import { signingPayload } from '../src/security.mjs';

// יום שלישי, 2026-11-17. נגלה בוקר 11:30–14:15 שעון ניו יורק (16:30–19:15 UTC).
const NOW = new Date('2026-11-17T18:00:00Z');

async function setup(now = NOW) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const server = createApp({ db, demo: true, now: () => now, cipher }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const out = { status: res.status, body: await res.json() };
    // round 12: a device cannot sign a mark from before it was enrolled. These tests enroll at 18:00 and mark at 17:00 (a
    // tablet's offline hour compressed into one test), so the enrollment is moved a day back, as for a tablet set up earlier.
    if (path === '/api/devices/enroll' && out.body?.deviceId) await db.query("UPDATE devices SET enrolled_at = enrolled_at - interval '1 day' WHERE id = $1", [out.body.deviceId]);
    return out;
  };
  const login = async (who, deviceId) => {
    const r = await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password, deviceId }, who);
    assert.equal(r.status, 200);
    // החיבור "נפתח" בבוקר של יום הבדיקה
    await db.query("UPDATE sessions SET created_at = '2026-11-17T15:00:00Z' WHERE id = $1", [r.body.sessionId]);
    return r.body.sessionId;
  };
  return { db, server, call, login, close: async () => { server.close(); await db.close(); } };
}

async function newDeviceKey() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const sign = async event => Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(signingPayload(event)))).toString('base64');
  return { jwk, sign };
}

async function signedEvent(key, base) {
  const event = { id: randomUUID(), date: '2026-11-17', sederId: 'nb', status: 'present', deviceTime: '2026-11-17T17:00:00Z', clockOffsetMs: 0, ...base };
  event.signature = await key.sign(event);
  return event;
}

test('רישום חתום מטאבלט רשום נקלט, ושליחה כפולה לא מזיקה', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const key = await newDeviceKey();
    const enroll = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט 1', publicKey: key.jwk }, 'admin');
    assert.equal(enroll.status, 200);
    const sessionId = await t.login('registrar', enroll.body.deviceId);
    const e = await signedEvent(key, { deviceId: enroll.body.deviceId, userId: 'u-registrar', sessionId, studentId: 's001' });
    const r1 = await t.call('POST', '/api/marks', { events: [e] });
    assert.equal(r1.body.results[0].result, 'applied');
    const r2 = await t.call('POST', '/api/marks', { events: [e] });
    assert.equal(r2.body.results[0].result, 'duplicate');
    const mark = (await t.db.query("SELECT status FROM attendance_marks WHERE student_id = 's001'")).rows[0];
    assert.equal(mark.status, 'present');
    const confirm = await t.call('POST', '/api/marks/confirm', { ids: [e.id] });
    assert.deepEqual(confirm.body.stored, [{ id: e.id, outcome: 'applied', reason: null }]);
  } finally { await t.close(); }
});

test('רישום שנעשה לפני יציאה מהחשבון נקלט גם אחרי היציאה', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const key = await newDeviceKey();
    const { body: { deviceId } } = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט', publicKey: key.jwk }, 'admin');
    const sessionId = await t.login('registrar', deviceId);
    const e = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's002' });
    await t.call('POST', '/api/logout', {}, 'registrar');
    await t.db.query("UPDATE sessions SET ended_at = '2026-11-17T17:30:00Z' WHERE id = $1", [sessionId]);
    const r = await t.call('POST', '/api/marks', { events: [e] }); // בלי עוגיה בכלל
    assert.equal(r.body.results[0].result, 'applied');
  } finally { await t.close(); }
});

test('חתימה מזויפת, מכשיר שבוטל וחיבור שהסתיים לפני הרישום נדחים', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const key = await newDeviceKey();
    const other = await newDeviceKey();
    const { body: { deviceId } } = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט', publicKey: key.jwk }, 'admin');
    const sessionId = await t.login('registrar', deviceId);

    const forged = await signedEvent(other, { deviceId, userId: 'u-registrar', sessionId, studentId: 's001' });
    assert.equal((await t.call('POST', '/api/marks', { events: [forged] })).body.results[0].reason, 'bad-signature');

    const tampered = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's001' });
    tampered.status = 'absent';
    assert.equal((await t.call('POST', '/api/marks', { events: [tampered] })).body.results[0].reason, 'bad-signature');

    await t.db.query("UPDATE sessions SET ended_at = '2026-11-17T16:00:00Z' WHERE id = $1", [sessionId]);
    const late = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's001' });
    assert.equal((await t.call('POST', '/api/marks', { events: [late] })).body.results[0].reason, 'session-not-valid-at-mark-time');

    await t.call('POST', '/api/devices/revoke', { deviceId }, 'admin');
    const afterRevoke = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's001', deviceTime: '2026-11-17T18:30:00Z' });
    assert.equal((await t.call('POST', '/api/marks', { events: [afterRevoke] })).body.results[0].reason, 'device-revoked');
  } finally { await t.close(); }
});

test('רושם: מחוץ לחלון הרישום או מחוץ לקבוצות שלו, הרישום נדחה אוטומטית ומתועד ברשימת התקלות (בלי המתנה לבדיקה)', async () => {
  const t = await setup(new Date('2026-11-17T19:40:00Z'));
  try {
    await t.login('admin');
    const key = await newDeviceKey();
    const { body: { deviceId } } = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט', publicKey: key.jwk }, 'admin');
    const sessionId = await t.login('registrar', deviceId);
    // 14:15 + 10 דקות = 14:25 שעון ניו יורק = 19:25 UTC
    const tooLate = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's001', deviceTime: '2026-11-17T19:26:00Z' });
    const inGrace = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's004', deviceTime: '2026-11-17T19:24:00Z' });
    const otherGroup = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's003' }); // s003 = בוגרי קבוצה
    const r = await t.call('POST', '/api/marks', { events: [tooLate, inGrace, otherGroup] });
    assert.deepEqual(r.body.results.map(x => x.result), ['rejected', 'applied', 'rejected']);
    assert.equal(r.body.results[0].reason, 'outside-registration-window');
    assert.equal(r.body.results[2].reason, 'student-out-of-scope');
    // שעון טאבלט שמקדים: קובעת שעת השרת (14:40), והחלון כבר נסגר
    const future = await signedEvent(key, { deviceId, userId: 'u-registrar', sessionId, studentId: 's007', deviceTime: '2026-11-17T19:50:00Z' });
    const f = (await t.call('POST', '/api/marks', { events: [future] })).body.results[0];
    assert.deepEqual([f.result, f.reason], ['rejected', 'clock-ahead']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM attendance_marks WHERE student_id IN ('s001','s003','s007')")).rows[0].n, 0);
    // הטאבלט מקבל תשובה סופית ("נדחה"), ולכן אינו שולח שוב ואינו מחכה לאף אחד
    const stored = (await t.call('POST', '/api/marks/confirm', { ids: [tooLate.id, inGrace.id] })).body.stored;
    assert.deepEqual(stored.map(x => x.outcome).sort(), ['applied', 'rejected']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM attendance_events WHERE outcome = 'flagged'")).rows[0].n, 0);
    const faults = (await t.db.query('SELECT severity, summary, student_id FROM faults ORDER BY id')).rows;
    assert.equal(faults.length, 3);
    assert.ok(faults.every(x => x.severity === 'warn' && x.summary.includes('לא התקבל')));
    // המנהל רואה את התקלות ביומן
    const log = await t.call('GET', '/api/logs?type=faults', null, 'admin');
    assert.equal(log.body.rows.length, 3);
  } finally { await t.close(); }
});

test('רשימת הרושם כוללת רק את הקבוצות שלו, ובלי פרטים אישיים', async () => {
  const t = await setup();
  try {
    await t.login('registrar');
    const r = await t.call('GET', '/api/roster', null, 'registrar');
    assert.equal(r.status, 200);
    assert.ok(r.body.students.length > 0);
    assert.ok(r.body.students.every(s => ['friedman', 'arshinov'].includes(s.groupId)));
    assert.deepEqual(Object.keys(r.body.students[0]).sort(), ['firstName', 'fullName', 'group', 'groupId', 'id', 'lastName', 'name', 'photoV', 'suspended', 'yeshiva']);
    assert.ok(r.body.slots.some(s => s.sederId === 'nb' && s.date === '2026-11-17'));
  } finally { await t.close(); }
});

test('כניסה בקוד, ובקשת POST בלי Origin נחסמת', async () => {
  const t = await setup();
  try {
    const req = await t.call('POST', '/api/login/code/request', { email: DEMO_USERS.manager.email }, 'm');
    assert.match(req.body.demoCode, /^\d{6}$/);
    const bad = await t.call('POST', '/api/login/code/verify', { email: DEMO_USERS.manager.email, code: '000000' === req.body.demoCode ? '111111' : '000000' }, 'm');
    assert.equal(bad.status, 401);
    const ok = await t.call('POST', '/api/login/code/verify', { email: DEMO_USERS.manager.email, code: req.body.demoCode }, 'm');
    assert.equal(ok.status, 200);
    const me = await t.call('GET', '/api/me', null, 'm');
    assert.equal(me.body.role, 'manager');
    assert.ok(me.body.permissions.includes('users.create'), 'round 8: a manager may add users');
    const noOrigin = await fetch(`http://127.0.0.1:${t.server.address().port}/api/logout`, { method: 'POST' });
    assert.equal(noOrigin.status, 403);
  } finally { await t.close(); }
});


async function enrolledRegistrar(t) {
  await t.login('admin');
  const key = await newDeviceKey();
  const { body: { deviceId } } = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט', publicKey: key.jwk }, 'admin');
  const sessionId = await t.login('registrar', deviceId);
  return { key, deviceId, sessionId, base: { deviceId, userId: 'u-registrar', sessionId } };
}

test('ניקוי סימון נשמר: רישום ישן שמגיע אחריו לא מחזיר את הנוכחות', async () => {
  const t = await setup();
  try {
    const r = await enrolledRegistrar(t);                       // טאבלט א', אופליין עם רישום ישן
    const key2 = await newDeviceKey();                           // טאבלט ב' מנקה את הסימון
    const { body: { deviceId: d2 } } = await t.call('POST', '/api/devices/enroll', { label: 'טאבלט ב', publicKey: key2.jwk }, 'admin');
    const s2 = await t.login('manager', d2);
    const older = await signedEvent(r.key, { ...r.base, studentId: 's001', status: 'present', deviceTime: '2026-11-17T17:01:00Z' });
    const clear = await signedEvent(key2, { deviceId: d2, userId: 'u-manager', sessionId: s2, studentId: 's001', status: 'clear', deviceTime: '2026-11-17T17:05:00Z' });
    await t.call('POST', '/api/marks', { events: [clear] });
    const late = await t.call('POST', '/api/marks', { events: [older] });
    assert.equal(late.body.results[0].reason, 'older-than-current');
    const row = (await t.db.query("SELECT status FROM attendance_marks WHERE student_id = 's001'")).rows[0];
    assert.equal(row.status, 'cleared');
  } finally { await t.close(); }
});

test('שני טאבלטים במקביל על אותו תלמיד: הרישום המאוחר קובע, בלי תלות בסדר ההגעה', async () => {
  const t = await setup();
  try {
    const r = await enrolledRegistrar(t);
    const a = await signedEvent(r.key, { ...r.base, studentId: 's004', status: 'absent', deviceTime: '2026-11-17T17:02:00Z' });
    const b = await signedEvent(r.key, { ...r.base, studentId: 's004', status: 'present', deviceTime: '2026-11-17T17:03:00Z' });
    await Promise.all([t.call('POST', '/api/marks', { events: [b] }), t.call('POST', '/api/marks', { events: [a] }), t.call('POST', '/api/marks', { events: [b] })]);
    const row = (await t.db.query("SELECT status FROM attendance_marks WHERE student_id = 's004'")).rows[0];
    assert.equal(row.status, 'present');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM attendance_events WHERE student_id = 's004'")).rows[0].n, 2);
  } finally { await t.close(); }
});

test('חיבור שלא שייך למכשיר החותם נדחה', async () => {
  const t = await setup();
  try {
    const r = await enrolledRegistrar(t);
    const loose = await t.login('manager'); // חיבור בלי מכשיר
    await t.db.query("UPDATE users SET id = id WHERE id = 'u-manager'");
    const e = await signedEvent(r.key, { deviceId: r.deviceId, userId: 'u-manager', sessionId: loose, studentId: 's001' });
    assert.equal((await t.call('POST', '/api/marks', { events: [e] })).body.results[0].reason, 'session-not-bound-to-device');
  } finally { await t.close(); }
});

test('שעון שהוזז אחורה: רשומה שמגיעה אחרי שליחה מוצלחת מאוחרת יותר מתקבלת לפי שעת השרת (אם החלון פתוח) ומתועדת', async () => {
  const t = await setup();
  try {
    const r = await enrolledRegistrar(t);
    const first = await signedEvent(r.key, { ...r.base, studentId: 's001', deviceTime: '2026-11-17T17:50:00Z' });
    await t.call('POST', '/api/marks', { events: [first] });
    const backdated = await signedEvent(r.key, { ...r.base, studentId: 's004', deviceTime: '2026-11-17T17:00:00Z' });
    const res = (await t.call('POST', '/api/marks', { events: [backdated] })).body.results[0];
    assert.equal(res.result, 'applied');
    const row = (await t.db.query("SELECT marked_at, outcome_reason FROM attendance_events WHERE id = $1", [backdated.id])).rows[0];
    assert.equal(row.outcome_reason, 'server-time:arrived-after-device-synced');
    assert.equal(new Date(row.marked_at).toISOString(), NOW.toISOString());         // השעה שנרשמה היא שעת השרת, לא השעה שהטאבלט טען
    const fault = (await t.db.query("SELECT severity, summary FROM faults")).rows;
    assert.equal(fault.length, 1);
    assert.equal(fault[0].severity, 'info');
  } finally { await t.close(); }
});

test('רשומה פגומה לא מפילה את האצווה', async () => {
  const t = await setup();
  try {
    const r = await enrolledRegistrar(t);
    const bad = await signedEvent(r.key, { ...r.base, studentId: 's001', date: '2026-02-30' });
    const huge = await signedEvent(r.key, { ...r.base, studentId: 's001', clockOffsetMs: 8.64e15 });
    const good = await signedEvent(r.key, { ...r.base, studentId: 's004' });
    const res = await t.call('POST', '/api/marks', { events: [bad, huge, good] });
    assert.deepEqual(res.body.results.map(x => x.result), ['rejected', 'rejected', 'applied']);
  } finally { await t.close(); }
});


test('אישור: נוצר, מוצג ברשימת הרושם, ההערה הפנימית מוצפנת; לרושם אין הרשאה ליצור', async () => {
  const t = await setup();
  try {
    await t.login('manager');
    const body = { studentIds: ['s001', 's002'], reason: 'home', startsOn: '2026-11-17', startSeder: 'nb', endsOn: '2026-11-19', endSeder: 'che', noteInternal: 'סוד', noteParents: 'נסיעה' };
    const r = await t.call('POST', '/api/approvals', body, 'manager');
    assert.equal(r.status, 200);
    const row = (await t.db.query('SELECT note_internal_enc, note_parents FROM approvals WHERE id = $1', [r.body.id])).rows[0];
    assert.ok(!row.note_internal_enc.includes('סוד'));
    assert.equal(cipher.decrypt(row.note_internal_enc), 'סוד');
    await t.login('registrar');
    const roster = await t.call('GET', '/api/roster', null, 'registrar');
    // round 15: the registrar does not learn who has an approval; the manager does
    assert.ok(!roster.body.approvals.some(a => a.studentIds.includes('s001')));
    assert.ok((await t.call('GET', '/api/roster', null, 'manager')).body.approvals.some(a => a.studentIds.includes('s001')));
    const denied = await t.call('POST', '/api/approvals', body, 'registrar');
    assert.equal(denied.status, 403);
    const backwards = await t.call('POST', '/api/approvals', { ...body, endsOn: '2026-11-16' }, 'manager');
    assert.equal(backwards.status, 400);
  } finally { await t.close(); }
});
