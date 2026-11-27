// ממשקי הצוות: הרשאות, עריכה, הערות מוצפנות, סטטוס, דוח נוכחות, משתמשים והגדרות.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { hebrewBirthText } from '../src/portal-card.mjs';

const cipher = internalCipher('ef'.repeat(32));

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
  const login = async who => (await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who)).body;
  return { db, base, call, login, transports, close: async () => { server.close(); await db.close(); } };
}

test('רושם לא רואה את מסד התלמידים, הנוכחות, המשתמשים וההגדרות לעריכה', async () => {
  const t = await setup();
  try {
    await t.login('registrar');
    for (const path of ['/api/students', '/api/attendance', '/api/users', '/api/devices', '/api/logs', '/api/system/status', '/api/smart', '/api/mail/accounts', '/api/sms/inbox']) {
      assert.equal((await t.call('GET', path, null, 'registrar')).status, 403, path);
    }
    assert.equal((await t.call('POST', '/api/settings/save', { registrationWindow: { mode: 'after_end', minutes: 20 } }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('כרטיס תלמיד: עריכה, הערה פנימית מוצפנת, שינוי סיווג דורש אישור, סטטוס רטרואקטיבי', async () => {
  const t = await setup();
  try {
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/student/update', { id: 's001', changes: { dorm: 'בניין 2 חדר 14', phone: '9295550123' } }, 'manager')).status, 200);
    const note = await t.call('POST', '/api/student/note', { id: 's001', text: 'שיחה עם המשגיח' }, 'manager');
    const row = (await t.db.query('SELECT visibility, body_plain, body_enc FROM student_notes WHERE id = $1', [note.body.id])).rows[0];
    assert.equal(row.visibility, 'internal');                      // ברירת מחדל: פנימית
    assert.equal(row.body_plain, null);
    assert.ok(!row.body_enc.includes('משגיח'));
    assert.equal((await t.call('POST', '/api/student/note/classify', { noteId: note.body.id, visibility: 'external' }, 'manager')).status, 409);
    assert.equal((await t.call('POST', '/api/student/note/classify', { noteId: note.body.id, visibility: 'external', confirm: true }, 'manager')).status, 200);
    assert.equal((await t.call('POST', '/api/student/status', { id: 's001', status: 'suspended', startsOn: '2026-11-01', reason: 'בדיקה' }, 'manager')).status, 200);
    const card = await t.call('GET', '/api/student?id=s001', null, 'manager');
    assert.equal(card.body.student.dorm, 'בניין 2 חדר 14');
    assert.equal(card.body.notes[0].body, 'שיחה עם המשגיח');
    assert.equal(card.body.statusHistory[0].status, 'suspended');
    const audit = (await t.db.query("SELECT action FROM audit_log WHERE entity_id = 's001' ORDER BY id")).rows.map(r => r.action);
    assert.deepEqual(audit, ['student.update', 'student.status']);
  } finally { await t.close(); }
});

test('דוח נוכחות מחשב לפי הכללים, ומכבד את הסף לפי קבוצה', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    // 10 תלמידים בקבוצת פרידמן; 9 נוכחים -> מתחת לסף 15, אבל עם סף 5 לקבוצה -> התקיים
    const ids = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' ORDER BY id")).rows.map(r => r.id);
    for (const id of ids.slice(0, 9)) {
      await t.db.query("INSERT INTO attendance_marks VALUES ($1, 'nb', '2026-11-17', 'present', '2026-11-17T17:00:00Z', gen_random_uuid())", [id]);
    }
    let r = await t.call('GET', '/api/attendance?from=2026-11-17&to=2026-11-17', null, 'admin');
    const nb = r.body.slots.findIndex(s => s.sederId === 'nb');
    const absentOne = r.body.students.find(s => s.id === ids[9]);
    assert.equal(absentOne.cells[nb], '-');                          // לא התקיים רישום
    await t.call('POST', '/api/settings/save', { groupThresholds: [{ id: 'friedman', kind: 'count', value: 5 }] }, 'admin');
    r = await t.call('GET', '/api/attendance?from=2026-11-17&to=2026-11-17', null, 'admin');
    assert.equal(r.body.students.find(s => s.id === ids[9]).cells[nb], 'A');
    assert.equal(r.body.students.find(s => s.id === ids[0]).cells[nb], 'P');
  } finally { await t.close(); }
});

test('משתמשים: מנהל לא יכול ליצור משתמש או לערוך אדמין; אדמין יוצר רב כיתה עם היקף', async () => {
  const t = await setup();
  try {
    await t.login('manager');
    // round 8: a manager may add users (the only default difference from an admin: a manager cannot edit or delete an admin)
    const byManager = await t.call('POST', '/api/users/save', { displayName: 'רב זמני', email: 'rav-tmp@example.test', role: 'rav_kita' }, 'manager');
    assert.equal(byManager.status, 200);
    assert.equal((await t.call('POST', '/api/users/delete', { id: byManager.body.id }, 'manager')).status, 200);
    assert.equal((await t.call('POST', '/api/users/save', { id: 'u-admin', displayName: 'x', email: 'admin@example.test', role: 'admin' }, 'manager')).status, 403);
    await t.login('admin');
    await t.db.query("INSERT INTO classes (id, name) VALUES ('k1', 'כיתה א')");
    await t.db.query("INSERT INTO class_members VALUES ('k1', 's001'), ('k1', 's002')");
    const created = await t.call('POST', '/api/users/save', { displayName: 'הרב כהן', email: 'rav@example.test', role: 'rav_kita', password: 'rav-pass-123', mustChangePassword: true, scopes: [{ kind: 'class', id: 'k1' }] }, 'admin');
    assert.equal(created.status, 200);
    const jarLogin = await t.call('POST', '/api/login/password', { email: 'rav@example.test', password: 'rav-pass-123' }, 'rav');
    assert.equal(jarLogin.status, 200);
    // round 8: by default nobody is asked to change the password at the first sign-in
    const plain = await t.call('POST', '/api/users/save', { displayName: 'משגיח', email: 'mash@example.test', role: 'mashgiach', password: 'mash-pass-123' }, 'admin');
    assert.equal(plain.status, 200);
    assert.equal((await t.call('POST', '/api/login/password', { email: 'mash@example.test', password: 'mash-pass-123' }, 'mash')).status, 200);
    assert.equal((await t.call('GET', '/api/me', null, 'mash')).body.mustChangePassword, false);
    // only when the admin ticks "must change": nothing else opens until the user picks a password of their own
    const blocked = await t.call('GET', '/api/students', null, 'rav');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.mustChangePassword, true);
    assert.equal((await t.call('GET', '/api/me', null, 'rav')).body.mustChangePassword, true);
    assert.equal((await t.call('POST', '/api/password/change', { next: 'short' }, 'rav')).status, 400);
    assert.equal((await t.call('POST', '/api/password/change', { next: 'rav-pass-123' }, 'rav')).status, 400);       // אותה סיסמה
    assert.equal((await t.call('POST', '/api/password/change', { next: 'my-own-pass-9' }, 'rav')).status, 200);
    assert.equal((await t.call('POST', '/api/login/password', { email: 'rav@example.test', password: 'rav-pass-123' }, 'old')).status, 401);
    const list = await t.call('GET', '/api/students', null, 'rav');
    assert.deepEqual(list.body.students.map(s => s.id).sort(), ['s001', 's002']);
    assert.equal((await t.call('GET', '/api/student?id=s010', null, 'rav')).status, 404);
  } finally { await t.close(); }
});

test('הגדרות: חלון רישום ושעות סדר נשמרים; ערכים לא תקינים נדחים', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/settings/save', { registrationWindow: { mode: 'from_start', minutes: 60 }, schedules: [{ seder_id: 'nb', weekday: 1, starts_at: '11:45', ends_at: '14:15' }] }, 'admin')).status, 200);
    const s = await t.call('GET', '/api/settings', null, 'admin');
    assert.deepEqual(s.body.registrationWindow, { mode: 'from_start', minutes: 60 });
    assert.equal(s.body.schedules.find(r => r.seder_id === 'nb' && r.weekday === 1).starts_at, '11:45');
    assert.equal((await t.call('POST', '/api/settings/save', { schedules: [{ seder_id: 'nb', weekday: 1, starts_at: '25:00', ends_at: '14:15' }] }, 'admin')).status, 400);
  } finally { await t.close(); }
});


test('הודעות: שליחה חוזרת עם אותו מפתח לא שולחת פעמיים; רב כיתה לא רואה הודעה שכוללת תלמיד מחוץ לכיתה שלו', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const choices = { s002: { smsStudent: true, smsParents: true }, s003: { smsStudent: true } };
    const key = '11111111-2222-4333-8444-555555555555';
    const first = await t.call('POST', '/api/messages/send', { body: 'שלום {שם פרטי}', choices, idempotencyKey: key }, 'admin');
    assert.equal(first.status, 200);
    const sentCount = t.transports.log.length;
    assert.ok(sentCount >= 2);
    const again = await t.call('POST', '/api/messages/send', { body: 'שלום {שם פרטי}', choices, idempotencyKey: key }, 'admin');
    assert.equal(again.body.id, first.body.id);
    assert.equal(again.body.repeated, true);
    assert.equal(t.transports.log.length, sentCount);                 // לא נשלח שוב
    const firstName = (await t.db.query("SELECT first_name FROM students WHERE id = 's002'")).rows[0].first_name;
    assert.ok(t.transports.log.some(m => m.text === `שלום ${firstName}`));

    await t.db.query("INSERT INTO classes (id, name) VALUES ('k1', 'כיתה א')");
    await t.db.query("INSERT INTO class_members VALUES ('k1', 's002')");
    await t.call('POST', '/api/users/save', { displayName: 'רב', email: 'rav2@example.test', role: 'rav_kita', password: 'rav-pass-123', mustChangePassword: false, scopes: [{ kind: 'class', id: 'k1' }], overrides: { 'messages.send': true } }, 'admin');
    await t.call('POST', '/api/login/password', { email: 'rav2@example.test', password: 'rav-pass-123' }, 'rav');
    const list = await t.call('GET', '/api/messages', null, 'rav');
    assert.equal(list.body.messages.length, 0);                       // ההודעה כוללת גם את s003, שמחוץ לכיתה
    assert.equal((await t.call('GET', `/api/message?id=${first.body.id}`, null, 'rav')).status, 404);
  } finally { await t.close(); }
});

