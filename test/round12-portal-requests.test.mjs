// סבב 12, עריכת פרטים מהאזור האישי (src/portal-profile.mjs): התיקונים של סבב 2. (סבב 22: הבקשות לאישור הוסרו, ואיתן הבדיקות שלהן;
// מה שנשאר מהן נבדק ב־test/round22-no-requests.test.mjs.)
// כל בדיקה נכשלת על הקוד שלפני התיקונים ועוברת אחריהם. המודולים נקראים ישירות, בלי שרת, עם לוח שבתות מדומה,
// כך שהתוצאה לא תלויה ביום שבו הבדיקה רצה. הנתונים מומצאים (seedDemo); שום דבר לא נשלח באמת.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { demoTransports } from '../src/server.mjs';
import { hashPassword } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { allowedStudent } from '../src/portal-core.mjs';
import * as P from '../src/portal-profile.mjs';

const P1 = 'parent1@example.test';          // אבי s002 (קבוצת ארשינוב)
const P3 = 'parent3@example.test';          // אבי s004 (קבוצת פרידמן); לתלמיד עצמו המייל student3@example.test
const S4 = 'student3@example.test';
const MASHGIACH = 'mashgiach@example.test';
const HANHALA = 'hanhala@school.example';

/** קובץ JPEG קטן ותקין, ברוחב ובגובה הנתונים (רק הכותרת: מספיק כדי לקרוא את המידות) */
const jpeg = (w, h, tag = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, tag, 0xff, 0xd9]);
const dataUrl = bytes => `data:image/jpeg;base64,${bytes.toString('base64')}`;

const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
const merge = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, isObject(a[k]) && isObject(b[k]) ? merge(a[k], b[k]) : k in b ? b[k] : a[k]]));
/** מה שהבדיקות כאן צריכות פתוח, גם כשברירות המחדל של המפעל סגורות (כניסת תלמיד בסמס) */
const BASE_SETTINGS = { open: 'open', login: { sms: true } };

/**
 * עולם קטן: 30 תלמידים, האזור האישי פתוח, ומשגיח לשתי הקבוצות (מייל וטלפון).
 * cal.resting: האם עכשיו שבת או חג (לפי הבדיקה). failMail(to): מייל לכתובת הזו נכשל.
 * rules: כללי העריכה של סבב 4 (edit.signinWaits, edit.allowShared, edit.clearsWait), מוזרקים להגדרות של מי שעורך,
 * כדי שהבדיקה לא תחכה לשמירה שלהם במסך האדמין. אפשר לשנות אותם באמצע בדיקה (t.rules.clearsWait = 'none').
 */
