// סבב 5: כללי חישוב האחוזים, עריכת אישור, שם מלא ושם לתצוגה, סיווג מסמכים, כוכב ותזכורות במייל, וואטסאפ, קודי שגיאה.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { summaryFromCounts, attendanceRules } from '../src/attendance.mjs';
import { shortFirstName, fullFirstName } from '../src/names.mjs';
import { legacyFirstName } from '../src/import-daata.mjs';
import { createWhatsApp, parseWebhook } from '../src/integrations/whatsapp.mjs';
import { buildXlsx } from '../public/xlsx.mjs';
import { statusText, rejectCode } from '../public/status-note.mjs';
import { addDays, localDate } from '../src/schedule.mjs';
import { intlPhone } from '../src/phones.mjs';

const cipher = internalCipher('ab'.repeat(32));

async function setup(extra = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports, ...extra }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}), ...headers }, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = async who => (await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who)).body;
  return { db, base, jar, call, login, transports, close: async () => { server.close(); await db.close(); } };
}

test('כללי האחוזים: ברירת המחדל אישור במכנה (מ־25.11); איחור ארוך אינו נוכחות; המתג כבוי: מחוץ לחישוב (calc-line round)', async () => {
  const counts = { present: 6, late: 2, absent: 1, approved: 1 };
  // the default (the switch on, 2026-11-25): in the calculation, and not as attendance
  const base = summaryFromCounts(counts);
  assert.equal(base.denominator, 10);
  assert.equal(base.actual, 0.8);                              // 8 מתוך 10
  const separate = summaryFromCounts(counts, attendanceRules({ approvalMode: 'separate' }));
  assert.equal(separate.actual, 0.8);
  // the switch off: an approved absence is left out of the calculation altogether
  const excluded = summaryFromCounts(counts, attendanceRules({ approvalMode: 'excluded' }));
  assert.equal(excluded.denominator, 9);
  assert.equal(excluded.actual, 8 / 9);
  // the old "counts as attendance" is gone: read as excluded
  assert.equal(summaryFromCounts(counts, attendanceRules({ approvalMode: 'present' })).actual, 8 / 9);
  assert.deepEqual(attendanceRules({ lateAbsentAfter: 'x', approvalMode: 'nope' }), { lateAbsentAfter: null, approvalMode: 'excluded' });

  const t = await setup();
  try {
    await t.login('admin');
    const range = `from=${addDays(localDate(), -6)}&to=${localDate()}`;
    const empty = (await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body;
    // nothing saved: the default, the switch on (2026-11-25)
    assert.deepEqual(empty.rules, { lateAbsentAfter: null, approvalMode: 'separate' });
    assert.equal(empty.calcLine, 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור אינה נספרת כנוכחות. סדר שלא התקיים בו רישום אינו נכלל בחישוב כלל.');
    // סדר אחד שבו תלמיד אחד נכח והשני איחר ב־20 דקות (סף "התקיים רישום" מורד ל־1, כדי שהסדר ייספר)
    assert.equal((await t.call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 1 } }, 'admin')).status, 200);
    const slot = empty.slots[0];
    const [a, b] = empty.students.filter(s => s.groupId === empty.students[0].groupId);
    await t.call('POST', '/api/attendance/set', { studentId: a.id, sederId: slot.sederId, date: slot.date, status: 'present' }, 'admin');
    await t.call('POST', '/api/attendance/set', { studentId: b.id, sederId: slot.sederId, date: slot.date, status: 'late', lateMinutes: 20 }, 'admin');
    const before = (await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body.students.find(s => s.id === b.id);
    assert.equal(before.overall.actual, 1);                                // כל איחור נחשב נוכחות
    // איחור של יותר מ־10 דקות נספר כחיסור: האחוז יורד, והמשבצת עדיין מוצגת כאיחור עם מספר הדקות
    assert.equal((await t.call('POST', '/api/settings/save', { attendanceRules: { lateAbsentAfter: 10, approvalMode: 'separate' } }, 'admin')).status, 200);
    const after = (await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body.students.find(s => s.id === b.id);
    assert.equal(after.overall.actual, 0);
    assert.equal(after.cells, before.cells);
    assert.ok(after.cells.includes('L') && Object.values(after.minutes).includes(20));
    assert.equal((await t.call('POST', '/api/settings/save', { attendanceRules: { lateAbsentAfter: 30, approvalMode: 'separate' } }, 'admin')).status, 200);
    assert.equal((await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body.students.find(s => s.id === b.id).overall.actual, 1);   // 20 דקות: מתחת לסף
    assert.equal((await t.call('POST', '/api/settings/save', { attendanceRules: { lateAbsentAfter: 5, approvalMode: 'bad' } }, 'admin')).status, 400);
    // calc-line round: present ("counts as attendance") is refused too, with a clear error and a code
    const present = await t.call('POST', '/api/settings/save', { attendanceRules: { lateAbsentAfter: 5, approvalMode: 'present' } }, 'admin');
    assert.deepEqual([present.status, present.body.code], [400, 'E_APPROVAL_MODE']);
    assert.match(present.body.error, /excluded.*separate/);
    assert.equal((await t.call('GET', '/api/settings', null, 'admin')).body.attendanceRules.lateAbsentAfter, 30);
    // לוח הבקרה: מי לא נכח באף סדר ביום האחרון
    const dash = (await t.call('GET', '/api/dashboard', null, 'admin')).body;
    assert.ok(dash.absentAllDay && Array.isArray(dash.absentAllDay.students) && /^\d{4}-\d{2}-\d{2}$/.test(dash.absentAllDay.date));
    assert.equal(dash.cutoff, '21:30');
  } finally { await t.close(); }
});

test('שם מלא ושם לתצוגה: קיצורים נהוגים, פתיחת קיצורים, והשם המלא מדעתא', async () => {
  assert.equal(shortFirstName('מנחם מענדל'), 'מ"מ');
  assert.equal(shortFirstName('לוי יצחק'), 'לוי"צ');
  assert.equal(shortFirstName('שלום דובער הלוי'), 'שד"ב הלוי');
  assert.equal(shortFirstName('אברהם'), 'אברהם');
  assert.equal(fullFirstName('מ"מ'), 'מנחם מענדל');
  assert.equal(fullFirstName('שנ"ז (בריי"צ)'), 'שניאור זלמן');
  assert.equal(fullFirstName('יוסף חיים'), 'יוסף חיים');
  assert.equal(legacyFirstName({ first_name: 'מ"מ', last_name: 'כהן' }, { legacy_full_name: 'מנחם מענדל הלוי כהן' }), 'מנחם מענדל הלוי');
  assert.equal(legacyFirstName({ first_name: 'משה', last_name: 'כהן' }, { legacy_full_name: 'משה כהן' }), null);
  assert.equal(legacyFirstName({ first_name: 'משה', last_name: 'כהן' }, { legacy_full_name: 'משה לוי' }), null);

  const t = await setup();
  try {
    await t.login('admin');
    await t.db.query(`UPDATE students SET first_name = 'מ"מ', first_name_full = NULL WHERE id = (SELECT id FROM students ORDER BY id LIMIT 1)`);
    await t.call('POST', '/api/settings/save', { dashboardDayCutoff: '21:30' }, 'admin');       // כתיבה: המטמון מתרענן
    const id = (await t.db.query('SELECT id FROM students ORDER BY id LIMIT 1')).rows[0].id;
    let s = (await t.call('GET', `/api/student?id=${id}`, null, 'admin')).body.student;
    assert.equal(s.firstName, 'מ"מ');
    assert.equal(s.firstNameFull, 'מנחם מענדל');
    assert.ok(s.fullName.endsWith('מנחם מענדל'));
    assert.equal((await t.call('POST', '/api/student/save', { id, changes: { firstNameFull: 'מנחם מענדל הלוי' } }, 'admin')).status, 200);
    s = (await t.call('GET', `/api/student?id=${id}`, null, 'admin')).body.student;
    assert.ok(s.fullName.endsWith('מנחם מענדל הלוי'));
    assert.equal(s.firstName, 'מ"מ');                                     // השם לתצוגה לא השתנה
    const listed = (await t.call('GET', '/api/students', null, 'admin')).body.students.find(x => x.id === id);
    assert.ok(listed.name.endsWith('מ"מ') && listed.fullName.endsWith('מנחם מענדל הלוי'));
    assert.ok((await t.call('GET', '/api/roster', null, 'admin')).body.students.find(x => x.id === id).fullName.endsWith('הלוי'));
  } finally { await t.close(); }
});

test('אישור: עריכה שומרת את המצב הקודם ביומן, ביטול ושחזור; רב כיתה מחבר עוזר חיצוני', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const ids = (await t.db.query('SELECT id FROM students ORDER BY id LIMIT 3')).rows.map(r => r.id);
    const made = (await t.call('POST', '/api/approvals', { studentIds: [ids[0]], reason: 'medical', startsOn: '2026-11-18', startSeder: 'chb', endsOn: '2026-11-18', endSeder: 'che' }, 'admin')).body;
    assert.ok(made.id);
    const edit = { id: made.id, studentIds: [ids[0], ids[1]], reason: 'home', startsOn: '2026-11-18', startSeder: 'chb', endsOn: '2026-11-19', endSeder: 'che', noteParents: 'נסיעה מתואמת' };
    assert.equal((await t.call('POST', '/api/approvals/update', edit, 'admin')).status, 200);
    const card = (await t.call('GET', `/api/student?id=${ids[1]}`, null, 'admin')).body.approvals.find(a => a.id === made.id);
    assert.equal(card.reason, 'home');
    assert.equal(card.endsOn, '2026-11-19');
    assert.deepEqual(card.studentIds.sort(), [ids[0], ids[1]].sort());
    const log = (await t.db.query("SELECT before, after FROM audit_log WHERE action = 'approval.update'")).rows[0];
    assert.equal(log.before.reason, 'medical');
    assert.equal(log.after.reason, 'home');
    assert.equal((await t.call('POST', '/api/approvals/update', { ...edit, reason: 'nope' }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/approvals/cancel', { id: made.id }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/approvals/update', edit, 'admin')).status, 400);          // אישור שבוטל לא נערך
    assert.equal((await t.call('POST', '/api/approvals/restore', { id: made.id }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/approvals/update', edit, 'admin')).status, 200);

    // חיבור עוזר חיצוני (Claude, ChatGPT): ברירת מחדל גם למשגיח ולרב כיתה, ולא לרושם
    const { can } = await import('../src/permissions.mjs');
    for (const role of ['admin', 'manager', 'mashgiach', 'rav_kita']) assert.equal(can({ role }, 'ai.connect'), true, role);
    assert.equal(can({ role: 'registrar' }, 'ai.connect'), false);
  } finally { await t.close(); }
});

test('מסמכים: שינוי סיווג דורש אישור מפורש, מצפין או מפענח, ומשפיע על מה שיוצא לאזור האישי', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const sid = (await t.db.query('SELECT id FROM students ORDER BY id LIMIT 1')).rows[0].id;
    const dataUrl = `data:text/plain;base64,${Buffer.from('תוכן המסמך').toString('base64')}`;
    const doc = (await t.call('POST', '/api/documents/upload', { studentId: sid, title: 'אישור', category: 'אישור הורים', visibility: 'internal', dataUrl }, 'admin')).body;
    // המפתח של האזור האישי פותח רק את /api/v1/portal; מערכת אחרת קוראת מסמכים עם מפתח משלה שנוצר במערכת
    process.env.RISHUM_PORTAL_TOKEN = 'p'.repeat(40);
    assert.equal((await t.call('GET', `/api/v1/documents?student=${sid}`, null, null, { authorization: `Bearer ${'p'.repeat(40)}` })).status, 403);
    const key = (await t.call('POST', '/api/integrations/clients/create', { name: 'מערכת חיצונית', scopes: ['documents'] }, 'admin')).body.token;
    const portal = { authorization: `Bearer ${key}` };
    assert.deepEqual((await t.call('GET', `/api/v1/documents?student=${sid}`, null, null, portal)).body.documents, []);            // פנימי: לא יוצא
    assert.equal((await t.call('POST', '/api/documents/update', { id: doc.id, visibility: 'external' }, 'admin')).status, 409);    // בלי אישור מפורש
    assert.equal((await t.call('POST', '/api/documents/update', { id: doc.id, title: 'אישור נסיעה', visibility: 'external', confirm: true }, 'admin')).status, 200);
    const row = (await t.db.query('SELECT visibility, bytes_plain, bytes_enc FROM documents WHERE id = $1', [doc.id])).rows[0];
    assert.equal(row.visibility, 'external');
    assert.equal(Buffer.from(row.bytes_plain).toString('utf8'), 'תוכן המסמך');
    assert.equal(row.bytes_enc, null);
    const out = (await t.call('GET', `/api/v1/documents?student=${sid}`, null, null, portal)).body.documents;
    assert.deepEqual(out.map(d => [d.title, d.source]), [['אישור נסיעה', 'rishum']]);
    assert.equal((await t.call('GET', `/api/v1/document?id=${doc.id}`, null, null, portal)).body, 'תוכן המסמך');
    // חזרה לפנימי: נעלם מהממשק החיצוני, והקובץ שוב מוצפן
    assert.equal((await t.call('POST', '/api/documents/update', { id: doc.id, visibility: 'internal', confirm: true }, 'admin')).status, 200);
    assert.deepEqual((await t.call('GET', `/api/v1/documents?student=${sid}`, null, null, portal)).body.documents, []);
    assert.equal((await t.call('GET', `/api/v1/document?id=${doc.id}`, null, null, portal)).status, 404);
    assert.equal((await t.db.query('SELECT bytes_plain FROM documents WHERE id = $1', [doc.id])).rows[0].bytes_plain, null);
    assert.equal((await t.call('GET', `/api/v1/documents?student=${sid}`, null, null, { authorization: 'Bearer wrong' })).status, 401);
  } finally { delete process.env.RISHUM_PORTAL_TOKEN; await t.close(); }
});

test('מייל: כוכב "חשוב", ותזכורת שמחזירה את השרשור ל"לא נקרא" ונשלחת למשתמש', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const thread = (await t.call('GET', '/api/mail/threads?account=hanhala', null, 'admin')).body.threads[0];
    assert.equal((await t.call('POST', '/api/mail/star', { account: 'hanhala', threadId: thread.id, starred: true }, 'admin')).status, 200);
    assert.deepEqual((await t.call('GET', '/api/mail/threads?account=hanhala&label=STARRED', null, 'admin')).body.threads.map(x => x.id), [thread.id]);
    assert.equal((await t.call('POST', '/api/mail/star', { account: 'hanhala', threadId: thread.id, starred: false }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/mail/threads?account=hanhala&label=STARRED', null, 'admin')).body.threads.length, 0);

    await t.call('POST', '/api/mail/read', { account: 'hanhala', threadId: thread.id }, 'admin');
    assert.equal((await t.call('POST', '/api/mail/remind', { account: 'hanhala', threadId: thread.id, subject: thread.subject, dueAt: new Date(Date.now() - 3_600_000).toISOString() }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/mail/remind', { account: 'hanhala', threadId: thread.id, subject: thread.subject, dueAt: new Date(Date.now() + 3_600_000).toISOString(), via: 'email', note: 'לחזור להורים' }, 'admin')).status, 200);
    let list = (await t.call('GET', '/api/mail/reminders', null, 'admin')).body.reminders;
    assert.equal(list.length, 1);
    assert.equal(list[0].due, false);
    await t.db.query("UPDATE mail_reminders SET due_at = now() - interval '1 minute'");
    list = (await t.call('GET', '/api/mail/reminders', null, 'admin')).body.reminders;
    assert.equal(list[0].due, true);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM mail_read WHERE thread_id = $1', [thread.id])).rows[0].n, 0);   // חזר ל"לא נקרא"
    assert.equal(t.transports.log.filter(m => m.channel === 'email' && /תזכורת/.test(m.subject)).length, 1);
    await t.call('GET', '/api/mail/reminders', null, 'admin');
    assert.equal(t.transports.log.filter(m => /תזכורת/.test(m.subject ?? '')).length, 1, 'תזכורת נשלחת פעם אחת בלבד');
    assert.equal((await t.call('POST', '/api/mail/remind/done', { id: list[0].id }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/mail/reminders', null, 'admin')).body.reminders.length, 0);
  } finally { await t.close(); }
});

test('וואטסאפ: webhook חתום שומר הודעה מוצפנת, חלון 24 שעות, שליחה חד־פעמית ועדכון סטטוס', async () => {
  const sent = [];
  const secret = 'app-secret';
  const whatsapp = { ...createWhatsApp({ token: 'tok', phoneId: '111', appSecret: secret, verifyToken: 'verify-me', fetchImpl: async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ messages: [{ id: `wamid.out${sent.length}` }] }) }; } }) };
  const t = await setup({ whatsapp });
  try {
    await t.login('admin');
    // אימות הכתובת מול Meta
    assert.equal((await fetch(`${t.base}/api/wa/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=4242`)).status, 200);
    assert.equal(await (await fetch(`${t.base}/api/wa/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=4242`)).text(), '4242');
    assert.equal((await fetch(`${t.base}/api/wa/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`)).status, 403);

    const student = (await t.db.query("SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1")).rows[0];
    student.phone = intlPhone(student.phone);
    const from = student.phone.replace('+', '');
    const payload = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'אבא' } }], messages: [{ id: 'wamid.in1', from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'שלום, הבן יאחר היום' } }] } }] }] });
    const sign = body => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    assert.equal((await fetch(`${t.base}/api/wa/webhook`, { method: 'POST', body: payload, headers: { 'x-hub-signature-256': 'sha256=bad' } })).status, 401);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM wa_messages')).rows[0].n, 0);
    assert.equal((await fetch(`${t.base}/api/wa/webhook`, { method: 'POST', body: payload, headers: { 'x-hub-signature-256': sign(payload) } })).status, 200);
    assert.equal((await fetch(`${t.base}/api/wa/webhook`, { method: 'POST', body: payload, headers: { 'x-hub-signature-256': sign(payload) } })).status, 200);   // אותה הודעה פעמיים: נשמרת פעם אחת
    const stored = (await t.db.query('SELECT * FROM wa_messages')).rows;
    assert.equal(stored.length, 1);
    assert.ok(!stored[0].body_enc.includes('שלום'), 'התוכן שמור מוצפן');

    const inbox = (await t.call('GET', '/api/wa/inbox', null, 'admin')).body;
    assert.equal(inbox.conversations.length, 1);
    assert.equal(inbox.conversations[0].text, 'שלום, הבן יאחר היום');
    assert.equal(inbox.conversations[0].students[0].id, student.id);                     // זיהוי התלמיד לפי מספר הטלפון
    assert.equal(inbox.conversations[0].open, true);
    const forCard = (await t.call('GET', `/api/wa/student?id=${student.id}`, null, 'admin')).body;
    assert.equal(forCard.threads.find(x => x.phone === student.phone).messages.length, 1);

    const key = '11111111-1111-4111-8111-111111111111';
    assert.equal((await t.call('POST', '/api/wa/send', { phone: student.phone, text: 'תודה, עודכן', idempotencyKey: key }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/wa/send', { phone: student.phone, text: 'תודה, עודכן', idempotencyKey: key }, 'admin')).body.repeated, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, from);
    // מספר שלא כתב אלינו: טקסט חופשי נדחה (כלל 24 השעות), תבנית מותרת
    assert.equal((await t.call('POST', '/api/wa/send', { phone: '+19295550999', text: 'שלום', idempotencyKey: '22222222-2222-4222-8222-222222222222' }, 'admin')).status, 409);
    assert.equal((await t.call('POST', '/api/wa/send', { phone: '+19295550999', template: 'hodaa', params: ['א', 'ב'], idempotencyKey: '33333333-3333-4333-8333-333333333333' }, 'admin')).status, 200);
    assert.equal(sent[1].type, 'template');
    // עדכון סטטוס: נמסר ואז נקרא; עדכון ישן לא מחזיר אחורה
    const status = s => JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.out1', status: s }] } }] }] });
    for (const s of ['read', 'delivered']) { const b = status(s); await fetch(`${t.base}/api/wa/webhook`, { method: 'POST', body: b, headers: { 'x-hub-signature-256': sign(b) } }); }
    assert.equal((await t.db.query("SELECT status FROM wa_messages WHERE wa_id = 'wamid.out1'")).rows[0].status, 'read');
    const conv = (await t.call('GET', `/api/wa/conversation?phone=${encodeURIComponent(student.phone)}`, null, 'admin')).body;
    assert.deepEqual(conv.messages.map(m => [m.incoming, m.text]), [[true, 'שלום, הבן יאחר היום'], [false, 'תודה, עודכן']]);
    assert.equal(parseWebhook({ entry: [{ changes: [{ value: { messages: [{ id: 'x', from: '15550001111', timestamp: '1', type: 'image', image: {} }] } }] }] }).incoming[0].text, '(תמונה)');
  } finally { await t.close(); }
});

