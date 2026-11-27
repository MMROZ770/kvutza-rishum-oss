// סבב 10: רשימות מעקב. רשימות והרשאות, תזמון ההתראות (שעון ניו יורק, שבת ויום טוב), נוסח ההודעות מול נוכחות אמיתית במסד,
// הגיליונות מול לקוח Google מדומה, והחיבורים (MCP והעוזר הפנימי).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { nextRun, restAt, nextAllowed, cleanSchedule, dayInfo, dayPhrase, whenWord, composeMessage } from '../src/tracking-core.mjs';
import { scheduleText, cleanSheetSettings } from '../public/tracking-shared.mjs';
import { hebrewDate } from '../public/hebrew.mjs';
import { trackingModule } from '../src/tracking.mjs';
import { writeRequests } from '../src/tracking-sheets.mjs';
import { trackingMcpTools, trackingAiTools } from '../src/tracking-tools.mjs';
import { remindersModule } from '../src/reminders.mjs';
import { zonedTime, localDate, addDays, weekdayOf } from '../src/schedule.mjs';

const cipher = internalCipher('a7'.repeat(32));
const DAY = '2026-11-17';                                   // יום שלישי: ארבעה סדרים
const NIGHT = zonedTime(DAY, '23:30');                      // "עכשיו" של הבדיקות: אחרי כל הסדרים של היום
const NAMES = { s001: 'כהן מנחם מענדל', s004: 'גולדברג מנחם מענדל', s007: 'קליין מנחם מענדל', s010: 'שוורץ מנחם מענדל' };

/** מסד עם תלמידים, משגיחים, ונוכחות של יום אחד (כולם בקבוצת הרב פרידמן) */
async function seeded() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  await db.query(`UPDATE settings SET value = '{"kind":"count","value":1}' WHERE key = 'default_threshold'`);
  await db.query("UPDATE users SET phone = '+19295550100' WHERE id = 'u-admin'");
  for (const [id, name, phone] of [['u-mash', 'משגיח א', '+19295550111'], ['u-mash2', 'משגיח ב', '+19295550112']]) {
    // round 22: a new mashgiach is limited to his groups by default; these two were saved as "all students" (as migration 051 keeps the old ones)
    await db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash, scope_all) VALUES ($1, $2, $3, $4, 'mashgiach', $5, true)", [id, name, `${id}@example.test`, phone, await hashPassword(`${id}-pass`)]);
  }
  // משגיח ב רואה רק את "בוגרי קבוצה"
  await db.query("UPDATE users SET scope_all = false WHERE id = 'u-mash2'");
  await db.query("INSERT INTO user_scopes VALUES ('u-mash2', 'group', 'bogrim')");
  const mark = (s, seder, status) => db.query('INSERT INTO attendance_marks VALUES ($1,$2,$3,$4,$5,gen_random_uuid())', [s, seder, DAY, status, `${DAY}T17:00:00Z`]);
  for (const sd of ['chb', 'nb', 'na', 'che']) { await mark('s001', sd, 'absent'); await mark('s004', sd, 'present'); }
  await mark('s007', 'chb', 'present'); await mark('s007', 'nb', 'present'); await mark('s007', 'na', 'absent'); await mark('s007', 'che', 'absent');
  await db.query("INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, created_by) VALUES ('ap-t', 'home', $1, 'chb', $1, 'che', 'u-admin')", [DAY]);
  await db.query("INSERT INTO approval_students VALUES ('ap-t', 's010')");
  return db;
}

async function app({ now = () => NIGHT, trackingSheetApi } = {}) {
  const db = await seeded();
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports, now, trackingSheetApi }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const users = { ...DEMO_USERS, mash: { email: 'u-mash@example.test', password: 'u-mash-pass' }, mash2: { email: 'u-mash2@example.test', password: 'u-mash2-pass' } };
  const call = async (method, path, body, who = 'admin') => {
    if (!jar[who]) {
      const r = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: users[who].email, password: users[who].password }) });
      jar[who] = r.headers.get('set-cookie').split(';')[0];
    }
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie: jar[who] }, body: body && JSON.stringify(body) });
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  return { db, transports, call, close: async () => { server.close(); await db.close(); } };
}