async function world({ settings = {}, mashgiach = true, rules = {} } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify(merge(BASE_SETTINGS, settings))]);
  if (mashgiach) {
    await db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ('u-mashgiach', 'הרב משגיח לדוגמה', $2, 'mashgiach', $1, '+19295550190')", [await hashPassword('demo-mashgiach-pass'), MASHGIACH]);
    await db.query("INSERT INTO user_scopes VALUES ('u-mashgiach', 'group', 'friedman'), ('u-mashgiach', 'group', 'arshinov')");
    await db.query("UPDATE users SET scope_all = false WHERE id = 'u-mashgiach'");
  }
  const transports = demoTransports();
  const fails = { mail: () => false };
  const realEmail = transports.email;
  transports.email = async (to, ...rest) => { if (fails.mail(to)) throw new Error('simulated mail failure'); return realEmail(to, ...rest); };
  const cal = { resting: false };
  const calendar = { restAt: () => cal.resting, nextAllowed: () => new Date(Date.now() + 3_600_000) };
  const profile = P.portalProfile({ db, transports, calendar });
  // מייל, או טלפון של תלמיד שנכנס בקוד בסמס (ספרות בלבד)
  const viewer = (value, kind = String(value).includes('@') ? 'email' : 'phone') => ({ kind, value, role: 'family' });
  const editRules = { ...rules };
  const access = async (value, id) => { const a = await allowedStudent(db, viewer(value), id); return { ...a, settings: merge(a.settings, { edit: editRules }) }; };
  const save = async (value, id, body) => profile.save(await access(value, id), viewer(value), body);
  const mails = to => transports.log.filter(m => m.channel === 'email' && m.to === to);
  const faults = async like => (await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'portal' AND summary LIKE $1", [`%${like}%`])).rows[0].n;
  return { db, transports, fails, cal, profile, viewer, access, save, mails, faults, rules: editRules,
    // ההודעה על שינוי מייל יוצאת ברקע (בלי לחכות לה): ממתינים לה לפני שסוגרים את המסד
    admin: () => loadPrincipal(db, 'u-admin'), close: async () => { await pause(150); await db.close(); } };
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** ממתין (עד שתי שניות) שתנאי יתקיים: להודעות שיוצאות ברקע */
async function until(check) {
  for (let i = 0; i < 80 && !(await check()); i++) await pause(25);
  return check();
}

// ===================== מה שההגדרות סוגרות =====================

test('B55: הפרטים כבויים: אין עריכה; התמונה מוסתרת: אין העלאה', async () => {
  const u = await world();
  try {
    const access = await u.access(P1, 's002');
    const off = part => ({ ...access.settings, show: { ...access.settings.show, [part]: false } });
    assert.deepEqual(P.editableFor(access, off('details'), {}).fields, []);
    const noPhoto = P.editableFor(access, off('photo'), {});
    assert.deepEqual([noPhoto.photo, noPhoto.fields.length > 0], [false, true]);
    const out = await u.profile.save({ ...access, settings: off('photo') }, u.viewer(P1), { photo: dataUrl(jpeg(16, 16)) });
    assert.equal(out.status, 'none');
    assert.match(out.rejected[0].reason, /סגורה/);
    assert.equal((await u.db.query("SELECT count(*)::int AS n FROM student_photos WHERE student_id = 's002'")).rows[0].n, 0);
  } finally { await u.close(); }
});

// ===================== עריכת פרטים =====================

test('B14: אישור של עריכה כשהכרטיס השתנה מאז: 409 עם שני הערכים; אישור בכל זאת שומר את הערך האמיתי, ו"שחזור" מחזיר אותו', async () => {
  const t = await world();
  try {
    const NEW = 'new-father@example.test', STAFF = 'staff-fixed@example.test';
    // round 21: the portal itself only adds, at once; an edit imported from the old portal still waits for the staff
    const pend = await t.profile.addLegacyEdit({ studentId: 's002', changes: { fatherEmail: NEW } });
    assert.ok(pend.editId);
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s002'", [STAFF]);       // הצוות תיקן בינתיים בכרטיס
    const me = await t.admin();
    await assert.rejects(t.profile.approve(me, pend.editId), e => e.status === 409 && e.message === 'הפרט שונה בכרטיס מאז. לאשר בכל זאת?'
      && e.conflicts?.length === 1 && e.conflicts[0].field === 'fatherEmail' && e.conflicts[0].from === P1 && e.conflicts[0].current === STAFF && e.conflicts[0].to === NEW);
    assert.equal((await t.db.query("SELECT father_email FROM families WHERE id = 'fam-s002'")).rows[0].father_email, STAFF, 'בלי force שום דבר לא נכתב');
    await t.profile.approve(me, pend.editId, { force: true });
    assert.equal((await t.db.query("SELECT father_email FROM families WHERE id = 'fam-s002'")).rows[0].father_email, NEW);
    assert.equal((await t.db.query('SELECT changes FROM portal_edits WHERE id = $1', [pend.editId])).rows[0].changes.fatherEmail.from, STAFF);
    assert.ok(await until(() => t.mails(STAFF).some(m => /עודכנה כתובת מייל/.test(m.text))), 'הכתובת שבאמת איבדה את הגישה מקבלת הודעה');
    await t.profile.revert(me, pend.editId);
    assert.equal((await t.db.query("SELECT father_email FROM families WHERE id = 'fam-s002'")).rows[0].father_email, STAFF, 'השחזור מחזיר את הערך של הצוות');
  } finally { await t.close(); }
});

test('B15, B61: שחזור לא דורס תמונה חדשה יותר; קובץ שאינו תמונה נדחה; תמונה גדולה מדי נדחית; תמונה קטנה נשמרת', async () => {
  const t = await world();
  try {
    const me = await t.admin();
    // 33 בתים: תחילת JPEG ואחריה HTML
    await assert.rejects(t.save(P3, 's004', { photo: dataUrl(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from('<html><script>x</script></html>')])) }), e => e.status === 400 && /לא תקין/.test(e.message));
    await assert.rejects(t.save(P3, 's004', { photo: dataUrl(jpeg(5000, 10)) }), e => e.status === 400 && /גדולה מדי/.test(e.message));
    const first = await t.save(P3, 's004', { photo: dataUrl(jpeg(300, 400)), thumb: dataUrl(jpeg(150, 200)) });
    assert.equal(first.photo, 'applied');
    const stored = (await t.db.query("SELECT bytes, thumb FROM student_photos WHERE student_id = 's004'")).rows[0];
    assert.ok(stored.thumb && Buffer.from(stored.thumb).equals(jpeg(150, 200)), 'התמונה הקטנה נשמרה לרשימות');
    // הצוות העלה אחר כך תמונה חדשה במערכת הרישום; שחזור של העריכה הישנה משאיר אותה
    const staffPhoto = jpeg(640, 480, 9);
    await t.db.query("UPDATE student_photos SET bytes = $1, thumb = NULL WHERE student_id = 's004'", [staffPhoto]);
    const rev = await t.profile.revert(me, first.editId);
    assert.deepEqual([rev.photo, rev.skipped], [false, ['תמונה']]);
    assert.ok(Buffer.from((await t.db.query("SELECT bytes FROM student_photos WHERE student_id = 's004'")).rows[0].bytes).equals(staffPhoto));
  } finally { await t.close(); }
});

