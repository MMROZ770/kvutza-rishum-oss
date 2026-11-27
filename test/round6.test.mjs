// סבב 6: סטטוס עם תאריך סיום, הצהרת הרושם, רישום שמוצג ואינו נספר, מצב "נקרא" בסמס, הודעות נכנסות מאיבנט,
// ארכיון ואשפה וטיוטות במייל, יומן בעמודים, וניסוח קצר מה־AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { addDays, localDate } from '../src/schedule.mjs';
import { decodeEntities } from '../src/integrations/mail-service.mjs';

const cipher = internalCipher('cd'.repeat(32));
const SIGNATURE = `data:image/png;base64,${'A'.repeat(800)}`;

async function setup(extra = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const server = createApp({ db, demo: true, cipher, transports: demoTransports(), ...extra }).listen(0, '127.0.0.1');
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
  return { db, base, call, login, close: async () => { server.close(); await db.close(); } };
}

/** סדר של היום או של אתמול שכבר התחיל, וארבעה תלמידים מקבוצה אחת */
async function slotAndGroup(t) {
  const today = localDate();
  const grid = (await t.call('GET', `/api/attendance?from=${addDays(today, -1)}&to=${today}`, null, 'admin')).body;
  const index = grid.slots.findIndex(s => s.date === addDays(today, -1));
  const slot = grid.slots[index >= 0 ? index : 0];
  const groupId = grid.students[0].groupId;
  return { today, slot, index: grid.slots.indexOf(slot), members: grid.students.filter(s => s.groupId === groupId), range: `from=${addDays(today, -1)}&to=${today}` };
}

test('סטטוס עם תאריך סיום: התקופה נספרת כמושהה, ומהיום שאחריה חוזר הסטטוס הקודם; אפשר להסיר את השורה', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const today = localDate();
    const s = (await t.call('GET', '/api/students', null, 'admin')).body.students.find(x => x.status === 'active');
    const r = await t.call('POST', '/api/student/status', { id: s.id, status: 'suspended', startsOn: addDays(today, -10), endsOn: addDays(today, -4), reason: 'נסיעה' }, 'admin');
    assert.equal(r.status, 200);
    const card = (await t.call('GET', `/api/student?id=${s.id}`, null, 'admin')).body;
    assert.equal(card.student.status, 'active', 'אחרי תאריך הסיום התלמיד שוב פעיל');
    const rows = card.statusHistory;
    assert.deepEqual(rows.slice(0, 2).map(p => [p.status, p.startsOn, p.endsOn]), [['active', addDays(today, -3), null], ['suspended', addDays(today, -10), addDays(today, -4)]]);
    // סיום מוקדם מההתחלה נדחה
    assert.equal((await t.call('POST', '/api/student/status', { id: s.id, status: 'trial', startsOn: today, endsOn: addDays(today, -1) }, 'admin')).status, 400);
    // הסרה: שתי השורות (התקופה והחזרה) יורדות יחד
    const gone = await t.call('POST', '/api/student/status/delete', { periodId: rows[1].id }, 'admin');
    assert.equal(gone.status, 200);
    const after = (await t.call('GET', `/api/student?id=${s.id}`, null, 'admin')).body.statusHistory;
    assert.equal(after.length, rows.length - 2);
  } finally { await t.close(); }
});

