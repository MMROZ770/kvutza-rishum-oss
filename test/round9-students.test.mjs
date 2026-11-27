// סבב 9: תלמיד חדש, ייבוא מקובץ או מגיליון, סל המחזור, מספר מזהה לכל תלמיד, שיוך מסמכים לפי המספר, ופעולות לעוזר ול־MCP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { readXlsx, readCsv, toTable } from '../src/xlsx-read.mjs';
import { guessMapping, parseDate, parseHebrewBirth, normalizeStudent } from '../src/student-fields.mjs';
import { matchFileName, noKey } from '../src/student-records.mjs';
import { importDeps, googleAccess, driveFileId } from '../src/student-import.mjs';
import { importFromDaata } from '../src/import-daata.mjs';
import { studentMcpTools, studentAiTools } from '../src/student-tools.mjs';
import { buildXlsx } from '../public/xlsx.mjs';

const dataUrl = (buf, type = 'text/csv') => `data:${type};base64,${Buffer.from(buf).toString('base64')}`;
const waitFor = async (fn, ms = 15_000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 60)); } };

async function app({ students = 12 } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students });
  const server = createApp({ db, demo: true, cipher: internalCipher('9a'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin', headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = async who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  await login('admin');
  return { db, base, call, login, close: async () => { server.close(); await db.close(); } };
}

// ===== מספר מזהה =====
test('student numbers: existing students get one by yeshiva (backfill), new ones get the next number, and the prefix follows the settings', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    const dir = new URL('../db/migrations/', import.meta.url);
    const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
    for (const f of files.filter(f => f < '016')) await pg.exec(readFileSync(new URL(f, dir), 'utf8'));
    await pg.exec(`SET search_path TO rishum;
      INSERT INTO yeshivot (id, name, sort_order) VALUES ('y1', 'Yeshivas Ohr Yosef', 1), ('y2', 'בוכארים', 2), ('y3', 'כפר חב"ד', 3);
      INSERT INTO students (id, last_name, first_name, yeshiva_id) VALUES ('a', 'כהן', 'דוד', 'y2'), ('b', 'לוי', 'משה', 'y1'), ('c', 'אברהמי', 'חיים', 'y2'), ('d', 'בלי', 'ישיבה', NULL);`);
    await pg.exec(readFileSync(new URL(files.find(f => f.startsWith('016')), dir), 'utf8'));
    const rows = (await pg.query('SELECT id, student_no FROM rishum.students ORDER BY id')).rows;
    assert.deepEqual(Object.fromEntries(rows.map(r => [r.id, r.student_no])), { a: 'BK0003', b: 'OY0001', c: 'BK0002', d: 'KV0004' });
    await pg.exec("INSERT INTO rishum.students (id, last_name, first_name, yeshiva_id) VALUES ('e', 'חדש', 'תלמיד', 'y3')");
    assert.equal((await pg.query("SELECT student_no FROM rishum.students WHERE id = 'e'")).rows[0].student_no, 'KC0005');
    await pg.exec("UPDATE rishum.yeshivot SET id_prefix = 'BU' WHERE id = 'y2'; INSERT INTO rishum.students (id, last_name, first_name, yeshiva_id) VALUES ('f', 'עוד', 'אחד', 'y2')");
    assert.equal((await pg.query("SELECT student_no FROM rishum.students WHERE id = 'f'")).rows[0].student_no, 'BU0006');
    await assert.rejects(pg.exec("UPDATE rishum.yeshivot SET id_prefix = 'b1' WHERE id = 'y1'"));
  } finally { await pg.close(); }
});

