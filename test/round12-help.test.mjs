// סבב 12: חוברת ההדרכה לפי הרשאות. כל משתמש רואה רק את הפרקים והסעיפים שההרשאות שלו בפועל פותחות.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GUIDE, guideFor, hasFor, chapterText } from '../public/screens/help-content.mjs';
import { can, PERMISSIONS } from '../src/permissions.mjs';

const view = (role, overrides = {}) => {
  const me = { role, overrides: new Map(Object.entries(overrides)) };
  return guideFor(hasFor(p => can(me, p), role));
};
// round 15: a registrar's permissions are fixed; to see the guide grow with a permission, a registrar-like principal is built by hand
const grown = (extra = {}, base = ['attendance.mark']) => guideFor(hasFor(p => base.includes(p) || !!extra[p], 'registrar'));
const headings = c => c.text.split('\n').filter(l => /^#{2,4} /.test(l)).map(l => l.replace(/^#+ /, ''));

/** פרקים שפתוחים לכל משתמש. פרק חדש בלי הרשאות חייב להיכנס לכאן במודע (אחרת גם רושם יראה אותו). */
const OPEN_TO_ALL = ['intro', 'login', 'layout', 'errors', 'round10', 'round9', 'round8', 'r10-security', 'r12-users'];

test('the guide table is sound: known permissions, real chapters and headings, and no chapter is open to all by accident', () => {
  assert.deepEqual(GUIDE.filter(c => !c.perms).map(c => c.id).sort(), [...OPEN_TO_ALL].sort());
  for (const c of GUIDE) {
    for (const p of [...(c.perms ?? []), ...Object.values(c.sections ?? {}).flat()]) {
      assert.ok(p.startsWith('role:') || PERMISSIONS.includes(p), `${c.id}: unknown permission ${p}`);
    }
    for (const key of Object.keys(c.sections ?? {})) {
      assert.ok(headings(c).some(h => h.startsWith(key)), `${c.id}: no heading starts with "${key}"`);
    }
    assert.ok(!/\{perm:/.test(chapterText(c, () => true)), `${c.id}: the marker is not shown`);
  }
});

test('a registrar sees only what his permissions open, and the guide follows every change in them', () => {
  const reg = view('registrar');
  const ids = reg.map(c => c.id);
  for (const id of ['register', 'events', 'r11-android', 'login']) assert.ok(ids.includes(id), `${id} is his`);
  for (const id of ['students', 'student', 'attendance', 'approvals', 'messages', 'mail', 'admin-users', 'admin-settings', 'admin-logs', 'bot', 'tech', 'registrars', 'dashboard']) {
    assert.ok(!ids.includes(id), `${id} is not his`);
  }
  // inside a chapter: only the sections that are his
  const events = reg.find(c => c.id === 'events');
  assert.deepEqual(headings(events), ['רישום נוכחות באסיפה או במבחן']);
  const r12 = headings(reg.find(c => c.id === 'r12-users'));
  assert.ok(r12.some(h => h.startsWith('איפה קובעים קוד אישי')) && !r12.some(h => h.startsWith('מי רשאי להוסיף')) && !r12.some(h => h.startsWith('משגיח מוסיף רושמים')));
  assert.ok(!reg.find(c => c.id === 'r10-security').text.includes('למנהל: ניתוק משתמש'));
  assert.ok(!reg.some(c => c.text.includes('{perm:')));
  // APK 1.7.0, printing and files in the app: the locked tablet's part is his; the export window, a student's documents and mail
  // attachments are not (he has no screen with them)
  const app = reg.find(c => c.id === 'r10-android');
  assert.ok(headings(app).includes('הדפסה והורדות באפליקציה (מגרסה 1.7.0)'));
  assert.ok(app.text.includes('בטאבלט נעול') && app.text.includes('מורידים אותו במחשב או בטלפון'));
  assert.ok(!headings(app).some(h => h.startsWith('ייצוא, מסמכים')));
  assert.ok(!app.text.includes('בחלון הייצוא') && !app.text.includes('מכרטיס התלמיד'));
  assert.ok(headings(view('mashgiach').find(c => c.id === 'r10-android')).some(h => h.startsWith('ייצוא, מסמכים')), 'staff with those screens see it');

  // one more permission: the guide grows by exactly what that permission opens
  const withEvents = grown({ 'events.manage': true });
  assert.ok(headings(withEvents.find(c => c.id === 'events')).includes('אסיפה או מבחן חדש'));
  assert.ok(!withEvents.some(c => c.id === 'students'));
  const withApprovals = grown({ 'approvals.create': true });
  assert.ok(withApprovals.some(c => c.id === 'approvals'));
  // round 22: no requests for approval through the bot, and no chapter about them, for anyone
  assert.ok(!withApprovals.some(c => c.id === 'bot-requests'));
  // a permission taken away: the chapter goes
  assert.ok(!grown({}, []).some(c => c.id === 'register'));
});

test('a mashgiach sees the staff chapters of his permissions; a manager of users sees the delegation sections; the admin sees everything', () => {
  const mash = view('mashgiach');
  const ids = mash.map(c => c.id);
  for (const id of ['students', 'attendance', 'approvals', 'messages', 'mail', 'registrars', 'r11-study']) assert.ok(ids.includes(id), `${id} is his`);
  for (const id of ['admin-settings', 'admin-connections', 'admin-logs', 'tech']) assert.ok(!ids.includes(id), `${id} is not his`);
  assert.ok(headings(mash.find(c => c.id === 'r12-users')).some(h => h.startsWith('משגיח מוסיף רושמים')));
  assert.ok(!headings(mash.find(c => c.id === 'r12-users')).some(h => h.startsWith('מי רשאי להוסיף')), 'the delegation section is for whoever manages users');
  // without mail he has no mail chapter; without "adding users" he has no section about adding registrars
  assert.ok(!view('mashgiach', { 'mail.view': false }).some(c => c.id === 'mail'));
  assert.ok(!headings(view('mashgiach', { 'users.create': false }).find(c => c.id === 'r12-users')).some(h => h.startsWith('משגיח מוסיף רושמים')));
  // a manager and the admin
  assert.ok(headings(view('manager').find(c => c.id === 'r12-users')).some(h => h.startsWith('מי רשאי להוסיף')));
  assert.ok(!view('manager').some(c => c.id === 'tech'));
  const admin = view('admin');
  assert.equal(admin.length, GUIDE.length);
  assert.equal(admin.reduce((n, c) => n + headings(c).length, 0), GUIDE.reduce((n, c) => n + headings(c).length, 0), 'no section is hidden from the admin');
});