test('lists: an admin creates a list for a mashgiach; owner, shares (view / edit), scope, manager sees all, delete', async () => {
  const t = await app();
  try {
    const made = await t.call('POST', '/api/tracking/save', { title: 'נוכחות חלשה בחסידות בוקר', ownerId: 'u-mash', studentIds: ['s001', 's004', 's003'], memberNote: 'שיחה עם ההורים' });
    assert.equal(made.status, 200);
    assert.equal(made.body.added, 3);
    const id = made.body.id;

    // המשגיח רואה את הרשימה שלו, כמי שהיא שלו
    const mine = await t.call('GET', '/api/tracking', null, 'mash');
    assert.equal(mine.body.lists.length, 1);
    assert.equal(mine.body.lists[0].mine, true);
    assert.equal(mine.body.lists[0].canAdmin, true);
    assert.equal(mine.body.canManageAll, false);
    // משגיח אחר לא רואה אותה, וגם לא בקישור ישיר
    assert.equal((await t.call('GET', '/api/tracking', null, 'mash2')).body.lists.length, 0);
    assert.equal((await t.call('GET', `/api/tracking/list?id=${id}`, null, 'mash2')).status, 404);
    assert.equal((await t.call('POST', '/api/tracking/members', { id, add: ['s006'] }, 'mash2')).status, 404);
    // משגיח לא יוצר רשימה בשביל משגיח אחר
    assert.equal((await t.call('POST', '/api/tracking/save', { title: 'x', ownerId: 'u-mash2' }, 'mash')).status, 403);

    // שיתוף לצפייה: רואה רק את מי שבהיקף שלו, ולא עורך
    assert.equal((await t.call('POST', '/api/tracking/save', { id, shares: [{ userId: 'u-mash2', edit: false }] }, 'mash')).status, 200);
    const shared = await t.call('GET', `/api/tracking/list?id=${id}`, null, 'mash2');
    assert.equal(shared.status, 200);
    assert.equal(shared.body.list.access, 'view');
    assert.deepEqual(shared.body.members.map(m => m.id), ['s003']);       // s001, s004 בקבוצת הרב פרידמן
    assert.equal(shared.body.list.hidden, 2);
    assert.equal((await t.call('POST', '/api/tracking/members', { id, add: ['s006'] }, 'mash2')).status, 403);
    // עם עריכה: מוסיף תלמיד שהוא רואה, ולא תלמיד שאינו בהיקף שלו
    await t.call('POST', '/api/tracking/save', { id, shares: [{ userId: 'u-mash2', edit: true }] }, 'mash');
    assert.equal((await t.call('POST', '/api/tracking/members', { id, add: ['s006'] }, 'mash2')).body.added, 1);
    assert.equal((await t.call('POST', '/api/tracking/members', { id, add: ['s007'] }, 'mash2')).status, 404);
    // רק מי שהרשימה שלו משנה את השיתוף ומוחק
    assert.equal((await t.call('POST', '/api/tracking/save', { id, shares: [] }, 'mash2')).status, 403);
    assert.equal((await t.call('POST', '/api/tracking/delete', { id }, 'mash2')).status, 403);

    // מנהל רואה את כל הרשימות ועורך אותן
    const all = await t.call('GET', '/api/tracking?owner=all', null, 'manager');
    assert.equal(all.body.canManageAll, true);
    assert.ok(all.body.lists.some(l => l.id === id && l.ownerName === 'משגיח א'));
    assert.equal((await t.call('POST', '/api/tracking/save', { id, title: 'נוכחות חלשה (עודכן)' }, 'manager')).status, 200);
    assert.equal((await t.call('GET', '/api/tracking?owner=me', null, 'manager')).body.lists.length, 0);

    // סימון ליד שם, והרשימות של תלמיד בכרטיס
    const marks = await t.call('GET', '/api/tracking/marks', null, 'mash');
    assert.deepEqual(marks.body.marks.s001, [id]);
    assert.equal(marks.body.lists[id].mine, true);
    const card = await t.call('GET', '/api/tracking/student?id=s001', null, 'mash');
    assert.equal(card.body.lists[0].note, 'שיחה עם ההורים');
    // רושם: אין גישה בכלל
    assert.equal((await t.call('GET', '/api/tracking', null, 'registrar')).status, 403);

    // הסרה, ומחיקה בידי מי שהרשימה שלו
    assert.equal((await t.call('POST', '/api/tracking/members', { id, remove: ['s003'] }, 'mash')).body.removed, 1);
    assert.equal((await t.call('POST', '/api/tracking/delete', { id }, 'mash')).status, 200);
    assert.equal((await t.call('GET', `/api/tracking/list?id=${id}`, null, 'mash')).status, 404);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM tracking_members')).rows[0].n, 0);
  } finally { await t.close(); }
});

