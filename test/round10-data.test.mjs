// סבב 10 (נתונים): שדות לבחירה בכל תצוגה של מסד התלמידים, הזנת ציונים (טבלה, הדבקה, ייבוא), ציונים לאזור האישי,
// היסטוריית השיחות עם ה־AI (הרשאות ותקופת שמירה), והכלים לחיבורים.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { deflateRawSync, crc32 } from 'node:zlib';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { localDate, addDays } from '../src/schedule.mjs';
import { can } from '../src/permissions.mjs';
import { purgeAiHistory } from '../src/ai-history.mjs';
import { xlsxRows } from '../src/grades.mjs';
import { dataAiTools, dataMcpTools } from '../src/data-tools.mjs';
import { STUDENT_FIELDS, VIEW_DEFAULTS, prefKeyFor, fieldsFor, cleanFields, needsGrades, gradeIndex, fieldDef } from '../public/student-fields.mjs';
import { parseGrade, planPaste, guessColumns, findStudent, pasteRows, gradeStats } from '../public/grades-core.mjs';
import { buildXlsx } from '../public/xlsx.mjs';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const today = localDate();

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  // משגיח לבדיקות ההרשאות (בהדגמה יש רק אדמין, מנהל ורושם)
  // round 22: saved as "all students" explicitly (a new mashgiach is limited to his groups by default)
  await db.query('INSERT INTO users (id, display_name, email, role, password_hash, scope_all) VALUES ($1,$2,$3,$4,$5,true)', ['u-mash', 'משגיח (בדיקה)', 'mash@example.test', 'mashgiach', await hashPassword('demo-mash-pass')]);
  const cipher = internalCipher('6b'.repeat(32));
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const users = { ...DEMO_USERS, mash: { email: 'mash@example.test', password: 'demo-mash-pass' } };
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = who => call('POST', '/api/login/password', { email: users[who].email, password: users[who].password }, who);
  const outside = async (method, path, { body, form, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined });
    const text = await res.text();
    let parsed; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  let rpcId = 0;
  const tool = async (token, name, args = {}) => { const r = (await outside('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).body; return { ...r.result, data: r.result?.structuredContent ?? null }; };
  const toolList = async token => (await outside('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })).body.result.tools.map(t => t.name);
  const connect = async who => {
    const client = (await outside('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [CALLBACK] } })).body;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const approve = await call('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'x' }, who);
    const code = new URL(approve.body.redirect).searchParams.get('code');
    return (await outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: verifier } })).body.access_token;
  };
  return { db, cipher, call, login, outside, tool, toolList, connect, close: async () => { server.close(); await db.close(); } };
}

/** מבחן עם המוזמנים של קבוצה אחת */
async function makeExam(t, { title = 'מבחן בגמרא', date = today, maxGrade = 100, group = 'friedman' } = {}) {
  const r = await t.call('POST', '/api/events/save', { kind: 'exam', title, date, maxGrade, audience: { mode: 'groups', groups: [group] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return (await t.call('GET', `/api/event?id=${r.body.id}`)).body;
}

/** ZIP קטן (כמו קובץ אקסל אמיתי: מחרוזות משותפות, דחיסת deflate) */
function zip(files) {
  const locals = []; const central = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8'); const data = deflateRawSync(raw); const n = Buffer.from(name);
    const crc = crc32(raw);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(local, n, data); central.push(cd, n); offset += 30 + n.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, end]);
}

// ===== 1. השדות בכל תצוגה של מסד התלמידים =====
test('students fields: every view has its own default and preference key; unknown keys are dropped, exam fields kept, the student number is a field hidden by default', () => {
  assert.equal(prefKeyFor('details'), 'studentsCols');                       // בחירות עמודות קודמות נשמרות
  for (const v of ['list', 'tiles', 'large']) assert.equal(prefKeyFor(v), `studentsFields.${v}`);
  const prefs = { 'studentsFields.tiles': ['att', 'nope', 'studentNo', 'att', 'exam:ev-1'] };
  const loadPref = (k, fallback) => (k in prefs ? prefs[k] : fallback);
  assert.deepEqual(fieldsFor('tiles', loadPref), ['att', 'studentNo', 'exam:ev-1']);
  assert.deepEqual(fieldsFor('list', loadPref), VIEW_DEFAULTS.list);
  assert.deepEqual(fieldsFor('details', loadPref), VIEW_DEFAULTS.details);
  assert.deepEqual(cleanFields('garbage', ['group']), ['group']);
  assert.deepEqual(cleanFields(['exam:<script>', 'group'], []), ['group']);
  const no = STUDENT_FIELDS.find(f => f.key === 'studentNo');
  assert.ok(no, 'studentNo is a field');
  for (const list of Object.values(VIEW_DEFAULTS)) assert.ok(!list.includes('studentNo'));
  assert.equal(no.get({ id: 's007' }, {}), '', 'no student number: empty, never the internal id');
  assert.equal(no.get({ id: 's007', studentNo: 'OY12' }, {}), 'OY12');
  assert.ok(needsGrades(['group', 'gradeAvg']) && needsGrades(['exam:x']) && !needsGrades(['group', 'att']));
  // כל שדה מחזיר טקסט גם לתלמיד בלי פרטים (לא נופל)
  const h = { el: () => ({}), phoneLink: () => 'tel', emailLink: () => 'mail', pctBlock: () => 'pct', statusTag: () => 'st', birthText: () => '', grades: gradeIndex(null) };
  for (const f of STUDENT_FIELDS) assert.equal(typeof f.get({ id: 'x' }, h), 'string', f.key);
});

test('students fields: the grade index gives the latest exam and an average in percent, and a field per exam', () => {
  const idx = gradeIndex({ exams: [{ id: 'a', title: 'א', date: '2026-11-01', maxGrade: 100 }, { id: 'b', title: 'ב', date: '2026-11-10', maxGrade: 50 }],
    grades: [{ studentId: 's1', examId: 'a', grade: 80 }, { studentId: 's1', examId: 'b', grade: 45 }, { studentId: 's2', examId: 'a', grade: 70 }] });
  assert.equal(idx.latest('s1').examId, 'b');
  assert.equal(idx.average('s1'), 85);                                        // (80% + 90%) / 2
  assert.equal(idx.of('s2', 'b'), null);
  const f = fieldDef('exam:b', idx.exams);
  assert.equal(f.label, 'ציון: ב');
  assert.equal(f.get({ id: 's1' }, { grades: idx }), '\u206645/50\u2069');
  assert.equal(fieldDef('exam:zzz', idx.exams), null);
});

test('students fields: choices are saved per user and per view; the admin sets a default for everyone, others cannot', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('manager'); await t.login('registrar');
    assert.equal((await t.call('POST', '/api/prefs', { key: 'studentsFields.tiles', value: ['att', 'studentNo'] }, 'manager')).status, 200);
    assert.equal((await t.call('POST', '/api/prefs', { key: 'studentsCols', value: ['group', 'gradeAvg'] }, 'manager')).status, 200);
    assert.equal((await t.call('POST', '/api/prefs', { key: 'studentsFields.list', value: ['group', 'phone'], asDefault: true }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/prefs', { key: 'studentsFields.list', value: ['email'], asDefault: true }, 'registrar')).status, 403);
    const mine = (await t.call('GET', '/api/prefs', null, 'manager')).body;
    assert.deepEqual(mine.prefs['studentsFields.tiles'], ['att', 'studentNo']);
    assert.deepEqual(mine.prefs.studentsCols, ['group', 'gradeAvg']);
    assert.deepEqual(mine.defaults['studentsFields.list'], ['group', 'phone']);
    // ברירת המחדל של האדמין חלה על מי שלא בחר; מה שהמשתמש בחר גובר
    const loadFrom = r => (k, fb) => (k in r.prefs ? r.prefs[k] : k in r.defaults ? r.defaults[k] : fb);
    assert.deepEqual(fieldsFor('list', loadFrom(mine)), ['group', 'phone']);
    assert.deepEqual(fieldsFor('tiles', loadFrom(mine)), ['att', 'studentNo']);
    // תצוגה שמורה שומרת את השדות של כל התצוגות
    const v = await t.call('POST', '/api/views', { screen: 'students', name: 'ציונים', state: { search: '?view=details', extra: { cols: ['group', 'gradeAvg'], fields: { tiles: ['att'], list: ['group'] } } } }, 'manager');
    assert.equal(v.status, 200);
    const list = (await t.call('GET', '/api/views?screen=students', null, 'manager')).body.views;
    assert.deepEqual(list.find(x => x.name === 'ציונים').state.extra.fields.tiles, ['att']);
  } finally { await t.close(); }
});

// ===== 2. הזנת ציונים =====
test('grades core: a typed grade is checked (comma decimal, range, not a number), and a pasted column fills down or matches by name', () => {
  assert.deepEqual(parseGrade('87,5', 100), { value: 87.5, error: null });
  assert.deepEqual(parseGrade(' 90 ', 100), { value: 90, error: null });
  assert.deepEqual(parseGrade('', 100), { value: null, error: null });
  assert.equal(parseGrade('abc', 100).error, 'לא מספר');
  assert.equal(parseGrade('101', 100).error, 'בין 0 ל־100');
  assert.equal(parseGrade('-3', 100).error, 'לא מספר');
  assert.deepEqual(pasteRows('90\r\n80\r\n\r\n'), [['90'], ['80']]);
  const students = [{ id: 's1', name: 'כהן משה', lastName: 'כהן', firstName: 'משה' }, { id: 's2', name: 'לוי מ"מ', lastName: 'לוי', firstName: 'מ"מ' }, { id: 's3', name: 'כהן דוד', lastName: 'כהן', firstName: 'דוד' }];
  // עמודה אחת: מהשורה שבה הודבק ומטה, לפי הסדר שבמסך
  const down = planPaste('95\n88\n70\n60', ['s1', 's2', 's3'], 1, students);
  assert.equal(down.mode, 'down');
  assert.deepEqual(down.items, [{ studentId: 's2', raw: '95' }, { studentId: 's3', raw: '88' }]);
  assert.equal(down.unmatched.length, 1);
  // שתי עמודות עם כותרת: לפי השם (גם בסדר הפוך ועם קיצור)
  const match = planPaste('שם\tציון\nמשה כהן\t91\nלוי מנחם מענדל\t77\nפלוני\t50', ['s1', 's2', 's3'], 0, students);
  assert.equal(match.mode, 'match');
  assert.deepEqual(match.items, [{ studentId: 's1', raw: '91' }, { studentId: 's2', raw: '77' }]);
  assert.deepEqual(match.unmatched, ['פלוני']);
  assert.equal(findStudent('כהן', students), null);                          // שני תלמידים בשם כהן: לא מנחשים
  assert.equal(findStudent('S003', [{ id: 's003', name: 'x' }]), 's003');    // לפי מספר התלמיד
  assert.deepEqual(guessColumns([['91', 'כהן משה'], ['77', 'כהן דוד']], students), { who: 1, grade: 0, header: false });
  assert.deepEqual(gradeStats([90, null, 80, 70], 100), { count: 3, avg: 80, min: 70, max: 90, pct: 80 });
});

test('grades grid: a batch is saved together and echoed back; one bad grade rejects the batch and names the student; scope and invitation are checked', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('registrar'); await t.login('mash');
    const exam = await makeExam(t, { maxGrade: 50 });
    const [a, b, c] = exam.invitees;
    const ok = await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 45 }, { studentId: b.id, grade: '40.5', note: 'שיפור יפה' }, { studentId: c.id, grade: null }] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.saved.map(x => x.grade), [45, 40.5, null]);
    assert.equal(ok.body.counts.graded, 2);
    const bad = await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 30 }, { studentId: b.id, grade: 51 }] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /בין 0 ל־50/);
    assert.ok(bad.body.error.includes(b.name), 'the message names the student');
    const after = (await t.call('GET', `/api/event?id=${exam.event.id}`)).body.invitees;
    assert.equal(after.find(x => x.id === a.id).grade, 45, 'nothing from the rejected batch was saved');
    assert.equal((await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 'abc' }] })).status, 400);
    const outsider = (await t.call('GET', '/api/students')).body.students.find(s => s.groupId === 'bogrim');
    assert.equal((await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: outsider.id, grade: 10 }] })).status, 400);
    assert.equal((await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 10 }] }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 44 }] }, 'mash')).status, 200, 'a mashgiach enters grades (grades.manage)');
    // מסד התלמידים: המבחנים שנבדקו והציונים, רק לתלמידים שבהיקף
    const sum = (await t.call('GET', '/api/grades/summary')).body;
    assert.equal(sum.exams[0].id, exam.event.id);
    assert.equal(sum.exams[0].maxGrade, 50);
    assert.deepEqual(sum.grades.map(g => g.grade).sort(), [40.5, 44].sort());
    assert.equal((await t.call('GET', '/api/grades/summary', null, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('grades import: a CSV, an xlsx made by the system and a real Excel-style xlsx (shared strings, deflate) are read as rows', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('registrar');
    const csv = `data:text/csv;base64,${Buffer.from('﻿שם,ציון\n"כהן, משה",91\nלוי,77\n').toString('base64')}`;
    const r1 = await t.call('POST', '/api/grades/sheet', { dataUrl: csv, fileName: 'grades.csv' });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.deepEqual(r1.body.rows, [['שם', 'ציון'], ['כהן, משה', '91'], ['לוי', '77']]);
    const blob = buildXlsx({ columns: [{ header: 'שם' }, { header: 'ציון', type: 'number' }], rows: [['כהן משה', 88], ['לוי דוד', 72.5]] });
    const xlsx = Buffer.from(await blob.arrayBuffer());
    const r2 = await t.call('POST', '/api/grades/sheet', { dataUrl: `data:application/octet-stream;base64,${xlsx.toString('base64')}`, fileName: 'g.xlsx' });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.deepEqual(r2.body.rows, [['שם', 'ציון'], ['כהן משה', '88'], ['לוי דוד', '72.5']]);
    const excel = zip({
      'xl/workbook.xml': '<workbook><sheets><sheet name="ציונים" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><t>מספר</t></si><si><t>ציון</t></si><si><r><t>S</t></r><r><t>001</t></r></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>93</v></c></row></sheetData></worksheet>',
    });
    assert.deepEqual(xlsxRows(excel), [['מספר', '', 'ציון'], ['S001', '', '93']]);
    const r3 = await t.call('POST', '/api/grades/sheet', { dataUrl: `data:;base64,${excel.toString('base64')}`, fileName: 'x.xlsx' });
    assert.deepEqual(r3.body.rows[1], ['S001', '', '93']);
    assert.equal((await t.call('POST', '/api/grades/sheet', { dataUrl: 'data:text/csv;base64,', fileName: 'x.csv' })).status, 400);
    assert.equal((await t.call('POST', '/api/grades/sheet', { dataUrl: csv }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

// ===== 3. ציונים לאזור האישי =====
test('portal grades endpoint: grades and external scanned exams per student and in bulk, without the staff note; hidden exams and missing scope are refused', async () => {
  const t = await app();
  const saved = process.env.RISHUM_PORTAL_TOKEN;
  process.env.RISHUM_PORTAL_TOKEN = 'g'.repeat(40);
  try {
    await t.login('admin');
    const exam = await makeExam(t, { title: 'מבחן בתניא', date: addDays(today, -2), maxGrade: 80 });
    const [a, b] = exam.invitees;
    await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 72, note: 'הערה פנימית לצוות' }, { studentId: b.id, grade: 60 }] });
    await t.call('POST', '/api/events/mark', { id: exam.event.id, marks: [{ studentId: a.id, status: 'present' }] });
    const scan = await t.call('POST', '/api/events/scan', { id: exam.event.id, studentId: a.id, dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 x').toString('base64')}`, fileName: 'a.pdf' });
    assert.equal(scan.status, 200);
    // the portal's own key opens only /api/v1/portal; another system reads grades with a key made here
    assert.equal((await t.outside('GET', `/api/v1/grades?student=${a.id}`, { token: process.env.RISHUM_PORTAL_TOKEN })).status, 403);
    const token = (await t.call('POST', '/api/integrations/clients/create', { name: 'גיליון ציונים', scopes: ['grades', 'documents'] })).body.token;
    const one = await t.outside('GET', `/api/v1/grades?student=${a.id}`, { token });
    assert.equal(one.status, 200, JSON.stringify(one.body));
    const e = one.body.exams.find(x => x.id === exam.event.id);
    assert.deepEqual({ grade: e.grade, maxGrade: e.maxGrade, percent: e.percent, attendance: e.attendance, date: e.date }, { grade: 72, maxGrade: 80, percent: 90, attendance: 'present', date: addDays(today, -2) });
    assert.ok(e.hebrewDate);
    assert.equal(e.scan.documentId, scan.body.documentId);
    assert.equal(e.scan.mime, 'application/pdf');
    assert.ok(!JSON.stringify(one.body).includes('הערה פנימית'), 'the staff note never leaves');
    assert.equal(one.body.average, 90);
    // the scan is an external document: listed with its exam, and readable through the documents endpoint
    const docs = (await t.outside('GET', `/api/v1/documents?student=${a.id}`, { token })).body.documents;
    assert.equal(docs.find(d => d.id === scan.body.documentId).exam.id, exam.event.id);
    const bulk = await t.outside('GET', `/api/v1/grades?from=${addDays(today, -10)}&to=${today}`, { token });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.body.exams.length, 1);
    assert.deepEqual(bulk.body.grades.map(g => [g.studentId, g.grade, g.percent]).sort(), [[a.id, 72, 90], [b.id, 60, 75]].sort());
    assert.equal(bulk.body.grades.find(g => g.studentId === a.id).scanDocumentId, scan.body.documentId);
    // the exam is hidden from parents: it disappears from the portal, and stays in the system
    assert.equal((await t.call('POST', '/api/events/save', { id: exam.event.id, gradesToParents: false })).status, 200);
    assert.equal((await t.call('GET', `/api/event?id=${exam.event.id}`)).body.event.gradesToParents, false);
    assert.equal((await t.outside('GET', `/api/v1/grades?student=${a.id}`, { token })).body.exams.length, 0);
    assert.equal((await t.call('GET', '/api/grades/summary')).body.grades.length, 2);
    // a key of another system needs the grades scope
    const noScope = (await t.call('POST', '/api/integrations/clients/create', { name: 'גיליון', scopes: ['attendance'] })).body.token;
    assert.equal((await t.outside('GET', `/api/v1/grades?student=${a.id}`, { token: noScope })).status, 403);
    const withScope = (await t.call('POST', '/api/integrations/clients/create', { name: 'בוט', scopes: ['grades'] })).body.token;
    assert.equal((await t.outside('GET', `/api/v1/grades?student=${a.id}`, { token: withScope })).status, 200);
    assert.equal((await t.outside('GET', '/api/v1/grades?student=', { token })).status, 400);
    assert.equal((await t.outside('GET', '/api/v1/grades')).status, 401);
  } finally {
    if (saved == null) delete process.env.RISHUM_PORTAL_TOKEN; else process.env.RISHUM_PORTAL_TOKEN = saved;
    await t.close();
  }
});

// ===== 4. היסטוריית השיחות עם ה־AI =====
async function conversation(t, { id, user, title, cost = 0.05, updatedAt = null }) {
  await t.db.query('INSERT INTO ai_conversations (id, user_id, title, updated_at) VALUES ($1,$2,$3,COALESCE($4, now()))', [id, user, title, updatedAt]);
  await t.db.query('INSERT INTO ai_messages (conversation_id, role, content_enc) VALUES ($1,$2,$3)', [id, 'user', t.cipher.encrypt(`${title} (השאלה המלאה)`)]);
  await t.db.query('INSERT INTO ai_messages (conversation_id, role, content_enc, usage) VALUES ($1,$2,$3,$4)', [id, 'assistant', t.cipher.encrypt('תשובה'), JSON.stringify({ model: 'claude-opus-5-5', cost, mode: 'auto' })]);
}

test('AI history: everyone sees and reads only their own conversations; manager and admin see everyone, filter by user and see costs', async () => {
  const t = await app();
  try {
    for (const who of ['admin', 'manager', 'mash', 'registrar']) await t.login(who);
    await conversation(t, { id: 'ai-m1', user: 'u-mash', title: 'מי חיסר השבוע?' });
    await conversation(t, { id: 'ai-a1', user: 'u-admin', title: 'סיכום החודש', cost: 0.2 });
    const mash = await t.call('GET', '/api/ai/history?user=u-admin', null, 'mash');          // מנסה לראות של אחר: מקבל רק את שלו
    assert.equal(mash.status, 200);
    assert.deepEqual(mash.body.conversations.map(c => c.id), ['ai-m1']);
    assert.equal(mash.body.canAll, false);
    assert.equal(mash.body.conversations[0].cost, undefined, 'no cost for a mashgiach');
    assert.equal(mash.body.conversations[0].firstQuestion, 'מי חיסר השבוע? (השאלה המלאה)');
    assert.equal((await t.call('GET', '/api/ai/history/conversation?id=ai-a1', null, 'mash')).status, 404);
    const own = (await t.call('GET', '/api/ai/history/conversation?id=ai-m1', null, 'mash')).body;
    assert.equal(own.canContinue, true);
    assert.deepEqual(own.messages.map(m => m.role), ['user', 'assistant']);
    assert.equal(own.messages[1].cost, undefined);
    // manager: everyone, a filter by user, costs, read-only on others
    const mgr = (await t.call('GET', '/api/ai/history', null, 'manager')).body;
    assert.equal(mgr.canAll, true);
    assert.deepEqual(mgr.conversations.map(c => c.id).sort(), ['ai-a1', 'ai-m1']);
    assert.equal(mgr.conversations.find(c => c.id === 'ai-a1').cost, 0.2);
    assert.deepEqual(mgr.users.map(u => u.id).sort(), ['u-admin', 'u-mash']);
    assert.deepEqual((await t.call('GET', '/api/ai/history?user=u-mash', null, 'manager')).body.conversations.map(c => c.id), ['ai-m1']);
    const read = (await t.call('GET', '/api/ai/history/conversation?id=ai-m1', null, 'manager')).body;
    assert.equal(read.canContinue, false);
    assert.equal(read.user.name, 'משגיח (בדיקה)');
    assert.equal(read.cost, 0.05);
    assert.equal((await t.call('GET', '/api/ai/history', null, 'registrar')).status, 403);
    // a conversation the user deleted: gone from their list, and still visible to a manager who asks for hidden ones
    await t.call('POST', '/api/ai/conversation/delete', { id: 'ai-m1' }, 'mash');
    assert.equal((await t.call('GET', '/api/ai/history', null, 'mash')).body.conversations.length, 0);
    assert.equal((await t.call('GET', '/api/ai/history/conversation?id=ai-m1', null, 'mash')).status, 404);
    assert.ok(!(await t.call('GET', '/api/ai/history', null, 'manager')).body.conversations.some(c => c.id === 'ai-m1'));
    assert.equal((await t.call('GET', '/api/ai/history?hidden=1', null, 'manager')).body.conversations.find(c => c.id === 'ai-m1').hidden, true);
    // the permission can be taken from a manager
    const m = await loadPrincipal(t.db, 'u-manager');
    assert.ok(can(m, 'ai.history_all'));
    assert.ok(!can(await loadPrincipal(t.db, 'u-mash'), 'ai.history_all'));
    // the internal assistant: own conversations only for the mashgiach
    const tools = dataAiTools({ db: t.db, cipher: t.cipher, me: await loadPrincipal(t.db, 'u-mash') });
    const r = await tools.find(x => x.name === 'ai_history').run({ user_id: 'u-admin' });
    assert.ok(!r.conversations.some(c => c.id === 'ai-a1'));
  } finally { await t.close(); }
});

test('AI history: the retention setting counts first, deletes old conversations for good, and only an admin may change it', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('mash');
    await conversation(t, { id: 'ai-old', user: 'u-mash', title: 'ישנה', updatedAt: new Date(Date.now() - 100 * 86_400_000) });
    await conversation(t, { id: 'ai-new', user: 'u-mash', title: 'חדשה' });
    await t.db.query("INSERT INTO ai_actions (conversation_id, user_id, kind, data_enc) VALUES ('ai-old', 'u-mash', 'note', $1)", [t.cipher.encrypt('{}')]);
    assert.equal((await t.call('GET', '/api/ai/history', null, 'mash')).body.retentionDays, 365);
    const dry = await t.call('POST', '/api/ai/history/settings', { retentionDays: 90, dryRun: true });
    assert.deepEqual(dry.body, { retentionDays: 90, wouldDelete: 1 });
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM ai_conversations WHERE id = 'ai-old'")).rows[0].n, 1, 'a dry run deletes nothing');
    assert.equal((await t.call('POST', '/api/ai/history/settings', { retentionDays: 90 }, 'mash')).status, 403);
    assert.equal((await t.call('POST', '/api/ai/history/settings', { retentionDays: 45 })).status, 400);
    const r = await t.call('POST', '/api/ai/history/settings', { retentionDays: 90 });
    assert.equal(r.body.deleted, 1);
    for (const table of ['ai_conversations', 'ai_messages', 'ai_actions']) {
      assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${table === 'ai_conversations' ? 'id' : 'conversation_id'} = 'ai-old'`)).rows[0].n, 0, table);
    }
    assert.deepEqual((await t.call('GET', '/api/ai/history', null, 'mash')).body.conversations.map(c => c.id), ['ai-new']);
    assert.equal(await purgeAiHistory(t.db, { days: 0 }), 0, '0 = keep forever');
  } finally { await t.close(); }
});

// ===== 5. חיבורים =====
test('connectors: grades and AI history tools in MCP follow the same permissions as the screens', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('mash');
    const names = dataMcpTools().map(x => x.name);
    assert.deepEqual(names, ['grades_summary', 'student_grades', 'exam_grades_to_parents', 'ai_history_list', 'ai_history_get', 'ai_history_retention_set']);
    const exam = await makeExam(t);
    const a = exam.invitees[0];
    await t.call('POST', '/api/events/grade', { id: exam.event.id, grades: [{ studentId: a.id, grade: 88 }] });
    await conversation(t, { id: 'ai-x', user: 'u-admin', title: 'שאלה של האדמין' });
    const admin = await t.connect('admin');
    const list = await t.toolList(admin);
    for (const n of names) assert.ok(list.includes(n), n);
    const sum = await t.tool(admin, 'grades_summary', { examId: exam.event.id });
    assert.deepEqual(sum.data.grades, [{ studentId: a.id, examId: exam.event.id, grade: 88 }]);
    const sg = await t.tool(admin, 'student_grades', { studentId: a.id });
    assert.equal(sg.data.exams[0].grade, 88);
    assert.equal((await t.tool(admin, 'exam_grades_to_parents', { id: exam.event.id, show: false })).isError, false);
    assert.equal((await t.call('GET', `/api/event?id=${exam.event.id}`)).body.event.gradesToParents, false);
    // mashgiach: sees only own AI history, cannot change retention
    const mash = await t.connect('mash');
    const mine = await t.tool(mash, 'ai_history_list', { userId: 'u-admin' });
    assert.deepEqual(mine.data.conversations, []);
    assert.equal((await t.tool(mash, 'ai_history_get', { id: 'ai-x' })).isError, true);
    assert.ok(!(await t.toolList(mash)).includes('ai_history_retention_set'));
    const all = await t.tool(admin, 'ai_history_list', {});
    assert.equal(all.data.conversations[0].id, 'ai-x');
    assert.equal((await t.tool(admin, 'ai_history_get', { id: 'ai-x' })).data.messages.length, 2);
  } finally { await t.close(); }
});