test('קוד שגיאה לתקלת שרת, קובץ אקסל תקין, וטקסט התראת המצב', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    // תקלה לא צפויה בשרת: המשתמש מקבל קוד, והפרטים נשמרים ברשימת התקלות תחת אותו קוד
    await t.db.query('ALTER TABLE student_notes RENAME TO student_notes_x');
    const id = (await t.db.query('SELECT id FROM students ORDER BY id LIMIT 1')).rows[0].id;
    const r = await t.call('GET', `/api/student?id=${id}`, null, 'admin');
    await t.db.query('ALTER TABLE student_notes_x RENAME TO student_notes');
    assert.equal(r.status, 500);
    assert.match(r.body.code, /^E500-[A-Z2-9]{6}$/);
    assert.equal(r.body.error, 'תקלה זמנית. נסה שוב.');
    const fault = (await t.db.query("SELECT details FROM faults WHERE kind = 'server' ORDER BY id DESC LIMIT 1")).rows[0];
    assert.equal(fault.details.code, r.body.code);
    assert.equal(fault.details.route, 'GET /api/student');
  } finally { await t.close(); }

  // xlsx: קובץ ZIP תקין עם הגיליון; מספר טלפון נשמר כטקסט ולא כנוסחה
  const blob = buildXlsx({ sheetName: 'תלמידים', columns: [{ header: 'שם' }, { header: 'פלאפון' }, { header: 'נוכחות', type: 'percent' }], rows: [['כהן מ"מ', '+1-929-555-0142', 0.87], ['לוי <א&ב>', '', null]] });
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  const text = bytes.toString('utf8');
  assert.ok(text.includes('xl/worksheets/sheet1.xml') && text.includes('rightToLeft="1"'));
  assert.ok(text.includes('<c r="B2" s="2" t="inlineStr"><is><t xml:space="preserve">+1-929-555-0142</t></is></c>'));
  assert.ok(text.includes('<c r="C2" s="5"><v>0.87</v></c>'), 'a percent above 70% is green, like in the system');
  assert.ok(text.includes('<c r="A2" s="12" t="inlineStr">'), 'the name column is bold');
  assert.ok(text.includes('לוי &lt;א&amp;ב&gt;'));

  // round 16 wording (the user): connected = the server answers; "מסנכרן… N% הושלמו" with a green bar; offline with or without updates waiting, no count
  assert.deepEqual(statusText({ online: true, pending: 0, sent: 0, rejected: 0 }), { title: 'מחובר', body: 'הכל מעודכן.', tone: 'ok' });
  assert.equal(statusText({ online: false, pending: 7, sent: 0, rejected: 0 }).body, 'יש עדכונים שממתינים לשליחה. הם יישלחו לבד כשהחיבור לשרת יחזור.');
  assert.equal(statusText({ online: false, pending: 0, sent: 0, rejected: 0 }).body, 'אין עדכונים שממתינים לשליחה.');
  assert.match(statusText({ online: true, pending: 3, sent: 0, rejected: 0, batchTotal: 12 }).body, /^75% הושלמו\n▰{9}▱{3} {2}75%$/u);
  assert.equal(statusText({ online: true, pending: 3, sent: 0, rejected: 0, batchTotal: 12 }).title, 'מסנכרן…');
  assert.equal(statusText({ online: true, pending: 0, sent: 0, rejected: 0, justSynced: true, syncedCount: 12 }).body.split('\n')[0], '100% הושלמו');
  assert.match(statusText({ online: true, pending: 2, sent: 0, rejected: 0, error: 'S503' }).body, /קוד שגיאה S503/);
  assert.equal(rejectCode('device-revoked'), 'R20');
  assert.equal(rejectCode('something-new'), 'R99');
});