test('schedule: chosen days and several times a day, weekly, New York time across the clock change', () => {
  assert.deepEqual(cleanSchedule({}), { every: 'daily', days: [0, 1, 2, 3, 4, 5], times: ['21:45'] });
  assert.deepEqual(cleanSchedule({ every: 'daily', days: [4, 4, 9, 1], times: ['21:45', '08:00', '25:00', '08:00'] }), { every: 'daily', days: [1, 4], times: ['08:00', '21:45'] });
  assert.deepEqual(cleanSchedule({ every: 'weekly', days: [3, 5], times: ['10:00', '20:00'] }), { every: 'weekly', days: [3], times: ['10:00'] });
  assert.equal(scheduleText({ every: 'daily', days: [0, 1, 2, 3, 4, 5], times: ['21:45'] }), 'כל יום (א׳–ו׳) ב־21:45');
  assert.equal(scheduleText({ every: 'daily', days: [0, 2, 4], times: ['08:00', '21:45'] }), 'א׳ ג׳ ה׳ ב־08:00 וב־21:45');
  assert.equal(scheduleText({ every: 'weekly', days: [0], times: ['09:00'] }), 'פעם בשבוע: יום ראשון ב־09:00');

  const s = { every: 'daily', days: [0, 1, 2, 3, 4], times: ['08:00', '21:45'] };
  // יום חמישי בבוקר: הערב באותו יום
  assert.equal(nextRun(s, zonedTime('2026-11-19', '10:00')).toISOString(), zonedTime('2026-11-19', '21:45').toISOString());
  // יום חמישי בלילה: שישי ושבת לא נבחרו, אז יום ראשון בבוקר
  assert.equal(nextRun(s, zonedTime('2026-11-19', '22:00')).toISOString(), zonedTime('2026-11-22', '08:00').toISOString());
  // פעם בשבוע: יום ראשון ב־09:00
  const weekly = nextRun({ every: 'weekly', days: [0], times: ['09:00'] }, zonedTime('2026-11-20', '12:00'));
  assert.equal(weekly.toISOString(), zonedTime('2026-11-22', '09:00').toISOString());
  // מעבר לשעון חורף (1 בנובמבר 2026): 08:00 בניו יורק הוא 12:00 UTC לפני, ו־13:00 UTC אחרי
  assert.equal(nextRun({ days: [6], times: ['08:00'] }, zonedTime('2026-10-30', '12:00')).getUTCHours(), 12);
  assert.equal(nextRun({ days: [0], times: ['08:00'] }, zonedTime('2026-10-31', '12:00')).getUTCHours(), 13);
  assert.equal(localDate(nextRun({ days: [0], times: ['08:00'] }, zonedTime('2026-10-31', '12:00'))), '2026-11-01');
});

test('Shabbat and Yom Tov (New York): nothing is sent, what is due goes out right after', () => {
  assert.equal(restAt(zonedTime('2026-11-20', '12:00')), false);          // יום שישי בצהריים
  assert.equal(restAt(zonedTime('2026-11-20', '16:15')), true);           // סמוך לכניסת השבת (שקיעה 16:34)
  assert.equal(restAt(zonedTime('2026-11-21', '12:00')), true);           // שבת
  assert.equal(restAt(zonedTime('2026-11-21', '18:30')), false);          // מוצאי שבת
  assert.equal(restAt(zonedTime('2026-11-19', '21:45')), false);          // יום חמישי בערב
  assert.equal(restAt(zonedTime('2027-04-22', '12:00')), true);           // פסח, יום ראשון
  assert.equal(restAt(zonedTime('2027-04-23', '10:00')), true);           // פסח, יום שני (גלויות)
  assert.equal(restAt(zonedTime('2027-04-25', '12:00')), false);          // חול המועד
  assert.equal(restAt(zonedTime('2026-10-04', '12:00')), true);           // שמחת תורה (גלויות)
  const after = nextAllowed(zonedTime('2026-11-20', '20:00'));
  assert.equal(localDate(after), '2026-11-21');
  assert.ok(after > zonedTime('2026-11-21', '17:10') && after < zonedTime('2026-11-21', '17:50'), after.toISOString());
  assert.equal(restAt(after), false);
  assert.equal(restAt(new Date(after.getTime() - 5 * 60_000)), true);
  // ערב פסח שחל ביום רביעי, ואחריו שבת: הכל נשלח במוצאי השבת
  assert.equal(localDate(nextAllowed(zonedTime('2027-04-21', '21:00'))), '2027-04-24');
  // מחוץ לשבת: מיד
  const thu = zonedTime('2026-11-19', '21:45');
  assert.equal(nextAllowed(thu).getTime(), thu.getTime());
});

