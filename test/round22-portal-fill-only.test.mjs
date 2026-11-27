// Round 22 (the web manager's task 3): editing details from the portal is a fixed rule, with no switch on any screen.
// Parents and students only fill in what is missing, and it is saved at once; no change of a detail that is there, no deletion;
// a photo only when the student has none (also for a parent). A setting saved before (edit.parents false, edit.students false,
// edit.photo review, signinWaits...) changes nothing. Old edits that still wait can still be decided. Invented data (seedDemo).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { allowedStudent } from '../src/portal-core.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { cleanPortalSettings, savePortalSettings, FIXED_SETTINGS } from '../src/portal-settings.mjs';
import * as P from '../src/portal-profile.mjs';
import { portalMcpTools, portalAiTools } from '../src/portal-tools.mjs';
import { portalModule } from '../src/portal-admin.mjs';

const P1 = 'parent1@example.test';          // the father of s002 (no e-mail of his own; his phone 9295551001)
const P3 = 'parent3@example.test';          // the father of s004
const S4 = 'student3@example.test';         // s004 himself (he has a phone and an e-mail, no birth date)
const S2_PHONE = '9295551001';              // s002 himself, in by a code by text
const HANHALA = 'hanhala@school.example';
/** the settings a portal on the live site may still hold from before round 22 */
const OLD_EDIT = { parents: false, students: false, photo: 'review', signinWaits: true, allowShared: false, clearsWait: 'all' };
/** a small valid JPEG of the given size (only the header: enough to read the size) */
const jpeg = (w, h, tag = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, tag, 0xff, 0xd9]);
const dataUrl = bytes => `data:image/jpeg;base64,${bytes.toString('base64')}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A small world: 30 students, the portal open, and the settings saved as given (raw, as on the live site).
 * inject: settings put straight into what the profile module gets (as if a reader skipped cleanPortalSettings).
 * dbFor: wraps the database the profile module uses (to change a row between the check and the save).
 */
async function world({ edit = {}, inject = null, dbFor = db => db } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true }, edit })]);
  const transports = demoTransports();
  const calendar = { restAt: () => false, nextAllowed: () => new Date(Date.now() + 3_600_000) };
  const profile = P.portalProfile({ db: dbFor(db), transports, calendar });
  const viewer = value => ({ kind: String(value).includes('@') ? 'email' : 'phone', value, role: 'family' });
  const access = async (value, id) => {
    const a = await allowedStudent(db, viewer(value), id);
    return inject ? { ...a, settings: { ...a.settings, edit: { ...a.settings.edit, ...inject } } } : a;
  };
  const save = async (value, id, body) => profile.save(await access(value, id), viewer(value), body);
  // a staff member in the portal (his e-mail, as a user of the system)
  const staffViewer = value => ({ kind: 'email', value, role: 'staff' });
  const staffAccess = (value, id) => allowedStudent(db, staffViewer(value), id);
  const staffSave = async (value, id, body) => profile.save(await staffAccess(value, id), staffViewer(value), body);
  const count = async (sql, params = []) => (await db.query(sql, params)).rows[0].n;
  const pending = () => count("SELECT count(*)::int AS n FROM portal_edits WHERE status = 'pending'");
  return { db, transports, profile, viewer, access, save, staffAccess, staffSave, count, pending, admin: () => loadPrincipal(db, 'u-admin'),
    // the mail about a new address goes out in the background: wait for it before closing the database
    close: async () => { await pause(150); await db.close(); } };
}

test('a student and a parent fill in what is missing: saved at once, recorded with the previous value, nothing waits', async () => {
  const t = await world();
  try {
    // the student (s004, no birth date): his own missing detail
    const kid = await t.save(S4, 's004', { changes: { birthDate: '2006-03-04' } });
    assert.deepEqual([kid.status, kid.applied, kid.pending, kid.flags, kid.rejected], ['applied', ['birthDate'], [], [], []]);
    assert.equal((await t.db.query("SELECT birth_date::text AS b FROM students WHERE id = 's004'")).rows[0].b, '2006-03-04');
    // the parent (s002): a detail of his family that is missing
    await t.db.query("UPDATE families SET city = NULL, mother_email = NULL WHERE id = 'fam-s002'");
    const dad = await t.save(P1, 's002', { changes: { city: 'ברוקלין', motherEmail: 'mother-new@example.test' } });
    assert.deepEqual([dad.status, dad.applied.sort(), dad.pending, dad.flags], ['applied', ['city', 'motherEmail'], [], []]);
    assert.deepEqual((await t.db.query("SELECT city, mother_email FROM families WHERE id = 'fam-s002'")).rows[0], { city: 'ברוקלין', mother_email: 'mother-new@example.test' });
    assert.equal((await t.access('mother-new@example.test', 's002')).id, 's002', 'a new e-mail opens access at once');
    // recorded as applied, with the previous value, so the staff can restore it
    const row = (await t.db.query('SELECT status, changes FROM portal_edits WHERE id = $1', [dad.editId])).rows[0];
    assert.equal(row.status, 'applied');
    assert.deepEqual(row.changes.city, { from: null, to: 'ברוקלין' });
    assert.equal(await t.pending(), 0, 'no waiting edit');
    const back = await t.profile.revert(await t.admin(), dad.editId);
    assert.ok(back.restored.includes('עיר'));
    assert.equal((await t.db.query("SELECT city FROM families WHERE id = 'fam-s002'")).rows[0].city, null);
  } finally { await t.close(); }
});

test('changing a detail that is there is refused, for a student and for a parent; the same value again is no change', async () => {
  const t = await world();
  try {
    const kid = await t.save(S4, 's004', { changes: { phone: '9295559999', email: 'other@example.test' } });
    assert.equal(kid.status, 'none');
    assert.deepEqual(kid.rejected.map(r => [r.field, r.reason, r.contactEmail]).sort(), [['email', P.LOCKED.message, HANHALA], ['phone', P.LOCKED.message, HANHALA]]);
    const dad = await t.save(P1, 's002', { changes: { fatherEmail: 'new-father@example.test', mother: 'שם אחר' } });
    assert.deepEqual([dad.status, dad.rejected.map(r => r.field).sort()], ['none', ['fatherEmail', 'mother']]);
    assert.equal((await t.db.query("SELECT father_email FROM families WHERE id = 'fam-s002'")).rows[0].father_email, P1);
    const same = await t.save(P1, 's002', { changes: { fatherEmail: P1.toUpperCase() } });
    assert.deepEqual([same.status, same.rejected], ['none', []], 'the same address again: nothing to do, nothing refused');
    assert.equal(await t.count('SELECT count(*)::int AS n FROM portal_edits'), 0);
  } finally { await t.close(); }
});

test('deleting a detail is refused, for a student and for a parent', async () => {
  const t = await world();
  try {
    const kid = await t.save(S4, 's004', { changes: { email: '', phone: null } });
    assert.deepEqual([kid.status, kid.rejected.map(r => [r.field, r.contactEmail]).sort()], ['none', [['email', HANHALA], ['phone', HANHALA]]]);
    await t.db.query("UPDATE families SET city = 'ברוקלין' WHERE id = 'fam-s002'");
    for (const key of ['fatherPhone', 'city', 'mother', 'fatherEmail']) {
      const out = await t.save(P1, 's002', { changes: { [key]: '  ' } });
      assert.deepEqual([out.status, out.rejected.map(r => r.field)], ['none', [key]], key);
    }
    const fam = (await t.db.query("SELECT father_phone, city, mother_name, father_email FROM families WHERE id = 'fam-s002'")).rows[0];
    assert.ok(fam.father_phone && fam.mother_name && fam.city === 'ברוקלין' && fam.father_email === P1, 'nothing was deleted');
    // a field that is empty anyway: nothing to do (not refused)
    await t.db.query("UPDATE families SET postal_code = NULL WHERE id = 'fam-s002'");
    assert.deepEqual((await t.save(P1, 's002', { changes: { postalCode: '' } })).rejected, []);
  } finally { await t.close(); }
});

test('a photo when there is none is saved at once; replacing one is refused, for a student and for a parent', async () => {
  const t = await world();
  try {
    const kid = await t.save(S2_PHONE, 's002', { photo: dataUrl(jpeg(120, 160)) });
    assert.deepEqual([kid.status, kid.photo, kid.flags], ['applied', 'applied', []]);
    assert.equal(await t.count("SELECT count(*)::int AS n FROM student_photos WHERE student_id = 's002'"), 1);
    assert.ok(kid.editId, 'recorded, so it can be restored');
    // now the photo is there: the student does not replace it, and neither does his father
    const before = (await t.db.query("SELECT bytes FROM student_photos WHERE student_id = 's002'")).rows[0].bytes;
    for (const who of [S2_PHONE, P1]) {
      const out = await t.save(who, 's002', { photo: dataUrl(jpeg(200, 200, 7)) });
      assert.deepEqual([out.status, out.photo, out.rejected.map(r => [r.field, r.reason, r.contactEmail])], ['none', null, [['photo', P.LOCKED.message, HANHALA]]], who);
    }
    assert.ok(Buffer.from((await t.db.query("SELECT bytes FROM student_photos WHERE student_id = 's002'")).rows[0].bytes).equals(Buffer.from(before)), 'the photo stays');
    // a parent's first photo is saved at once too
    assert.equal((await t.save(P3, 's004', { photo: dataUrl(jpeg(120, 160)) })).photo, 'applied');
    assert.equal(await t.pending(), 0);
    // the dialog: no photo button where there is a photo, for a parent too; nothing waits
    const parent = await t.access(P1, 's002');
    const withPhoto = P.editableFor(parent, parent.settings, { student: { photoVersion: 1 }, families: [{}] });
    assert.deepEqual([withPhoto.mode, withPhoto.photo, withPhoto.waits], ['add', false, { fields: [], changes: [], clears: [], clearsAtOnce: null, photo: false }]);
    assert.equal(P.editableFor(parent, parent.settings, { student: { photoVersion: null }, families: [{}] }).photo, true);
    const student = await t.access(S2_PHONE, 's002');
    assert.equal(P.editableFor(student, student.settings, { student: { photoVersion: 1 } }).photo, false);
  } finally { await t.close(); }
});

test('an old saved setting (edit.parents / edit.students off, photo review, signinWaits, allowShared off, clearsWait all) changes nothing', async () => {
  // as read from the database (through cleanPortalSettings)
  const t = await world({ edit: OLD_EDIT });
  try {
    const kid = await t.access(S4, 's004');
    assert.deepEqual(kid.settings.edit, { ...kid.settings.edit, ...FIXED_SETTINGS.edit });
    assert.ok(P.editableFor(kid, kid.settings, { student: {} }).fields.includes('birthDate'), 'the student still fills in');
    assert.equal((await t.save(S4, 's004', { changes: { birthDate: '2006-03-04' } })).status, 'applied');
    await t.db.query("UPDATE families SET city = NULL WHERE id = 'fam-s002'");
    assert.equal((await t.save(P1, 's002', { changes: { city: 'מונסי' } })).status, 'applied', 'the parent still fills in');
    // a photo from a student, and an address that another student has: saved at once, nothing waits
    const photo = await t.save(S2_PHONE, 's002', { photo: dataUrl(jpeg(120, 160)) });
    assert.deepEqual([photo.status, photo.photo], ['applied', 'applied']);
    const shared = await t.save(S2_PHONE, 's002', { changes: { email: S4 } });
    assert.deepEqual([shared.status, shared.flags], ['applied', []]);
    assert.equal(await t.pending(), 0);
  } finally { await t.close(); }
  // and even when a reader hands the old values straight to the profile module, without cleanPortalSettings
  const u = await world({ inject: OLD_EDIT });
  try {
    const kid = await u.access(S4, 's004');
    assert.equal(kid.settings.edit.students, false, 'the injected value is there');
    assert.ok(P.editableFor(kid, kid.settings, { student: {} }).fields.length > 0);
    const out = await u.save(S4, 's004', { changes: { birthDate: '2006-03-04' }, photo: dataUrl(jpeg(100, 100)) });
    assert.deepEqual([out.status, out.photo, out.pending], ['applied', 'applied', []]);
    const replace = await u.save(P3, 's004', { photo: dataUrl(jpeg(100, 100, 3)) });
    assert.deepEqual(replace.rejected.map(r => r.field), ['photo'], 'photo review does not let a parent replace a photo');
    assert.equal(await u.pending(), 0);
  } finally { await u.close(); }
});

test('the fixed edit settings: read as fixed whatever is stored; saving another value is refused, the same value is accepted', async () => {
  assert.deepEqual(cleanPortalSettings({ edit: OLD_EDIT }).edit, { ...cleanPortalSettings({}).edit, ...FIXED_SETTINGS.edit });
  assert.deepEqual(pickEdit(cleanPortalSettings({ edit: OLD_EDIT }).edit), { parents: true, students: true, photo: 'auto', signinWaits: false, allowShared: true, clearsWait: 'none' });
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 5 });
    const me = await loadPrincipal(db, 'u-admin');
    for (const edit of [{ parents: false }, { students: false }, { photo: 'review' }, { photo: 'off' }]) {
      await assert.rejects(savePortalSettings(db, me, { edit }), e => e.status === 400 && /קבועה/.test(e.message), JSON.stringify(edit));
    }
    const ok = await savePortalSettings(db, me, { edit: { parents: true, students: true, photo: 'auto' } });
    assert.deepEqual(pickEdit(ok.edit), { parents: true, students: true, photo: 'auto', signinWaits: false, allowShared: true, clearsWait: 'none' });
  } finally { await db.close(); }
});
const pickEdit = e => ({ parents: e.parents, students: e.students, photo: e.photo, signinWaits: e.signinWaits, allowShared: e.allowShared, clearsWait: e.clearsWait });

test('a detail filled in meanwhile (between the check and the save) is not changed; nor is a photo saved meanwhile replaced', async () => {
  let sneak = null;
  // the database the profile module uses: just before the transaction, someone else fills the row in
  const t = await world({ dbFor: db => ({ ...db, tx: async fn => { if (sneak) await sneak(db); return db.tx(fn); } }) });
  try {
    await t.db.query("UPDATE families SET city = NULL, address = NULL WHERE id = 'fam-s002'");
    sneak = db => db.query("UPDATE families SET city = 'מונסי' WHERE id = 'fam-s002'");
    const out = await t.save(P1, 's002', { changes: { city: 'ברוקלין', address: '770 Eastern Pkwy' } });
    assert.deepEqual([out.status, out.applied, out.rejected.map(r => [r.field, r.contactEmail])], ['applied', ['address'], [['city', HANHALA]]]);
    assert.deepEqual((await t.db.query("SELECT city, address FROM families WHERE id = 'fam-s002'")).rows[0], { city: 'מונסי', address: '770 Eastern Pkwy' });
    // a photo: the staff saved one meanwhile
    const staffPhoto = jpeg(640, 480, 9);
    sneak = db => db.query("INSERT INTO student_photos (student_id, mime, bytes) VALUES ('s004', 'image/jpeg', $1)", [staffPhoto]);
    const pic = await t.save(P3, 's004', { photo: dataUrl(jpeg(100, 100)) });
    assert.deepEqual([pic.status, pic.photo, pic.rejected.map(r => r.field)], ['none', null, ['photo']]);
    assert.ok(Buffer.from((await t.db.query("SELECT bytes FROM student_photos WHERE student_id = 's004'")).rows[0].bytes).equals(staffPhoto));
    assert.equal(await t.count("SELECT count(*)::int AS n FROM portal_edits WHERE student_id = 's004'"), 0, 'nothing recorded');
  } finally { await t.close(); }
});

test('an old edit that still waits can still be approved or rejected (the tab stays for history and restoring)', async () => {
  const t = await world();
  try {
    const me = await t.admin();
    // made before round 22: a photo that waited for review, and a change of the city that waited
    const insert = (changes, photo = null) => t.db.query(`INSERT INTO portal_edits (student_id, family_id, viewer, viewer_kind, relation, changes, status, flags, photo_mime, photo)
      VALUES ('s002', 'fam-s002', $1, 'email', 'parent', $2, 'pending', $3, $4, $5) RETURNING id`, [P1, JSON.stringify(changes), photo ? ['photo'] : ['clear-detail'], photo ? 'image/jpeg' : null, photo]).then(r => Number(r.rows[0].id));
    const pic = await insert({}, jpeg(120, 160));
    const city = await insert({ city: { from: null, to: 'ברוקלין' } });
    await t.db.query("UPDATE families SET city = NULL WHERE id = 'fam-s002'");
    assert.deepEqual((await t.profile.list({ status: 'pending' })).map(e => e.id).sort(), [pic, city].sort());
    await t.profile.approve(me, pic);
    assert.equal(await t.count("SELECT count(*)::int AS n FROM student_photos WHERE student_id = 's002'"), 1);
    await t.profile.reject(me, city, 'לא נכון');
    assert.deepEqual((await t.db.query('SELECT id, status FROM portal_edits ORDER BY id')).rows.map(r => r.status), ['applied', 'rejected']);
    // and the approved photo can be restored
    assert.equal((await t.profile.revert(me, pic)).photo, true);
    assert.equal(await t.count("SELECT count(*)::int AS n FROM student_photos WHERE student_id = 's002'"), 0);
  } finally { await t.close(); }
});

test('the AI and MCP tools do not promise an edit switch, and the settings screen has none', async () => {
  const mcp = portalMcpTools();
  const settingsTool = mcp.find(x => x.name === 'portal_settings_save');
  assert.doesNotMatch(settingsTool.description, /edit: \{|auto\|review\|off|signinWaits|allowShared|clearsWait/);
  assert.match(settingsTool.description, /רק משלימים פרטים שחסרים/);
  assert.match(mcp.find(x => x.name === 'portal_edits_list').description, /נשמר מיד/);
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 5 });
    const admin = await loadPrincipal(db, 'u-admin');
    const mod = portalModule({ db, cipher: internalCipher('ab'.repeat(32)), transports: demoTransports() });
    const ai = portalAiTools({ me: admin, propose: () => ({ proposed: true }), routes: mod.routes });
    assert.doesNotMatch(ai.find(x => x.name === 'propose_portal_settings').description, /edit: \{|auto\|review\|off/);
    assert.match(ai.find(x => x.name === 'portal_edits').description, /נשמר מיד/);
  } finally { await db.close(); }
  // the screen: no switch and no select for the editing (read as text: the module needs a browser)
  const { readFile } = await import('node:fs/promises');
  const screen = await readFile(new URL('../public/screens/portal.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(screen, /edit: \{ (parents|students|photo)/);
  assert.doesNotMatch(screen, /s\(\)\.edit\./);
});

// ===== round 22 (the user): a staff member in the portal fills in exactly as a parent does =====
const ADMIN = DEMO_USERS.admin.email;

test('a staff member gets the pencils a parent gets, fills in what is missing at once, on his own name, and changes nothing that is there', async () => {
  const t = await world();
  try {
    await t.db.query("UPDATE families SET city = NULL, mother_email = NULL WHERE id = 'fam-s002'");
    const staff = await t.staffAccess(ADMIN, 's002');
    assert.equal(staff.relation, 'staff');
    const card = { student: { photoVersion: null, phone: { text: S2_PHONE } }, families: [{ father: 'אב', fatherEmail: P1, city: null, motherEmail: null }] };
    const parent = await t.access(P1, 's002');
    const forStaff = P.editableFor(staff, staff.settings, card);
    assert.deepEqual(forStaff, P.editableFor(parent, parent.settings, card), 'exactly what the parent gets');
    assert.ok(forStaff.fields.includes('city') && forStaff.fields.includes('motherEmail') && !forStaff.fields.includes('fatherEmail') && forStaff.photo);
    // he fills in: saved at once, recorded on his name with the previous value
    const out = await t.staffSave(ADMIN, 's002', { changes: { city: 'ברוקלין' }, photo: dataUrl(jpeg(120, 160)) });
    assert.deepEqual([out.status, out.applied, out.photo, out.pending], ['applied', ['city'], 'applied', []]);
    const row = (await t.db.query('SELECT viewer, viewer_kind, relation, status, changes FROM portal_edits WHERE id = $1', [out.editId])).rows[0];
    assert.deepEqual([row.viewer, row.viewer_kind, row.relation, row.status], [ADMIN, 'email', 'staff', 'applied']);
    assert.deepEqual(row.changes.city, { from: null, to: 'ברוקלין' });
    assert.equal((await t.profile.list({ studentId: 's002' }))[0].relationLabel, 'איש צוות');
    // no change, no deletion, no replacing the photo
    const change = await t.staffSave(ADMIN, 's002', { changes: { city: 'מונסי', fatherEmail: 'x@example.test', mother: '' } });
    assert.deepEqual([change.status, change.rejected.map(r => [r.field, r.contactEmail]).sort()], ['none', [['city', HANHALA], ['fatherEmail', HANHALA], ['mother', HANHALA]]]);
    const photo = await t.staffSave(ADMIN, 's002', { photo: dataUrl(jpeg(200, 200, 5)) });
    assert.deepEqual([photo.status, photo.rejected.map(r => r.field)], ['none', ['photo']]);
    assert.deepEqual((await t.db.query("SELECT city, father_email, mother_name FROM families WHERE id = 'fam-s002'")).rows[0], { city: 'ברוקלין', father_email: P1, mother_name: 'אם לדוגמה' });
    assert.equal(await t.pending(), 0);
  } finally { await t.close(); }
});

test('a staff member: an edit block applies to him, he needs the permission to edit students, and his own family is not touched', async () => {
  const t = await world();
  try {
    await t.db.query("UPDATE families SET city = NULL, father_phone = NULL WHERE id IN ('fam-s002', 'fam-s004')");
    // the staff member is also the father in another family: what he fills in for s002 does not go to his own family
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s004'", [ADMIN]);
    assert.equal((await t.staffSave(ADMIN, 's002', { changes: { fatherPhone: '718-555-0123' } })).status, 'applied');
    assert.deepEqual((await t.db.query("SELECT id, father_phone FROM families WHERE id IN ('fam-s002', 'fam-s004') ORDER BY id")).rows.map(r => r.father_phone), ['+17185550123', null]);
    // an edit block on the whole file: no pencil and no saving, for the staff member too
    await t.db.query("INSERT INTO portal_blocks (student_id, viewer, mode) VALUES ('s002', '', 'edit')");
    const blocked = await t.staffAccess(ADMIN, 's002');
    assert.equal(blocked.canEdit, false);
    assert.deepEqual(P.editableFor(blocked, blocked.settings, { student: {}, families: [{}] }).fields, []);
    await assert.rejects(t.staffSave(ADMIN, 's002', { changes: { city: 'לוד' } }), e => e.status === 403);
    // a block on his own account only
    await t.db.query("INSERT INTO portal_blocks (student_id, viewer, mode) VALUES ('s004', $1, 'edit')", [ADMIN]);
    assert.equal((await t.staffAccess(ADMIN, 's004')).canEdit, false);
    // a staff member without the permission to edit students ("read only": he sees the files): no pencil, no saving
    const VIEWER = 'viewer@example.test';
    await t.db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ('u-viewer', 'צופה לדוגמה', $1, 'readonly', 'not-a-real-hash')", [VIEWER]);
    const viewer = await t.staffAccess(VIEWER, 's004');
    assert.deepEqual([viewer.relation, viewer.canEdit], ['staff', false]);
    assert.deepEqual(P.editableFor(viewer, viewer.settings, { student: {}, families: [{}] }).fields, []);
    await assert.rejects(t.staffSave(VIEWER, 's004', { changes: { city: 'לוד' } }), e => e.status === 403);
    assert.equal((await t.db.query("SELECT city FROM families WHERE id = 'fam-s004'")).rows[0].city, null);
  } finally { await t.close(); }
});

test('a staff member: only students in his scope; the audit log has his own id; a new e-mail is told to the parents; his edit can be restored', async () => {
  const t = await world();
  try {
    // a mashgiach of one group only (s004 is in it, s002 is not)
    const MASH = 'mashgiach-scope@example.test';
    await t.db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ('u-mash-scope', 'משגיח לדוגמה', $1, 'mashgiach', 'not-a-real-hash')", [MASH]);
    await t.db.query("INSERT INTO user_scopes VALUES ('u-mash-scope', 'group', 'friedman')");
    await t.db.query("UPDATE users SET scope_all = false WHERE id = 'u-mash-scope'");
    await t.db.query("UPDATE families SET city = NULL, mother_email = NULL WHERE id IN ('fam-s002', 'fam-s004')");
    await assert.rejects(t.staffSave(MASH, 's002', { changes: { city: 'לוד' } }), e => e.status === 404, 'outside his scope');
    assert.equal((await t.db.query("SELECT city FROM families WHERE id = 'fam-s002'")).rows[0].city, null);
    assert.equal((await t.staffSave(MASH, 's004', { changes: { city: 'לוד' } })).status, 'applied', 'inside his scope');
    // the audit log: the staff member's own id (shown by name), not "portal:staff"
    const last = async () => (await t.db.query("SELECT user_id FROM audit_log WHERE action = 'family.update' AND entity_id = 's004' ORDER BY id DESC LIMIT 1")).rows[0]?.user_id;
    assert.equal(await last(), 'u-mash-scope');
    // only a city: no mail to the parents
    const mailsTo = to => t.transports.log.filter(m => m.channel === 'email' && m.to === to);
    await pause(200);
    assert.equal(mailsTo(P3).length, 0, 'no mail for a city');
    // the mother's e-mail (it opens access, as a parent's would): the parents are told who added it
    const NEW = 'mother-by-staff@example.test';
    const mail = await t.staffSave(ADMIN, 's004', { changes: { motherEmail: NEW } });
    assert.equal(mail.status, 'applied');
    assert.equal(await last(), 'u-admin');
    for (let i = 0; i < 80 && !mailsTo(P3).length; i++) await pause(25);
    assert.ok(mailsTo(P3).some(m => /עודכנה כתובת מייל על ידי איש צוות/.test(m.text)), 'the father hears of it');
    assert.ok(mailsTo(NEW).length, 'and the new address too');
    assert.equal((await t.access(NEW, 's004')).id, 's004', 'the new address opens access at once');
    // the staff member's edit is restored like any other
    const back = await t.profile.revert(await t.admin(), mail.editId);
    assert.ok(back.restored.includes('מייל האם'));
    assert.equal((await t.db.query("SELECT mother_email FROM families WHERE id = 'fam-s004'")).rows[0].mother_email, null);
  } finally { await t.close(); }
});

// ===== through the server: the card and the route, with the old settings stored =====
const PORTAL_TOKEN = 'test-portal-token-' + 'z'.repeat(30);
test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

test('through the server: with the old settings stored, the card still offers the missing fields and the route saves at once', async () => {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true }, edit: OLD_EDIT })]);
  const server = createApp({ db, demo: true, cipher: internalCipher('ab'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const portal = async (path, params, post = false) => {
      const headers = { authorization: `Bearer ${PORTAL_TOKEN}`, ...(post ? { 'content-type': 'application/json' } : {}) };
      const res = post ? await fetch(`${base}/api/v1/portal/${path}`, { method: 'POST', headers, body: JSON.stringify(params) }) : await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`, { headers });
      return { status: res.status, body: await res.json() };
    };
    await db.query("UPDATE families SET city = NULL WHERE id = 'fam-s002'");
    const card = (await portal('card', { id: 's002', viewer: P1 })).body;
    assert.deepEqual([card.edit.mode, card.edit.fields.includes('city'), card.edit.fields.includes('fatherEmail'), card.edit.photo], ['add', true, false, true]);
    assert.deepEqual(card.edit.waits, { fields: [], changes: [], clears: [], clearsAtOnce: null, photo: false });
    const saved = await portal('profile', { viewer: P1, student: 's002', changes: { city: 'ברוקלין', fatherEmail: 'x@example.test' } }, true);
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.body.status, saved.body.applied, saved.body.rejected.map(r => r.field)], ['applied', ['city'], ['fatherEmail']]);
    const kid = (await portal('card', { id: 's004', viewer: S4 })).body;
    assert.ok(kid.edit.fields.includes('birthDate'), 'the student too');
    // a staff member (the portal is "staff only" on the live site): the same pencils as the parent, and the route saves for him
    await db.query("UPDATE families SET address = NULL WHERE id = 'fam-s002'");
    const staffCard = (await portal('card', { id: 's002', viewer: ADMIN, role: 'staff' })).body;
    assert.deepEqual([staffCard.relation, staffCard.edit.mode, staffCard.edit.fields.includes('address'), staffCard.edit.fields.includes('city'), staffCard.edit.lockedText], ['staff', 'add', true, false, P.LOCKED.message]);
    assert.deepEqual(staffCard.edit.fields, (await portal('card', { id: 's002', viewer: P1 })).body.edit.fields);
    const byStaff = await portal('profile', { viewer: ADMIN, role: 'staff', student: 's002', changes: { address: '770 Eastern Pkwy', city: 'מונסי' } }, true);
    assert.deepEqual([byStaff.status, byStaff.body.status, byStaff.body.applied, byStaff.body.rejected.map(r => r.field)], [200, 'applied', ['address'], ['city']]);
    // the admin's screen reads the edit settings as fixed, and saving another value is refused
    const res = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }) });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const call = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    const overview = (await call('GET', '/api/portal/overview')).body;
    assert.deepEqual(pickEdit(overview.settings.edit), { parents: true, students: true, photo: 'auto', signinWaits: false, allowShared: true, clearsWait: 'none' });
    assert.equal((await call('POST', '/api/portal/settings', { settings: { edit: { parents: false } } })).status, 400);
    assert.equal((await call('POST', '/api/portal/settings', { settings: { edit: { photo: 'review' } } })).status, 400);
  } finally { server.close(); await pause(150); await db.close(); }
});