test('student numbers: shown in the students API and on the card, a prefix can be set per yeshiva and applied to existing numbers', async () => {
  const t = await app();
  try {
    const list = (await t.call('GET', '/api/students')).body.students;
    assert.ok(list.every(s => /^[A-Z]{2}\d{4}$/.test(s.studentNo)));
    const first = list.find(s => s.id === 's001');
    assert.equal(first.studentNo, 'TP0001');
    assert.equal((await t.call('GET', '/api/student?id=s001')).body.student.studentNo, 'TP0001');
    const nums = await t.call('GET', '/api/students/numbers');
    assert.equal(nums.body.yeshivot.find(y => y.id === 'y0').defaultPrefix, 'TP');
    assert.equal((await t.call('POST', '/api/students/numbers', { prefixes: { y0: 'z1' } })).status, 400);
    const saved = await t.call('POST', '/api/students/numbers', { prefixes: { y0: 'tz' }, apply: true });
    assert.equal(saved.status, 200);
    assert.ok(saved.body.applied >= 1);
    assert.equal((await t.call('GET', '/api/student?id=s001')).body.student.studentNo, 'TZ0001');
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/students/numbers', { prefixes: { y0: 'AA' } }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

// ===== קבצים =====
function zipDeflate(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8'); const packed = deflateRawSync(data); const n = Buffer.from(name);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    parts.push(head, n, packed); central.push(c, n); offset += 30 + n.length + packed.length;
  }
  const size = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

test('xlsx reader: shared strings (also rich text), inline strings, numbers, dates by style, a hidden first sheet, and compressed entries', async () => {
  const xlsx = zipDeflate([
    ['xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="ישן" sheetId="1" state="hidden" r:id="rId1"/><sheet name="תלמידים" sheetId="2" r:id="rId2"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', '<sst><si><t>שם משפחה</t></si><si><r><t>שם </t></r><r><t>פרטי</t></r><rPh><t>x</t></rPh></si><si><t>כהן &amp; בניו</t></si><si><t xml:space="preserve"> דוד </t></si></sst>'],
    ['xl/styles.xml', '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>לא זה</t></is></c></row></sheetData></worksheet>'],
    ['xl/worksheets/sheet2.xml', `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>תאריך לידה</t></is></c><c r="E1" t="inlineStr"><is><t>פלאפון</t></is></c></row>
      <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" t="s"><v>3</v></c><c r="D3" s="1"><v>38968</v></c><c r="E3"><v>9295550123</v></c></row>
      <row r="4"><c r="A4" t="str"><v>לוי</v></c><c r="B4" t="inlineStr"><is><t>משה</t></is></c><c r="D4" s="2"><v>39000.5</v></c><c r="E4"><v>1.5</v></c></row>
    </sheetData></worksheet>`],
  ]);
  const r = readXlsx(xlsx);
  assert.deepEqual(r.sheets, ['תלמידים']);
  assert.deepEqual(r.rows[0], ['שם משפחה', 'שם פרטי', '', 'תאריך לידה', 'פלאפון']);
  assert.deepEqual(r.rows[2], ['כהן & בניו', 'דוד', '', '2006-09-08', '9295550123']);
  assert.deepEqual(r.rows[3], ['לוי', 'משה', '', '2006-10-10', '1.5']);
  const table = toTable(r.rows);
  assert.deepEqual(table.headers, ['שם משפחה', 'שם פרטי', 'עמודה 3', 'תאריך לידה', 'פלאפון']);
  assert.equal(table.rows.length, 2);
  // הקובץ שהמערכת עצמה מייצאת נקרא בחזרה
  const own = Buffer.from(await buildXlsx({ columns: [{ header: 'שם משפחה' }, { header: 'גיל', type: 'number' }], rows: [['כהן', 19], ['לוי', '']] }).arrayBuffer());
  assert.deepEqual(readXlsx(own).rows, [['שם משפחה', 'גיל'], ['כהן', '19'], ['לוי']]);
  assert.throws(() => readXlsx(Buffer.from('not a zip at all, sorry')), e => e.code === 'BAD_FILE');
});

test('CSV reader: BOM, quotes with commas and new lines, semicolons, Windows-1255 Hebrew', () => {
  assert.deepEqual(readCsv(Buffer.from('﻿שם,הערה\r\n"כהן, דוד","שורה\nשנייה ""מצוטטת"""\r\n')).rows, [['שם', 'הערה'], ['כהן, דוד', 'שורה\nשנייה "מצוטטת"']]);
  assert.deepEqual(readCsv(Buffer.from('a;b;c\n1;2;3')).rows, [['a', 'b', 'c'], ['1', '2', '3']]);
  const cp1255 = Buffer.from([0xf9, 0xed, 0x2c, 0xf2, 0xe9, 0xf8, 0x0a, 0xeb, 0xe4, 0xef, 0x2c, 0xf6, 0xf4, 0xfa, 0x0a]);   // "שם,עיר" / "כהן,צפת"
  assert.deepEqual(readCsv(cp1255).rows, [['שם', 'עיר'], ['כהן', 'צפת']]);
});

test('fields: headers are matched to fields, dates and Hebrew dates are read in several forms', () => {
  assert.deepEqual(guessMapping(['שם משפחה', 'שם פרטי', 'טלפון האב', 'פלאפון', 'Email', 'ישיבה', 'תמונה', 'מספר מזהה', 'משהו אחר']),
    { 0: 'lastName', 1: 'firstNameFull', 2: 'fatherPhone', 3: 'phone', 4: 'email', 5: 'yeshivaId', 6: 'photo', 7: 'studentNo' });
  assert.deepEqual(guessMapping(['שם פרטי', 'שם פרטי מלא', 'שם']), { 0: 'firstName', 1: 'firstNameFull' });
  assert.equal(parseDate('2006-08-09'), '2006-08-09');
  assert.equal(parseDate('9/8/2006'), '2006-08-09');
  assert.equal(parseDate('9/8/2006', 'mdy'), '2006-09-08');
  assert.equal(parseDate('25/12/06'), '2006-12-25');
  assert.equal(parseDate('12/25/2006'), '2006-12-25');       // ברור מהמספרים
  assert.equal(parseDate('38968'), '2006-09-08');
  assert.equal(parseDate('31/02/2006'), undefined);
  assert.equal(parseHebrewBirth('23|כסלו|5766'), '23|כסלו|5766');
  assert.equal(parseHebrewBirth('כ״ג כסלו תשס״ו'), '23|כסלו|5766');
  assert.equal(parseHebrewBirth('טו בשבט התשסז'), '15|שבט|5767');
  assert.equal(parseHebrewBirth('ג חשון תשסו'), '3|חשוון|5766');
  assert.equal(parseHebrewBirth('לב כסלו תשסו'), undefined);
  const look = { group: v => (v === 'פרידמן' ? { id: 'friedman' } : undefined), yeshiva: () => undefined, dorm: () => undefined };
  const n = normalizeStudent({ lastName: ' כהן ', firstNameFull: 'מנחם מענדל', phone: '+972 50 555 0123', groupId: 'פרידמן', yeshivaId: 'אין כזו', kvutzaYear: 'תשפז' }, look, { lenient: true });
  assert.equal(n.student.last_name, 'כהן');
  assert.equal(n.student.first_name, 'מ"מ');
  assert.equal(n.student.phone_alt, '+972505550123');          // פלאפון שאינו אמריקאי עובר ל"פלאפון נוסף"
  assert.equal(n.student.group_id, 'friedman');
  assert.equal(n.student.kvutza_year, 'תשפ״ז');
  assert.deepEqual(n.errors.map(e => e.code), ['UNKNOWN_YESHIVA']);
});

test('file names: the student number is found in any case, with dashes, dots or other characters around it; ambiguous names stay unassigned', () => {
  const index = new Map([['OY123', { id: 'a' }], ['BK7', { id: 'b' }]]);
  assert.equal(matchFileName('OY0123.pdf', index).student.id, 'a');
  assert.equal(matchFileName('scan_oy-0123 (2).PDF', index).student.id, 'a');
  assert.equal(matchFileName('טופס רישום.oy.123.jpg', index).student.id, 'a');
  assert.equal(matchFileName('NOY0123.pdf', index).student.id, 'a');
  assert.equal(matchFileName('folder/sub/bk0007-תקנון.docx', index).student.id, 'b');
  assert.equal(matchFileName('OY01234.pdf', index).reason, 'none');           // מספר אחר
  assert.equal(matchFileName('OY0123 BK0007.pdf', index).reason, 'ambiguous');
  assert.equal(matchFileName('random.pdf', index).reason, 'none');
  assert.equal(noKey('oy0123'), 'OY123');
});

// ===== תלמיד חדש, עדכון ומחיקה =====
test('new student: created with an automatic number, family and status; errors per student; scoped users only inside their groups', async () => {
  const t = await app();
  try {
    const r = await t.call('POST', '/api/students/create', { students: [
      { lastName: 'ברקוביץ', firstNameFull: 'מנחם מענדל', groupId: 'friedman', yeshivaId: 'y7', phone: '9295550199', email: 'MM@Example.test', birthDate: '2007-03-14',
        family: { father: 'יוסף', fatherPhone: '718-555-0199', city: 'ברוקלין' } },
      { lastName: 'בלי', firstName: 'טלפון', phone: '123' },
      { firstName: 'בלי משפחה' },
    ] });
    assert.equal(r.status, 200);
    assert.equal(r.body.created, 1);
    assert.deepEqual(r.body.results.slice(1).map(x => x.errors.map(e => e.code)), [['BAD_PHONE'], ['MISSING_NAME']]);
    const made = r.body.results[0];
    assert.match(made.studentNo, /^BK\d{4}$/);
    const card = (await t.call('GET', `/api/student?id=${made.id}`)).body.student;
    assert.equal(card.firstName, 'מ"מ');
    assert.equal(card.firstNameFull, 'מנחם מענדל');
    assert.equal(card.phone, '+19295550199');
    assert.equal(card.email, 'mm@example.test');
    assert.equal(card.family.father, 'יוסף');
    assert.equal(card.family.fatherPhone, '+17185550199');
    assert.equal(card.status, 'active');
    assert.equal(card.source, 'manual');
    assert.ok((await t.call('GET', '/api/students')).body.students.some(s => s.id === made.id && s.studentNo === made.studentNo));
    const log = (await t.db.query("SELECT * FROM audit_log WHERE action = 'student.create' AND entity_id = $1", [made.id])).rows;
    assert.equal(log.length, 1);
    // רושם: אין הרשאה להוסיף
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/students/create', { students: [{ lastName: 'א', firstName: 'ב' }] }, 'registrar')).status, 403);
    // משתמש מוגבל לקבוצה: רק לקבוצה שלו
    // round 15: a registrar never gets more, so the scoped user here is a rav kita of the same groups (he may add students)
    await t.db.query("UPDATE users SET role = 'rav_kita' WHERE id = 'u-registrar'");
    const scoped = await t.call('POST', '/api/students/create', { students: [{ lastName: 'א', firstName: 'ב', groupId: 'bogrim' }, { lastName: 'ג', firstName: 'ד', groupId: 'friedman' }] }, 'registrar');
    assert.deepEqual(scoped.body.results.map(x => x.ok), [false, true]);
    assert.equal(scoped.body.results[0].errors[0].code, 'OUT_OF_SCOPE');
  } finally { await t.close(); }
});

test('bulk update: several students at once through the same checks as the card', async () => {
  const t = await app();
  try {
    const r = await t.call('POST', '/api/students/update', { items: [
      { id: 's001', changes: { nickname: 'הגדול' }, family: { city: 'צפת' } },
      { id: 's002', changes: { email: 'bad' } },
      { id: 'nope', changes: { nickname: 'x' } },
      { id: 's003', status: 'suspended' },
    ] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results.map(x => x.ok), [true, false, false, true]);
    const s1 = (await t.call('GET', '/api/student?id=s001')).body.student;
    assert.equal(s1.nickname, 'הגדול');
    assert.equal(s1.family.city, 'צפת');
    assert.equal((await t.call('GET', '/api/student?id=s003')).body.student.status, 'suspended');
  } finally { await t.close(); }
});

test('recycle bin: a deleted student disappears everywhere; only the admin sees the bin, restores, or deletes for good', async () => {
  const t = await app();
  try {
    await t.call('POST', '/api/documents/upload', { studentId: 's003', dataUrl: dataUrl('x', 'text/plain'), title: 'מסמך', visibility: 'external' });
    await t.login('manager');
    const del = await t.call('POST', '/api/students/delete', { ids: ['s002', 's003', 'missing'] }, 'manager');
    assert.equal(del.status, 200);
    assert.equal(del.body.deleted, 2);
    const ids = (await t.call('GET', '/api/students?att=1')).body.students.map(s => s.id);
    assert.ok(!ids.includes('s002') && !ids.includes('s003') && ids.includes('s001'));
    assert.equal((await t.call('GET', '/api/student?id=s002')).status, 404);
    const report = await t.call('GET', '/api/attendance?from=2026-11-01&to=2026-11-03');
    assert.ok(!report.body.students.some(s => s.id === 's002'));
    // רק אדמין רואה את הסל
    assert.equal((await t.call('GET', '/api/bin', null, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/bin/purge', { ids: [1], confirm: true }, 'manager')).status, 403);
    const bin = (await t.call('GET', '/api/bin')).body.items;
    const s2 = bin.find(i => i.kind === 'student' && i.studentId === 's002');
    const s3 = bin.find(i => i.kind === 'student' && i.studentId === 's003');
    assert.ok(s2 && s3);
    assert.equal(s2.by, 'מנהל (הדגמה)');
    // שחזור
    assert.equal((await t.call('POST', '/api/bin/restore', { ids: [s2.id] })).body.done, 1);
    assert.equal((await t.call('GET', '/api/student?id=s002')).status, 200);
    assert.equal((await t.call('POST', '/api/bin/restore', { ids: [s2.id] })).body.results[0].ok, false);
    // מחיקה לצמיתות: דורשת אישור מפורש, מוחקת את הפרטים והקבצים, ואי אפשר לשחזר
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM documents WHERE student_id = 's003'")).rows[0].n, 1);
    assert.equal((await t.call('POST', '/api/bin/purge', { ids: [s3.id] })).status, 409);
    assert.equal((await t.call('POST', '/api/bin/purge', { ids: [s3.id], confirm: true })).body.done, 1);
    const row = (await t.db.query("SELECT last_name, phone, email, purged_at, deleted_at FROM students WHERE id = 's003'")).rows[0];
    assert.equal(row.last_name, 'נמחק');
    assert.equal(row.phone, null);
    assert.ok(row.purged_at && row.deleted_at);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM documents WHERE student_id = 's003'")).rows[0].n, 0);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM student_families WHERE student_id = 's003'")).rows[0].n, 0);
    assert.ok(!(await t.call('GET', '/api/bin')).body.items.some(i => i.id === s3.id));
    const actions = (await t.db.query("SELECT action FROM audit_log WHERE action IN ('student.delete', 'bin.restore', 'bin.purge') ORDER BY id")).rows.map(r => r.action);
    assert.deepEqual(actions, ['student.delete', 'student.delete', 'bin.restore', 'bin.purge']);
  } finally { await t.close(); }
});

test('recycle bin: removed documents, status rows and photos are kept and can be restored', async () => {
  const t = await app();
  try {
    const up = await t.call('POST', '/api/documents/upload', { studentId: 's001', dataUrl: dataUrl('hello', 'text/plain'), title: 'אישור הורים', visibility: 'internal' });
    await t.call('POST', '/api/documents/delete', { id: up.body.id });
    await t.call('POST', '/api/student/status', { id: 's001', status: 'trial', startsOn: '2026-11-01' });
    const periods = (await t.call('GET', '/api/student?id=s001')).body.statusHistory;
    const trial = periods.find(p => p.status === 'trial');
    await t.call('POST', '/api/student/status/delete', { periodId: trial.id });
    const png = dataUrl(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), 'image/png');
    await t.call('POST', '/api/student/photo', { id: 's001', full: png, thumb: png });
    await t.call('POST', '/api/student/photo', { id: 's001', remove: true });
    const bin = (await t.call('GET', '/api/bin')).body.items.filter(i => i.studentId === 's001');
    assert.deepEqual(bin.map(i => i.kind).sort(), ['document', 'photo', 'status']);
    assert.equal((await t.call('POST', '/api/bin/restore', { ids: bin.map(i => i.id) })).body.done, 3);
    assert.ok((await t.call(`GET`, '/api/documents?studentId=s001')).body.documents.some(d => d.id === up.body.id));
    assert.ok((await t.call('GET', '/api/student?id=s001')).body.statusHistory.some(p => p.status === 'trial'));
    assert.ok((await t.call('GET', '/api/students')).body.students.find(s => s.id === 's001').photoV);
  } finally { await t.close(); }
});

test('Daatasys sync never touches students created here, and does not refill a student that is in the recycle bin', async () => {
  const t = await app({ students: 3 });
  try {
    const made = (await t.call('POST', '/api/students/create', { students: [{ lastName: 'מקומי', firstName: 'תלמיד', groupId: 'friedman' }] })).body.results[0];
    const B = 'b0000000-0000-4000-8000-000000000009';
    const fake = { shiurim: [{ id: 'friedman', name: 'קבוצת הרב פרידמן', order_index: 1 }], yeshivot_gedolot: [], kitot: [], sedarim: [], approvals: [], attendance: [], bochur_details: [],
      bochurim: [{ id: B, first_name: 'מדעתא', last_name: 'תלמיד', shiur_id: 'friedman', status: 'active', created_at: '2026-10-01T10:00:00Z', phone: '+19295550111' }] };
    const reader = { readAll: async tb => structuredClone(fake[tb] ?? []) };
    await importFromDaata(t.db, reader);
    const local = (await t.db.query('SELECT last_name, first_name, daata_id, student_no FROM students WHERE id = $1', [made.id])).rows[0];
    assert.deepEqual([local.last_name, local.first_name, local.daata_id, local.student_no], ['מקומי', 'תלמיד', null, made.studentNo]);
    assert.match((await t.db.query('SELECT student_no FROM students WHERE id = $1', [B])).rows[0].student_no, /^KV\d{4}$/);    // תלמיד חדש מדעתא מקבל מספר
    await t.call('POST', '/api/students/delete', { ids: [B] });
    fake.bochurim[0].phone = '+19295550222';
    await importFromDaata(t.db, reader);
    const binned = (await t.db.query('SELECT phone, deleted_at FROM students WHERE id = $1', [B])).rows[0];
    assert.equal(binned.phone, '+19295550111');
    assert.ok(binned.deleted_at);
    assert.ok((await t.db.query('SELECT 1 FROM students WHERE id = $1', [made.id])).rows.length);
  } finally { await t.close(); }
});

// ===== ייבוא =====
test('import: read a CSV, guess the mapping, preview, run in the background with per-row errors, fix and retry, photos from Drive', async () => {
  const photos = [];
  importDeps.google = {
    readSheet: async () => { throw Object.assign(new Error('no'), { code: 'NO_ACCESS' }); },
    fetchPhoto: async link => {
      photos.push(link);
      if (link.includes('shared')) return { mime: 'image/png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), thumb: Buffer.from([1]) };
      throw Object.assign(new Error('no access'), { code: 'PHOTO_NO_ACCESS' });
    },
  };
  const t = await app();
  try {
    const csv = [
      'שם משפחה,שם פרטי,ישיבה,פלאפון,מייל,תאריך לידה,שם האב,תמונה',
      'ברקוביץ,מנחם מענדל,צפת,929-555-0141,a@example.test,14/03/2007,יוסף,https://drive.google.com/file/d/shared-photo-1/view',
      'גרינברג,שמואל,לוד,347-555-0142,,2006-11-02,דוד,https://drive.google.com/file/d/private-photo-2/view',
      ',אברהם,ירושלים,,,,,',
      'טייטלבוים,לוי יצחק,ישיבה שלא קיימת,,not-an-email,,,',
    ].join('\n');
    const parsed = await t.call('POST', '/api/students/import/parse', { kind: 'file', name: 'תלמידים.csv', dataUrl: dataUrl(csv) });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.body.total, 4);
    assert.deepEqual(parsed.body.mapping, { 0: 'lastName', 1: 'firstNameFull', 2: 'yeshivaId', 3: 'phone', 4: 'email', 5: 'birthDate', 6: 'father', 7: 'photo' });
    const id = parsed.body.id;
    const fixed = { groupId: 'arshinov' };
    const preview = await t.call('POST', '/api/students/import/preview', { id, mapping: parsed.body.mapping, fixed, options: { mode: 'create' } });
    assert.equal(preview.body.create, 2);
    assert.equal(preview.body.bad, 2);
    assert.deepEqual(preview.body.byCode.map(x => x.code).sort(), ['BAD_EMAIL', 'MISSING_NAME', 'UNKNOWN_YESHIVA']);
    assert.equal(preview.body.sample[0].values.yeshivaId, 'צפת');
    assert.equal(preview.body.sample[0].values.groupId, 'קבוצת הרב ארשינוב');
    // שם משפחה הוא חובה בהתאמה
    assert.equal((await t.call('POST', '/api/students/import/start', { id, mapping: { 1: 'firstNameFull' } })).status, 400);
    assert.equal((await t.call('POST', '/api/students/import/start', { id, mapping: parsed.body.mapping, fixed, options: { mode: 'create' } })).status, 200);
    const job = await waitFor(async () => { const j = (await t.call('GET', `/api/students/import/job?id=${id}`)).body; return j.status === 'done' && j; });
    assert.deepEqual([job.counts.created, job.counts.failed, job.counts.pending, job.counts.photos, job.counts.photoFailed], [2, 2, 0, 1, 1]);
    assert.deepEqual(job.failed.map(f => f.code), ['MISSING_NAME', 'BAD_EMAIL']);
    const created = job.done.find(d => d.index === 0);
    assert.match(created.studentNo, /^TP\d{4}$/);
    assert.equal(created.photo, 'ok');
    assert.equal(job.done.find(d => d.index === 1).photo, 'PHOTO_NO_ACCESS');
    const card = (await t.call('GET', `/api/student?id=${created.id}`)).body.student;
    assert.deepEqual([card.birthDate, card.groupId, card.family.father, card.source, card.firstName, card.firstNameFull], ['2007-03-14', 'arshinov', 'יוסף', 'import', 'מ"מ', 'מנחם מענדל']);
    // תיקון שורה שנכשלה וניסיון חוזר; שורה שכבר נשמרה לא נוצרת שוב; גם התמונות שלא יובאו
    const fixedRow = [...job.failed[0].values]; fixedRow[0] = 'כץ';
    const retry = await t.call('POST', '/api/students/import/retry', { id, rows: [{ index: job.failed[0].index, values: fixedRow }, { index: 0, values: ['x', 'y'] }], photos: true });
    assert.equal(retry.status, 200);
    const again = await waitFor(async () => { const j = (await t.call('GET', `/api/students/import/job?id=${id}`)).body; return j.status === 'done' && j; });
    assert.deepEqual([again.counts.created, again.counts.failed], [3, 1]);
    assert.equal((await t.call('GET', '/api/students')).body.students.filter(s => s.lastName === 'ברקוביץ').length, 1);
    assert.equal(photos.filter(p => p.includes('private')).length, 2);
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'student.import' AND entity_id = $1", [id])).rows.length);
    // מצב עדכון לפי מספר מזהה (upsert): מספר קיים מעדכן, מספר לא קיים נכשל, בלי מספר נוסף
    const no = created.studentNo.toLowerCase().replace(/^(..)/, '$1-');
    const csv2 = ['מספר מזהה,שם משפחה,שם פרטי,עיר', `${no},,,ניו יורק`, 'ZZ9999,חדש,לגמרי,', ',חדש,בלי מספר,'].join('\n');
    const p2 = (await t.call('POST', '/api/students/import/parse', { kind: 'file', name: 'עדכון.csv', dataUrl: dataUrl(csv2) })).body;
    assert.equal((await t.call('POST', '/api/students/import/start', { id: p2.id, mapping: p2.mapping, options: { mode: 'upsert' } })).status, 200);
    const j2 = await waitFor(async () => { const j = (await t.call('GET', `/api/students/import/job?id=${p2.id}`)).body; return j.status === 'done' && j; });
    assert.deepEqual([j2.counts.updated, j2.counts.created, j2.counts.failed], [1, 1, 1]);
    assert.equal(j2.failed[0].code, 'NOT_FOUND');
    const updated = (await t.call('GET', `/api/student?id=${created.id}`)).body.student;
    assert.equal(updated.family.city, 'ניו יורק');
    assert.equal(updated.lastName, 'ברקוביץ');            // תא ריק לא מוחק ערך קיים
    // ייבואים אחרים לא נראים למשתמש אחר
    await t.login('registrar');
    assert.equal((await t.call('GET', `/api/students/import/job?id=${id}`, null, 'registrar')).status, 403);
  } finally { importDeps.google = null; await t.close(); }
});

test('import: an Excel file with several sheets, and a sheet link through the AI/MCP route', async () => {
  importDeps.google = {
    readSheet: async url => ({ title: 'גיליון', rows: url.includes('empty') ? [] : [['שם משפחה', 'שם פרטי', 'קבוצה'], ['מגיליון', 'ראשון', 'פרידמן'], ['מגיליון', 'שני', 'בוגרי קבוצה']] }),
    fetchPhoto: async () => { throw Object.assign(new Error('x'), { code: 'PHOTO_NO_ACCESS' }); },
  };
  const t = await app();
  try {
    const xlsx = Buffer.from(await buildXlsx({ sheetName: 'רשימה', columns: [{ header: 'שם משפחה' }, { header: 'שם פרטי' }, { header: 'שנת קבוצה' }], rows: [['אקסל', 'ראשון', 'תשפ"ז']] }).arrayBuffer());
    const p = (await t.call('POST', '/api/students/import/parse', { kind: 'file', name: 'רשימה.xlsx', dataUrl: dataUrl(xlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') })).body;
    assert.deepEqual(p.sheets, ['רשימה']);
    assert.deepEqual(p.mapping, { 0: 'lastName', 1: 'firstNameFull', 2: 'kvutzaYear' });
    const r = await t.call('POST', '/api/students/import/sheet', { url: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=0', fixed: { yeshivaId: 'y1' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.started, true);
    assert.deepEqual(r.body.mapping, { 'שם משפחה': 'lastName', 'שם פרטי': 'firstNameFull', 'קבוצה': 'groupId' });
    const j = await waitFor(async () => { const x = (await t.call('GET', `/api/students/import/job?id=${r.body.id}`)).body; return x.status === 'done' && x; });
    assert.equal(j.counts.created, 2);
    assert.ok(j.done.every(d => /^KC\d{4}$/.test(d.studentNo)));
    assert.equal((await t.call('POST', '/api/students/import/sheet', { url: 'https://docs.google.com/spreadsheets/d/empty-sheet-123/edit' })).status, 400);
    assert.equal((await t.call('POST', '/api/students/import/parse', { kind: 'file', name: 'old.xls', dataUrl: dataUrl('\xd0\xcf\x11\xe0') })).status, 400);
  } finally { importDeps.google = null; await t.close(); }
});

test('Google access: a public sheet is read as CSV, a private one says how to share it; Drive photos are read through the thumbnail and refused when private', async () => {
  const seen = [];
  const fetchImpl = async url => {
    seen.push(url);
    if (url.includes('/spreadsheets/d/public-sheet-1/export')) return Object.defineProperty(new Response('שם משפחה,שם פרטי\nכהן,דוד\n', { headers: { 'content-type': 'text/csv' } }), 'url', { value: url });
    if (url.includes('/spreadsheets/d/')) return Object.defineProperty(new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }), 'url', { value: 'https://accounts.google.com/ServiceLogin' });
    if (url.includes('thumbnail?id=public-photo-1')) return Object.defineProperty(new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } }), 'url', { value: 'https://lh3.googleusercontent.com/abc=w900' });
    return Object.defineProperty(new Response('<html>no</html>', { status: 403, headers: { 'content-type': 'text/html' } }), 'url', { value: url });
  };
  const g = googleAccess({ tokenOf: async () => null, fetchImpl });
  assert.deepEqual((await g.readSheet('https://docs.google.com/spreadsheets/d/public-sheet-1/edit#gid=5')).rows, [['שם משפחה', 'שם פרטי'], ['כהן', 'דוד']]);
  assert.ok(seen[0].endsWith('/export?format=csv&gid=5'));
  await assert.rejects(g.readSheet('https://docs.google.com/spreadsheets/d/private-sheet-2/edit'), e => e.code === 'NO_ACCESS' && /כל מי שיש לו את הקישור/.test(e.message));
  await assert.rejects(g.readSheet('https://example.com/not-a-sheet'), e => e.code === 'BAD_LINK');
  const photo = await g.fetchPhoto('https://drive.google.com/file/d/public-photo-1/view?usp=sharing');
  assert.equal(photo.mime, 'image/png');
  await assert.rejects(g.fetchPhoto('https://drive.google.com/open?id=private-photo-22'), e => e.code === 'PHOTO_NO_ACCESS');
  await assert.rejects(g.fetchPhoto('https://example.com/photo.jpg'), e => e.code === 'PHOTO_BAD_LINK');
  assert.equal(driveFileId('https://drive.google.com/uc?export=view&id=abcdefghijk'), 'abcdefghijk');
  assert.equal(driveFileId('https://drive.google.com/drive/folders/abcdefghijk'), null);
});

// ===== שיוך מסמכים =====
test('bulk documents: file names are matched to students by number, only within the user\'s students', async () => {
  const t = await app();
  try {
    const r = await t.call('POST', '/api/students/match-files', { names: ['tp0001 רישום.pdf', 'KC-0002.jpg', 'xx0001.pdf', 'TP0001_KC0002.pdf'] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.matches.map(m => m.student?.id ?? m.reason), ['s001', 's002', 'none', 'ambiguous']);
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/students/match-files', { names: ['TP0001.pdf'] }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

// ===== MCP ועוזר ה־AI =====
test('MCP: student tools are listed with the right annotations, create and delete many students, and respect permissions', async () => {
  const t = await app();
  try {
    const token = (await t.call('POST', '/api/mcp/token', { name: 'בדיקה' })).body.token;
    const rpc = async (method, params) => (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
    const tools = (await rpc('tools/list')).result.tools;
    const ann = name => tools.find(x => x.name === name)?.annotations;
    assert.deepEqual(ann('students_create'), { title: 'הוספת תלמידים', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    assert.equal(ann('students_delete').destructiveHint, true);
    assert.equal(ann('students_update').destructiveHint, true);
    assert.equal(ann('students_import_sheet').readOnlyHint, false);
    assert.equal(ann('student_import_status').readOnlyHint, true);
    // אין שדה "אישור" שחובה למלא: Claude ו־ChatGPT מחליטים לבד אם לשאול
    for (const n of ['students_create', 'students_update', 'students_delete', 'students_import_sheet']) assert.ok(!JSON.stringify(tools.find(x => x.name === n).inputSchema).includes('confirm'));
    const made = (await rpc('tools/call', { name: 'students_create', arguments: { students: [{ lastName: 'ממשק', firstName: 'ראשון', groupId: 'פרידמן' }, { lastName: 'ממשק', firstName: 'שני', yeshivaId: 'צפת' }] } })).result;
    assert.equal(made.isError, false);
    assert.equal(made.structuredContent.created, 2);
    const ids = made.structuredContent.results.map(r => r.id);
    assert.equal((await t.db.query('SELECT source FROM students WHERE id = $1', [ids[0]])).rows[0].source, 'mcp');
    const found = (await rpc('tools/call', { name: 'students_list', arguments: { query: made.structuredContent.results[1].studentNo.toLowerCase() } })).result.structuredContent;
    assert.deepEqual(found.students.map(s => s.id), [ids[1]]);
    const del = (await rpc('tools/call', { name: 'students_delete', arguments: { ids } })).result.structuredContent;
    assert.equal(del.deleted, 2);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'mcp.call' AND entity_id IN ('students_create', 'students_delete')")).rows[0].n, 2);
    assert.equal(studentMcpTools().length, 5);
  } finally { await t.close(); }
});

test('AI assistant: student actions are proposals that wait for the user, checked against permissions and scope', async () => {
  const proposed = [];
  const me = { id: 'u1', role: 'admin', overrides: new Map() };
  const tools = studentAiTools({ db: { query: async () => ({ rows: [] }) }, me, propose: async (kind, exec, card) => { proposed.push({ kind, exec, card }); return { waiting_for_user: true }; },
    scope: async () => [{ id: 's1' }, { id: 's2' }], nameOf: async id => `שם ${id}` });
  const names = tools.map(x => x.name);
  assert.deepEqual(names, ['student_imports_status', 'propose_students_create', 'propose_students_update', 'propose_students_delete', 'propose_import_sheet']);
  const del = tools.find(x => x.name === 'propose_students_delete');
  await del.run({ student_ids: ['s1', 's2'] });
  assert.deepEqual(proposed[0].exec, { route: 'POST /api/students/delete', body: { ids: ['s1', 's2'] } });
  await assert.rejects(del.run({ student_ids: ['s9'] }), /לא נמצאו/);
  const reg = studentAiTools({ db: null, me: { id: 'u2', role: 'registrar', overrides: new Map() }, propose: async () => ({}), scope: async () => [], nameOf: async () => null });
  assert.deepEqual(reg.map(x => x.name), []);
  const noPropose = studentAiTools({ db: null, me, propose: null, scope: async () => [], nameOf: async () => null });
  assert.deepEqual(noPropose.map(x => x.name), ['student_imports_status']);
});