test('the three messages (and a shared-filter rule) against the attendance in the database', async () => {
  const t = await app();
  try {
    const { body: { id } } = await t.call('POST', '/api/tracking/save', { title: 'מעקב שלישי', studentIds: ['s001', 's004', 's007', 's010'] });
    const preview = async (kind, options = {}) => (await t.call('POST', '/api/tracking/preview', { listId: id, kind, options })).body;

    const sum = await preview('summary');
    assert.equal(sum.title, 'מעקב "מעקב שלישי": נתוני הנוכחות היום');
    assert.ok(sum.body.startsWith('להלן נתוני הנוכחות היום של 4 התלמידים שבמעקב "מעקב שלישי":\n'), sum.body);
    assert.match(sum.body, new RegExp(`${NAMES.s001} \\(צפת\\) לא נכח היום באף סדר;`));
    assert.match(sum.body, new RegExp(`${NAMES.s004} \\(לוד\\) נכח היום בכל הסדרים;`));
    assert.match(sum.body, new RegExp(`${NAMES.s007} \\(טבריה\\) נכח היום ב־2 מתוך 4 סדרים \\(חסר: נגלה אחה"צ, חסידות ערב\\)`));
    assert.match(sum.body, new RegExp(`${NAMES.s010} \\(אור יהודה\\) היה היום באישור בכל הסדרים\\.$`));
    // החלשים קודם
    const worst = await preview('summary', { order: 'worst' });
    assert.ok(worst.body.split('\n')[1].startsWith(NAMES.s001));

    // רק מי שלא נכח יום שלם בלי אישור (s010 באישור: לא נכלל)
    const absent = await preview('absent_day');
    assert.equal(absent.title, 'מעקב "מעקב שלישי": תלמיד אחד לא נכח היום באף סדר');
    assert.equal(absent.body, `לא נכחו היום באף סדר, בלי אישור (1 מתוך 4 שבמעקב "מעקב שלישי"):\n${NAMES.s001} (צפת)`);

    // רק מי שנכח ביותר מ־X סדרים
    const better = await preview('improved', { min: 3 });
    assert.equal(better.body, `נכחו היום ביותר מ־3 סדרים (1 מתוך 4 שבמעקב "מעקב שלישי"):\n${NAMES.s004} (לוד): 4 סדרים מתוך 4`);
    const one = await preview('improved', { min: 1 });
    assert.match(one.title, /2 נכחו היום ביותר מ־סדר/);

    // כל כלל מהסינון המשותף: לפחות שני חיסורים היום
    const rule = await preview('filter', { filter: { op: 'and', rules: [{ field: 'absences', cmp: 'gte', value: 2, period: { kind: 'today' } }] } });
    assert.match(rule.body, new RegExp(NAMES.s001));
    assert.match(rule.body, new RegExp(NAMES.s007));
    assert.doesNotMatch(rule.body, new RegExp(NAMES.s004));

    // יום בלי רישום: אין מה לשלוח (בתצוגה המקדימה מוצג "אין מה לדווח" עם ההסבר)
    const yesterday = await preview('summary', { span: 'yesterday' });
    assert.equal(yesterday.noAttendance, true);

    // שבוע: אחוזים וימים בלי אף סדר
    const week = await preview('summary', { span: 'week' });
    assert.match(week.body, new RegExp(`${NAMES.s001} \\(צפת\\) נכח ב־0 מתוך 4 סדרים \\(0%\\), יום אחד בלי אף סדר`));
    assert.match(week.body, /בשבוע האחרון/);

    // "שלח לי עכשיו": הודעה במערכת, בערוץ שנבחר, ובהיסטוריה
    const sent = await t.call('POST', '/api/tracking/run', { listId: id, kind: 'absent_day', channels: ['sms'] });
    assert.equal(sent.body.sent, true);
    assert.equal(sent.body.held, false);
    assert.ok(t.transports.log.some(m => m.channel === 'sms' && m.to === '+19295550100' && m.text.includes(NAMES.s001)));
    const detail = await t.call('GET', `/api/tracking/list?id=${id}`);
    assert.equal(detail.body.sent[0].title, absent.title);
    assert.equal(detail.body.sent[0].manual, true);
    const bell = await t.call('GET', '/api/reminders/alerts');
    assert.ok(bell.body.items.some(x => x.title === absent.title && x.link === `/tracking/${id}/history`));

    // צירוף פונקציות: מצב יום ונוסח, בלי מסד
    assert.equal(whenWord(DAY, DAY), 'היום');
    assert.equal(whenWord(DAY, addDays(DAY, 1)), 'אתמול');
    const info = dayInfo({ cells: ['P', 'L', 'A', '-'], minutes: [null, 12, null, null] }, [{ name: 'א' }, { name: 'ב' }, { name: 'ג' }, { name: 'ד' }], [0, 1, 2, 3]);
    assert.deepEqual([info.held, info.attended, info.absent], [3, 2, 1]);
    assert.equal(dayPhrase(info), 'נכח היום ב־2 מתוך 3 סדרים (חסר: ג; איחר: ב 12 דק׳)');
    assert.equal(composeMessage({ kind: 'absent_day', list: { title: 'x' }, rows: [{ id: 'a', name: 'a', info }], matched: new Set(), day: DAY, sendDay: DAY }), null);
  } finally { await t.close(); }
});