test('רישום שמוצג ואינו נספר: מתחת לסף, תלמיד מושהה שנרשם, והאזור האישי רואה "לא התקיים רישום"', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 4 } }, 'admin');
    const { slot, index, members, range, today } = await slotAndGroup(t);
    const mark = id => t.call('POST', '/api/attendance/set', { studentId: id, sederId: slot.sederId, date: slot.date, status: 'present' }, 'admin');
    for (const s of members.slice(0, 3)) await mark(s.id);
    const cellOf = async id => (await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body.students.find(s => s.id === id).cells[index];
    assert.equal(await cellOf(members[0].id), 'p', 'שלושה נרשמים מתוך סף של ארבעה: הרישום מוצג ואינו נספר');
    assert.equal(await cellOf(members[5].id), '-');
    await mark(members[3].id);
    assert.equal(await cellOf(members[0].id), 'P', 'הרישום הרביעי מעביר את הסף, והסדר נספר');
    assert.equal(await cellOf(members[5].id), 'A');
    // תלמיד מושהה שנרשם: מוצג כסימן שחזר
    await t.call('POST', '/api/student/status', { id: members[0].id, status: 'suspended', startsOn: addDays(today, -3) }, 'admin');
    assert.equal(await cellOf(members[0].id), 's');
    assert.ok((await t.call('GET', '/api/dashboard', null, 'admin')).body.returned.some(x => x.id === members[0].id), 'לוח הבקרה מציג מושהה שנרשם');
    // ממשק הקריאה (האזור האישי): מושהה נשאר S, ורישום שלא נספר הוא "-"
    const client = (await t.call('POST', '/api/integrations/clients/create', { name: 'בדיקה', scopes: ['attendance'] }, 'admin')).body;
    const grid = await (await fetch(`${t.base}/api/v1/attendance/grid?${range}`, { headers: { Authorization: `Bearer ${client.token}` } })).json();
    const k = grid.slots.findIndex(x => x.date === slot.date && x.sederId === slot.sederId);
    assert.equal(grid.students.find(x => x.id === members[0].id).cells[k], 'S');
    assert.ok(!/[pls]/.test(grid.students.map(x => x.cells).join('')), 'קודים פנימיים לא יוצאים החוצה');
  } finally { await t.close(); }
});