test('עוזר AI: מציע הודעה בכרטיס אישור, לא שולח עד שהמשתמש מאשר, והאישור שולח פעם אחת', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const student = (await t.db.query('SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1')).rows[0];
    const ask = async message => {
      const res = await fetch(`${t.base}/api/ai/chat`, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base, cookie: t.jar.admin }, body: JSON.stringify({ message, context: { studentIds: [student.id] } }) });
      return (await res.text()).split('\n\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
    };
    const sms = () => t.transports.log.filter(m => m.channel === 'sms');
    let events = await ask('שלח לו הודעה שיגיע מחר למשגיח');
    const action = events.find(e => e.type === 'action').action;
    assert.equal(action.status, 'pending');
    assert.equal(action.title, 'שליחת סמס');
    assert.ok(action.to.includes('+1-929-555-'));
    assert.ok(events.filter(e => e.type === 'text').map(e => e.delta).join('').includes(`[[action:${action.id}]]`));
    assert.equal(sms().length, 0, 'שום דבר לא נשלח לפני אישור');
    // השיחה השמורה כוללת את הכרטיס, כדי שיופיע גם אחרי רענון
    const convId = events.find(e => e.type === 'done').conversationId;
    assert.equal((await t.call('GET', `/api/ai/conversation?id=${convId}`, null, 'admin')).body.actions[0].status, 'pending');
    // דחייה: לא נשלח, ואי אפשר לאשר אחר כך
    assert.equal((await t.call('POST', '/api/ai/action', { id: action.id, approve: false }, 'admin')).body.status, 'declined');
    assert.equal((await t.call('POST', '/api/ai/action', { id: action.id, approve: true }, 'admin')).status, 409);
    assert.equal(sms().length, 0);
    // הצעה חדשה, אישור עם נוסח שתוקן בכרטיס: נשלח פעם אחת, עם הנוסח המתוקן
    events = await ask('שלח לו הודעה שיגיע מחר למשגיח');
    const second = events.find(e => e.type === 'action').action;
    const ok = await t.call('POST', '/api/ai/action', { id: second.id, approve: true, text: 'נא לגשת למשגיח מחר ב־9:00.' }, 'admin');
    assert.equal(ok.body.status, 'done');
    assert.equal(sms().length, 1);
    assert.equal(sms()[0].text, 'נא לגשת למשגיח מחר ב־9:00.');
    assert.equal((await t.call('POST', '/api/ai/action', { id: second.id, approve: true }, 'admin')).status, 409);
    assert.equal(sms().length, 1, 'אישור כפול לא שולח פעמיים');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action IN ('ai.action_approved','ai.action_declined')")).rows[0].n, 2);
    // משתמש אחר לא יכול לאשר פעולה שלא הוצעה לו
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/ai/action', { id: second.id, approve: true }, 'manager')).status, 404);
  } finally { await t.close(); }
});

