// ייבוא מדעתא עם נתונים מדומים במבנה האמיתי של דעתא (בלי שום פנייה לדעתא האמיתית).
// המבנה אומת מול המקור: סוגי הימים הם ragil / shishi / shabbat, "חסידות בוקר" של יום שישי הוא סדר נפרד,
// והחודשים העבריים ממוספרים מניסן (1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../src/db.mjs';
import { importFromDaata } from '../src/import-daata.mjs';
import { createDaataSync } from '../src/sync.mjs';

const G = '11111111-1111-4111-8111-111111111111';
const Y = '22222222-2222-4222-8222-222222222222';
const S = { chb: 'a0000000-0000-4000-8000-000000000001', chbFriday: 'a0000000-0000-4000-8000-000000000002', na: 'a0000000-0000-4000-8000-000000000003', nm: 'a0000000-0000-4000-8000-000000000005' };
const B1 = 'b0000000-0000-4000-8000-000000000001';
const B2 = 'b0000000-0000-4000-8000-000000000002';

const fake = {
  shiurim: [{ id: G, name: 'קבוצת הרב פרידמן', order_index: 1 }],
  yeshivot_gedolot: [{ id: Y, name: 'צפת', sort_order: 1 }],
  kitot: [],
  sedarim: [
    { id: S.chb, name: 'חסידות בוקר', sort_order: 1, start_time: '07:30:00', end_time: '09:00:00', day_type: 'ragil', off_weekdays: [], is_active: true },
    { id: S.chbFriday, name: 'חסידות בוקר', sort_order: 6, start_time: '08:00:00', end_time: '09:00:00', day_type: 'shishi', off_weekdays: [], is_active: true },
    { id: S.na, name: 'נגלה אחה״צ', sort_order: 3, start_time: '15:30:00', end_time: '19:00:00', day_type: 'ragil', off_weekdays: [], is_active: true },
    { id: S.nm, name: 'סדר נגלה מוצ"ש', sort_order: 5, start_time: '19:30:00', end_time: '21:30:00', day_type: 'shabbat', off_weekdays: [], is_active: true },
  ],
  bochurim: [
    { id: B1, first_name: 'יוסף', last_name: 'לדוגמה', shiur_id: G, yeshiva_gedola_id: Y, status: 'active', is_trial: false, created_at: '2026-10-01T10:00:00Z', kvutza_year: 'תשפ"ז',
      enrollment_date: null, birth_date: '2006-03-12', birth_hebrew_day: 12, birth_hebrew_month: 12, birth_hebrew_year: 5766,
      parent_name: 'אב לדוגמה', parent_phone: '+19295550101', parent_email: 'P1@Example.test', phone: '+19295550111' },
    { id: B2, first_name: 'משה', last_name: 'דוגמא', shiur_id: G, yeshiva_gedola_id: Y, status: 'leave', is_trial: false, created_at: '2026-10-01T10:00:00Z',
      birth_hebrew_day: 3, birth_hebrew_month: 12, birth_hebrew_year: 5765,          // תשס"ה היא שנה מעוברת: חודש 12 הוא אדר א׳
      status_changed_at: '2026-11-05T12:00:00Z', parent_name: 'אב שני', parent_phone: '058-123-4501', parent_email: 'p2@example.test', phone: '+972581234501' },
  ],
  bochur_details: [{ bochur_id: B1, mother_name: 'אם לדוגמה', mother_mobile: '+19295550103', home_phone: '(929) 555-0104', city: 'ברוקלין', student_email: 's1@example.test' }],
  approvals: [
    { id: 'c0000000-0000-4000-8000-000000000001', bochur_id: B1, start_date: '2026-11-10', start_seder_id: S.chb, end_date: '2026-11-13', end_seder_id: S.chbFriday,
      category: 'travel_home', note: 'חתונה', status: 'active', created_at: '2026-11-09T10:00:00Z' },
    { id: 'c0000000-0000-4000-8000-000000000002', bochur_id: B1, start_date: '2026-11-15', start_seder_id: S.na, end_date: '2026-11-15', end_seder_id: S.na,
      category: 'mission', note: null, status: 'active', created_at: '2026-11-14T10:00:00Z' },
    { id: 'c0000000-0000-4000-8000-000000000003', bochur_id: B1, start_date: '2026-11-16', start_seder_id: S.na, end_date: '2026-11-16', end_seder_id: S.na,
      category: null, note: null, status: 'active', created_at: '2026-11-15T10:00:00Z' },
  ],
  attendance: [
    { id: 'd1', bochur_id: B1, seder_id: S.chb, date: '2026-11-16', status: 'late', late_minutes: 22, created_at: '2026-11-16T12:40:00Z', marked_at: '2026-11-16T12:52:00Z' },
    { id: 'd2', bochur_id: B1, seder_id: S.na, date: '2026-11-16', status: 'absent', is_excused: true, created_at: '2026-11-16T20:00:00Z' },
    { id: 'd3', bochur_id: B1, seder_id: S.na, date: '2026-10-01', status: 'present', created_at: '2026-10-01T20:00:00Z' }, // לפני תחילת התקופה
    { id: 'd4', bochur_id: B1, seder_id: S.chbFriday, date: '2026-11-13', status: 'present', created_at: '2026-11-13T13:10:00Z' }, // יום שישי: הסדר הנפרד בדעתא
  ],
};
const reader = { readAll: async t => structuredClone(fake[t] ?? []) };