test('הצהרת הרושם לכל קבוצת רישום: רק אחרי הסף של הקבוצה, רק כשרושם רשם, ואישור בדיעבד', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 4 } }, 'admin');
    const { slot, index, members, range } = await slotAndGroup(t);
    const groupId = members[0].groupId;
    const settings = (await t.call('GET', '/api/declaration/settings', null, 'admin')).body;
    assert.equal(settings.mode, 'required');
    assert.equal(settings.from, null, 'בלי תאריך תחילה הספירה עדיין לא תלויה בהצהרה');
    assert.equal(settings.backDays, 0, 'ברירת המחדל: השלמת הצהרה רק באותו יום');
    assert.ok(settings.names.includes('לוי סלונים'));
    const sign = (registrar, clientKey, extra = {}) => t.call('POST', '/api/declaration', { sederId: slot.sederId, date: slot.date, registrar, signature: SIGNATURE, clientKey, groupId, ...extra }, 'admin');
    if (slot.date < localDate()) assert.equal((await sign('משה קסטל', 'key-000000')).status, 400, 'סדר מיום קודם: אי אפשר להשלים הצהרה (ברירת מחדל)');
    assert.equal((await t.call('POST', '/api/declaration/settings', { backDays: 2 }, 'admin')).status, 200);
    assert.equal((await sign('משה קסטל', 'key-000001')).status, 409, 'לפני שהרישום בקבוצה הגיע לסף אי אפשר להצהיר');
    for (const s of members.slice(0, 5)) await t.call('POST', '/api/attendance/set', { studentId: s.id, sederId: slot.sederId, date: slot.date, status: 'present' }, 'admin');
    const cell = async () => (await t.call('GET', `/api/attendance?${range}`, null, 'admin')).body;
    assert.equal((await cell()).students.find(s => s.id === members[0].id).cells[index], 'P');
    // ההצהרה נדרשת מהתאריך של הסדר. רישום של צוות לא צריך הצהרה:
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'required', from: slot.date }, 'admin')).status, 200);
    assert.equal((await cell()).students.find(s => s.id === members[0].id).cells[index], 'P', 'רישום של אדמין נספר בלי הצהרה');
    // אותו רישום כשרושם עשה אותו: בלי הצהרה הוא מוצג ואינו נספר
    for (const s of members.slice(0, 5)) await t.db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), 'u-registrar', 'applied')", [s.id, slot.sederId, slot.date]);
    await t.call('POST', '/api/attendance/set', { studentId: members[5].id, sederId: slot.sederId, date: slot.date, status: 'absent' }, 'admin');     // רענון של היום במטמון
    const waiting = await cell();
    assert.equal(waiting.students.find(s => s.id === members[0].id).cells[index], 'p');
    assert.equal(waiting.slots[index].undeclared, true);
    const day = (await t.call('GET', `/api/declarations?date=${slot.date}`, null, 'admin')).body;
    assert.ok(day.missing.some(m => m.sederId === slot.sederId && m.groupId === groupId), 'הסדר והקבוצה מופיעים ברשימת ההצהרות החסרות');
    // the name check applies when registrars may change the name (round 13: by default the account name is used)
    const dc = (await t.db.query("SELECT value FROM settings WHERE key = 'declaration'")).rows[0]?.value ?? {};
    await t.db.query("INSERT INTO settings (key, value) VALUES ('declaration', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ ...dc, nameEditable: true })]);
    assert.equal((await sign('', 'key-000002')).status, 400, 'בלי שם אי אפשר');
    assert.equal((await t.call('POST', '/api/declaration', { sederId: slot.sederId, date: slot.date, registrar: 'רושם חדש', signature: 'data:image/png;base64,AAAA', groupId }, 'admin')).status, 400, 'בלי חתימה אי אפשר');
    // round 23: only who marked in that seder and group signs for it (src/declaration-rule.mjs). The admin's corrections above are
    // staff edits; from here he also marks one student as the register screen does, so his signature on this group holds.
    assert.equal((await sign('רושם חדש', 'key-000008')).status, 409, 'בלי רישום משלו בקבוצה אי אפשר לחתום');
    await t.db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), 'u-admin', 'applied')", [members[0].id, slot.sederId, slot.date]);
    // הצהרה על קבוצה אחרת לא מכסה את הקבוצה הזו (ובלי רישום בה אי אפשר לחתום עליה)
    const other = (await t.db.query('SELECT id FROM registration_groups WHERE id <> $1 ORDER BY sort_order LIMIT 1', [groupId])).rows[0];
    if (other) {
      await t.db.query('UPDATE registration_groups SET declaration_threshold = 0 WHERE id = $1', [other.id]);
      assert.equal((await sign('רושם אחר', 'key-000009', { groupId: other.id })).status, 409);
      assert.equal((await cell()).students.find(s => s.id === members[0].id).cells[index], 'p', 'הצהרה על קבוצה אחרת לא מספיקה');
    }
    const ok = await sign('רושם חדש', 'key-000003');
    assert.equal(ok.status, 200);
    assert.equal((await sign('רושם חדש', 'key-000003')).body.repeated, true, 'שליחה חוזרת של אותה הצהרה לא נשמרת פעמיים');
    const counted = await cell();
    assert.equal(counted.students.find(s => s.id === members[0].id).cells[index], 'P', 'אחרי החתימה הסדר נספר');
    assert.equal(counted.students.find(s => s.id === members[7].id).cells[index], 'A');
    assert.ok((await t.call('GET', '/api/declaration/settings', null, 'admin')).body.names.includes('רושם חדש'), 'שם שהוקלד נשמר לרשימה');
    const roster = (await t.call('GET', '/api/roster', null, 'admin')).body;
    assert.equal(roster.declaration.threshold, 4);
    assert.ok(roster.declarations.some(d => d.sederId === slot.sederId && d.registrar === 'רושם חדש' && d.groupId === groupId));
    const list = (await t.call('GET', `/api/declarations?date=${slot.date}`, null, 'admin')).body;
    assert.ok(list.declarations.some(d => d.signature === SIGNATURE && d.groupId === groupId));
    assert.ok(!list.missing.some(m => m.sederId === slot.sederId && m.groupId === groupId));
    // אישור בדיעבד: מבטלים את ההצהרות, הסדר שוב לא נספר; אישור של משגיח / מנהל מחזיר את הספירה; ביטול האישור מחזיר את המצב
    await t.db.query('DELETE FROM seder_declarations WHERE seder_id = $1 AND on_date = $2', [slot.sederId, slot.date]);
    await t.call('POST', '/api/attendance/set', { studentId: members[5].id, sederId: slot.sederId, date: slot.date, status: 'present' }, 'admin');
    assert.equal((await cell()).students.find(s => s.id === members[0].id).cells[index], 'p');
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId: slot.sederId, date: slot.date, groupId, note: 'הרושם שכח לחתום' }, 'manager')).status, 200);
    assert.equal((await cell()).students.find(s => s.id === members[0].id).cells[index], 'P', 'אחרי אישור בדיעבד הסדר נספר');
    assert.ok((await t.call('GET', `/api/declarations?date=${slot.date}`, null, 'admin')).body.waivers.some(w => w.groupId === groupId && w.note === 'הרושם שכח לחתום'));
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId: slot.sederId, date: slot.date, groupId, undo: true }, 'manager')).status, 200);
    assert.equal((await cell()).students.find(s => s.id === members[0].id).cells[index], 'p');
    // רושם (בלי ההרשאה) לא רואה חתימות, לא מאשר בדיעבד ולא משנה הגדרות
    await t.login('registrar');
    assert.equal((await t.call('GET', `/api/declarations?date=${slot.date}`, null, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId: slot.sederId, date: slot.date, groupId }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'off' }, 'registrar')).status, 403);
    // רושם מצהיר רק על קבוצה שבהיקף שלו
    const outside = (await t.db.query("SELECT id FROM registration_groups WHERE id NOT IN ('friedman', 'arshinov') LIMIT 1")).rows[0];
    if (outside) assert.equal((await t.call('POST', '/api/declaration', { sederId: slot.sederId, date: slot.date, registrar: 'רושם', signature: SIGNATURE, groupId: outside.id }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('ספירת רישומים לפי רושם: לפי השם שבהצהרה, ובלי הצהרה (כשהיא נדרשת) לא נספר', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    await t.call('POST', '/api/settings/save', { defaultThreshold: { kind: 'count', value: 2 } }, 'admin');
    const { slot, members } = await slotAndGroup(t);
    // רישומים של רושם (לא תיקון של צוות): נכתבים ישירות, כמו שהטאבלט שולח
    for (const [i, s] of members.slice(0, 4).entries()) {
      await t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now() - interval '1 hour', 'u-registrar', 'applied')`, [s.id, slot.sederId, slot.date]);
      await t.db.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) SELECT student_id, seder_id, on_date, status, marked_at, id FROM attendance_events WHERE student_id = $1 AND user_id = 'u-registrar' LIMIT 1`, [s.id]);
      assert.ok(i >= 0);
    }
    const stats = async () => (await t.call('GET', `/api/registrars/stats?from=${addDays(slot.date, -5)}&to=${addDays(slot.date, 1)}`, null, 'admin')).body;
    await t.call('POST', '/api/declaration/settings', { mode: 'required', from: addDays(slot.date, -5) }, 'admin');
    const before = await stats();
    assert.equal(before.total.marks, 0);
    assert.equal(before.total.unsignedMarks, 4, 'בלי הצהרה, כשהיא נדרשת, הרישומים מוצגים בנפרד');
    await t.db.query(`INSERT INTO seder_declarations (seder_id, on_date, registrar, statement, signature, user_id, marks_count) VALUES ($1, $2, 'לוי סלונים', 'x', 'y', 'u-registrar', 4)`, [slot.sederId, slot.date]);
    const after = await stats();
    assert.deepEqual(after.registrars.map(p => [p.name, p.sedarim, p.marks]), [['לוי סלונים', 1, 4]]);
    // רישום אחרי החתימה מסומן ביומן הפנימי
    await t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now() + interval '1 minute', 'u-registrar', 'applied')`, [members[5].id, slot.sederId, slot.date]);
    const log = (await t.call('GET', '/api/logs?type=marks&size=50', null, 'admin')).body;
    assert.equal(log.rows.filter(r => r.afterDeclaration).length, 1);
    assert.equal(log.size, 50);
  } finally { await t.close(); }
});

test('סמס: מצב "נקרא" נשמר במערכת, ואפשר לסמן כנקרא וכלא נקרא', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const inbox = async () => (await t.call('GET', '/api/sms/inbox', null, 'admin')).body;
    const first = (await inbox()).conversations[0];
    const id = first.contact.id;
    assert.equal((await t.call('POST', '/api/sms/mark', { user: id, read: true }, 'admin')).status, 200);
    assert.equal((await inbox()).conversations.find(c => c.contact.id === id).isNew, false);
    await t.call('POST', '/api/sms/mark', { user: id, read: false }, 'admin');
    assert.equal((await inbox()).conversations.find(c => c.contact.id === id).isNew, true);
    await t.call('POST', '/api/sms/mark', { all: true }, 'admin');
    const all = await inbox();
    assert.equal(all.unread, 0);
    assert.ok(all.conversations.every(c => !c.isNew));
  } finally { await t.close(); }
});

test('הודעות נכנסות מאיבנט: רק עם המפתח שבכתובת, פעם אחת לכל הודעה, ומשויכות לתלמיד לפי הטלפון', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('GET', '/api/evant/webhook', null, 'admin')).body.configured, false);
    const url = (await t.call('POST', '/api/evant/webhook/new', {}, 'admin')).body.url;
    assert.match(url, /\/api\/evant\/hook\/[\w-]{40,}$/);
    const path = new URL(url).pathname;
    const s = (await t.db.query("SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1")).rows[0];
    const post = (p, body) => fetch(t.base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const message = { inboxID: 1011, userID: 123, orgID: 456, name: 'Test', phone_number: s.phone, email: '', message: 'מתי מתחיל הסדר מחר?', date: 1_730_000_000 };
    assert.equal((await post('/api/evant/hook/wrong-key', message)).status, 404);
    assert.equal(await (await post(path, message)).text(), 'ok');
    assert.equal(await (await post(path, message)).text(), 'ok');
    const stored = (await t.call('GET', '/api/sms/incoming', null, 'admin')).body.messages;
    assert.equal(stored.length, 1, 'the same message is stored once');
    assert.equal(stored[0].text, message.message);
    assert.equal(stored[0].studentId, s.id);
    assert.equal(stored[0].who, 'student');
    assert.equal(await (await post(path, { name: 'Community Dinner', eventID: 7 })).text(), 'ignored');
  } finally { await t.close(); }
  // בלי חיבור קריאה לאיבנט: המפתח שבכתובת הוא האימות
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  const { evantHook } = await import('../src/evant-hook.mjs');
  try {
    const seen = [];
    const hook = evantHook({ db, cipher, sms: null, onIncoming: row => seen.push(row) });
    // with a reading connection to Evant, a pushed message that Evant does not have is not stored
    const real = { conversation: async () => ({ items: [{ received: true, message: 'real one' }] }) };
    const checked = evantHook({ db, cipher, sms: real });
    const fake = (body, key = 'k') => checked.handle({ method: 'POST', headers: {}, [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } },
      { writeHead() {}, end(text) { this.text = text; } }, new URL(`http://x/api/evant/hook/${key}`));
    assert.equal(await fake({ inboxID: 1, userID: 2, message: 'forged' }, 'k'), true);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM sms_incoming')).rows[0].n, 0);
    const s = (await db.query("SELECT id, phone FROM students WHERE phone IS NOT NULL ORDER BY id LIMIT 1")).rows[0];
    const m = { inboxId: 5, userId: 9, phone: s.phone, name: 'x', text: 'שלום', at: new Date() };
    assert.equal((await hook.store(m)).studentId, s.id);
    assert.equal(await hook.store(m), null, 'אותה הודעה לא נשמרת פעמיים');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].who, 'student');
    const raw = (await db.query('SELECT body_enc FROM sms_incoming')).rows[0].body_enc;
    assert.ok(!raw.includes('שלום'), 'ההודעה נשמרת מוצפנת');
  } finally { await db.close(); }
});