test('alerts: saving, the scheduler runs each one once, delivers now on a weekday and holds it over Shabbat', async () => {
  const db = await seeded();
  const transports = demoTransports();
  let clock = zonedTime(DAY, '21:46');
  const now = () => clock;
  const reminders = remindersModule({ db, transports, now });
  const mod = trackingModule({ db, reminders, now, demo: true });
  try {
    const admin = await loadPrincipal(db, 'u-admin');
    const { id } = await mod.saveList(admin, { title: 'ערב', studentIds: ['s001', 's004', 's007', 's010'] });
    const alert = await mod.saveAlert(admin, { listId: id, kind: 'summary', schedule: { days: [2], times: ['21:45'] }, channels: ['email'], targets: { email: ['night@example.test'] } });
    assert.equal(alert.nextRunAt, zonedTime('2026-11-24', '21:45').toISOString());          // השבוע הבא (21:45 של היום כבר עבר)
    // ההתראה הגיעה: מזיזים אותה לרגע שעבר, והמתזמן מריץ אותה פעם אחת
    await db.query('UPDATE tracking_alerts SET next_run_at = $2 WHERE id = $1', [alert.id, zonedTime(DAY, '21:45')]);
    assert.equal(await mod.runDue(), 1);
    assert.equal(await mod.runDue(), 0);
    const mail = transports.log.filter(m => m.channel === 'email' && m.to === 'night@example.test');
    assert.equal(mail.length, 1);
    assert.equal(mail[0].subject, 'מעקב "ערב": נתוני הנוכחות היום');
    assert.match(mail[0].text, new RegExp(NAMES.s004));
    const row = (await db.query('SELECT * FROM tracking_alerts WHERE id = $1', [alert.id])).rows[0];
    assert.equal(new Date(row.next_run_at).toISOString(), zonedTime('2026-11-24', '21:45').toISOString());
    assert.match(row.last_result, /נתוני הנוכחות/);

    // יום בלי רישום: נבדק, ולא נשלח דבר
    await db.query('UPDATE tracking_alerts SET next_run_at = $2 WHERE id = $1', [alert.id, zonedTime('2026-11-18', '21:45')]);
    clock = zonedTime('2026-11-18', '21:46');
    assert.equal(await mod.runDue(), 0);
    assert.equal((await db.query('SELECT last_result FROM tracking_alerts WHERE id = $1', [alert.id])).rows[0].last_result, 'נבדק: אין מה לדווח');

    // השרת לא פעל יותר מ־36 שעות: לא שולחים נתונים ישנים
    await db.query('UPDATE tracking_alerts SET next_run_at = $2 WHERE id = $1', [alert.id, zonedTime('2026-11-16', '21:45')]);
    assert.equal(await mod.runDue(), 0);
    assert.match((await db.query('SELECT last_result FROM tracking_alerts WHERE id = $1', [alert.id])).rows[0].last_result, /דולג/);

    // ליל שבת (שבוע קדימה מהיום האמיתי, כדי שהמסד לא ישלח בטעות): ההודעה נשמרת, ונשלחת רק במוצאי שבת
    const real = localDate(new Date());
    let friday = addDays(real, 7);
    while (weekdayOf(friday) !== 5) friday = addDays(friday, 1);
    clock = zonedTime(friday, '20:00');
    const before = transports.log.length;
    const held = await mod.runAlert((await db.query('SELECT * FROM tracking_alerts WHERE id = $1', [alert.id])).rows[0], { force: true });
    assert.equal(held.sent, true);
    assert.equal(held.held, true);
    assert.equal(localDate(new Date(held.deliverAt)), addDays(friday, 1));
    assert.equal(transports.log.length, before);                                 // עדיין לא נשלח
    const notice = (await db.query('SELECT * FROM reminders WHERE id = $1', [held.noticeId])).rows[0];
    assert.equal(new Date(notice.due_at).toISOString(), held.deliverAt);
    assert.equal(notice.fired_at, null);
    assert.equal((await db.query('SELECT held FROM tracking_sent WHERE notice_id = $1', [held.noticeId])).rows[0].held, true);

    // ההרשאות של התראה: משגיח לא קובע התראה לרשימה שאינו רואה, ולא שולח בשם אחר
    const mash = await loadPrincipal(db, 'u-mash');
    await assert.rejects(() => mod.saveAlert(mash, { listId: id, kind: 'summary' }), /לא נמצאה/);
    await assert.rejects(() => mod.saveAlert(admin, { listId: id, kind: 'summary', userId: 'u-mash' }), /אין גישה לרשימה/);
    // מנהל של הרשימה קובע התראה למי ששותף בה
    await mod.saveList(admin, { id, shares: [{ userId: 'u-mash' }] });
    assert.ok((await mod.saveAlert(admin, { listId: id, kind: 'absent_day', userId: 'u-mash' })).id);
    // round 15: tracking lists are always on (no switch), so there is no "off" to check here any more
  } finally { await db.close(); }
});

