// סבב 12: האזור האישי קורא וכותב רק דרך מערכת הרישום, והאדמין שולט בו מכאן.
// כניסה (סגור / פיילוט / פתוח, חסימות, צוות), הכרטיס, עריכת פרטים לפי הכללים, הודעות, התראות ו"תצוגה כהורה". (סבב 22: אין בקשות לאישור.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { cleanPortalSettings, viewerKey } from '../src/portal-settings.mjs';
import { similarity } from '../src/portal-profile.mjs';
import { nextRunAt, restFor, validTimezone } from '../src/portal-notify.mjs';
import { rtlRuns } from '../src/portal-pdf.mjs';
import { addDays, localDate } from '../src/schedule.mjs';
import { portalMcpTools, portalAiTools } from '../src/portal-tools.mjs';
import { portalModule } from '../src/portal-admin.mjs';

const cipher = internalCipher('ab'.repeat(32));
// מפתח בדיקה בלבד (לא אמיתי). השרת קורא אותו מ־RISHUM_PORTAL_TOKEN בכל בקשה.
const PORTAL_TOKEN = 'test-portal-token-' + 'y'.repeat(30);
// JPEG קטן עם כותרת אמיתית (APP0 ואחריו SOF0 עם המידות 64×48): השרת בודק שהקובץ הוא תמונה לפי הכותרת (B61)
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
  Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 48, 0, 64, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.alloc(40, 7), Buffer.from([0xff, 0xd9])]);
const P1 = 'parent1@example.test';          // אבא של s002 (קבוצת ארשינוב)
const P3 = 'parent3@example.test';          // אבא של s004 (קבוצת פרידמן), ולתלמיד עצמו יש מייל student3@example.test