test('מייל: ארכיון, אשפה ושחזור, טיוטות, ופענוח תווים מיוחדים בתקציר', async () => {
  assert.equal(decodeEntities('ב&quot;ה ג&#39; חשוון &amp; &lt;b&gt;'), 'ב"ה ג\' חשוון & <b>');
  const t = await setup();
  try {
    await t.login('admin');
    const list = async label => (await t.call('GET', `/api/mail/threads?account=hanhala&label=${label}`, null, 'admin')).body.threads;
    const inbox = await list('INBOX');
    const id = inbox[0].id;
    assert.equal((await t.call('POST', '/api/mail/move', { account: 'hanhala', threadId: id, action: 'archive' }, 'admin')).status, 200);
    assert.ok(!(await list('INBOX')).some(x => x.id === id));
    assert.ok((await list('ARCHIVE')).some(x => x.id === id));
    await t.call('POST', '/api/mail/move', { account: 'hanhala', threadId: id, action: 'trash' }, 'admin');
    assert.ok((await list('TRASH')).some(x => x.id === id));
    assert.ok(!(await list('ALL')).some(x => x.id === id), 'מה שבאשפה לא מופיע ב"כל הדואר"');
    await t.call('POST', '/api/mail/move', { account: 'hanhala', threadId: id, action: 'restore' }, 'admin');
    assert.ok((await list('INBOX')).some(x => x.id === id));
    assert.equal((await t.call('POST', '/api/mail/move', { account: 'hanhala', threadId: id, action: 'destroy' }, 'admin')).status, 400);
    // טיוטה: נשמרת, מתעדכנת ונמחקת
    const draft = (await t.call('POST', '/api/mail/draft', { account: 'hanhala', to: ['parent@example.test'], subject: 'טיוטה', text: 'התחלה' }, 'admin')).body;
    assert.ok(draft.id);
    assert.equal((await list('DRAFT')).length, 1);
    await t.call('POST', '/api/mail/draft', { account: 'hanhala', to: ['parent@example.test'], subject: 'טיוטה', text: 'המשך', draftId: draft.id }, 'admin');
    assert.equal((await list('DRAFT')).length, 1);
    assert.deepEqual((await t.call('GET', '/api/mail/drafts?account=hanhala', null, 'admin')).body.drafts.map(d => d.id), [draft.id]);
    await t.call('POST', '/api/mail/draft/delete', { account: 'hanhala', draftId: draft.id }, 'admin');
    assert.equal((await list('DRAFT')).length, 0);
    // מילות החיפוש של "אישור הורים" נשמרות בהגדרות
    await t.call('POST', '/api/settings/save', { approvalSearchTerms: ['אישור', 'מסכים', 'x'] }, 'admin');
    assert.deepEqual((await t.call('GET', '/api/mail/accounts', null, 'admin')).body.approvalTerms, ['אישור', 'מסכים']);
  } finally { await t.close(); }
});