test('B9 (round 22): a photo only when there is none; up to five uploads a day for an address; the file of a restored edit is cleared after 30 days', async () => {
  const t = await world({ settings: { edit: { photo: 'review' } } });          // a setting saved before round 22: it changes nothing
  try {
    const me = await t.admin();
    const first = await t.save(P3, 's004', { photo: dataUrl(jpeg(100, 100, 1)) });
    assert.equal(first.photo, 'applied');
    const replace = await t.save(P3, 's004', { photo: dataUrl(jpeg(100, 100, 2)) });
    assert.deepEqual([replace.status, replace.photo, replace.rejected.map(r => [r.field, r.contactEmail])], ['none', null, [['photo', HANHALA]]], 'a parent does not replace a photo that is there');
    // the staff restores each upload (the card has no photo again), so the parent may upload again: five a day
    await t.profile.revert(me, first.editId);
    for (let i = 3; i <= 6; i++) {
      const out = await t.save(P3, 's004', { photo: dataUrl(jpeg(100, 100, i)) });
      assert.equal(out.photo, 'applied');
      await t.profile.revert(me, out.editId);
    }
    const sixth = await t.save(P3, 's004', { photo: dataUrl(jpeg(100, 100, 7)) });
    assert.deepEqual([sixth.status, sixth.photo], ['none', null]);
    assert.match(sixth.rejected[0].reason, /עד 5 תמונות ביום/);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM portal_edits WHERE student_id = 's004' AND status = 'pending'")).rows[0].n, 0, 'nothing waits');
    // an edit restored more than 30 days ago: its file is cleared, the edit stays
    await t.db.query("UPDATE portal_edits SET decided_at = now() - interval '31 days' WHERE id = $1", [first.editId]);
    assert.equal((await t.profile.cleanup()).cleared, 1);
    assert.equal((await t.db.query('SELECT photo FROM portal_edits WHERE id = $1', [first.editId])).rows[0].photo, null);
  } finally { await t.close(); }
});