/** Google Sheets מדומה: יצירה, batchUpdate (נשמרות כל הבקשות), שיתוף */
function fakeSheets() {
  const calls = [];
  let n = 0, fail = false;
  const api = async (method, url, body) => {
    calls.push({ method, url, body });
    if (fail && url.includes(':batchUpdate')) { const e = new Error('Google דחתה את הבקשה (500).'); e.status = 502; throw e; }
    if (method === 'POST' && /spreadsheets$/.test(url)) {
      n++;
      return { spreadsheetId: `fake-tracking-${n}`, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/fake-tracking-${n}/edit`, sheets: body.sheets.map((s, i) => ({ properties: { title: s.properties.title, sheetId: n * 10 + i } })) };
    }
    if (url.includes(':batchUpdate')) {
      // כמו ב־Google: אי אפשר למזג תאים מעבר לקו ההקפאה (העמודה הראשונה קפואה)
      for (const r of body.requests) if (r.mergeCells) assert.ok(r.mergeCells.range.startColumnIndex >= 1, 'merge across the frozen column');
      return { replies: [] };
    }
    if (url.includes('/permissions')) return {};
    throw new Error(`fake sheets: ${method} ${url}`);
  };
  const writes = id => calls.filter(c => c.url.includes(`${id}:batchUpdate`));
  const cells = (req, gid) => req.body.requests.filter(r => r.updateCells?.rows && r.updateCells.start.sheetId === gid).flatMap(r => r.updateCells.rows.map(row => row.values.map(v => v.userEnteredValue?.stringValue ?? v.userEnteredValue?.numberValue ?? /","(.*)"\)$/.exec(v.userEnteredValue?.formulaValue ?? '')?.[1] ?? '')));
  return { api, calls, writes, cells, fail: v => { fail = v; } };
}

test('Google sheets: the fixed sheet and a dynamic one, written only when the content changed, with a fake Sheets client', async () => {
  const db = await seeded();
  const g = fakeSheets();
  const now = () => NIGHT;
  const mod = trackingModule({ db, reminders: { notice: async () => 1, fireDue: async () => 0 }, now, sheetApi: () => g.api, tokenOf: async () => ({ scopes: 'https://www.googleapis.com/auth/drive.file' }), sheetOptions: { gapMs: 0, listDebounceMs: 10_000 } });
  try {
    const admin = await loadPrincipal(db, 'u-admin');
    const { id } = await mod.saveList(admin, { title: 'גיליון', ownerId: 'u-mash', studentIds: ['s001', 's004', 's007', 's010'], memberNote: 'בדיקה' });
    const fixed = (await mod.routes['POST /api/tracking/sheets/create']({ me: admin, body: { listId: id, kind: 'fixed' } })).sheet;
    assert.equal(fixed.kind, 'fixed');
    assert.equal(fixed.students, 4);
    const create = g.calls.find(c => /spreadsheets$/.test(c.url));
    assert.deepEqual(create.body.sheets.map(s => s.properties.title), ['סיכום', 'יומי']);
    assert.ok(create.body.sheets.every(s => s.properties.rightToLeft));
    // הבעלים (המשגיח) ומי שיצר מקבלים גישת צפייה, בלי מייל
    assert.ok(g.calls.some(c => c.url.includes('/permissions') && c.url.includes('sendNotificationEmail=false') && c.body.emailAddress === 'u-mash@example.test' && c.body.role === 'reader'));
    // כתיבה אחת, עם כל התלמידים והעמודות הרגילות, בלי כללי עיצוב שמצטברים
    const [w1] = g.writes(fixed.id);
    const summary = g.cells(w1, 10);
    assert.deepEqual(summary[2].slice(0, 4), ['תלמיד', 'ישיבה', 'קבוצה', 'היום']);
    assert.deepEqual(summary.slice(3).map(r => r[0]).sort(), Object.values(NAMES).sort());
    const s001 = summary.find(r => r[0] === NAMES.s001);
    assert.equal(s001[3], '0/4');
    assert.equal(s001.at(-1), 'בדיקה');
    assert.ok(!w1.body.requests.some(r => r.addConditionalFormatRule || r.addBanding));
    const daily = g.cells(w1, 11);
    assert.ok(daily[3].includes('ח״ב'));
    assert.ok(daily.find(r => r[0] === NAMES.s001).includes('X'));
    assert.ok(daily.find(r => r[0] === NAMES.s010).includes('ר'));
    // הגיליון רשום ברשימת הגיליונות של המערכת, בשם המשגיח (שיכול לשתף אותו)
    const shared = (await db.query('SELECT kind, created_by FROM shared_sheets WHERE id = $1', [fixed.id])).rows[0];
    assert.deepEqual(shared, { kind: 'tracking', created_by: 'u-mash' });
    // גיליון קבוע אחד לרשימה
    await assert.rejects(() => mod.routes['POST /api/tracking/sheets/create']({ me: admin, body: { listId: id, kind: 'fixed' } }), /כבר יש גיליון קבוע/);

    // דינמי: רק שני תלמידים, שתי עמודות, בלי לשונית יומית
    const dyn = (await mod.routes['POST /api/tracking/sheets/create']({ me: admin, body: { listId: id, kind: 'dynamic', title: 'רק שניים', settings: { students: ['s001', 's004'], columns: ['week', 'note'], days: 0 } } })).sheet;
    const dsum = g.cells(g.writes(dyn.id)[0], 20);
    assert.deepEqual(dsum[2], ['תלמיד', 'השבוע', 'למה במעקב']);
    assert.deepEqual(dsum.slice(3).map(r => r[0]).sort(), [NAMES.s001, NAMES.s004].sort());
    // round 21: "since <date>": the percentage since the date, overall and per seder, with the date in the column title
    const sinceSheet = (await mod.routes['POST /api/tracking/sheets/create']({ me: admin, body: { listId: id, kind: 'dynamic', title: 'מאז', settings: { students: ['s001', 's004'], columns: ['since', 'sinceSedarim'], days: 0, since: DAY } } })).sheet;
    const ssum = g.cells(g.writes(sinceSheet.id)[0], 30);
    const label = `מאז ${hebrewDate(DAY, { style: 'short' })}`;
    assert.equal(ssum[2][1], label);
    assert.ok(ssum[2].length > 3 && ssum[2].slice(2).every(h => h.endsWith(`(${label})`)), JSON.stringify(ssum[2]));
    const s001since = ssum.find(r => r[0] === NAMES.s001);
    assert.match(String(s001since[1]), /^0(\.0+)?$|^0%$/, JSON.stringify(s001since));      // s001 missed all four sedarim of the day
    // a date that has not come yet: nothing to count
    await mod.routes['POST /api/tracking/sheets/update']({ me: admin, body: { id: sinceSheet.id, settings: { students: ['s001'], columns: ['since'], days: 0, since: addDays(DAY, 3) } } });
    assert.equal(g.cells(g.writes(sinceSheet.id).at(-1), 30).find(r => r[0] === NAMES.s001)[1], '—');
    await mod.routes['POST /api/tracking/sheets/delete']?.({ me: admin, body: { id: sinceSheet.id } });
    // דינמי לפי כלל: רק מי שלא נכח היום באף סדר
    const byRule = (await mod.routes['POST /api/tracking/sheets/create']({ me: admin, body: { listId: id, kind: 'dynamic', settings: { filter: { op: 'and', rules: [{ field: 'absentToday', value: true }] } } } })).sheet;
    assert.equal(byRule.students, 1);

    // בלי שינוי: אין שום כתיבה
    const count = () => g.calls.filter(c => c.url.includes(':batchUpdate')).length;
    const before = count();
    assert.equal((await mod.sheets.pass({})).wrote, 0);
    assert.equal(count(), before);
    // שינוי ברישום: נכתבים רק הגיליונות שהתוכן שלהם השתנה (s007 לא בגיליון הדינמי של שניים)
    await db.query("UPDATE attendance_marks SET status = 'present' WHERE student_id = 's007' AND on_date = $1", [DAY]);
    const r = await mod.sheets.pass({});
    assert.equal(r.wrote, 1);
    assert.equal(g.writes(fixed.id).length, 2);
    assert.equal(g.writes(dyn.id).length, 1);
    // עכשיו s007 נכח בכל הסדרים, והגיליון לפי כלל לא השתנה
    assert.equal(g.writes(byRule.id).length, 1);
    // הכתיבה הלילית (force) כותבת הכל
    assert.equal((await mod.sheets.pass({ force: true })).wrote, 3);

    // שינוי בהגדרות: הגיליון נכתב מחדש עם העמודות החדשות
    await mod.routes['POST /api/tracking/sheets/update']({ me: admin, body: { id: dyn.id, settings: { students: ['s001'], columns: ['year'], days: 3 } } });
    const last = g.writes(dyn.id).at(-1);
    assert.deepEqual(g.cells(last, 20)[2], ['תלמיד', 'מתחילת השנה']);

    // תקלה מ־Google: נשמרת על הגיליון, והמעבר עוצר (בלי לזרוק)
    g.fail(true);
    await db.query("UPDATE attendance_marks SET status = 'absent' WHERE student_id = 's004' AND on_date = $1 AND seder_id = 'chb'", [DAY]);
    await mod.sheets.pass({});
    const err = (await db.query('SELECT state FROM tracking_sheets WHERE id = $1', [fixed.id])).rows[0].state;
    assert.match(err.lastError, /Google/);
    assert.ok((await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'sheet'")).rows[0].n >= 1);
    // מחיקת הרשימה: הגיליונות יוצאים מהרשימה של המערכת (הקבצים נשארים ב־Drive)
    await mod.deleteList(admin, id);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM shared_sheets WHERE archived_at IS NULL AND kind = $1', ['tracking'])).rows[0].n, 0);
    // הבקשות עצמן: כיוון מימין לשמאל, שורות קפואות
    const req = writeRequests({ summary: [[{}]], daily: [[{}]], merges: [], widths: { summary: [150], daily: [150] } }, { summary: 1, daily: 2 });
    assert.equal(req[0].updateSheetProperties.properties.rightToLeft, true);
    assert.deepEqual(cleanSheetSettings({ columns: ['year', 'bogus'], days: 99 }), { columns: ['year'], days: 60, sort: 'name', students: null, filter: null, since: null });
    // round 21: a "since" column without a date is dropped; a bad date is not kept
    assert.deepEqual(cleanSheetSettings({ columns: ['since', 'year'], since: '22.11.2026' }).columns, ['year']);
    assert.deepEqual(cleanSheetSettings({ columns: ['since', 'sinceSedarim'], since: '2026-11-22' }), { columns: ['since', 'sinceSedarim'], days: 14, sort: 'name', students: null, filter: null, since: '2026-11-22' });
  } finally { await db.close(); }
});

test('connectors: MCP tools and the internal assistant reach the same routes', async () => {
  const db = await seeded();
  const mod = trackingModule({ db, reminders: { notice: async () => 7, fireDue: async () => 0 }, now: () => NIGHT, demo: true });
  try {
    const tools = trackingMcpTools();
    assert.equal(new Set(tools.map(x => x.name)).size, tools.length);
    for (const name of ['tracking_lists', 'tracking_list_get', 'tracking_list_save', 'tracking_list_delete', 'tracking_members', 'tracking_alert_save', 'tracking_alert_delete', 'tracking_preview', 'tracking_run_now', 'tracking_sheets', 'tracking_sheet_create']) {
      assert.ok(tools.some(x => x.name === name), name);
    }
    assert.ok(tools.filter(x => x.write).every(x => x.input && x.description));
    const me = await loadPrincipal(db, 'u-mash');
    const api = { me, origin: 'http://local', call: (route, { query = {}, body = {} } = {}) => mod.routes[route]({ me, body, url: new URL(`http://local/?${new URLSearchParams(Object.entries(query).filter(([, v]) => v != null))}`) }) };
    const run = (name, a) => tools.find(x => x.name === name).run(a, api);
    const made = await run('tracking_list_save', { title: 'מהחיבור', studentIds: ['s001', 's004'] });
    await run('tracking_alert_save', { listId: made.id, kind: 'improved', options: { min: 3 }, schedule: { every: 'daily', days: [0, 1, 2, 3, 4], times: ['21:30'] } });
    const lists = await run('tracking_lists', {});
    assert.equal(lists.lists[0].title, 'מהחיבור');
    assert.equal(lists.lists[0].alerts[0].what, 'מי שנכח ביותר מ־3 סדרים');
    assert.equal(lists.lists[0].alerts[0].schedule, 'א׳ ב׳ ג׳ ד׳ ה׳ ב־21:30');
    const got = await run('tracking_list_get', { id: made.id });
    assert.equal(got.students.find(s => s.id === 's001').today, 'ח״ב: חסר, נ״ב: חסר, נ״א: חסר, ח״ע: חסר');
    const pv = await run('tracking_preview', { listId: made.id, kind: 'absent_day' });
    assert.match(pv.body, new RegExp(NAMES.s001));
    const sent = await run('tracking_run_now', { listId: made.id });
    assert.equal(sent.noticeId, 7);
    await run('tracking_members', { id: made.id, remove: ['s004'] });
    assert.equal((await run('tracking_list_get', { id: made.id })).students.length, 1);

    // העוזר הפנימי: קריאה ישירה, ושינוי רק כהצעה לאישור
    const proposals = [];
    const ai = trackingAiTools({ db, me, propose: async (kind, exec, card) => { proposals.push({ kind, exec, card }); return { waiting_for_user: true }; }, nameOf: async id => NAMES[id] ?? id });
    const read = await ai.find(x => x.name === 'tracking_lists').run({});
    assert.equal(read.lists.length, 1);
    await ai.find(x => x.name === 'propose_tracking_list').run({ title: 'הצעה', student_ids: ['s007'] });
    assert.equal(proposals[0].exec.route, 'POST /api/tracking/save');
    assert.deepEqual(proposals[0].exec.body.studentIds, ['s007']);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM tracking_lists')).rows[0].n, 1);      // לא נשמר לפני אישור
    await ai.find(x => x.name === 'propose_tracking_send').run({ list_id: made.id, kind: 'absent_day' });
    assert.equal(proposals[1].exec.route, 'POST /api/tracking/run');
    assert.match(proposals[1].card.title, /מעקב "מהחיבור"/);          // העוזר רואה את היום האמיתי (בבדיקה אין בו רישום)
    assert.ok(proposals[1].card.text);
  } finally { await db.close(); }
});