test('יומן הפעולות בעמודים, חיפוש לפי שם התלמיד, וניסוח קצר מה־AI', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const students = (await t.call('GET', '/api/students', null, 'admin')).body.students;
    for (const s of students.slice(0, 12)) await t.call('POST', '/api/student/status', { id: s.id, status: 'trial', startsOn: localDate() }, 'admin');
    const page = async (p, extra = '') => (await t.call('GET', `/api/logs?type=audit&size=10&page=${p}${extra}`, null, 'admin')).body;
    const first = await page(0);
    assert.equal(first.rows.length, 10);
    assert.ok(first.total >= 12);
    assert.equal(first.pages, Math.ceil(first.total / 10));
    assert.notEqual((await page(1)).rows[0].id, first.rows[0].id);
    const byName = await page(0, `&q=${encodeURIComponent(students[0].name.split(' ')[0])}`);
    assert.ok(byName.rows.length >= 1 && byName.rows.every(r => r.target), 'חיפוש לפי שם התלמיד מוצא את הפעולות עליו');
    const draft = await t.call('POST', '/api/ai/draft', { kind: 'approval-note', prompt: 'נסח הערה קצרה' }, 'admin');
    assert.equal(draft.status, 200);
    assert.match(draft.body.text, /נוסח לדוגמה/);
    assert.equal((await t.call('POST', '/api/ai/draft', { prompt: '' }, 'admin')).status, 400);
  } finally { await t.close(); }
});