async function setup({ open = 'open', rest = null, settings = {} } = {}) {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  // כניסה בסמס וסיכומים כבויים כברירת מחדל (החלטות המנהל); הבדיקות כאן בודקות אותם, ולכן הם דלוקים בהן.
  // settings מתמזג לתוך זה לפי חלק (login, notifications...), כך שבדיקה שמשנה שדה אחד לא מכבה את השאר.
  const initial = { open, login: { sms: true }, notifications: { enabled: true } };
  for (const [k, v] of Object.entries(settings)) initial[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(initial[k] ?? {}), ...v } : v;
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify(initial)]);
  // משגיח לשתי הקבוצות, עם מייל
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ('u-mashgiach', 'הרב משגיח לדוגמה', 'mashgiach@example.test', 'mashgiach', $1, '+19295550190')", [await hashPassword('demo-mashgiach-pass')]);
  await db.query("INSERT INTO user_scopes VALUES ('u-mashgiach', 'group', 'friedman'), ('u-mashgiach', 'group', 'arshinov')");
  await db.query("UPDATE users SET scope_all = false WHERE id = 'u-mashgiach'");          // רואה רק את שתי הקבוצות שלו
  const transports = demoTransports();
  // rest: לוח שבת וחג מדומה. localRest (שבת במקום של ההורה, src/portal-notify.mjs) הולך אחריו, כדי שהבדיקה לא תלויה ביום ובשעה שבהם היא רצה
  let clock = null;
  const server = createApp({ db, demo: true, cipher, transports, now: () => clock ?? new Date(), botCalendar: rest ? { restAt: rest.restAt, nextAllowed: rest.nextAllowed, localRest: rest.localRest ?? rest.restAt } : null }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  const login = async (who, email, password) => {
    const res = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email, password }) });
    cookies[who] = res.headers.get('set-cookie').split(';')[0];
  };
  await login('admin', DEMO_USERS.admin.email, DEMO_USERS.admin.password);
  await login('mashgiach', 'mashgiach@example.test', 'demo-mashgiach-pass');
  /** בקשה של איש צוות במערכת הרישום */
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie: cookies[who] }, body: body && JSON.stringify(body) });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, type, body: type.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  /** בקשה של האזור האישי (בלי Origin: שרת מול שרת) */
  const portal = async (path, params, { token = PORTAL_TOKEN, post = false } = {}) => {
    const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(post ? { 'content-type': 'application/json' } : {}) };
    const res = post ? await fetch(`${base}/api/v1/portal/${path}`, { method: 'POST', headers, body: JSON.stringify(params) }) : await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`, { headers });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, type, body: type.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  const post = (path, body, options = {}) => portal(path, body, { ...options, post: true });
  return { db, base, call, portal, post, transports, setClock: d => { clock = d; }, close: async () => { server.close(); await db.close(); } };
}

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

test('הגדרות: ברירת המחדל סגורה, ערכים לא תקינים מתוקנים, ומפתח של מבקש מנורמל', () => {
  const d = cleanPortalSettings({});
  assert.equal(d.open, 'closed');
  assert.equal(d.show.late, false);
  assert.equal(d.notifications.defaultFrequency, 'weekly', 'כשמדליקים סיכומים: שבועי כברירת מחדל (R9)');
  assert.equal(d.notifications.enabled, false, 'הסיכומים כבויים עד שהאדמין מדליק (R9)');
  const s = cleanPortalSettings({ open: 'everyone', pilot: [' Parent1@Example.TEST ', '+1 (929) 555-1001', 'x'], url: 'javascript:alert(1)', requests: { enabled: true, maxOpen: 500 }, notifications: { defaultTime: '25:00', defaultFrequency: 'hourly' },
    contacts: [{ name: ' הרב כהן ', role: 'משגיח', phone: '0581234501', whatsapp: true, email: 'BAD' }, { role: 'בלי שם' }] });
  assert.equal(s.open, 'closed');
  assert.deepEqual(s.pilot, [P1, '9295551001']);
  assert.equal(s.url, 'https://parents.school.example');
  assert.equal(s.requests, undefined, 'round 22: no requests for approval; a stored value is not read');
  assert.equal(s.notifications.defaultTime, '07:00', 'יום ראשון 07:00 שעון ניו יורק (R9)');
  assert.equal(s.notifications.defaultFrequency, 'weekly');
  assert.deepEqual(s.contacts, [{ name: 'הרב כהן', role: 'משגיח', phone: '+972581234501', whatsapp: true, email: null, groups: [], classes: [] }]);
  assert.equal(viewerKey('19295551001'), '9295551001');
  assert.equal(viewerKey('not an email'), null);
});

test('כניסה: סגור, פיילוט ופתוח; חסימה; צוות רק מי שמשתמש כאן; הממשק דורש את המפתח של האזור האישי', async () => {
  const t = await setup({ open: 'closed' });
  try {
    assert.equal((await t.portal('login', { viewer: P1 }, { token: null })).status, 401);
    const closed = await t.portal('login', { viewer: P1 });
    assert.deepEqual([closed.body.role, closed.body.reason], [null, 'closed']);
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).status, 404, 'כשסגור אין גישה גם לכרטיס');
    assert.deepEqual((await t.portal('family', { viewer: P1 })).body.students, [], 'וגם לא לרשימת הילדים');
    // איש צוות נכנס גם כשסגור (לבדיקות לפני הפתיחה): מ"תצוגה כהורה", כלומר חיבור שנפתח כצוות, וגם עם קוד במייל (קבוע מסבב 21)
    assert.equal((await t.portal('login', { viewer: 'Admin@Example.test' })).body.role, 'staff', 'round 21: with a code too');
    assert.equal((await t.portal('login', { viewer: 'Admin@Example.test', as: 'code' })).body.role, 'staff');
    const staff = await t.portal('login', { viewer: 'Admin@Example.test', as: 'staff' });
    assert.equal(staff.body.role, 'staff');
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { login: { staffCode: false } } })).status, 400, 'fixed');
    // round 21: closed, with someone named in the list: he enters (as in an open portal); everyone else, staff included, does not
    await t.call('POST', '/api/portal/settings', { settings: { open: 'maintenance', closedAllow: ['admin@example.test', P1] } });
    assert.equal((await t.portal('login', { viewer: 'Admin@Example.test', as: 'staff' })).body.role, 'staff');
    assert.equal((await t.portal('login', { viewer: P1 })).body.role, 'family');
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).status, 200);
    assert.equal((await t.portal('login', { viewer: 'mashgiach@example.test', as: 'staff' })).body.reason, 'maintenance');
    await t.call('POST', '/api/portal/settings', { settings: { closedAllow: [] } });
    // round 16: closed to all ('maintenance'): staff do not enter either, and the closed text is the message
    await t.call('POST', '/api/portal/settings', { settings: { open: 'maintenance', closedText: 'סגור לתחזוקה עד מוצאי שבת.' } });
    const shut = await t.portal('login', { viewer: 'Admin@Example.test', as: 'staff' });
    assert.deepEqual([shut.body.role, shut.body.reason, shut.body.message], [null, 'maintenance', 'סגור לתחזוקה עד מוצאי שבת.']);
    assert.equal((await t.portal('login', { viewer: P1 })).body.reason, 'maintenance');
    await t.call('POST', '/api/portal/settings', { settings: { open: 'closed', closedText: '' } });
    assert.equal((await t.portal('card', { id: 's002', viewer: 'admin@example.test', role: 'staff' })).status, 200);
    assert.equal((await t.portal('card', { id: 's002', viewer: 'office@example.test', role: 'staff' })).status, 404, 'מי שאינו משתמש במערכת אינו צוות');
    // רושם (בלי גישה לתיקים) אינו צוות של האזור האישי
    assert.equal((await t.portal('login', { viewer: 'registrar@example.test', as: 'staff' })).body.role, null);

    // פיילוט: רק מי שברשימה
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { open: 'pilot', pilot: [P1] } })).status, 200);
    assert.equal((await t.portal('login', { viewer: P1 })).body.role, 'family');
    assert.deepEqual((await t.portal('login', { viewer: P3 })).body.reason, 'pilot');
    // פתוח
    await t.call('POST', '/api/portal/settings', { settings: { open: 'open' } });
    const fam = await t.portal('login', { viewer: P3 });
    assert.deepEqual(fam.body.students.map(s => [s.id, s.relation]), [['s004', 'parent']]);
    assert.deepEqual((await t.portal('login', { viewer: 'stranger@example.test' })).body, { role: null, reason: 'unknown', message: null });
    // כניסת תלמיד בטלפון, ואפשר לכבות אותה
    assert.equal((await t.portal('login', { viewer: '+1 929 555 1001' })).body.students[0].relation, 'student');
    await t.call('POST', '/api/portal/settings', { settings: { login: { sms: false } } });
    assert.equal((await t.portal('login', { viewer: '9295551001' })).body.reason, 'sms-off');

    // חסימה של חשבון אחד, ושל תיק שלם
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's004', viewer: P3, mode: 'access' })).status, 200);
    assert.equal((await t.portal('login', { viewer: P3 })).body.reason, 'blocked');
    assert.equal((await t.portal('login', { viewer: 'student3@example.test' })).body.role, 'family', 'החשבון של התלמיד לא נחסם');
    await t.call('POST', '/api/portal/blocks', { studentId: 's004', viewer: P3, mode: 'access', blocked: false });
    await t.call('POST', '/api/portal/blocks', { studentId: 's004', mode: 'edit' });
    const card = await t.portal('card', { id: 's004', viewer: P3 });
    assert.deepEqual(card.body.edit.fields, [], 'תיק שעריכתו חסומה');
    assert.equal((await t.call('GET', '/api/portal/blocks')).body.blocks.length, 1);

    // מפתח שנוצר במערכת (לא של האזור האישי) לא יכול לכתוב, לא יכול לברר מי רשאי להיכנס, וגם לא לקרוא כרטיס של משפחה (B5)
    const key = (await t.call('POST', '/api/integrations/clients/create', { name: 'בדיקה', scopes: ['students', 'documents'] })).body.token;
    assert.equal((await t.portal('login', { viewer: P1 }, { token: key })).status, 403);
    assert.equal((await t.post('profile', { viewer: P1, student: 's002', changes: { city: 'ירושלים' } }, { token: key })).status, 403);
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 }, { token: key })).status, 403, 'הממשק של האזור האישי פתוח רק למפתח של האזור האישי');
    // משגיח אינו רשאי לשנות את ההגדרות
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { open: 'closed' } }, 'mashgiach')).status, 403);
    // יומן הפעילות
    await t.post('activity', { viewer: P1, action: 'login', detail: { method: 'email' } });
    await t.post('activity', { viewer: 'stranger@example.test', action: 'denied', detail: { reason: 'unknown' } });
    const log = (await t.call('GET', '/api/portal/activity')).body.rows;
    assert.deepEqual(log.slice(0, 2).map(r => [r.action, r.role]), [['denied', 'unknown'], ['login', 'parent']]);
    // איש צוות שהוא גם הורה: עם קוד נכנס כהורה ורואה את הילדים שלו; מ"תצוגה כהורה" נכנס כצוות; וחיבור נשאר בתפקיד שבו נפתח
    await t.db.query("UPDATE users SET email = $1 WHERE id = 'u-mashgiach'", [P1]);
    assert.equal((await t.portal('login', { viewer: P1 })).body.role, 'family');
    assert.equal((await t.portal('login', { viewer: P1, as: 'family' })).body.role, 'family');
    assert.equal((await t.portal('login', { viewer: P1, as: 'staff' })).body.role, 'staff');
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).body.relation, 'parent');
    assert.equal((await t.portal('card', { id: 's002', viewer: P1, role: 'staff' })).body.relation, 'staff');
    assert.equal((await t.portal('card', { id: 's004', viewer: P1 })).status, 404, 'כהורה: רק הילדים שלו, גם אם כאיש צוות הוא רואה יותר');
  } finally { await t.close(); }
});

test('הכרטיס: פרטים, נוכחות לפי אותו חישוב, אישור בתוך הסדר, ומה שהאדמין כיבה לא נשלח', async () => {
  const t = await setup();
  try {
    const today = localDate();
    // two days back or earlier, on Sunday to Thursday: the days that always have every seder in the demo data, so the whole check
    // runs every day of the week (with Friday or Shabbat two days back it used to skip most of it)
    let day = addDays(today, -2);
    while (new Date(`${day}T12:00:00Z`).getUTCDay() > 4) day = addDays(day, -1);
    const marks = [['chb', 'present', null], ['nb', 'late', 12], ['na', 'absent', null]];
    for (const id of ['s002', 's005', 's008', 's011', 's014', 's017', 's020', 's023', 's026', 's029', 's001', 's004', 's007', 's010', 's013', 's016', 's019', 's022', 's025', 's028']) {
      for (const [seder, status, late] of marks) await t.db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,now(),gen_random_uuid(),$5)', [id, seder, day, status === 'absent' && id !== 's002' ? 'present' : status, late]);
      // בחסידות ערב התקיים רישום לקבוצה, ול־s002 יש אישור
      if (id !== 's002') await t.db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1,'che',$2,'present',now(),gen_random_uuid())", [id, day]);
    }
    await t.db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":1}' WHERE key = 'default_threshold'");
    await t.db.query(`INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, note_parents, note_internal_enc, created_by) VALUES ('ap-1','medical',$1,'che',$1,'che','ביקור אצל רופא',$2,'u-admin')`, [day, cipher.encrypt('סוד פנימי')]);
    await t.db.query("INSERT INTO approval_students VALUES ('ap-1','s002')");
    const r = await t.portal('card', { id: 's002', viewer: P1, session: 'sess-1' });
    assert.equal(r.status, 200);
    const c = r.body;
    assert.equal(c.relation, 'parent');
    assert.equal(c.student.id, 's002');
    assert.equal(c.student.phone.text, '+1-929-555-1001');
    assert.equal(c.families.length, 1);
    assert.equal(c.families[0].fatherEmail, P1);
    const d = c.attendance.days.find(x => x.date === day);
    assert.ok(d?.sessions.some(x => x.sederId === 'nb'), `the day ${day} has every seder`);
    if (d) {                                          // בימי שישי ושבת אין את כל הסדרים; הבדיקה המלאה רק ביום חול
      const by = Object.fromEntries(d.sessions.map(x => [x.sederId, x]));
      if (by.nb) {
        assert.equal(by.chb.status, 'present');
        assert.equal(by.nb.status, 'present', 'איחור מוצג להורים כנוכחות (ברירת המחדל)');
        assert.equal(by.nb.lateMinutes, undefined);
        assert.equal(by.na.status, 'absent');
        assert.equal(by.che.status, 'approved');
        assert.ok(!('approvalId' in by.che), 'the seder says "approved", and nothing says which approval');
        // by default (the switch on since 2026-11-25) the approved seder is in the calculation, and not as attendance: 2 of 4
        // (the switch off, 2 of 3: test/round22-calc-line.test.mjs)
        assert.equal(c.attendance.overall.attended, 2);
        assert.equal(c.attendance.overall.of, 4);
        assert.equal(c.attendance.overall.percent, 50);
        // the week and the Hebrew month of that day (not always the latest ones)
        assert.equal(c.attendance.weeks.find(w => w.from <= day && day <= w.to).overall.of, 4);
        assert.equal(c.attendance.months.find(m => m.from <= day && day <= m.to).overall.percent, 50);
      }
    }
    // the user, 2026-11-23: an approval's note is always internal; no list of approvals, no requests, no approval id anywhere
    assert.deepEqual([c.approvals, c.requests], [null, null]);
    const json = JSON.stringify(c);
    for (const word of ['ביקור אצל רופא', 'סוד פנימי', 'note_internal', 'ap-1', 'approvalId', 'רפואי']) assert.ok(!json.includes(word), `not in the card: ${word}`);
    assert.equal(c.notifications.frequency, 'off');
    // one sentence for what may not be changed (the user, 2026-11-23): edit.lockedText to all, and edit.locked with the address to a student
    const LOCKED_TEXT = 'לעדכון פרטי הקשר נא לפנות במייל hanhala@school.example';
    assert.deepEqual([c.edit.lockedText, c.edit.locked], [LOCKED_TEXT, null]);
    const own = (await t.portal('card', { id: 's004', viewer: 'student3@example.test' })).body;
    assert.equal(own.relation, 'student');
    assert.deepEqual([own.edit.lockedText, own.edit.locked], [LOCKED_TEXT, { message: LOCKED_TEXT, contactEmail: 'hanhala@school.example' }]);
    assert.deepEqual([own.approvals, own.requests], [null, null]);
    // calc-line round: no switch "איחורים". A save that holds show.late is not refused: it is ignored, and a late stays presence
    const lateSave = await t.call('POST', '/api/portal/settings', { settings: { show: { late: true } } });
    assert.equal(lateSave.status, 200);
    assert.ok(!('late' in lateSave.body.settings.show), 'not shown to the staff');
    // a late is always shown to the parents as present, with no minutes (the day always has every seder)
    const late = (await t.portal('card', { id: 's002', viewer: P1 })).body.attendance.days.find(x => x.date === day)?.sessions.find(x => x.sederId === 'nb');
    assert.deepEqual([late?.status, late?.lateMinutes], ['present', undefined]);
    // the switch "אישורים" is gone (the user, 2026-11-23): not on the screen; calc-line round: a save that holds it is ignored, not refused
    const overview = (await t.call('GET', '/api/portal/overview')).body;
    assert.ok(!('approvals' in overview.labels.sections) && !('approvals' in overview.labels.sectionHints) && !('approvals' in overview.settings.show) && !('late' in overview.settings.show));
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { approvals: false } } })).status, 200, 'another value: ignored, not refused');
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { approvals: true, photo: true } } })).status, 200, 'sent back as it was read: ignored');
    // a value stored before stays as it is through other saves (no data is removed)
    await t.db.query("UPDATE settings SET value = jsonb_set(value, '{show,approvals}', 'false') WHERE key = 'portal'");
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { approvals: true } } })).status, 200);
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { approvals: false, photo: true } } })).status, 200);
    const stored = (await t.db.query("SELECT value FROM settings WHERE key = 'portal'")).rows[0].value;
    assert.equal((typeof stored === 'string' ? JSON.parse(stored) : stored).show.approvals, false, 'the stored value stays');
    await t.db.query("UPDATE settings SET value = jsonb_set(value, '{show,approvals}', 'true') WHERE key = 'portal'");
    // האדמין מכבה חלקים
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { attendance: false, details: false } } })).status, 200);
    const off = (await t.portal('card', { id: 's002', viewer: P1 })).body;
    assert.equal(off.attendance, null);
    assert.equal(off.approvals, null);
    assert.equal(off.requests, null);
    assert.deepEqual(off.families, []);
    assert.equal(off.student.phone, undefined);
    assert.equal((await t.portal('report', { student: 's002', viewer: P1 })).status, 404, 'בלי נוכחות אין גם סיכום PDF');
    // תלמיד של משפחה אחרת
    assert.equal((await t.portal('card', { id: 's004', viewer: P1 })).status, 404);
    // איש צוות: חיפוש וכרטיס, רק בהיקף שלו
    const found = await t.portal('search', { q: 'כהן', viewer: 'mashgiach@example.test', role: 'staff' });
    assert.equal(found.status, 200);
    assert.ok(found.body.students.every(s => ['קבוצת הרב פרידמן', 'קבוצת הרב ארשינוב'].includes(s.group)));
    // round 15: an empty search lists everyone in scope (sorted), and the group's name finds its students
    const all = await t.portal('search', { q: '', viewer: 'mashgiach@example.test', role: 'staff' });
    assert.ok(all.body.students.length > found.body.students.length);
    assert.ok(all.body.students.every(s => ['קבוצת הרב פרידמן', 'קבוצת הרב ארשינוב'].includes(s.group)));
    const byGroup = await t.portal('search', { q: 'פרידמן', viewer: 'mashgiach@example.test', role: 'staff' });
    assert.ok(byGroup.body.students.length > 0 && byGroup.body.students.every(s => s.group === 'קבוצת הרב פרידמן' || /פרידמן/.test(s.name)));
    assert.equal((await t.portal('card', { id: 's003', viewer: 'mashgiach@example.test', role: 'staff' })).status, 404, 's003 בקבוצת הבוגרים, מחוץ להיקף של המשגיח');
    assert.equal((await t.portal('search', { q: 'כהן', viewer: P1 })).status, 400);
  } finally { await t.close(); }
});

test('עריכת פרטים (סבב 21): תלמיד והורה רק מוסיפים פרט חסר, מיד; אין שינוי, אין מחיקה ואין המתנה; שחזור', async () => {
  const t = await setup();
  try {
    assert.ok(similarity('יוסף יצחק', 'יוסף') > 0.45);
    assert.ok(similarity('יוסף', 'חחחחח') < 0.45);
    // ===== תלמיד (s004: יש לו פלאפון ומייל; אין לו תאריך לידה) =====
    const S = 'student3@example.test';
    const before = (await t.portal('card', { id: 's004', viewer: S })).body;
    assert.equal(before.relation, 'student');
    assert.ok(before.edit.fields.includes('birthDate') && !before.edit.fields.includes('phone') && !before.edit.fields.includes('father'));
    const st = await t.post('profile', { viewer: S, student: 's004', changes: { birthDate: '2006-03-04', phone: '9295559999', father: 'שם אחר', phoneAlt: '058-123-4501' } });
    assert.equal(st.status, 200);
    assert.deepEqual(st.body.applied.sort(), ['birthDate', 'phoneAlt']);
    assert.deepEqual(st.body.rejected.map(r => r.field).sort(), ['father', 'phone']);
    assert.equal(st.body.rejected[0].reason, 'לעדכון פרטי הקשר נא לפנות במייל hanhala@school.example', 'R3');
    const row = (await t.db.query("SELECT phone, phone_alt, birth_date::text AS b FROM students WHERE id = 's004'")).rows[0];
    assert.deepEqual([row.phone, row.phone_alt, row.b], ['9295551003', '+972581234501', '2006-03-04']);
    // מה שנוסף כבר אי אפשר לשנות
    const again = await t.post('profile', { viewer: S, student: 's004', changes: { birthDate: '2007-01-01', phoneAlt: '' } });
    assert.deepEqual([again.body.status, again.body.rejected.length], ['none', 2]);
    // מייל של תלמיד אחר נדחה
    await t.db.query("UPDATE students SET email = NULL WHERE id = 's002'");
    const dup = await t.post('profile', { viewer: '9295551001', student: 's002', changes: { email: 'Student3@example.test' } });
    // ברירת המחדל (R1): מייל שהתלמיד הוסיף לפי הכללים נשמר מיד, גם כשהוא כבר של תלמיד אחר (שניים יכולים לחלוק כתובת)
    assert.deepEqual([dup.body.status, dup.body.rejected, dup.body.flags], ['applied', [], []]);

    // ===== הורה (round 21: only adding what is missing, at once; no change and no deletion through the site) =====
    await t.db.query("UPDATE families SET city = NULL, country = NULL, mother_phone = NULL, mother_email = NULL, father_phone = NULL, address = NULL WHERE id = 'fam-s002'");
    const card0 = (await t.portal('card', { id: 's002', viewer: P1 })).body;
    assert.equal(card0.edit.mode, 'add');
    assert.ok(['city', 'country', 'motherPhone', 'motherEmail', 'fatherPhone', 'address'].every(k => card0.edit.fields.includes(k)), 'the empty fields');
    assert.ok(!card0.edit.fields.includes('mother') && !card0.edit.fields.includes('fatherEmail'), 'a filled field has no pencil');
    assert.deepEqual([card0.edit.waits.fields, card0.edit.waits.clears, card0.edit.waits.changes], [[], [], []], 'nothing waits');
    const ok = await t.post('profile', { viewer: P1, student: 's002', changes: { city: ' ברוקלין ', country: 'ארה"ב', motherPhone: '347-555-0142', mother: 'אם לדוגמה חנה', fatherPhone: 'abc' } });
    assert.equal(ok.body.status, 'applied');
    assert.deepEqual(ok.body.rejected.map(r => r.field).sort(), ['fatherPhone', 'mother']);
    assert.equal(ok.body.rejected.find(r => r.field === 'mother').reason, 'לעדכון פרטי הקשר נא לפנות במייל hanhala@school.example', 'a filled field is not changed');
    const fam = (await t.db.query("SELECT city, mother_phone, mother_name FROM families WHERE id = 'fam-s002'")).rows[0];
    assert.deepEqual([fam.city, fam.mother_phone, fam.mother_name], ['ברוקלין', '+13475550142', 'אם לדוגמה']);
    // נשמר ביומן עם הערך הקודם, כך שהייבוא מדעתא לא ידרוס את העריכה (student.update / family.update שלא מ־import:)
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'family.update' AND entity_id = 's002' AND user_id = 'portal:parent'")).rows.length);
    // קישור או קוד בשדה טקסט: נדחה; טקסט שלא נראה כמו שם: נדחה (לא ממתין)
    const bad = await t.post('profile', { viewer: P1, student: 's002', changes: { address: '<b>770</b> www.example.com' } });
    assert.equal(bad.body.rejected[0].field, 'address');
    assert.equal((await t.post('profile', { viewer: P1, student: 's002', changes: { address: 'קקקקקקק' } })).body.rejected[0]?.field, 'address');
    // what was added is not changed or deleted any more
    const change = await t.post('profile', { viewer: P1, student: 's002', changes: { city: 'מונסי', motherPhone: '' } });
    assert.deepEqual([change.body.status, change.body.rejected.map(r => r.field).sort()], ['none', ['city', 'motherPhone']]);
    // a new e-mail opens access at once (nothing waits), and the parents are told
    const mail = await t.post('profile', { viewer: P1, student: 's002', changes: { motherEmail: 'new-mother@example.test' } });
    assert.deepEqual([mail.body.status, mail.body.flags], ['applied', []]);
    assert.equal((await t.portal('card', { id: 's002', viewer: 'new-mother@example.test' })).status, 200);
    assert.ok(t.transports.log.some(m => m.channel === 'email' && m.to === P1 && /עודכנה כתובת מייל|נוספה כתובת מייל|כתובת מייל/.test(m.text)), 'the parents hear of a new address');
    // הצוות: אין עריכות שממתינות; מה שנוסף מופיע ואפשר לשחזר אותו
    assert.equal((await t.call('GET', '/api/portal/edits?status=pending&student=s002')).body.edits.length, 0);
    const applied = (await t.call('GET', '/api/portal/edits?status=applied&student=s002')).body.edits.find(e => e.changes.some(ch => ch.field === 'city'));
    const rev = await t.call('POST', '/api/portal/edits/decide', { id: applied.id, decision: 'revert' });
    assert.equal(rev.status, 200);
    assert.ok(rev.body.restored.includes('עיר'));
    assert.equal((await t.db.query("SELECT city FROM families WHERE id = 'fam-s002'")).rows[0].city, null);
    // משגיח רואה רק עריכות של תלמידים שבהיקף שלו, ורושם לא רואה כלום
    assert.equal((await t.call('GET', '/api/portal/edits', null, 'mashgiach')).status, 200);

    // ===== תמונה =====
    const photo = `data:image/jpeg;base64,${JPEG.toString('base64')}`;
    const first = await t.post('profile', { viewer: P3, student: 's004', photo });
    assert.deepEqual([first.body.status, first.body.photo], ['applied', 'applied'], 'כשאין תמונה: נשמרת מיד');
    // round 22: a photo that is there is not replaced through the portal, also not by a parent (and there is no setting for it)
    const replace = await t.post('profile', { viewer: P3, student: 's004', photo });
    assert.deepEqual([replace.body.status, replace.body.photo, replace.body.rejected.map(r => r.field)], ['none', null, ['photo']], 'החלפה של תמונה קיימת נדחית');
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { edit: { photo: 'review' } } })).status, 400, 'מצב התמונה קבוע');
    assert.equal((await t.call('GET', `/api/portal/edits/photo?id=${first.body.editId}`)).type, 'image/jpeg');
    await t.db.query("DELETE FROM student_photos WHERE student_id = 's004'");
    assert.equal((await t.post('profile', { viewer: P3, student: 's004', photo: 'data:image/jpeg;base64,AAAA' })).status, 400, 'קובץ שאינו תמונה');
    // round 22: no setting closes the editing (edit.parents is fixed): saving it off is refused, and the parent still fills in
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { edit: { parents: false } } })).status, 400);
    await t.db.query("UPDATE families SET city = NULL WHERE id = 'fam-s004'");
    assert.equal((await t.post('profile', { viewer: P3, student: 's004', changes: { city: 'לוד' } })).body.status, 'applied');
    // round 22 (the user): a staff member fills in as a parent does, and does not change what is there either
    const byStaff = await t.post('profile', { viewer: 'admin@example.test', role: 'staff', student: 's004', changes: { city: 'חיפה' } });
    assert.deepEqual([byStaff.status, byStaff.body.status, byStaff.body.rejected.map(r => r.field)], [200, 'none', ['city']]);
  } finally { await t.close(); }
});

test('הודעות להורים: קהל לפי בחירה וסינון, מי רואה, "הבנתי" (task 4.4: כל הודעה, בלי תדירות), ואישור קריאה', async () => {
  const t = await setup();
  try {
    const save = (body, who = 'admin') => t.call('POST', '/api/portal/messages/save', body, who);
    const shown = async (viewer, id, session) => (await t.portal('card', { id, viewer, session })).body.messages.map(m => m.title);
    assert.equal((await save({ title: '', body: 'x' })).status, 400);
    assert.equal((await save({ title: 'x', body: 'y', audience: { kind: 'students', studentIds: [] } })).status, 400);
    // הודעה לתלמיד אחד, להורים בלבד, פעם אחת
    const one = await save({ title: 'יישר כח ל{שם פרטי}', body: 'כל הכבוד על ההתמדה בשמירת הסדרים.', tone: 'praise', audience: { kind: 'students', studentIds: ['s002'] }, who: ['parent'], frequency: 'first_login' });
    assert.equal(one.status, 200);
    // הודעה לכולם, קבועה
    await save({ title: 'זמני התפילה', body: 'שחרית בשעה 10:00', audience: { kind: 'all' }, frequency: 'pinned' });
    // הודעה לפי הסינון המתקדם (קבוצה), עד שסוגרים
    await save({ title: 'לקבוצת פרידמן', body: 'אסיפה ביום שלישי', audience: { kind: 'filter', filter: { op: 'and', rules: [{ field: 'group', cmp: 'in', values: ['friedman'] }] } }, frequency: 'until_dismissed' });
    // בכל כניסה
    await save({ title: 'בכל כניסה', body: 'תזכורת', audience: { kind: 'students', studentIds: ['s002'] }, frequency: 'every_login' });

    const first = await shown(P1, 's002', 'A');
    assert.equal(first.length, 3, 'ההורה של s002: שלוש הודעות');
    assert.ok(first.some(x => /^יישר כח ל[^{]+$/.test(x)), 'שם הבן במקום {שם פרטי}');
    assert.deepEqual((await shown('9295551001', 's002', 'T')).sort(), ['בכל כניסה', 'זמני התפילה'].sort(), 'התלמיד לא רואה הודעה להורים בלבד');
    assert.ok(!(await shown('9295551001', 's002', 'T')).some(x => x.startsWith('יישר כח')));
    assert.ok((await shown(P3, 's004', 'B')).includes('לקבוצת פרידמן'));
    assert.ok(!(await shown(P1, 's002', 'A')).includes('לקבוצת פרידמן'), 's002 בקבוצה אחרת');

    // task 4.4: the frequency that was sent is ignored; every message is until "הבנתי", and is shown so to the portal
    const ids = (await t.portal('card', { id: 's002', viewer: P1, session: 'A' })).body.messages;
    assert.ok(ids.every(m => m.dismissible === true && m.frequency === 'until_dismissed'));
    await t.post('messages/seen', { viewer: P1, student: 's002', ids: ids.map(m => m.id), session: 'A' });
    assert.ok((await shown(P1, 's002', 'A')).some(x => x.startsWith('יישר כח')), 'באותו חיבור עדיין מוצגת');
    assert.ok((await shown(P1, 's002', 'B')).some(x => x.startsWith('יישר כח')), 'שנשלחה כ"פעם אחת": עד "הבנתי" גם בחיבור הבא');
    // שנשלחה כ"בכל כניסה": "הבנתי" סוגר אותה לתמיד
    const every = ids.find(m => m.title === 'בכל כניסה');
    assert.equal((await t.post('messages/seen', { viewer: P1, student: 's002', dismiss: every.id, session: 'B' })).status, 200);
    assert.ok(!(await shown(P1, 's002', 'B')).includes('בכל כניסה'));
    assert.ok(!(await shown(P1, 's002', 'C')).includes('בכל כניסה'));
    // שנשלחה כ"קבועה": נסגרת ב"הבנתי" כמו כל הודעה
    const pinned = ids.find(m => m.title === 'זמני התפילה');
    assert.equal(pinned.dismissible, true);
    assert.equal((await t.post('messages/seen', { viewer: P1, student: 's002', dismiss: pinned.id, session: 'B' })).status, 200);
    assert.ok(!(await shown(P1, 's002', 'C')).includes('זמני התפילה'));
    // "עד שסוגרים": נסגרת לתמיד
    const fr = (await t.portal('card', { id: 's004', viewer: P3, session: 'X' })).body.messages.find(m => m.title === 'לקבוצת פרידמן');
    await t.post('messages/seen', { viewer: P3, student: 's004', dismiss: fr.id, session: 'X' });
    assert.ok(!(await shown(P3, 's004', 'Y')).includes('לקבוצת פרידמן'));

    // אישור קריאה
    const list = (await t.call('GET', '/api/portal/messages')).body.messages;
    const praise = list.find(m => m.title.startsWith('יישר כח'));
    assert.deepEqual([praise.students, praise.seen], [1, 1]);
    const rec = (await t.call('GET', `/api/portal/messages/receipts?id=${praise.id}`)).body;
    assert.deepEqual(rec.seen.map(r => [r.viewer, r.studentId]), [[P1, 's002']]);
    // תצוגה מקדימה של הקהל
    const pre = await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'filter', filter: { op: 'and', rules: [{ field: 'group', cmp: 'in', values: ['friedman'] }] } } });
    assert.equal(pre.status, 200);
    assert.ok(pre.body.count > 0 && pre.body.count < 30);
    // משגיח: רק תלמידים שבהיקף שלו, ורואה רק את ההודעות שלו
    assert.equal((await save({ title: 'מחוץ להיקף', body: 'x', audience: { kind: 'students', studentIds: ['s003'] } }, 'mashgiach')).status, 403);
    assert.equal((await save({ title: 'מהמשגיח', body: 'לכולם שלי', audience: { kind: 'all' } }, 'mashgiach')).status, 200);
    assert.deepEqual((await t.call('GET', '/api/portal/messages', null, 'mashgiach')).body.messages.map(m => m.title), ['מהמשגיח']);
    assert.ok((await shown(P1, 's002', 'Z')).includes('מהמשגיח'));
    await t.db.query("UPDATE families SET father_email = 'bogrim-parent@example.test' WHERE id = 'fam-s003'");
    await t.call('POST', '/api/portal/settings', { settings: { login: { parentsOffGroups: [] } } });     // "בוגרי קבוצה" סגורה להורים כברירת מחדל (R5); כאן בודקים את ההיקף
    assert.ok(!(await shown('bogrim-parent@example.test', 's003', 'Z')).includes('מהמשגיח'), '"כל התלמידים" של משגיח = התלמידים שבהיקף שלו');
    assert.equal((await t.call('POST', '/api/portal/messages/delete', { id: praise.id }, 'mashgiach')).status, 403);
    // איש צוות באזור האישי רואה את כל ההודעות של התלמיד כתצוגה מקדימה, ולא נרשם שראה
    const asStaff = (await t.portal('card', { id: 's002', viewer: 'admin@example.test', role: 'staff' })).body.messages;
    assert.ok(asStaff.some(m => m.preview && m.title.startsWith('יישר כח')));
    // הפסקה ומחיקה
    await save({ id: praise.id, active: false });
    assert.equal((await t.call('POST', '/api/portal/messages/delete', { id: pinned.id })).status, 200);
    assert.ok(!(await shown(P3, 's004', 'Q')).includes('זמני התפילה'), 'נמחקה: גם מי שלא סגר אותה לא רואה');
  } finally { await t.close(); }
});

test('התראות: המועד הבא לפי תדירות ואזור זמן, לא בשבת; שליחה במייל עם PDF; ברירת מחדל של האדמין; סיכום להורדה', async () => {
  // חישוב המועד (בלי שרת). 2026-11-18 הוא יום רביעי.
  const never = () => false;
  const wed = new Date('2026-11-18T15:00:00Z');               // 10:00 בניו יורק, 17:00 בישראל
  assert.equal(nextRunAt({ frequency: 'off' }, wed, never), null);
  assert.equal(nextRunAt({ frequency: 'daily', send_time: '20:00', timezone: 'America/New_York' }, wed, never).toISOString(), '2026-11-19T01:00:00.000Z');
  assert.equal(nextRunAt({ frequency: 'daily', send_time: '08:00', timezone: 'Asia/Jerusalem' }, wed, never).toISOString(), '2026-11-19T06:00:00.000Z');
  assert.equal(nextRunAt({ frequency: 'weekly', weekday: 0, send_time: '20:00', timezone: 'America/New_York' }, wed, never).toISOString(), '2026-11-23T01:00:00.000Z');
  // יומי ביום שישי בערב לפי השעון של ההורה: נדחה למוצאי שבת, לשעה הראשונה (ברבעי שעה) אחרי צאת השבת בירושלים ועוד חצי שעה (B71)
  const fri = new Date('2026-11-20T15:00:00Z');
  const sat = nextRunAt({ frequency: 'daily', send_time: '18:00', timezone: 'Asia/Jerusalem' }, fri, never);
  assert.equal(sat.toISOString(), '2026-11-21T16:00:00.000Z', 'מוצאי שבת 18:00 בישראל');
  assert.equal(restFor(new Date('2026-11-21T12:00:00Z'), 'Asia/Jerusalem', never), true);
  assert.equal(restFor(new Date('2026-11-22T12:00:00Z'), 'Asia/Jerusalem', never), false);
  // חודשי: בראש חודש (א׳ בטבת תשפ״ז = 11.12.2026 הוא יום שישי; 08:00 בבוקר לפני שבת)
  const month = nextRunAt({ frequency: 'monthly', send_time: '08:00', timezone: 'America/New_York' }, wed, never);
  assert.equal(month.toISOString().slice(0, 10), '2026-12-11');
  assert.equal(validTimezone('Asia/Jerusalem'), true);
  assert.equal(validTimezone('Mars/Olympus'), false);
  // סידור שורה ל־PDF
  // כל קטע הוא { text, ltr } כפי שהוא נמסר לציור, ורווח הוא קטע משלו (B78, src/portal-pdf.mjs)
  assert.deepEqual(rtlRuns('נוכחות 85% בשבוע').filter(r => r.text.trim()).map(r => r.text), ['נוכחות', '85%', 'בשבוע']);
  assert.deepEqual(rtlRuns('12 מתוך 14')[0], { text: '12', ltr: true });
  assert.deepEqual(rtlRuns('(חסידות)').map(r => r.text).join(''), ')חסידות(', 'סוגריים מתהפכים בשורה מימין לשמאל');

  let resting = false;
  // ערוץ הוואטסאפ כבוי כברירת מחדל (עד שהמספר מאומת מהטלפון); כאן מדליקים אותו כדי לבדוק את המסלול
  const t = await setup({ rest: { restAt: () => resting, nextAllowed: d => d }, settings: { notifications: { whatsapp: true, requireApproval: false } } });   // כאן בודקים את השליחה עצמה, בלי השלב של האישור במסך (R9)
  try {
    // רישום בימים האחרונים: שבועי לפי שבוע הישיבה (Q10) מכסה את השבוע שעבר או את השבוע עד כה, לפי היום שבו הבדיקה רצה
    for (let back = 1; back <= 16; back++) {      // round 15: two weeks, so the week before the clock below has marks too
      const day = addDays(localDate(), -back);
      for (const id of ['s002', 's005', 's008', 's011', 's014', 's017', 's020', 's023', 's026', 's029']) await t.db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1,'chb',$2,'present',now(),gen_random_uuid())", [id, day]);
    }
    await t.db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":1}' WHERE key = 'default_threshold'");
    // ההורה בוחר
    assert.equal((await t.post('subscription', { viewer: P1, student: 's002', frequency: 'hourly' })).status, 400);
    assert.equal((await t.post('subscription', { viewer: '9295551001', student: 's002', frequency: 'daily' })).status, 400, 'כניסה בטלפון: אין כתובת לשלוח אליה');
    const set = await t.post('subscription', { viewer: P1, student: 's002', frequency: 'weekly', sendTime: '07:30', weekday: 4, timezone: 'Asia/Jerusalem', channels: ['email', 'whatsapp'], whatsappPhone: '0581234501' });
    assert.equal(set.status, 200);
    assert.deepEqual([set.body.frequency, set.body.sendTime, set.body.weekday, set.body.timezone, set.body.paper], ['weekly', '07:30', 4, 'Asia/Jerusalem', 'a4']);
    assert.ok(set.body.nextAt);
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).body.notifications.saved, true);
    // "שלחו לי עכשיו": מייל עם PDF מצורף, ווואטסאפ (בהדגמה: ההורה לא כתב ב־24 השעות האחרונות ואין תבנית, ולכן מדולג)
    const sentBefore = t.transports.log.length;
    const tried = await t.post('subscription/test', { viewer: P1, student: 's002' });
    assert.equal(tried.status, 200);
    const mail = t.transports.log.slice(sentBefore).find(m => m.to === P1);
    assert.match(mail.subject, /^סיכום נוכחות שבועי – /);
    assert.equal(mail.attachments[0].mime, 'application/pdf');
    assert.ok(mail.attachments[0].size > 5000);
    assert.match(mail.html, /לצפייה באזור האישי/);
    const log = (await t.call('GET', '/api/portal/notifications')).body;
    assert.deepEqual(log.deliveries.map(d => [d.channel, d.status]).sort(), [['email', 'sent'], ['whatsapp', 'skipped']]);
    // כשההורה כתב בוואטסאפ ב־24 השעות האחרונות: הקובץ עצמו נשלח
    await t.db.query("INSERT INTO wa_messages (wa_id, direction, phone, kind, body_enc, status) VALUES ('in-1','in','+972581234501','text',$1,'received')", [cipher.encrypt('שלום')]);
    await t.post('subscription/test', { viewer: P1, student: 's002' });
    assert.ok((await t.call('GET', '/api/portal/notifications')).body.deliveries.some(d => d.channel === 'whatsapp' && d.status === 'sent'));
    // עבודת הרקע: מנוי שהגיע זמנו נשלח פעם אחת, והמועד הבא מתקדם.
    // The clock is set: summaries go out only at a reasonable hour (07:00 to 22:30) and not on Shabbat, so a run at night or on a
    // Sunday (CI) would rightly send nothing.
    // a Monday to Thursday among the last days (the marks above are of the last 8 days), at 10:00 in New York: the summary of that
    // week so far has marks (on a Sunday the new week has none yet, which is "nothing to send")
    const noon = new Date(); noon.setUTCHours(15, 0, 0, 0);
    do noon.setUTCDate(noon.getUTCDate() - 1); while (![1, 2, 3, 4].includes(noon.getUTCDay()));
    t.setClock(noon);
    const due = new Date(noon.getTime() - 60_000);
    await t.db.query('UPDATE portal_subscriptions SET next_at = $2 WHERE viewer = $1', [P1, due]);
    const n1 = t.transports.log.filter(m => m.to === P1).length;
    assert.equal((await t.call('POST', '/api/portal/notifications/run', {})).body.sent >= 1, true);
    assert.equal(t.transports.log.filter(m => m.to === P1).length, n1 + 1);
    await t.call('POST', '/api/portal/notifications/run', {});
    assert.equal(t.transports.log.filter(m => m.to === P1).length, n1 + 1, 'לא נשלח פעמיים');
    assert.ok(new Date((await t.db.query('SELECT next_at FROM portal_subscriptions WHERE viewer = $1', [P1])).rows[0].next_at) > new Date());
    // הורה שכבר לא מקושר לתלמיד: לא נשלח דבר, ונרשמת שורה "דולג" עם הסיבה. הבחירה שלו לא נמחקת (B75): אם יחזור לכרטיס, הסיכום ימשיך.
    await t.post('subscription', { viewer: P3, student: 's004', frequency: 'daily', sendTime: '20:00', timezone: 'America/New_York' });
    await t.db.query("UPDATE families SET father_email = 'someone-else@example.test' WHERE id = 'fam-s004'");
    await t.db.query('UPDATE portal_subscriptions SET next_at = $2 WHERE viewer = $1', [P3, due]);
    await t.call('POST', '/api/portal/notifications/run', {});
    assert.equal((await t.db.query('SELECT frequency FROM portal_subscriptions WHERE viewer = $1', [P3])).rows[0].frequency, 'daily');
    assert.ok((await t.call('GET', '/api/portal/notifications')).body.deliveries.some(d => d.viewer === P3 && d.status === 'skipped' && /אינה משויכת/.test(d.detail ?? '')));
    assert.ok(!t.transports.log.some(m => m.to === P3 && /סיכום נוכחות/.test(m.subject ?? '')));
    // ברירת מחדל של האדמין: מי שלא בחר מקבל לפיה; מי שבחר (גם "בלי") לא משתנה; ורק כתובת שכבר נכנסה פעם (Q6)
    await t.post('activity', { viewer: 'parent9@example.test', action: 'login', detail: { method: 'email' } });
    await t.post('subscription', { viewer: 'parent7@example.test', student: 's008', frequency: 'off' });
    await t.call('POST', '/api/portal/settings', { settings: { notifications: { defaultFrequency: 'monthly', defaultTime: '09:00' } } });
    await t.call('POST', '/api/portal/notifications/run', {});
    const subs = (await t.db.query('SELECT viewer, frequency, source FROM portal_subscriptions ORDER BY viewer')).rows;
    assert.deepEqual(subs.find(s => s.viewer === 'parent9@example.test'), { viewer: 'parent9@example.test', frequency: 'monthly', source: 'default' });
    assert.equal(subs.find(s => s.viewer === 'parent7@example.test').frequency, 'off');
    assert.ok(!subs.some(s => s.viewer === 'parent11@example.test'), 'כתובת שמעולם לא נכנסה: בלי סיכום ברירת מחדל');
    assert.equal(subs.find(s => s.viewer === P1).frequency, 'weekly');
    assert.ok(!subs.some(s => s.viewer === 'parent5@example.test'), 'תלמיד מושהה: בלי התראות');
    await t.call('POST', '/api/portal/settings', { settings: { notifications: { defaultFrequency: 'off' } } });
    await t.call('POST', '/api/portal/notifications/run', {});
    assert.equal((await t.db.query("SELECT frequency FROM portal_subscriptions WHERE viewer = 'parent9@example.test'")).rows[0].frequency, 'off');
    // בשבת: בדיקה לא נשלחת
    resting = true;
    assert.equal((await t.post('subscription/test', { viewer: P1, student: 's002' })).status, 400);
    resting = false;
    // סיכום להורדה מהאזור האישי
    const pdf = await t.portal('report', { student: 's002', viewer: P1, kind: 'weekly', paper: 'letter' });
    assert.equal(pdf.type, 'application/pdf');
    assert.equal(pdf.body.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.equal((await t.portal('report', { student: 's002', viewer: P1, kind: 'custom', from: '2026-10-01', to: 'bad' })).status, 400);
    assert.equal((await t.portal('report', { student: 's004', viewer: P1 })).status, 404);
    // התראות סגורות בהגדרות
    await t.call('POST', '/api/portal/settings', { settings: { notifications: { enabled: false } } });
    assert.equal((await t.post('subscription', { viewer: P1, student: 's002', frequency: 'daily' })).status, 403);
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).body.notifications, null);
  } finally { await t.close(); }
});

test('"תצוגה כהורה": קישור חד פעמי לדקה אחת, רק לתלמיד שבהיקף; והמצב של תלמיד באזור האישי בכרטיס שלו', async () => {
  const t = await setup();
  try {
    const link = await t.call('POST', '/api/portal/preview-link', { studentId: 's002' }, 'mashgiach');
    assert.equal(link.status, 200);
    assert.match(link.body.url, /^https:\/\/parents\.school\.example\/preview#[A-Za-z0-9_-]{30,}$/);
    const token = link.body.url.split('#')[1];
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM portal_preview_tokens WHERE token_hash = $1', [token])).rows[0].n, 0, 'במסד נשמר רק הגיבוב');
    const used = await t.post('preview', { token });
    assert.deepEqual(used.body, { email: 'mashgiach@example.test', name: 'הרב משגיח לדוגמה', student: 's002' });
    assert.equal((await t.post('preview', { token })).status, 410, 'פעם אחת בלבד');
    assert.equal((await t.post('preview', { token: 'x'.repeat(40) })).status, 410);
    assert.equal((await t.call('POST', '/api/portal/preview-link', { studentId: 's003' }, 'mashgiach')).status, 404, 'מחוץ להיקף');
    // פג אחרי דקה
    const late = (await t.call('POST', '/api/portal/preview-link', { studentId: 's002' })).body.url.split('#')[1];
    await t.db.query("UPDATE portal_preview_tokens SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
    assert.equal((await t.post('preview', { token: late })).status, 410);
    // round 21: staff always enter (no switch): turning it off is refused, and the link and the code keep working
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { login: { staff: false } } })).status, 400);
    assert.equal((await t.call('POST', '/api/portal/preview-link', { studentId: 's002' })).status, 200);
    assert.equal((await t.portal('login', { viewer: 'admin@example.test' })).body.role, 'staff');
    // המצב של תלמיד (לכרטיס התלמיד במערכת הרישום)
    await t.post('activity', { viewer: P1, action: 'card', student: 's002' });
    await t.call('POST', '/api/portal/blocks', { studentId: 's002', viewer: P1, mode: 'edit', note: 'בדיקה' });
    const st = (await t.call('GET', '/api/portal/student?id=s002', null, 'mashgiach')).body;
    // R19: the parents' phones on the card sign in too (login.parentPhones, on by default)
    assert.deepEqual(st.accounts.map(a => [a.who, a.kind, a.active]), [['father', 'email', true], ['father', 'phone', true], ['mother', 'phone', true], ['student', 'phone', true]]);
    assert.deepEqual(st.accounts[0].blocked, ['edit']);
    assert.equal(st.accounts[0].visits, 1);
    assert.equal(st.canManage, false);
    assert.equal((await t.call('GET', '/api/portal/student?id=s003', null, 'mashgiach')).status, 404);
    const ov = (await t.call('GET', '/api/portal/overview')).body;
    assert.equal(ov.settings.open, 'open');
    assert.equal(ov.counts.blocks, 1);
    assert.equal(ov.portalKey, true);
  } finally { await t.close(); }
});

test('מעבר מהאזור האישי הישן: חסימות (גם "חסומה בכל מקום" ו"משפחות חסומות"), עריכות שנשמרו רק בו כעריכות שממתינות, תמונות ואנשי צוות', async () => {
  const t = await setup();
  try {
    const empty = (await t.call('GET', '/api/portal/legacy')).body;
    assert.deepEqual([empty.found, empty.blocks, empty.skipped, empty.edits, empty.photos.missing, empty.staff], [false, [], [], [], 0, []]);
    assert.equal((await t.call('GET', '/api/portal/legacy', null, 'mashgiach')).status, 403);
    // הטבלאות של האזור האישי הישן (אותו מבנה, git 363c3dc), בסכמה public של אותו מסד
    await t.db.exec(`CREATE TABLE public.portal_access_blocks (student TEXT NOT NULL, email TEXT NOT NULL, PRIMARY KEY(student,email));
      CREATE TABLE public.portal_edit_blocks (student TEXT NOT NULL, email TEXT NOT NULL, PRIMARY KEY(student,email));
      CREATE TABLE public.portal_changes (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, student TEXT NOT NULL, name TEXT NOT NULL, created TEXT NOT NULL, fields JSONB NOT NULL, photo BYTEA, approved TEXT);
      CREATE TABLE public.portal_change_decisions (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, change_id BIGINT NOT NULL, decision TEXT NOT NULL, actor TEXT NOT NULL);
      CREATE TABLE public.portal_photos (student TEXT PRIMARY KEY, photo BYTEA NOT NULL);
      CREATE TABLE public.portal_staff_accounts (email TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL, scope TEXT NOT NULL, operator BOOLEAN NOT NULL);
      INSERT INTO public.portal_access_blocks VALUES ('s002', ''), ('s004', 'Parent3@Example.test'), ('*', 'Parent9@Example.test'), ('*', 'nobody@example.test'), ('gone', '');
      INSERT INTO public.portal_edit_blocks VALUES ('s004', 'student-account');
      INSERT INTO public.portal_change_decisions (change_id, decision, actor) VALUES (1, 'keep', 'a'), (3, 'keep', 'a'), (3, 'revert', 'a'), (5, 'pending', 'a'), (6, 'approve', 'a');
      INSERT INTO public.portal_staff_accounts VALUES ('admin@example.test', true, 'all', true), ('old-staff@example.test', true, 'all', false), ('off@example.test', false, 'all', false);`);
    // 1: שמור (keep) · 2: בלי החלטה (לא נבדק), ועוד טלפון ושדה שאין לו מקום כאן · 3: בוטל · 4: כבר בכרטיס · 5: ממתין (לא נבדק) · 6: אושר לדעתא (טלפון: הגיע בסנכרון)
    for (const [student, fields] of [['s002', { fatherEmail: 'Kept-Father@example.test' }], ['s002', { motherEmail: 'unreviewed@example.test', fatherPhone: '718-555-0170', address: '770 Eastern Pkwy' }],
      ['s004', { motherEmail: 'reverted@example.test' }], ['s004', { studentEmail: 'student3@example.test' }], ['s006', { usPhone: '929-555-0177' }], ['s004', { fatherPhone: '718-555-0199' }]]) {
      await t.db.query("INSERT INTO public.portal_changes (student, name, created, fields) VALUES ($1, 'x', '2026-01-01', $2)", [student, JSON.stringify(fields)]);
    }
    await t.db.query("UPDATE public.portal_changes SET photo = $1 WHERE id = 2", [JPEG]);
    await t.db.query("INSERT INTO public.portal_photos VALUES ('s010', $1), ('s012', $2)", [JPEG, Buffer.from('not a picture')]);
    await t.db.query("DELETE FROM student_photos WHERE student_id IN ('s002', 's010', 's012')");
    const r = (await t.call('GET', '/api/portal/legacy')).body;
    assert.equal(r.found, true);
    const keys = r.blocks.map(b => `${b.studentId}|${b.viewer}|${b.mode}`);
    assert.ok(keys.includes('s002||access') && keys.includes('s004|parent3@example.test|access'));
    assert.ok(keys.includes('s004|student3@example.test|edit'), '"student-account" = החשבונות של התלמיד עצמו');
    // "חסומה בכל מקום": נכנסת כחסימה של הכתובת בכל תיק שהיא שייכת אליו (B27 b); כתובת שאינה של אף תלמיד מופיעה בשמה עם הסיבה
    assert.ok(r.blocks.some(b => b.studentId === 's010' && b.viewer === 'parent9@example.test' && b.everywhere));
    assert.deepEqual(r.skipped.map(x => `${x.studentId ?? ''}|${x.viewer ?? ''}`).sort(), ['gone|', '|nobody@example.test']);
    assert.ok(r.skipped.every(x => x.reason));
    // עריכות: רק מה שעדיין בתוקף ואינו בכרטיס. מה שנשמר (keep) מסומן נבדק, ומה שאף אחד לא בדק מסומן "לא נבדקה" (B27 a)
    const ed = r.edits.map(e => [e.studentId, e.field, e.value, e.reviewed]).sort((a, b) => a.join().localeCompare(b.join()));
    assert.deepEqual(ed, [['s002', 'fatherEmail', 'Kept-Father@example.test', true], ['s002', 'fatherPhone', '718-555-0170', false], ['s002', 'motherEmail', 'unreviewed@example.test', false], ['s006', 'phone', '929-555-0177', false]]);
    assert.deepEqual(r.notCarried.map(x => [x.label.split(' ')[0], x.count]), [['כתובת', 1]], 'כתובת בשורה אחת לא מיובאת, ומופיעה לבדיקה ביד');
    assert.equal(r.photos.missing, 3, 's002 (עדכון של הורה), s010, ו־s012 (שהקובץ שלו נבדק רק בייבוא)');
    assert.deepEqual(r.staff, ['old-staff@example.test'], 'חשבון צוות ישן בלי משתמש כאן (ולא חשבון כבוי)');
    // לפני הייבוא האב נכנס; אחריו התיק חסום. "משפחות חסומות": רק המיילים של ההורים (B27 c), והתלמיד עצמו עדיין נכנס
    assert.equal((await t.portal('login', { viewer: P1 })).body.role, 'family');
    const done = (await t.call('POST', '/api/portal/legacy/import-blocks', { extraIds: 's008, nope\ns002' })).body;
    assert.deepEqual(done.unknownIds, ['nope']);
    assert.equal((await t.portal('login', { viewer: P1 })).body.reason, 'blocked');
    assert.equal((await t.portal('login', { viewer: P3 })).body.reason, 'blocked');
    const s008 = (await t.db.query("SELECT viewer FROM portal_blocks WHERE student_id = 's008' ORDER BY viewer")).rows.map(x => x.viewer);
    assert.ok(s008.length >= 1 && s008.every(v => v.includes('@')), 'בתיק של s008 נחסמים רק המיילים של ההורים, לא כל התיק');
    assert.equal((await t.portal('login', { viewer: 'parent7@example.test' })).body.reason, 'blocked');
    const phone8 = (await t.db.query("SELECT phone FROM students WHERE id = 's008'")).rows[0].phone;
    if (phone8) assert.equal((await t.portal('login', { viewer: phone8 })).body.role, 'family', 'התלמיד s008 עצמו נכנס (בטלפון שלו)');
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM portal_blocks WHERE note = 'יובא מהאזור האישי הישן'")).rows[0].n, done.added);
    assert.equal((await t.call('POST', '/api/portal/legacy/import-blocks', {})).body.added, 0, 'פעם שנייה: אין מה להוסיף');
    // העריכות נכנסות כעריכות שממתינות לאישור, בשם "האזור האישי הישן"; פעם שנייה לא מוסיפה כלום
    const edits = (await t.call('POST', '/api/portal/legacy/import-edits', {})).body;
    assert.equal(edits.added, 3, 's002 נבדקה, s002 לא נבדקה, s006 לא נבדקה');
    const waiting = (await t.call('GET', '/api/portal/edits?status=pending')).body.edits.filter(e => e.viewerKind === 'legacy');
    assert.equal(waiting.length, 3);
    assert.ok(waiting.some(e => e.flags.includes('legacy-unreviewed')) && waiting.some(e => !e.flags.includes('legacy-unreviewed')));
    assert.equal((await t.call('POST', '/api/portal/legacy/import-edits', {})).body.added, 0);
    assert.equal((await t.call('GET', '/api/portal/legacy')).body.editsImported, 2);
    // תמונות: רק תמונה תקינה, ורק לתלמיד שאין לו
    const ph = (await t.call('POST', '/api/portal/legacy/import-photos', {})).body;
    assert.deepEqual([ph.added, ph.skipped.length], [2, 1]);
    assert.equal((await t.db.query("SELECT mime FROM student_photos WHERE student_id = 's010'")).rows[0].mime, 'image/jpeg');
    assert.equal((await t.call('POST', '/api/portal/legacy/import-photos', {})).body.added, 0);
    // הטבלאות הישנות לא נגעו בהן, ושום דבר לא נכתב בהן
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM public.portal_access_blocks')).rows[0].n, 5);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'portal.legacy_import'")).rows[0].n, 6);
    assert.equal((await t.call('POST', '/api/portal/legacy/import-blocks', {}, 'mashgiach')).status, 403);
    assert.equal((await t.call('POST', '/api/portal/legacy/import-edits', {}, 'mashgiach')).status, 403);
  } finally { await t.close(); }
});

test('מחברים: כל כלי של האזור האישי עובר דרך נתיב קיים, עם אותה בדיקת הרשאה; והעוזר הפנימי רק מציע', async () => {
  const t = await setup();
  try {
    const tools = portalMcpTools();
    assert.equal(new Set(tools.map(x => x.name)).size, tools.length);
    assert.ok(tools.every(x => x.name.startsWith('portal_') && x.perm && x.title && x.description && x.input?.type === 'object'));
    assert.ok(tools.filter(x => /save|delete|decide|set|link/.test(x.name)).every(x => x.write), 'כל פעולת כתיבה מסומנת');
    const used = [];
    const apiFor = who => ({ call: async (route, { query = {}, body } = {}) => {
      used.push(route);
      const [method, path] = route.split(' ');
      const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
      const res = await t.call(method, `${path}${[...qs].length ? `?${qs}` : ''}`, method === 'POST' ? body ?? {} : null, who);
      if (res.status !== 200) throw Object.assign(new Error(res.body?.error ?? String(res.status)), { status: res.status });
      return res.body;
    } });
    const run = (name, args = {}, who = 'admin') => tools.find(x => x.name === name).run(args, apiFor(who));
    assert.equal((await run('portal_overview')).settings.open, 'open');
    assert.equal((await run('portal_settings_save', { settings: { show: { publishHour: 22 } } })).settings.show.publishHour, 22);
    // calc-line round: show.late (and show.approvals) in a save are ignored, not refused
    const ignored = await run('portal_settings_save', { settings: { show: { late: true, approvals: false } } });
    assert.ok(!('late' in ignored.settings.show) && !('approvals' in ignored.settings.show));
    const kept = (await t.db.query("SELECT value FROM settings WHERE key = 'portal'")).rows[0].value;
    assert.equal((typeof kept === 'string' ? JSON.parse(kept) : kept).show.late, false, 'the stored value stays');
    assert.equal((await run('portal_student', { studentId: 's002' })).accounts.length, 4, 'the father\'s e-mail, both parents\' phones, the student\'s phone (R19)');
    assert.equal((await run('portal_message_preview', { audience: { kind: 'students', studentIds: ['s002', 's004'] } })).count, 2);
    const saved = await run('portal_message_save', { title: 'בדיקה', body: 'שלום {שם פרטי}', audience: { kind: 'students', studentIds: ['s002'] }, frequency: 'first_login' });
    const id = saved.message?.id ?? saved.id;
    assert.ok(Number.isInteger(id));
    assert.equal((await run('portal_messages_list')).messages.length, 1);
    assert.ok(await run('portal_message_receipts', { id }));
    await run('portal_message_delete', { id });
    assert.equal((await run('portal_messages_list')).messages.length, 0);
    // the tab "עריכות פרטים" opens on "all" and has no "waiting" filter (the user, 2026-11-23): nor has the tool
    assert.deepEqual(tools.find(x => x.name === 'portal_edits_list').input.properties.status.enum, ['applied', 'rejected', 'reverted']);
    assert.deepEqual((await run('portal_edits_list')).edits, []);
    assert.ok(!tools.some(x => x.name === 'portal_requests_list'), 'round 22: no requests for approval');
    assert.deepEqual(tools.find(x => x.name === 'portal_block_set').input.properties.mode.enum, ['access', 'edit']);
    await assert.rejects(run('portal_block_set', { studentId: 's002', mode: 'request', note: 'בדיקה' }), e => e.status === 400);
    await run('portal_block_set', { studentId: 's002', mode: 'edit', note: 'בדיקה' });
    assert.equal((await run('portal_blocks_list')).blocks.length, 1);
    await run('portal_block_set', { studentId: 's002', mode: 'edit', blocked: false });
    assert.equal((await run('portal_blocks_list')).blocks.length, 0);
    assert.ok(Array.isArray((await run('portal_activity', { studentId: 's002' })).rows ?? (await run('portal_activity', { studentId: 's002' })).activity));
    assert.ok(await run('portal_notifications'));
    assert.match((await run('portal_preview_link', { studentId: 's002' })).url, /\/preview#/);
    // אותה בדיקת הרשאה כמו במסך: משגיח לא משנה הגדרות, ולא רואה תלמיד מחוץ להיקף
    await assert.rejects(run('portal_settings_save', { settings: { show: { late: false } } }, 'mashgiach'), e => e.status === 403);
    // פתיחה וסגירה לא משתנות במחבר בכלל, גם לא אצל מנהל (רק במסך, או בעוזר באישור בכרטיס) (B88)
    await assert.rejects(run('portal_settings_save', { settings: { open: 'closed' } }), e => e.status === 403);
    await assert.rejects(run('portal_student', { studentId: 's003' }, 'mashgiach'), e => e.status === 404);
    assert.equal((await t.call('GET', '/api/portal/overview')).body.settings.open, 'open');
    // כל נתיב שכלי קורא לו קיים במודול
    const mod = portalModule({ db: t.db, cipher });
    for (const route of new Set(used)) assert.equal(typeof mod.routes[route], 'function', route);
    // רשימת התלמידים לבחירת קהל: רק מההיקף של המשתמש
    const mine = (await t.call('GET', '/api/portal/students', null, 'mashgiach')).body.students;
    const all = (await t.call('GET', '/api/portal/students')).body.students;
    assert.ok(mine.length > 0 && mine.length < all.length);
    assert.ok(mine.every(x => ['קבוצת פרידמן', 'קבוצת ארשינוב'].includes(x.group) || /פרידמן|ארשינוב/.test(x.group ?? '')));
    // העוזר הפנימי: קריאה ישירה, כתיבה רק כהצעה שהמשתמש מאשר
    const admin = await mod.loadPrincipal('u-admin').catch(() => null) ?? await mod.loadPrincipal((await t.db.query('SELECT id FROM users WHERE email = $1', [DEMO_USERS.admin.email])).rows[0].id);
    const countMessages = async () => (await t.db.query('SELECT count(*)::int AS n FROM portal_messages')).rows[0].n;
    const before = await countMessages();
    const proposals = [];
    const ai = portalAiTools({ me: admin, propose: (kind, action, card) => { proposals.push({ kind, action, card }); return { proposed: true }; }, routes: mod.routes });
    const names = ai.map(x => x.name);
    assert.ok(names.includes('portal_overview') && names.includes('propose_portal_message'));
    assert.equal((await ai.find(x => x.name === 'portal_overview').run({})).settings.open, 'open');
    // the assistant's "עריכות פרטים" as the tab: all by default, no "waiting" filter (an old edit that waits is in "all")
    const aiEdits = ai.find(x => x.name === 'portal_edits');
    assert.deepEqual(aiEdits.input_schema.properties.status.enum, ['applied', 'rejected', 'reverted']);
    await t.db.query("INSERT INTO portal_edits (student_id, viewer, viewer_kind, relation, changes, status) VALUES ('s002', 'האזור האישי הישן', 'legacy', 'parent', $1, 'pending'), ('s002', $2, 'email', 'parent', $3, 'applied')",
      [JSON.stringify({ city: { from: null, to: 'מונסי' } }), P1, JSON.stringify({ country: { from: null, to: 'ארה"ב' } })]);
    assert.deepEqual((await aiEdits.run({})).edits.map(e => e.status).sort(), ['applied', 'pending']);
    assert.deepEqual((await aiEdits.run({ status: 'pending' })).edits.map(e => e.status).sort(), ['applied', 'pending'], 'an old "pending" is "all"');
    assert.deepEqual((await aiEdits.run({ status: 'applied' })).edits.map(e => e.status), ['applied']);
    assert.deepEqual((await run('portal_edits_list')).edits.map(e => e.status).sort(), ['applied', 'pending']);
    await ai.find(x => x.name === 'propose_portal_message').run({ title: 'הודעה', body: 'תוכן', audience: { kind: 'students', studentIds: ['s002'] } });
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].action.route, 'POST /api/portal/messages/save');
    assert.equal(await countMessages(), before, 'הצעה בלבד: שום דבר לא נשמר');
    assert.deepEqual(portalAiTools({ me: admin, propose: null, routes: mod.routes }).filter(x => x.name.startsWith('propose_')), []);
  } finally { await t.close(); }
});

test('מבחן סרוק הולך אחרי הציונים: מוסתר כשהציונים כבויים או כשבמבחן נקבע שלא להציג, גם בהורדה לפי מזהה', async () => {
  const t = await setup();
  try {
    const PDF = Buffer.from('%PDF-1.4 test');
    await t.db.query("INSERT INTO events (id, kind, title, on_date, created_by) VALUES ('e-shown', 'exam', 'מבחן מוצג', '2026-11-10', 'u-admin'), ('e-hidden', 'exam', 'מבחן לא מוצג', '2026-11-11', 'u-admin')");
    await t.db.query("UPDATE events SET grades_to_parents = false WHERE id = 'e-hidden'");
    for (const [id, title] of [['doc-shown', 'סריקה מוצגת'], ['doc-hidden', 'סריקה לא מוצגת'], ['doc-plain', 'אישור רפואי']]) {
      await t.db.query("INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain) VALUES ($1, 's002', $2, 'מבחן', 'external', 'application/pdf', $3, $4)", [id, title, PDF.length, PDF]);
    }
    await t.db.query("INSERT INTO event_invitees (event_id, student_id, grade, document_id) VALUES ('e-shown', 's002', 90, 'doc-shown'), ('e-hidden', 's002', 40, 'doc-hidden')");
    const ids = async () => (await t.portal('card', { id: 's002', viewer: P1 })).body.documents?.map(d => d.id).filter(id => id.startsWith('doc-')).sort() ?? null;
    const file = async id => (await t.portal('document', { student: 's002', viewer: P1, id })).status;
    assert.deepEqual(await ids(), ['doc-plain', 'doc-shown'], 'סריקה של מבחן שהציונים שלו לא מוצגים להורים לא ברשימה');
    assert.deepEqual([await file('doc-shown'), await file('doc-plain'), await file('doc-hidden')], [200, 200, 404]);
    assert.deepEqual((await t.portal('student', { id: 's002', viewer: P1 })).body.documents.map(d => d.id).filter(id => id.startsWith('doc-')).sort(), ['doc-plain', 'doc-shown']);
    // הציונים כבויים באזור האישי: גם הסריקות נעלמות, מהרשימה ומההורדה; מסמך רגיל נשאר
    await t.call('POST', '/api/portal/settings', { settings: { show: { grades: false } } });
    assert.deepEqual(await ids(), ['doc-plain']);
    assert.deepEqual([await file('doc-shown'), await file('doc-plain')], [404, 200]);
    assert.equal((await t.portal('student', { id: 's002', viewer: P1 })).body.grades, null, 'גם בממשק הישן מה שכובה לא נשלח');
    // המסמכים כבויים והציונים דלוקים: רק הסריקה של מבחן מוצג (מהלשונית של הציונים), לא מסמך אחר
    await t.call('POST', '/api/portal/settings', { settings: { show: { grades: true, documents: false } } });
    assert.equal(await ids(), null);
    assert.deepEqual([await file('doc-shown'), await file('doc-plain'), await file('doc-hidden')], [200, 404, 404]);
    assert.deepEqual((await t.portal('student', { id: 's002', viewer: P1 })).body.documents, []);
  } finally { await t.close(); }
});