test('יומן הפעולות: תיאור קריא של מה שהשתנה, וביטול פעולה על ידי אדמין (פעם אחת)', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const range = `from=${addDays(localDate(), -6)}&to=${localDate()}`;
    const grid = (await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body;
    const slot = grid.slots[0]; const student = grid.students[0];
    await t.call('POST', '/api/attendance/set', { studentId: student.id, sederId: slot.sederId, date: slot.date, status: 'present' }, 'admin');
    await t.call('POST', '/api/attendance/set', { studentId: student.id, sederId: slot.sederId, date: slot.date, status: 'absent' }, 'admin');       // התיקון בטעות
    const rows = (await t.call('GET', '/api/logs?type=audit', null, 'admin')).body.rows.filter(r => r.action === 'attendance.edit');
    assert.equal(rows.length, 2);
    assert.match(rows[0].summary, /נוכח ← חסר/);
    assert.equal(rows[0].undoable, true);
    assert.equal(rows[0].target, student.name);
    const status = async () => (await t.db.query('SELECT status FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [student.id, slot.sederId, slot.date])).rows[0].status;
    assert.equal(await status(), 'absent');
    assert.equal((await t.call('POST', '/api/logs/undo', { id: rows[0].id }, 'admin')).status, 200);
    assert.equal(await status(), 'present');
    assert.equal((await t.call('POST', '/api/logs/undo', { id: rows[0].id }, 'admin')).status, 409);                // כל פעולה מבוטלת פעם אחת
    const after = (await t.call('GET', '/api/logs?type=audit', null, 'admin')).body.rows;
    assert.equal(after.find(r => r.id === rows[0].id).undone, true);
    assert.ok(after.some(r => r.action === 'audit.undo'));
    // עדכון פרטי תלמיד: הערך הקודם חוזר
    const before = (await t.call('GET', `/api/student?id=${student.id}`, null, 'admin')).body.student.email ?? null;
    await t.call('POST', '/api/student/save', { id: student.id, changes: { email: 'wrong@example.test' } }, 'admin');
    const edit = (await t.call('GET', '/api/logs?type=audit', null, 'admin')).body.rows.find(r => r.action === 'student.update');
    assert.match(edit.summary, /מייל: .* ← "wrong@example\.test"/);
    assert.equal((await t.call('POST', '/api/logs/undo', { id: edit.id }, 'admin')).status, 200);
    assert.equal((await t.db.query('SELECT email FROM students WHERE id = $1', [student.id])).rows[0].email, before);
    // מנהל רואה את היומן, אבל רק אדמין מבטל
    await t.login('manager');
    assert.equal((await t.call('GET', '/api/logs?type=audit', null, 'manager')).body.rows.every(r => r.undoable === false), true);
    assert.equal((await t.call('POST', '/api/logs/undo', { id: rows[1].id }, 'manager')).status, 403);
  } finally { await t.close(); }
});