test('B19 (round 21, 22): a photo that still waits from before: one mail to the hanhala mailbox, once; on Shabbat it goes out after Shabbat', async () => {
  const t = await world({ settings: { edit: { photo: 'review' } } });
  try {
    await t.db.query("INSERT INTO student_photos (student_id, mime, bytes) VALUES ('s002', 'image/jpeg', $1)", [jpeg(40, 40)]);
    t.cal.resting = true;
    // round 22: the portal makes no waiting edit any more (replacing a photo is refused); one made before is still reported
    const pend = await t.save(P1, 's002', { photo: dataUrl(jpeg(120, 160)) });
    assert.deepEqual([pend.status, pend.photo, pend.rejected.map(r => r.field)], ['none', null, ['photo']], 'a photo that is there is not replaced, also under the old review setting');
    await t.db.query("INSERT INTO portal_edits (student_id, family_id, viewer, viewer_kind, relation, changes, status, flags, photo_mime, photo) VALUES ('s002', 'fam-s002', $1, 'email', 'parent', '{}', 'pending', '{photo}', 'image/jpeg', $2)", [P1, jpeg(120, 160)]);
    await P.announceWaitingEdits({ db: t.db, transports: t.transports, resting: () => t.cal.resting });
    assert.equal(t.mails('hanhala@school.example').length, 0, 'not on Shabbat');
    t.cal.resting = false;
    await P.announceWaitingEdits({ db: t.db, transports: t.transports, resting: () => t.cal.resting });
    const sent = t.mails('hanhala@school.example');
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /\/portal\/edits/);
    await P.announceWaitingEdits({ db: t.db, transports: t.transports, resting: () => t.cal.resting });
    assert.equal(t.mails('hanhala@school.example').length, 1, 'not twice');
  } finally { await t.close(); }
});

test('B28: עריכה מהאזור האישי הישן נכנסת כעריכה שממתינה לאישור, בלי מייל, ופעם אחת בלבד', async () => {
  const t = await world();
  try {
    const out = await t.profile.addLegacyEdit({ studentId: 's002', changes: { studentEmail: 'old-student@example.test', fatherPhone: '718-555-0000', city: 'עיר <b>', nothing: 'x' }, reviewed: false });
    assert.ok(out.editId);
    assert.deepEqual(out.fields.sort(), ['email', 'fatherPhone']);
    assert.deepEqual(out.rejected.map(r => r.field), ['city']);
    const row = (await t.profile.list({ status: 'pending' })).find(e => e.id === out.editId);
    assert.deepEqual([row.relationLabel, row.flags], [P.LEGACY_VIEWER, ['legacy', 'legacy-unreviewed']]);
    assert.equal(t.mails(HANHALA).length, 0, 'הייבוא לא שולח מייל על כל עריכה');
    assert.equal((await t.profile.addLegacyEdit({ studentId: 's002', changes: { studentEmail: 'old-student@example.test' } })).editId, null, 'אותה עריכה לא נכנסת פעמיים');
    // הצוות מאשר אותה כמו כל עריכה
    await t.profile.approve(await t.admin(), out.editId);
    assert.equal((await t.db.query("SELECT email FROM students WHERE id = 's002'")).rows[0].email, 'old-student@example.test');
  } finally { await t.close(); }
});