test('דוח נוכחות לתלמיד אחד ולרב כיתה: "התקיים רישום" נקבע לפי כל הקבוצה, לא לפי מי שמוצג', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const ids = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' ORDER BY id")).rows.map(r => r.id);
    await t.call('POST', '/api/settings/save', { groupThresholds: [{ id: 'friedman', kind: 'count', value: 5 }] }, 'admin');
    for (const id of ids.slice(0, 6)) await t.db.query("INSERT INTO attendance_marks VALUES ($1, 'nb', '2026-11-17', 'present', '2026-11-17T17:00:00Z', gen_random_uuid())", [id]);
    const card = await t.call('GET', `/api/student?id=${ids[0]}`, null, 'admin');
    const i = card.body.slots.findIndex(s => s.sederId === 'nb' && s.date === '2026-11-17');
    assert.equal(card.body.attendance.cells[i], 'P');                    // בכרטיס של תלמיד אחד: הסדר נחשב כמתקיים
    const absent = await t.call('GET', `/api/student?id=${ids[9]}`, null, 'admin');
    assert.equal(absent.body.attendance.cells[i], 'A');
  } finally { await t.close(); }
});

test('פרטי תלמיד: טלפון אמריקאי עם +1, תאריך לידה עברי נפרד, רשימות סגורות; הערכים הלא תקינים נדחים', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const save = changes => t.call('POST', '/api/student/save', { id: 's001', changes }, 'admin');
    assert.equal((await save({ phone: '12345' })).status, 400);
    assert.equal((await save({ email: 'not-an-email' })).status, 400);
    assert.equal((await save({ kvutzaYear: 'תש״ל' })).status, 400);
    assert.equal((await save({ dormId: 'no-such-dorm' })).status, 400);
    assert.equal((await save({ birthHebrew: '31|כסלו|5766' })).status, 400);
    await t.call('POST', '/api/dorms/save', { dorms: [{ name: 'בניין 1414' }] }, 'admin');
    const dormId = (await t.db.query('SELECT id FROM dorms')).rows[0].id;
    assert.equal((await save({ phone: '(929) 555-0142', phoneAlt: '058-123-4501', email: 'Student@Example.test', kvutzaYear: 'תשפ״ז', dormId, birthHebrew: '23|כסלו|5766', birthDate: '2005-12-24' })).status, 200);
    const row = (await t.db.query("SELECT phone, phone_alt, email, birth_hebrew, birth_date::text AS bd, dorm_id FROM students WHERE id = 's001'")).rows[0];
    assert.deepEqual(row, { phone: '+19295550142', phone_alt: '+972581234501', email: 'student@example.test', birth_hebrew: '23|כסלו|5766', bd: '2005-12-24', dorm_id: dormId });
    // עדכון שם האב במשפחה ממלא גם את "ב״ר" של התלמיד
    assert.equal((await t.call('POST', '/api/family/save', { studentId: 's001', changes: { father: 'אברהם', fatherPhone: '7185550111', motherEmail: 'bad' } }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/family/save', { studentId: 's001', changes: { father: 'אברהם', fatherPhone: '7185550111' } }, 'admin')).status, 200);
    assert.equal((await t.db.query("SELECT father_name FROM students WHERE id = 's001'")).rows[0].father_name, 'אברהם');
  } finally { await t.close(); }
});

test('תאריך לידה עברי במרחשון: כל ארבע הצורות נשמרות, במסך, בעוזר וב־MCP, ומוצגות "מרחשון"', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const FORMS = ['מרחשון', 'חשון', 'חשוון', 'מרחשוון'];
    const stored = async () => (await t.db.query("SELECT birth_hebrew FROM students WHERE id = 's001'")).rows[0].birth_hebrew;
    const clear = () => t.db.query("UPDATE students SET birth_hebrew = NULL WHERE id = 's001'");
    // the screen (the card's form) and the API: POST /api/student/save
    for (const m of FORMS) {
      await clear();
      const r = await t.call('POST', '/api/student/save', { id: 's001', changes: { birthHebrew: `23|${m}|5766` } }, 'admin');
      assert.equal(r.status, 200, `${m}: ${JSON.stringify(r.body)}`);
      assert.equal(await stored(), '23|חשוון|5766', `${m}: stored as the server's list writes it`);
    }
    // the written form too, and a day that does not exist is still refused
    await clear();
    assert.equal((await t.call('POST', '/api/student/save', { id: 's001', changes: { birthHebrew: 'כ״ג מרחשון תשס״ו' } }, 'admin')).status, 200);
    assert.equal(await stored(), '23|חשוון|5766');
    assert.equal((await t.call('POST', '/api/student/save', { id: 's001', changes: { birthHebrew: '31|מרחשון|5766' } }, 'admin')).status, 400);
    // the internal assistant: the card of propose_students_update runs POST /api/students/update, the same save
    const me = await loadPrincipal(t.db, 'u-admin');
    let made = null;
    const tools = assistantToolset({ db: t.db, cipher, me, touched: new Set(), propose: async (kind, exec, card) => { made = { kind, exec, card }; return { waiting_for_user: true }; } });
    for (const m of FORMS) {
      await clear();
      await tools.find(x => x.name === 'propose_students_update').run({ items: [{ student_id: 's001', changes: { birthHebrew: `23|${m}|5766` } }] });
      assert.equal(made.exec.route, 'POST /api/students/update');
      const r = await t.call('POST', '/api/students/update', made.exec.body, 'admin');
      assert.deepEqual([r.status, r.body.updated, r.body.failed], [200, 1, 0], `${m}: ${JSON.stringify(r.body)}`);
      assert.equal(await stored(), '23|חשוון|5766', m);
    }
    // what the assistant and the parents' portal show: "מרחשון"
    const file = await tools.find(x => x.name === 'get_student_file').run({ student_id: 's001', sections: ['status'] });
    assert.equal(file.student.birthDateHebrew, '23 מרחשון 5766');
    assert.match(hebrewBirthText(await stored()), /^כ״ג במרחשון /);
    // the MCP connector: student_update and students_update
    const token = (await t.call('POST', '/api/mcp/token', { name: 'birth' }, 'admin')).body.token;
    const mcp = async (name, args) => (await (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
    for (const m of FORMS) {
      await clear();
      const one = await mcp('student_update', { id: 's001', changes: { birthHebrew: `23|${m}|5766` } });
      assert.equal(one.isError, false, `${m}: ${JSON.stringify(one)}`);
      assert.equal(await stored(), '23|חשוון|5766', `student_update ${m}`);
      await clear();
      const many = await mcp('students_update', { items: [{ id: 's001', changes: { birthHebrew: `5|${m}|5770` } }] });
      assert.deepEqual([many.isError, many.structuredContent?.updated], [false, 1], `${m}: ${JSON.stringify(many)}`);
      assert.equal(await stored(), '5|חשוון|5770', `students_update ${m}`);
    }
  } finally { await t.close(); }
});

test('תמונה, מסמך פנימי מוצפן, העדפות תצוגה ומעקב מכשיר', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photo = await t.call('POST', '/api/student/photo', { id: 's001', full: png, thumb: png }, 'admin');
    assert.equal(photo.status, 200);
    assert.ok(photo.body.photoV > 0);
    const doc = await t.call('POST', '/api/documents/upload', { studentId: 's001', title: 'המלצה', category: 'המלצת ראש ישיבה', visibility: 'internal', dataUrl: 'data:text/plain;base64,' + Buffer.from('תלמיד מתמיד').toString('base64') }, 'admin');
    assert.equal(doc.status, 200);
    const stored = (await t.db.query('SELECT bytes_plain, bytes_enc FROM documents WHERE id = $1', [doc.body.id])).rows[0];
    assert.equal(stored.bytes_plain, null);
    assert.ok(!Buffer.from(stored.bytes_enc).toString('utf8').includes('מתמיד'));     // מוצפן במסד
    assert.equal((await t.call('GET', '/api/documents?studentId=s001', null, 'admin')).body.documents.length, 1);
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/prefs', { key: 'dayCardsPerRow', value: 5 }, 'manager')).status, 200);
    assert.equal((await t.call('GET', '/api/prefs', null, 'manager')).body.prefs.dayCardsPerRow, 5);
    assert.equal((await t.call('POST', '/api/smart/save', { studentId: 's002', changes: { hasSmart: 'smart', parentApproval: 'requested', notes: 'לברר עם האב' } }, 'manager')).status, 200);
    const smart = await t.call('GET', '/api/smart/student?id=s002', null, 'manager');
    assert.equal(smart.body.record.stage, 'approval');
    assert.equal(smart.body.record.notes, 'לברר עם האב');
    assert.ok(!(await t.db.query("SELECT notes_enc FROM smart_devices WHERE student_id = 's002'")).rows[0].notes_enc.includes('לברר'));
  } finally { await t.close(); }
});