test('ייבוא מדעתא: תלמידים, משפחות, סטטוס, סדרים, אישורים ונוכחות; הרצה חוזרת לא מכפילה', async () => {
  const db = await openMemoryDb();
  try {
    const first = await importFromDaata(db, reader);
    assert.deepEqual(first, { sedarim: 3, students: 2, approvals: 3, marks: 2, changed: { students: 2, approvals: 3, cleared: 0 } });
    const logBefore = (await db.query('SELECT count(*)::int AS n FROM change_log')).rows[0].n;
    const again = await importFromDaata(db, reader);
    assert.equal(again.marks, 0);
    assert.deepEqual(again.changed, { students: 0, approvals: 0, cleared: 0 });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM change_log')).rows[0].n, logBefore, 'משיכה חוזרת בלי שינוי בדעתא לא כותבת כלום למסד');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM students')).rows[0].n, 2);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM approvals')).rows[0].n, 3);

    // תלמיד: טלפון אמריקאי בשדה הראשי, מספר ישראלי עובר ל"פלאפון נוסף", תאריך לידה עברי, שנת קבוצה מנורמלת
    const s1 = (await db.query('SELECT * FROM students WHERE id = $1', [B1])).rows[0];
    assert.equal(s1.email, 's1@example.test');
    assert.equal(s1.phone, '+19295550111');
    assert.equal(s1.birth_hebrew, '12|אדר|5766');
    assert.equal(s1.kvutza_year, 'תשפ״ז');
    assert.equal(s1.father_name, 'אב לדוגמה');
    const s2 = (await db.query('SELECT phone, phone_alt, birth_hebrew FROM students WHERE id = $1', [B2])).rows[0];
    assert.deepEqual(s2, { phone: null, phone_alt: '+972581234501', birth_hebrew: '3|אדר א׳|5765' });
    const fam = (await db.query('SELECT f.* FROM families f JOIN student_families x ON x.family_id = f.id WHERE x.student_id = $1', [B1])).rows[0];
    assert.equal(fam.parents_phone_alt, '+19295550104');
    assert.equal(fam.father_email, 'p1@example.test');
    const fam2 = (await db.query('SELECT f.father_phone FROM families f JOIN student_families x ON x.family_id = f.id WHERE x.student_id = $1', [B2])).rows[0];
    assert.equal(fam2.father_phone, '+972581234501');
    const st2 = (await db.query('SELECT status, starts_on FROM student_status_periods WHERE student_id = $1 ORDER BY starts_on', [B2])).rows;
    assert.deepEqual(st2.map(r => r.status), ['active', 'suspended']);

    // סדרים: "חסידות בוקר" של יום שישי התמזג לסדר הראשי, עם שעות משלו ביום שישי
    assert.deepEqual((await db.query('SELECT id FROM sedarim ORDER BY sort_order')).rows.map(r => r.id), [S.chb, S.na, S.nm]);
    const chb = (await db.query("SELECT weekday, to_char(starts_at, 'HH24:MI') AS t FROM seder_schedules WHERE seder_id = $1 ORDER BY weekday", [S.chb])).rows;
    assert.deepEqual(chb.map(r => `${r.weekday}:${r.t}`), ['0:07:30', '1:07:30', '2:07:30', '3:07:30', '4:07:30', '5:08:00']);
    const nm = (await db.query('SELECT summary_bucket, short_name FROM sedarim WHERE id = $1', [S.nm])).rows[0];
    assert.deepEqual(nm, { summary_bucket: S.na, short_name: 'נ״מ' });
    assert.deepEqual((await db.query('SELECT weekday FROM seder_schedules WHERE seder_id = $1', [S.nm])).rows.map(r => r.weekday), [6]);
    assert.equal((await db.query('SELECT short_name FROM sedarim WHERE id = $1', [S.chb])).rows[0].short_name, 'ח״ב');

    // אישורים: סיבות ממופות, וסדר הסיום של יום שישי עבר לסדר הראשי
    const ap = (await db.query('SELECT id, note_parents, reason, end_seder FROM approvals ORDER BY id')).rows;
    assert.deepEqual(ap.map(a => a.reason), ['home', 'shlichus', 'other']);
    assert.equal(ap[0].note_parents, 'חתונה');
    assert.equal(ap[0].end_seder, S.chb);

    // נוכחות: איחור עם דקות ושעת הלחיצה המקורית; רישום יום שישי נמצא תחת הסדר הראשי
    const marks = (await db.query("SELECT seder_id, to_char(on_date, 'YYYY-MM-DD') AS d, status, late_minutes, marked_at FROM attendance_marks ORDER BY on_date")).rows;
    assert.deepEqual(marks.map(m => [m.seder_id, m.d, m.status, m.late_minutes]), [[S.chb, '2026-11-13', 'present', null], [S.chb, '2026-11-16', 'late', 22]]);
    assert.equal(new Date(marks[1].marked_at).toISOString(), '2026-11-16T12:52:00.000Z');
  } finally { await db.close(); }
});