test('B60 (round 21): a father of two adds his phone in one card: it is added in the other card too, where it was empty; the restore takes both back', async () => {
  const t = await world();
  try {
    await t.db.query("UPDATE families SET father_phone = NULL WHERE id IN ('fam-s002', 'fam-s004')");
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s004'", [P1]);
    const me = await t.admin();
    const fam = async () => (await t.db.query("SELECT id, father_phone FROM families WHERE id IN ('fam-s002', 'fam-s004') ORDER BY id")).rows;
    const ok = await t.save(P1, 's002', { changes: { fatherPhone: '718-555-0123' } });
    assert.equal(ok.status, 'applied');
    assert.deepEqual((await fam()).map(f => f.father_phone), ['+17185550123', '+17185550123']);
    await t.profile.revert(me, ok.editId);
    assert.deepEqual((await fam()).map(f => f.father_phone), [null, null]);
    // a card where the father's phone is already there is not touched
    await t.db.query("UPDATE families SET father_phone = '+17185559999' WHERE id = 'fam-s004'");
    await t.save(P1, 's002', { changes: { fatherPhone: '718-555-0123' } });
    assert.deepEqual((await fam()).map(f => f.father_phone), ['+17185550123', '+17185559999']);
  } finally { await t.close(); }
});

test('B62, B63 (round 21): a filled field is not changed; what does not look real is refused (nothing waits); a good field is saved beside a refused one', async () => {
  const t = await world();
  try {
    await t.db.query("UPDATE students SET first_name_en = 'Menachem', last_name_en = NULL WHERE id = 's002'");
    await t.db.query("UPDATE families SET city = NULL WHERE id = 'fam-s002'");
    const en = await t.save(P1, 's002', { changes: { firstNameEn: 'Stupid' } });
    assert.deepEqual([en.status, en.rejected.map(r => r.field)], ['none', ['firstNameEn']], 'the English name is there: not changed');
    const odd = await t.save(P1, 's002', { changes: { birthDate: '1900-01-01', city: { a: 1 }, postalCode: '!!!', lastNameEn: 'aaaaaaa' } });
    assert.deepEqual(odd.rejected.map(r => r.field).sort(), ['birthDate', 'city', 'lastNameEn', 'postalCode']);
    assert.equal(odd.status, 'none');
    const kid = await t.save(S4, 's004', { changes: { firstNameEn: 'aaaaaaa' } });
    assert.equal(kid.status, 'none');
    // the father's e-mail (filled) is refused, the city (empty) is saved at once; nothing waits
    const both = await t.save(P1, 's002', { changes: { fatherEmail: 'new-father@example.test', city: 'מונסי' } });
    assert.deepEqual([both.status, both.applied, both.rejected.map(r => r.field)], ['applied', ['city'], ['fatherEmail']]);
    assert.deepEqual((await t.db.query("SELECT father_email, city FROM families WHERE id = 'fam-s002'")).rows[0], { father_email: P1, city: 'מונסי' });
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM portal_edits WHERE student_id = 's002' AND status = 'pending'")).rows[0].n, 0);
  } finally { await t.close(); }
});

test('B92, B69 ג, B47: הרשימות של הצוות מסוננות לפי ההיקף לפני ההגבלה; אין מחיקה דרך האתר; תלמיד שנמחק: עברית', async () => {
  const t = await world();
  try {
    await t.db.query("UPDATE families SET city = NULL WHERE id IN ('fam-s002', 'fam-s004')");
    await t.save(P1, 's002', { changes: { city: 'ברוקלין' } });
    await t.save(P3, 's004', { changes: { city: 'מונסי' } });
    const edits = await t.profile.list({ studentIds: ['s002'], limit: 1 });
    assert.deepEqual(edits.map(e => e.studentId), ['s002'], 'השורה של s004 חדשה יותר, ובכל זאת לא תופסת את המקום');
    assert.deepEqual((await t.profile.list({ studentIds: ['s002', 's004'], beforeId: edits[0].id + 1, limit: 5 })).map(e => e.studentId), ['s002']);

    // round 21: no deleting through the site (the father's name stays)
    assert.deepEqual((await t.save(P1, 's002', { changes: { father: '' } })).rejected.map(r => r.field), ['father']);

    const access = await t.access(P1, 's002');
    await t.db.query("UPDATE students SET deleted_at = now() WHERE id = 's002'");
    await assert.rejects(t.profile.save(access, t.viewer(P1), { changes: { city: 'לוד' } }), e => e.status === 404 && e.message === 'התלמיד לא נמצא');
  } finally { await t.close(); }
});