test('סמס להורים כבוי כברירת מחדל: השרת לא שולח להורים גם אם התבקש', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const key = '22222222-2222-4333-8444-555555555555';
    const r = await t.call('POST', '/api/messages/send', { body: 'שלום', choices: { s002: { smsStudent: true, smsParents: true } }, idempotencyKey: key }, 'admin');
    assert.equal(r.status, 200);
    assert.equal(t.transports.log.length, 1);                              // רק לתלמיד
    await t.call('POST', '/api/settings/save', { parentSmsEnabled: true }, 'admin');
    await t.call('POST', '/api/messages/send', { body: 'שלום', choices: { s002: { smsParents: true } }, idempotencyKey: '33333333-2222-4333-8444-555555555555' }, 'admin');
    assert.ok(t.transports.log.length > 1);
  } finally { await t.close(); }
});

test('משתמשים: כמה מיילים וטלפונים, משגיח עם גישה לקבוצה אחת, חסימת החלפת סיסמה, ומחיקה', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    // בלי מייל ובלי טלפון: מותר. סיסמה קצרה: שגיאה ברורה (ולא תקלת שרת).
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'בלי פרטי קשר', role: 'registrar' }, 'admin')).status, 200);
    const short = await t.call('POST', '/api/users/save', { displayName: 'קצר', emails: ['short@example.test'], role: 'registrar', password: '1234' }, 'admin');
    assert.equal(short.status, 400);
    assert.match(short.body.error, /8 תווים/);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'רע', emails: ['not-an-email'], role: 'registrar' }, 'admin')).status, 400);

    // משגיח שרואה רק קבוצה אחת, עם שני מיילים ושני טלפונים (אחד ישראלי)
    const made = await t.call('POST', '/api/users/save', { displayName: 'משגיח קבוצה', emails: ['mash@example.test', 'mash2@example.test'], phones: ['929-555-0142', '058-555-0142'],
      role: 'mashgiach', scopeAll: false, scopes: [{ kind: 'group', id: 'arshinov' }], password: 'mash-pass-123', mustChangePassword: false, canChangePassword: false }, 'admin');
    assert.equal(made.status, 200);
    const row = (await t.call('GET', '/api/users', null, 'admin')).body.users.find(u => u.id === made.body.id);
    assert.deepEqual(row.emails, ['mash@example.test', 'mash2@example.test']);
    assert.deepEqual(row.phones, ['+19295550142', '+972585550142']);
    assert.equal(row.scopeAll, false);
    // מייל שכבר שייך למשתמש אחר (גם כמייל נוסף) נדחה
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'כפול', emails: ['mash2@example.test'], role: 'registrar' }, 'admin')).status, 409);

    // כניסה בסיסמה עם המייל הנוסף, ובקוד עם המספר הנוסף
    assert.equal((await t.call('POST', '/api/login/password', { email: 'mash2@example.test', password: 'mash-pass-123' }, 'mash')).status, 200);
    const code = await t.call('POST', '/api/login/code/request', { phone: '+972585550142', channel: 'sms' });
    assert.match(code.body.demoCode, /^\d{6}$/);
    assert.equal((await t.call('POST', '/api/login/code/verify', { phone: '0585550142', code: code.body.demoCode }, 'mash-sms')).status, 200);

    // רואה רק את הקבוצה שלו
    const expected = (await t.db.query("SELECT id FROM students WHERE group_id = 'arshinov' ORDER BY id")).rows.map(r => r.id);
    const seen = (await t.call('GET', '/api/students', null, 'mash')).body.students.map(s => s.id).sort();
    assert.deepEqual(seen, expected);
    const other = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' LIMIT 1")).rows[0].id;
    assert.equal((await t.call('GET', `/api/student?id=${other}`, null, 'mash')).status, 404);

    // החלפת סיסמה חסומה למשתמש הזה, גם דרך "שכחתי סיסמה"
    assert.equal((await t.call('POST', '/api/password/change', { current: 'mash-pass-123', next: 'another-pass-1' }, 'mash')).status, 403);
    const reset = await t.call('POST', '/api/login/code/request', { email: 'mash@example.test', channel: 'email', purpose: 'reset' });
    assert.equal((await t.call('POST', '/api/login/code/verify', { email: 'mash@example.test', code: reset.body.demoCode, newPassword: 'another-pass-1' })).status, 403);

    // מחיקה: נעלם מהרשימה, החיבור מסתיים, והמייל מתפנה. אי אפשר למחוק את עצמך.
    assert.equal((await t.call('POST', '/api/users/delete', { id: 'u-admin' }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/users/delete', { id: made.body.id }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/students', null, 'mash')).status, 401);
    assert.ok(!(await t.call('GET', '/api/users', null, 'admin')).body.users.some(u => u.id === made.body.id));
    assert.equal((await t.call('POST', '/api/login/password', { email: 'mash@example.test', password: 'mash-pass-123' }, 'x')).status, 401);
    assert.equal((await t.call('POST', '/api/users/save', { displayName: 'חדש', emails: ['mash@example.test'], role: 'registrar' }, 'admin')).status, 200);
  } finally { await t.close(); }
});