test('סנכרון חוזר: שינוי בדעתא מתעדכן, עריכה שנעשתה כאן לא נדרסת, רישום שנמחק בדעתא מתנקה, ואישור שבוטל כאן נשאר מבוטל', async () => {
  const db = await openMemoryDb();
  try {
    const src = structuredClone(fake);
    const live = { readAll: async t => structuredClone(src[t] ?? []) };
    await importFromDaata(db, live);

    // עריכה במערכת הזו (מייל התלמיד), וביטול אישור במערכת הזו
    await db.query("UPDATE students SET email = 'edited-here@example.test' WHERE id = $1", [B1]);
    await db.query("UPDATE approvals SET cancelled_at = now(), cancelled_by = 'admin' WHERE id = 'c0000000-0000-4000-8000-000000000002'");
    // בדעתא משתנה שדה אחר (שם האם) אצל אותו תלמיד, ורישום הנוכחות של יום שישי נמחק
    src.bochur_details[0].mother_name = 'אם חדשה';
    src.bochurim[0].phone = '+19295550199';
    src.attendance = src.attendance.filter(r => r.id !== 'd4');
    const run = await importFromDaata(db, live);
    assert.deepEqual(run.changed, { students: 1, approvals: 0, cleared: 1 });

    const s1 = (await db.query('SELECT email, phone FROM students WHERE id = $1', [B1])).rows[0];
    assert.equal(s1.email, 'edited-here@example.test', 'המייל שנערך כאן נשאר');
    assert.equal(s1.phone, '+19295550199', 'הטלפון שהשתנה בדעתא התעדכן');
    assert.equal((await db.query("SELECT mother_name FROM families WHERE id = $1", [`fam-${B1}`])).rows[0].mother_name, 'אם חדשה');
    assert.ok((await db.query("SELECT cancelled_at FROM approvals WHERE id = 'c0000000-0000-4000-8000-000000000002'")).rows[0].cancelled_at, 'האישור שבוטל כאן נשאר מבוטל');
    const friday = (await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-13'")).rows[0];
    assert.equal(friday.status, 'cleared', 'רישום שנמחק בדעתא מתנקה גם כאן');

    // הרישום חוזר לדעתא (למשל נמחק בטעות ונרשם מחדש): חוזר גם כאן
    src.attendance.push({ id: 'd4b', bochur_id: B1, seder_id: S.chbFriday, date: '2026-11-13', status: 'present', created_at: '2026-11-13T13:20:00Z' });
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-13'")).rows[0].status, 'present');

    // רישום שנעשה במערכת הזו (לא מהייבוא) לא מתנקה ולא נדרס על ידי רישום ישן יותר מדעתא
    await db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, '2026-11-17', 'present', '2026-11-17T13:00:00Z', 'admin', 'applied')", [B1, S.chb]);
    await db.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id)
      SELECT student_id, seder_id, on_date, status, marked_at, id FROM attendance_events WHERE user_id = 'admin'`);
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-17'")).rows[0].status, 'present');

    // "ניקוי רישום" שנעשה כאן אחרי הרישום בדעתא (למשל ניקוי של סימון בדיקה) לא מוחק את הרישום האמיתי: בסנכרון הבא הוא חוזר
    await db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES ('99999999-9999-4999-8999-999999999999', $1, $2, '2026-11-13', 'clear', '2026-11-18T18:00:00Z', 'admin', 'applied')", [B1, S.chb]);
    await db.query("UPDATE attendance_marks SET status = 'cleared', marked_at = '2026-11-18T18:00:00Z', event_id = '99999999-9999-4999-8999-999999999999' WHERE on_date = '2026-11-13'");
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-13'")).rows[0].status, 'present');

    // A tablet that uploads late: Daatasys first creates the automatic absence at the end of the seder, and hours later
    // the same row becomes "present" with the original (earlier) tap time. The row is the same, so the change must arrive here.
    src.attendance.push({ id: 'late1', bochur_id: B1, seder_id: S.chb, date: '2026-11-18', status: 'absent', created_at: '2026-11-18T14:00:00Z' });
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-18'")).rows[0].status, 'absent');
    Object.assign(src.attendance.at(-1), { status: 'present', marked_at: '2026-11-18T12:40:00Z', updated_at: '2026-11-19T14:05:00Z' });
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-18'")).rows[0].status, 'present', 'a late upload replaces the automatic absence');
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM attendance_events WHERE on_date = '2026-11-18'")).rows[0].n, 2, 'a repeated run adds nothing');

    // Launch import: Daatasys decides every slot, also over a later mark made here during the trial period
    src.attendance.push({ id: 'launch1', bochur_id: B1, seder_id: S.chb, date: '2026-11-17', status: 'absent', created_at: '2026-11-17T12:00:00Z' });
    await importFromDaata(db, live);
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-17'")).rows[0].status, 'present', 'a regular run keeps the later mark made here');
    await importFromDaata(db, live, { authoritative: true });
    assert.equal((await db.query("SELECT status FROM attendance_marks WHERE on_date = '2026-11-17'")).rows[0].status, 'absent', 'the launch import follows Daatasys');
  } finally { await db.close(); }
});

test('הסנכרון השוטף: כל ריצה נרשמת, ריצה אחת בכל רגע, וכישלון מתועד ברשימת התקלות', async () => {
  const db = await openMemoryDb();
  try {
    let fail = false;
    const flaky = { readAll: async t => { if (fail) throw new Error('Daatasys bochurim: HTTP 502'); return structuredClone(fake[t] ?? []); } };
    const sync = createDaataSync({ db, reader: flaky, log: () => {} });
    const [a, b] = await Promise.all([sync.runOnce('recent'), sync.runOnce('recent')]);
    assert.equal(a, b, 'שתי בקשות במקביל חולקות את אותה ריצה');
    let status = await sync.status();
    assert.equal(status.runs.length, 1);
    assert.equal(status.runs[0].ok, true);
    assert.ok(status.lastOk);
    fail = true;
    await assert.rejects(sync.runOnce('recent'), /502/);
    status = await sync.status();
    assert.equal(status.runs[0].ok, false);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'sync'")).rows[0].n, 1);
    fail = false;
    await sync.runOnce('daily');                                   // אחרי כישלון הנעילה משתחררת, והריצה הבאה מצליחה
    assert.equal((await sync.status()).runs[0].ok, true);
  } finally { await db.close(); }
});

test('scheduled launch import: runs once at its time even with the regular sync off, never after its deadline', async () => {
  const db = await openMemoryDb();
  try {
    const reader = { readAll: async t => structuredClone(fake[t] ?? []) };
    const sync = createDaataSync({ db, reader, log: () => {} });
    const set = v => db.query("INSERT INTO settings (key, value) VALUES ('daata_launch', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(v)]);
    const plan = async () => (await db.query("SELECT value FROM settings WHERE key = 'daata_launch'")).rows[0]?.value;
    const iso = ms => new Date(Date.now() + ms).toISOString();
    // not yet
    await set({ at: iso(60_000), notAfter: iso(3_600_000) });
    await sync.tick();
    assert.equal((await plan()).state, undefined);
    // its time: runs as 'launch', once
    await set({ at: iso(-60_000), notAfter: iso(3_600_000) });
    await sync.tick();
    assert.equal((await plan()).state, 'done');
    const runs = (await db.query("SELECT mode, ok FROM sync_runs ORDER BY id")).rows;
    assert.deepEqual(runs.map(r => [r.mode, r.ok]), [['launch', true]]);
    await sync.tick();
    assert.equal((await db.query("SELECT count(*)::int AS n FROM sync_runs WHERE mode = 'launch'")).rows[0].n, 1, 'never twice');
    assert.match((await db.query("SELECT summary FROM faults WHERE kind = 'sync' AND severity = 'info'")).rows[0].summary, /ייבוא ההשקה מדעתא הושלם/);
    // past its deadline: does not run, records a fault instead
    await set({ at: iso(-7_200_000), notAfter: iso(-3_600_000) });
    await sync.tick();
    assert.equal((await plan()).state, 'missed');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM sync_runs WHERE mode = 'launch'")).rows[0].n, 1);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'sync' AND severity = 'error'")).rows[0].n, 1);
  } finally { await db.close(); }
});


test('after the launch: only one final import of today (marks only), then Daatasys is locked for good', async () => {
  const db = await openMemoryDb();
  try {
    const reader = { readAll: async t => structuredClone(fake[t] ?? []) };
    const sync = createDaataSync({ db, reader, log: () => {} });
    await sync.runOnce('launch', { by: 'test' });
    await db.query("INSERT INTO settings (key, value) VALUES ('daata_launch', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ state: 'done' })]);
    // a regular sync is refused; the final one runs once, then is refused too
    await assert.rejects(sync.runOnce('recent'), /הייבוא מדעתא הסתיים/);
    const counts = await sync.runOnce('final', { by: 'test' });
    assert.ok(counts && !counts.skipped);
    assert.equal(counts.changed.students, 0, 'students are not touched');
    assert.equal(counts.changed.approvals, 0, 'approvals are not touched');
    assert.equal((await sync.status()).final.state, 'done');
    await assert.rejects(sync.runOnce('final'), /הייבוא הסופי מדעתא כבר נעשה/);
    await assert.rejects(sync.runOnce('launch'), /הייבוא מדעתא הסתיים/);
  } finally { await db.close(); }
});