// ===================== סבב 3: ההחלטות של המנהל (Q1) =====================

// s002: הטלפון שלו 9295551001 (נכנס בקוד בסמס), אין לו מייל, ולאמא שלו אין מייל
const S2_PHONE = '9295551001';

// סבב 4: מה שסבב 3 בנה נשאר, אבל רק כשהאדמין בוחר בו (edit.signinWaits, edit.allowShared כבוי, edit.photo review, edit.clearsWait all)

test('Q1 (B61, round 21, 22): with an old edit.photo review saved, a photo from a student is still saved at once; the dialog knows; deletions are refused', async () => {
  const t = await world({ settings: { edit: { photo: 'review' } } });
  try {
    const kid = await t.save(S2_PHONE, 's002', { photo: dataUrl(jpeg(120, 160)) });
    assert.deepEqual([kid.status, kid.photo, kid.flags], ['applied', 'applied', []]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM student_photos WHERE student_id = 's002'")).rows[0].n, 1);
    // a parent's first photo is saved at once too
    assert.equal((await t.save(P3, 's004', { photo: dataUrl(jpeg(120, 160)) })).photo, 'applied');
    // no deletion through the site
    await t.db.query("UPDATE families SET city = 'ברוקלין', father_occupation = 'מלמד' WHERE id = 'fam-s002'");
    for (const key of ['fatherPhone', 'city', 'mother', 'fatherOccupation']) {
      const out = await t.save(P1, 's002', { changes: { [key]: '' } });
      assert.deepEqual([out.status, out.rejected.map(r => r.field)], ['none', [key]], key);
    }
    // what the dialog is told
    const parent = await t.access(P1, 's002');
    const forParent = P.editableFor(parent, parent.settings, { student: { photoVersion: 1 }, families: [{}] });
    assert.deepEqual([forParent.mode, forParent.waits.fields, forParent.waits.clears, forParent.waits.photo, forParent.photo], ['add', [], [], false, false], 'round 22: no photo button where there is a photo');
    const student = await t.access(S2_PHONE, 's002');
    assert.deepEqual(P.editableFor(student, student.settings, { student: { phone: S2_PHONE } }).waits.fields, []);
  } finally { await t.close(); }
});

// ===================== סבב 4: התיקונים של המנהל (R1, R2, R3), עם ברירות המחדל שלו =====================

test('R1 (round 21): what is added opens access at once; an address shared by two students is allowed; a filled one is not changed', async () => {
  const t = await world({ settings: { edit: { photo: 'auto' } } });
  try {
    const MOTHER = 'mother-new@example.test';
    // the student (in by text) adds his e-mail, which is also another student's (two friends): saved at once, and it opens
    const own = await t.save(S2_PHONE, 's002', { changes: { email: S4, phoneAlt: '347-555-0177' } });
    assert.deepEqual([own.status, own.applied.sort(), own.rejected], ['applied', ['email', 'phoneAlt'], []]);
    assert.equal((await t.access(S4, 's002')).id, 's002');
    // a parent adds the mother's e-mail: saved at once, and the mother is in now
    const mom = await t.save(P1, 's002', { changes: { motherEmail: MOTHER } });
    assert.deepEqual([mom.status, mom.flags], ['applied', []]);
    assert.equal((await t.access(MOTHER, 's002')).id, 's002');
    // what the dialog is told: only adding, nothing waits
    const parent = await t.access(P1, 's002');
    const edit = P.editableFor(parent, parent.settings, { student: { photoVersion: 1, phone: { value: S2_PHONE } }, families: [{ fatherEmail: P1, motherEmail: MOTHER }] });
    assert.equal(edit.mode, 'add');
    assert.ok(!edit.fields.includes('phone') && !edit.fields.includes('fatherEmail') && !edit.fields.includes('motherEmail'), 'filled fields have no pencil');
    assert.deepEqual(edit.waits, { fields: [], changes: [], clears: [], clearsAtOnce: null, photo: false });
    // the student's phone and the father's e-mail are there: not changed
    assert.equal((await t.save(P1, 's002', { changes: { phone: '929-555-7777' } })).status, 'none');
    assert.equal((await t.save(P1, 's002', { changes: { fatherEmail: 'new-father@example.test' } })).status, 'none');
    await assert.rejects(t.access('9295557777', 's002'), e => e.status === 404);
  } finally { await t.close(); }
});

test('R2 (round 21): a student\'s photo is saved at once and can be restored; no deletion through the site', async () => {
  const t = await world({ settings: { edit: { photo: 'auto' } } });
  try {
    const kid = await t.save(S2_PHONE, 's002', { photo: dataUrl(jpeg(120, 160)) });
    assert.deepEqual([kid.status, kid.photo], ['applied', 'applied']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM student_photos WHERE student_id = 's002'")).rows[0].n, 1);
    assert.ok(kid.editId, 'recorded as an edit, so it can be restored');
    await t.db.query("UPDATE families SET city = 'ברוקלין', father_occupation = 'מלמד' WHERE id = 'fam-s002'");
    const clear = changes => t.save(P1, 's002', { changes });
    for (const changes of [{ fatherPhone: '' }, { city: '' }, { mother: '' }, { fatherOccupation: '', motherPhone: '' }]) {
      const out = await clear(changes);
      assert.equal(out.status, 'none', JSON.stringify(changes));
    }
    assert.deepEqual((await t.db.query("SELECT city, father_occupation FROM families WHERE id = 'fam-s002'")).rows[0], { city: 'ברוקלין', father_occupation: 'מלמד' });
  } finally { await t.close(); }
});

test('R3: פרט שאסור לערוך: "לעדכון פרטי הקשר נא לפנות במייל" (אותו משפט בכל מקום, 2026-11-23), והכתובת בנפרד כדי שהעמוד יקשר אליה', async () => {
  const t = await world({ settings: { edit: { photo: 'auto' } } });
  try {
    const locked = { reason: 'לעדכון פרטי הקשר נא לפנות במייל hanhala@school.example', contactEmail: 'hanhala@school.example' };
    assert.deepEqual(P.LOCKED, { message: locked.reason, contactEmail: locked.contactEmail });
    assert.equal(P.STUDENT_LOCKED, locked.reason, 'edit.lockedText: the same sentence');
    // תלמיד (s004 עם מייל ופלאפון): פרט של ההורים, שינוי של פרט קיים, ומחיקה
    const out = await t.save(S4, 's004', { changes: { father: 'שם אחר', phone: '9295559999', email: '' } });
    assert.equal(out.status, 'none');
    assert.deepEqual(out.rejected.map(r => [r.field, r.reason, r.contactEmail]).sort(), [['email', locked.reason, locked.contactEmail], ['father', locked.reason, locked.contactEmail], ['phone', locked.reason, locked.contactEmail]]);
    // תלמיד שכבר יש לו תמונה
    await t.save(S4, 's004', { photo: dataUrl(jpeg(100, 100)) });
    const again = await t.save(S4, 's004', { photo: dataUrl(jpeg(100, 100, 2)) });
    assert.deepEqual(again.rejected.map(r => [r.field, r.reason, r.contactEmail]), [['photo', locked.reason, locked.contactEmail]]);
  } finally { await t.close(); }
});