test('איחור אוטומטי "אף פעם", שלבי מכשיר חכם, ומייל שנפתח מסומן כנקרא', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/settings/save', { lateAfterMinutes: -1, sedarim: [{ id: 'nb', late_after_minutes: '-1' }] }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/settings', null, 'admin')).body.lateAfterMinutes, -1);
    assert.equal((await t.db.query("SELECT late_after_minutes FROM sedarim WHERE id = 'nb'")).rows[0].late_after_minutes, -1);
    assert.equal((await t.call('POST', '/api/settings/save', { lateAfterMinutes: -2 }, 'admin')).status, 400);

    // שלב הטיפול במכשיר חכם תואם למצב אישור ההורים: "מחכה לאישור" רק כשהאישור באמת התבקש
    const smart = (await t.call('GET', '/api/smart', null, 'admin')).body.students;
    for (const s of smart.filter(x => x.hasSmart === 'smart')) {
      const expected = s.parentApproval === 'received' ? (s.filterInstalled ? 'done' : 'filter') : s.parentApproval === 'refused' ? 'refused' : s.parentApproval === 'requested' ? 'approval' : 'ask';
      assert.equal(s.stage, expected, `${s.name}: ${s.parentApproval}`);
    }

    // מייל: שרשור שלא נקרא, אחרי פתיחה מסומן כנקרא (ונרשם ביומן), ואפשר להחזיר ל"לא נקרא"
    const before = (await t.call('GET', '/api/mail/threads?account=hanhala', null, 'admin')).body.threads;
    const unread = before.find(x => x.unread);
    assert.ok(unread);
    assert.equal((await t.call('POST', '/api/mail/read', { account: 'hanhala', threadId: unread.id }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/mail/threads?account=hanhala', null, 'admin')).body.threads.find(x => x.id === unread.id).unread, false);
    assert.ok(!(await t.call('GET', '/api/mail/threads?account=hanhala&label=UNREAD', null, 'admin')).body.threads.some(x => x.id === unread.id));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'mail.read'")).rows[0].n, 1);
    assert.equal((await t.call('POST', '/api/mail/read', { account: 'hanhala', threadId: unread.id, unread: true }, 'admin')).status, 200);
    assert.equal((await t.call('GET', '/api/mail/threads?account=hanhala', null, 'admin')).body.threads.find(x => x.id === unread.id).unread, true);

    // אישורים: לכל תלמיד מצורפת הקבוצה שלו, ויש רשימת קבוצות לסינון
    const ap = (await t.call('GET', '/api/approvals', null, 'admin')).body;
    assert.ok(ap.groups.length >= 2);
    assert.ok(ap.approvals.every(a => a.students.every(s => 'groupId' in s)));

    // עלות העוזר מוצגת לכל משתמש שמורשה להשתמש בו
    const ai = (await t.call('GET', '/api/ai/status', null, 'admin')).body;
    assert.equal(typeof ai.mine.cost, 'number');
    assert.ok(ai.estimate.auto > 0 && ai.estimate.fast > 0 && ai.estimate.deep > 0);
  } finally { await t.close(); }
});

