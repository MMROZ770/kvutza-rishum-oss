// סבב 12, סיכומי הנוכחות להורים (src/portal-notify.mjs, src/portal-pdf.mjs): איזה ימים כל סיכום מכסה, ניסיונות חוזרים
// ודילוגים שנרשמים, שבת ויום טוב במקום של ההורה, נוכחות מוסתרת, חסימה, וסידור השורה בקובץ.
// שעון קבוע ותובלות הדגמה בלבד: שום מייל אמיתי לא נשלח. הנתונים מומצאים (seedDemo).
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { cacheFor } from '../src/cache.mjs';
import { addDays, slotsBetween } from '../src/schedule.mjs';
import { portalSettings, savePortalSettings } from '../src/portal-settings.mjs';
import { portalNotify, nextRunAt, restFor, periodTitle, monthEndedIn, publishedDay, SKIP, homePaper } from '../src/portal-notify.mjs';
import { rtlRuns, attendancePdf } from '../src/portal-pdf.mjs';
import { buildAttendance } from '../src/portal-card.mjs';

const cipher = internalCipher('ab'.repeat(32));
const P1 = 'parent1@example.test';          // אבא של s002
const MIN = 60_000;
const at = iso => new Date(iso);
const local = (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/**
 * מסד בזיכרון עם נתוני ההדגמה, מודול הסיכומים עם שעון שנקבע כאן, ותובלת מייל של הדגמה (אפשר לעטוף אותה כדי להכשיל).
 * הסיכומים כבויים כברירת מחדל, ממתינים לאישור ושולחים עותק לתלמיד (סבב 4). כאן הם דולקים ונשלחים מיד, בלי עותק,
 * כדי שהבדיקות של הסבבים הקודמים יבדקו את מה שבדקו; הבדיקות של סבב 4 מדליקות את האישור ואת העותק במפורש.
 */
async function setup({ settings = {}, email = null } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const notifications = { enabled: true, requireApproval: false, copyToStudent: false, ...settings.notifications };
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', ...settings, notifications })]);
  await db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":1}' WHERE key = 'default_threshold'");
  const transports = demoTransports();
  if (email) { const demo = transports.email; transports.email = (...args) => email(demo, ...args); }
  let clock = at('2026-11-25T16:00:00Z');                                  // יום רביעי, 11:00 בניו יורק
  const notify = portalNotify({ db, cipher, transports, now: () => new Date(clock) });
  const access = async id => ({ id, relation: 'parent', settings: await portalSettings(db) });
  const t = {
    db, notify, transports,
    setClock: d => { clock = new Date(d); }, clock: () => new Date(clock),
    sub: async (viewer, student, body) => notify.set(await access(student), { kind: 'email', value: viewer }, body),
    access,
    subs: async () => (await db.query('SELECT *, covered_to::text AS covered FROM portal_subscriptions ORDER BY id')).rows,
    deliveries: async () => (await db.query('SELECT id, viewer, channel, kind, period_from::text AS f, period_to::text AS t, status, detail, tries FROM portal_deliveries ORDER BY id')).rows,
    mails: () => transports.log.filter(m => m.channel === 'email' && /סיכום נוכחות/.test(m.subject ?? '')),
    faults: async () => (await db.query("SELECT summary FROM faults WHERE kind = 'portal' ORDER BY id")).rows.map(r => r.summary),
    /** מועד השליחה של המנוי הראשון עבר לפני דקה */
    due: async () => db.query('UPDATE portal_subscriptions SET next_at = $1', [new Date(clock.getTime() - MIN)]),
    /** נוכחות לתלמיד בכל הסדרים של הימים from..to */
    mark: async (student, from, to, status = () => 'present') => {
      const base = await cacheFor(db).base();
      for (const s of slotsBetween(base.config, from, to)) {
        await db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1,$2,$3,$4,$5,gen_random_uuid())', [student, s.sederId, s.date, status(s.date, s.sederId), s.endsAt]);
      }
    },
    saveSettings: patch => savePortalSettings(db, { id: 'u-admin' }, patch),
    close: () => db.close(),
  };
  return t;
}

/** מריץ את עבודת הרקע בכל מועד של המנוי הראשון, ומחזיר כמה פעמים נשלח כל יום */
async function walk(t, runs) {
  const covered = new Map();
  const rows = [];
  for (let i = 0; i < runs; i++) {
    const s = (await t.subs())[0];
    t.setClock(new Date(new Date(s.next_at).getTime() + 20_000));
    const before = (await t.deliveries()).at(-1)?.id ?? 0;
    await t.notify.tick();
    for (const d of (await t.deliveries()).filter(x => x.id > before)) {
      rows.push({ ...d, ranAt: local(t.clock(), 'America/New_York') });
      if (d.status === 'sent') for (let day = d.f; day <= d.t; day = addDays(day, 1)) covered.set(day, (covered.get(day) ?? 0) + 1);
    }
  }
  const days = [...covered.keys()].sort();
  const gaps = [], twice = [];
  for (let d = days[0]; d <= days.at(-1); d = addDays(d, 1)) { if (!covered.get(d)) gaps.push(d); else if (covered.get(d) > 1) twice.push(d); }
  return { covered, rows, gaps, twice };
}

// ===== B71, B72: שבת ויום טוב במקום של ההורה, ושעה סבירה אחרי שהסיכום חיכה =====
test('B71/B72: לא בליל הסדר בישראל ולא ביום טוב בסידני, לא במוצאי שבת קיצי לפני צאת השבת בדטרויט, ואחרי המתנה בשעה סבירה', () => {
  // ישראל, יומי 19:30, ערב פסח תשפ״ז (יום רביעי 21.4.2027): לא בליל הסדר. בניו יורק יום טוב שני ושבת אחריו, ולכן ביום ראשון ב־07:00 בישראל
  const seder = nextRunAt({ frequency: 'daily', send_time: '19:30', timezone: 'Asia/Jerusalem' }, at('2027-04-21T06:00:00Z'));
  assert.equal(seder.toISOString(), '2027-04-25T04:00:00.000Z', `ליל הסדר: ${local(seder, 'Asia/Jerusalem')}`);
  // סידני, יומי 09:00: לא ביום הראשון של פסח (חמישי 22.4)
  const sydney = nextRunAt({ frequency: 'daily', send_time: '09:00', timezone: 'Australia/Sydney' }, at('2027-04-21T00:00:00Z'));
  assert.ok(sydney > at('2027-04-24T12:00:00Z'), `סידני: ${local(sydney, 'Australia/Sydney')}`);
  assert.equal(restFor(sydney, 'Australia/Sydney'), false);
  assert.equal(restFor(new Date(sydney.getTime() - 15 * MIN), 'Australia/Sydney'), true, 'הרגע הראשון שמותר');
  // יוני: בדטרויט, בטורונטו ובשיקגו שבת יוצאת אחרי 21:00 (בסבב 1 יצא ב־21:45 ו־21:00, עוד בשבת)
  for (const [tz, roundOne] of [['America/Detroit', '2027-06-20T01:45:00Z'], ['America/Toronto', '2027-06-20T01:45:00Z'], ['America/Chicago', '2027-06-20T02:00:00Z']]) {
    const held = nextRunAt({ frequency: 'daily', send_time: '20:00', timezone: tz }, at('2027-06-18T12:00:00Z'));
    assert.ok(held > at(roundOne), `${tz}: ${local(held, tz)}`);
    assert.equal(restFor(held, tz), false);
  }
  // ישראל, שבועי ביום שישי 16:00: בחורף זה כבר אחרי הדלקת נרות בירושלים (השקיעה 16:38), ולכן ממתין; אחרי המתנה לא יוצא ב־00:30 בלילה
  const winter = nextRunAt({ frequency: 'weekly', weekday: 5, send_time: '16:00', timezone: 'Asia/Jerusalem' }, at('2026-11-19T12:00:00Z'));
  assert.equal(winter.toISOString(), '2026-11-22T05:00:00.000Z', `שישי 16:00 בחורף: ${local(winter, 'Asia/Jerusalem')}`);
  const summer = nextRunAt({ frequency: 'weekly', weekday: 5, send_time: '16:00', timezone: 'Asia/Jerusalem' }, at('2027-06-16T12:00:00Z'));
  assert.equal(summer.toISOString(), '2027-06-18T13:00:00.000Z', 'בקיץ שישי 16:00 הוא עוד יום חול');
  // ניו יורק, יומי 20:00 ביום שישי: במוצאי שבת, אחרי צאת השבת
  const ny = nextRunAt({ frequency: 'daily', send_time: '20:00', timezone: 'America/New_York' }, at('2026-11-20T12:00:00Z'));
  assert.ok(ny > at('2026-11-21T22:30:00Z') && ny < at('2026-11-22T01:00:00Z'), `ניו יורק: ${local(ny, 'America/New_York')}`);
  // אזור זמן שאין בו עיר מוכרת: לפי השעון (מ־15:00 בערב שבת עד 23:00 במוצאי שבת), ועם השבת של ניו יורק
  assert.equal(restFor(at('2026-11-20T07:00:00Z'), 'Asia/Tokyo'), true, 'טוקיו, שישי 16:00');
  assert.equal(restFor(at('2026-11-19T07:00:00Z'), 'Asia/Tokyo'), false, 'טוקיו, חמישי 16:00');
});

// ===== B79, ובסבב 4: A4 כברירת מחדל, Letter כאפשרות =====
test('B79 (סבב 4): גודל הדף הוא A4 לכולם כברירת מחדל (הגדרה), Letter רק כשנבחר; מה שנבחר נשמר', async () => {
  const t = await setup();
  try {
    assert.equal((await t.sub(P1, 's002', { frequency: 'weekly', timezone: 'America/Toronto' })).paper, 'a4', 'גם בטורונטו: A4');
    assert.equal((await t.sub(P1, 's002', { frequency: 'weekly', timezone: 'America/Toronto', paper: 'letter' })).paper, 'letter', 'Letter כשנבחר');
    assert.equal((await t.sub(P1, 's002', { frequency: 'weekly', timezone: 'America/Toronto' })).paper, 'letter', 'שמירה בלי גודל משאירה את מה שנבחר');
    await t.saveSettings({ notifications: { paper: 'letter' } });
    assert.equal((await t.sub('parent3@example.test', 's004', { frequency: 'weekly' })).paper, 'letter', 'ברירת המחדל של האדמין');
  } finally { await t.close(); }
});

// ===== B23 (וגם B77) =====
test('B23: סיכום יומי ב־20:00 בניו יורק לא מדלג על אף יום ולא שולח יום פעמיים; חמישי ושישי יוצאים יחד במוצאי שבת', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-12-10');
    t.setClock('2026-11-23T15:00:00Z');                                    // יום שני, 10:00 בניו יורק
    await t.sub(P1, 's002', { frequency: 'daily', sendTime: '20:00', timezone: 'America/New_York' });
    const w = await walk(t, 13);
    assert.deepEqual(w.gaps, [], `ימים שלא נשלחו: ${w.gaps}`);
    assert.deepEqual(w.twice, [], `ימים שנשלחו פעמיים: ${w.twice}`);
    assert.equal(w.covered.get('2026-11-26'), 1, 'יום חמישי נכלל (בסבב 1 לא נשלח לעולם)');
    const motzash = w.rows.find(r => r.status === 'sent' && r.f === '2026-11-26');
    assert.deepEqual([motzash.f, motzash.t], ['2026-11-26', '2026-11-27'], 'אחרי שבת: חמישי ושישי בקובץ אחד');
    assert.match(motzash.ranAt, /^Sat/);
    assert.equal((await t.subs())[0].covered, [...w.covered.keys()].sort().at(-1), 'covered_to = היום האחרון שנשלח');
    assert.ok(w.rows.some(r => r.status === 'skipped' && r.detail === SKIP.nothingNew), 'מוצאי שבת 20:00: אין ימים חדשים, ונרשם למה');
  } finally { await t.close(); }
});

test('B77 + B80 d: יום "הסתיים" רק חצי שעה אחרי שחלון הרישום של הסדר האחרון נסגר; הורדה של "כל התקופה" לא כוללת יום שעוד נרשם', async () => {
  // שעת פרסום 0: רק הכלל של סוף הרישום קובע (הכלל של שעת הפרסום נבדק ב־R7)
  const t = await setup({ settings: { show: { publishHour: 0 } } });
  try {
    t.setClock('2026-11-26T02:31:00Z');                                    // יום רביעי 21:31 בניו יורק: חסידות ערב הסתיימה לפני דקה
    assert.deepEqual((({ from, to }) => [from, to])(await t.notify.periodFor('daily')), ['2026-11-24', '2026-11-24'], 'ב־21:31 עוד אתמול');
    t.setClock('2026-11-26T03:11:00Z');                                    // 22:11: 21:30 + 10 דקות רישום + 30
    assert.equal((await t.notify.periodFor('daily')).to, '2026-11-25');
    t.setClock('2026-11-25T16:00:00Z');                                    // רביעי בצהריים
    const all = await t.notify.periodFor('custom', { from: '2026-10-12', to: '2026-11-25' });
    assert.equal(all.to, '2026-11-24', 'הקובץ נגמר ביום האחרון שהסתיים');
    assert.equal(all.title, 'א׳ מרחשון – י״ד כסלו תשפ״ז', 'אותו כתיב בשני הקצוות');
    assert.equal(periodTitle('custom', '2026-11-18', '2026-11-24'), 'ח׳–י״ד כסלו תשפ״ז');
  } finally { await t.close(); }
});

// ===== B76 =====
test('B76: סיכום חודשי לסידני כולל את היום האחרון של החודש (ל׳ כסלו), ומחכה שהיום הזה יסתיים בניו יורק', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-11', '2026-12-11');
    t.setClock('2026-11-25T16:00:00Z');
    await t.sub(P1, 's002', { frequency: 'monthly', sendTime: '08:00', timezone: 'Australia/Sydney' });
    const w = await walk(t, 2);
    const sent = w.rows.filter(r => r.status === 'sent');
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].f, sent[0].t], ['2026-11-11', '2026-12-10'], 'א׳ עד ל׳ כסלו תשפ״ז');
    assert.match(t.mails()[0].text, /חודש כסלו תשפ״ז\n/);
  } finally { await t.close(); }
});

// ===== B22 =====
test('B22: שליחה שנכשלה מנוסה שוב אחרי 5 דקות; "נשלח לאחרונה" נכתב רק אחרי שליחה; אחרי חמישה ניסיונות "נכשלה" ותקלה אחת', async () => {
  let fails = 1;
  const t = await setup({ email: (demo, ...args) => { if (fails-- > 0) throw new Error('Gmail API 429'); return demo(...args); } });
  try {
    await t.mark('s002', '2026-11-15', '2026-11-25');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await t.due();
    const first = await t.notify.tick();
    assert.deepEqual([first.sent, first.retried], [0, 1]);
    let [row] = await t.deliveries();
    assert.deepEqual([row.status, row.tries], ['pending', 1]);
    assert.match(row.detail, /ניסיון 1 נכשל \(Gmail API 429\)\. ניסיון נוסף בעוד 5 דקות\./);
    assert.equal((await t.subs())[0].last_sent_at, null, 'לא נשלח, ולכן לא "נשלח לאחרונה"');
    assert.deepEqual(await t.faults(), [], 'כישלון אחד שינוסה שוב: בלי תקלה');
    t.setClock(new Date(t.clock().getTime() + 4 * MIN));
    assert.equal((await t.notify.tick()).sent, 0, 'לפני 5 דקות: עוד לא');
    t.setClock(new Date(t.clock().getTime() + 1 * MIN + 1000));
    assert.equal((await t.notify.tick()).sent, 1);
    [row] = await t.deliveries();
    assert.deepEqual([row.status, row.detail], ['sent', 'נשלח בניסיון 2']);
    assert.ok((await t.subs())[0].last_sent_at);
    assert.equal(t.mails().length, 1);

    // הרצה נוספת על אותה תקופה (למשל "הרצה עכשיו" של האדמין) לא שולחת שוב
    await t.due();
    await t.notify.tick();
    assert.equal(t.mails().length, 1, 'אותה תקופה לא נשלחת פעמיים');
    // השבוע הבא, והמייל לא זמין בכלל: 5, 15, 60 דקות ו־6 שעות, ואז "נכשלה" עם תקלה אחת
    fails = Infinity;
    await t.mark('s002', '2026-11-26', '2026-12-02');
    t.setClock(at('2026-12-02T15:00:20Z'));
    await t.notify.tick();
    for (const wait of [5, 15, 60, 360]) { t.setClock(new Date(t.clock().getTime() + wait * MIN + 1000)); await t.notify.tick(); }
    const last = (await t.deliveries()).at(-1);
    assert.equal(last.status, 'failed');
    assert.match(last.detail, /^נכשל אחרי 5 ניסיונות: Gmail API 429/);
    assert.deepEqual(await t.faults(), ['סיכום נוכחות להורים לא נשלח, גם אחרי ניסיונות חוזרים.']);
  } finally { await t.close(); }
});

test('B22: שלוש תקלות שליחה ברצף עוצרות את הסבב לדקה הזו ונרשמת תקלה אחת, לא אחת לכל הורה', async () => {
  const t = await setup({ email: () => { throw new Error('Gmail API 503'); } });
  try {
    const parents = [[P1, 's002'], ['parent3@example.test', 's004'], ['parent7@example.test', 's008'], ['parent9@example.test', 's010']];
    for (const [, id] of parents) await t.mark(id, '2026-11-15', '2026-11-25');
    for (const [viewer, id] of parents) await t.sub(viewer, id, { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await t.due();
    const out = await t.notify.tick();
    assert.deepEqual([out.planned, out.retried, out.stopped], [4, 3, true]);
    const rows = await t.deliveries();
    assert.deepEqual(rows.map(r => [r.status, r.tries]), [['pending', 1], ['pending', 1], ['pending', 1], ['pending', 0]], 'הרביעי לא נוסה בכלל');
    assert.equal((await t.faults()).length, 1);
    assert.match((await t.faults())[0], /נעצרה: שלוש תקלות שליחה ברצף/);
  } finally { await t.close(); }
});

test('B22: מה שבסבב 1 אבד בלי שורה: שרת שהיה למטה 30 שעות, עבודת רקע בתוך שבת, תהליך שנפל באמצע, ושמירה בדקה של השליחה', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-12-05');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '12:00', timezone: 'America/New_York' });
    // (1) השרת היה למטה 30 שעות אחרי המועד: הסיכום לא נזרק, יוצא למחרת בשעה שההורה בחר
    t.setClock(new Date(new Date((await t.subs())[0].next_at).getTime() + 30 * 3_600_000));
    await t.notify.tick();
    assert.equal(t.mails().length, 0);
    const moved = new Date((await t.subs())[0].next_at);
    assert.equal(moved.toISOString(), '2026-11-27T17:00:00.000Z', 'שישי 12:00 בניו יורק');
    t.setClock(new Date(moved.getTime() + 20_000));
    await t.notify.tick();
    assert.equal(t.mails().length, 1, 'נשלח למחרת');

    // (2) עבודת הרקע רצה בתוך שבת (השרת התעכב): מחכה לצאת השבת, לא נזרק
    await t.db.query('UPDATE portal_subscriptions SET next_at = $1', [at('2026-12-04T17:00:00Z')]);   // שישי 12:00, והשרת לא רץ עד שבת
    t.setClock('2026-12-05T17:00:00Z');                                    // שבת 12:00 בניו יורק
    await t.notify.tick();
    assert.equal(t.mails().length, 1);
    const after = new Date((await t.subs())[0].next_at);
    assert.ok(after > at('2026-12-05T22:30:00Z') && after < at('2026-12-06T01:00:00Z'), `במוצאי שבת: ${local(after, 'America/New_York')}`);
    t.setClock(new Date(after.getTime() + 20_000));
    await t.notify.tick();
    assert.equal(t.mails().length, 2);

    // (3) תהליך שנפל אחרי שלקח שורה ולפני שסגר אותה: אחרי עשר דקות שורה ממתינה נשלחת
    const sub = (await t.subs())[0];
    await t.db.query("INSERT INTO portal_deliveries (subscription_id, student_id, viewer, channel, kind, period_from, period_to, status, retry_at, tries) VALUES ($1,'s002',$2,'email','weekly','2026-11-29','2026-12-02','pending',$3,1)",
      [sub.id, P1, new Date(t.clock().getTime() - 11 * MIN)]);
    await t.notify.tick();
    assert.equal(t.mails().length, 3);
    assert.equal((await t.deliveries()).at(-1).detail, 'נשלח בניסיון 2');
  } finally { await t.close(); }
  // (4) ההורה לוחץ "שמירה" 20 שניות אחרי המועד, לפני שעבודת הרקע רצה: הסיכום לא מדולג
  const u = await setup();
  try {
    await u.mark('s002', '2026-11-15', '2026-11-25');
    u.setClock('2026-11-25T15:00:30Z');
    await u.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:05', timezone: 'America/New_York' });
    u.setClock('2026-11-25T15:05:20Z');
    await u.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:05', timezone: 'America/New_York', paper: 'letter' });
    await u.notify.tick();
    assert.equal(u.mails().length, 1);
  } finally { await u.close(); }
});

test('B22: שלוש ריצות באותו רגע (שני שרתים) שולחות פעם אחת', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-11-25');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await t.due();
    await Promise.all([t.notify.tick(), t.notify.tick(), t.notify.tick()]);
    assert.equal(t.mails().length, 1);
    assert.equal((await t.deliveries()).filter(d => d.status === 'sent').length, 1);
  } finally { await t.close(); }
});

// ===== B8, B75, B80 a =====
test('B8: כשהאדמין מסתיר את הנוכחות לא נשלח סיכום (שורה עם הסיבה), ו"שלחו לי עכשיו" נענה 403', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-11-25');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await t.saveSettings({ show: { attendance: false } });
    await t.due();
    await t.notify.tick();
    assert.equal(t.mails().length, 0);
    assert.deepEqual((await t.deliveries()).map(d => [d.status, d.detail]), [['skipped', SKIP.hidden]]);
    await assert.rejects(t.notify.test(await t.access('s002'), { kind: 'email', value: P1 }), e => e.status === 403 && /הנוכחות אינה מוצגת/.test(e.message));
    assert.equal(t.mails().length, 0);
    assert.equal((await t.subs())[0].frequency, 'weekly', 'ההגדרה של ההורה לא משתנה');
  } finally { await t.close(); }
});

test('B75: חסימה רק מדלגת (שורה אחת, גם אחרי כמה שבועות); כשהחסימה מוסרת הסיכומים חוזרים לבד', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-12-10');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await t.db.query("INSERT INTO portal_blocks (student_id, viewer, mode) VALUES ('s002', '', 'access')");
    await t.due();
    await t.notify.tick();
    t.setClock('2026-12-02T15:00:20Z');
    await t.notify.tick();
    assert.equal(t.mails().length, 0);
    assert.equal((await t.subs())[0].frequency, 'weekly', 'בסבב 1: off לתמיד');
    assert.deepEqual((await t.deliveries()).map(d => [d.status, d.detail]), [['skipped', SKIP.blocked]], 'סיבה שנמשכת נרשמת פעם אחת');
    await t.db.query('DELETE FROM portal_blocks');
    t.setClock('2026-12-09T15:00:20Z');
    await t.notify.tick();
    assert.equal(t.mails().length, 1);
  } finally { await t.close(); }
});

test('B80 a + e: תקופה שלא נרשם בה דבר לא נשלחת (שורה עם הסיבה); שם הקובץ בתאריך עברי', async () => {
  const t = await setup();
  try {
    t.setClock('2026-11-26T03:30:00Z');                                    // רביעי 22:30 בניו יורק, ואף אחד לא סומן
    await t.sub(P1, 's002', { frequency: 'daily', sendTime: '22:00', timezone: 'America/New_York' });
    await t.due();
    await t.notify.tick();
    assert.equal(t.mails().length, 0);
    assert.deepEqual((await t.deliveries()).map(d => [d.status, d.detail]), [['skipped', SKIP.empty]]);
    await t.mark('s002', '2026-11-18', '2026-11-24');
    t.setClock('2026-11-25T16:00:00Z');
    const r = await t.notify.report('s002', { kind: 'weekly' });
    assert.doesNotMatch(r.filename, /\d{4}-\d\d-\d\d/);
    assert.equal(r.filename, 'נוכחות מנחם מענדל לוי ח׳–י״ד כסלו תשפ״ז.pdf');
  } finally { await t.close(); }
});

// ===== B78 =====
// הסדר של כל שורה כפי שדפדפן (Chromium) מציג אותה בפסקה מימין לשמאל: התווים לפי המיקום משמאל לימין, בלי רווחים.
// נמדד פעם אחת עם אותו גופן (Heebo); 13 מ־26 השורות של סבב 1 יצאו בקובץ אחרת.
const CHROMIUM = [
  ["חתונת אח (באולם \"אושר עד\" ב־19:30), חוזר ביום ד׳ עד 23:00","23:00דע׳דםויברזוח,)19:30־ב\"דערשוא\"םלואב(חאתנותח"],
  ["תור אצל Dr. Cohen ב-10:15 (טל׳ 718-555-0100), טופס 12/3","12/3ספוט,)718-555-0100׳לט(10:15-בDr.Cohenלצארות"],
  ["100% מאושר ע\"י המשגיח [הרב כהן] <דחוף> A+B","A+B>ףוחד<]ןהכברה[חיגשמהי\"ערשואמ100%"],
  ["נסיעה הביתה (טיסה LY 008, 3 מזוודות); חוזר במוצ\"ש 27.12","27.12ש\"צומברזוח;)תודווזמLY008,3הסיט(התיבההעיסנ"],
  ["נוכחות 85% בשבוע, 12 מתוך 14","14ךותמ12,עובשב85%תוחכונ"],
  ["(חסידות) בוקר","רקוב)תודיסח("],
  ["טלפון: +1-718-555-0100","1-718-555-0100+:ןופלט"],
  ["3 ימים (א׳-ג׳) בבית","תיבב)׳ג-׳א(םימי3"],
  ["חוזר ב-5 בערב","ברעב5-ברזוח"],
  ["בין 10:00-12:00","10:00-12:00ןיב"],
  ["שיעור ב׳ (2026/27)",")2026/27(׳ברועיש"],
  ["Bar Mitzvah של האח","חאהלשBarMitzvah"],
  ["נסע ל-NY לחתונה","הנותחלNY-לעסנ"],
  ["מ-12.3 עד 15.3","15.3דע12.3-מ"],
  ["$50 דמי נסיעה","העיסנימד$50"],
  ["סדר א' - חסידות","תודיסח-'ארדס"],
  ["מייל: a@b.com","a@b.com:ליימ"],
  ["5 דק׳ איחור!","!רוחיא׳קד5"],
  ["ה-1 בחודש?","?שדוחב1-ה"],
  ["COVID-19 חיובי","יבויחCOVID-19"],
  ["יום ה׳ 14:30–16:00","16:00–14:30׳הםוי"],
  ["מרדכי (מוטי) כהן-לוי","יול-ןהכ)יטומ(יכדרמ"],
  ["כיתה 3א (ישן)",")ןשי(א3התיכ"],
  ["עד 23:00.",".23:00דע"],
  ["אישור (רפואי)",")יאופר(רושיא"],
  ["חזר ב-22:15, איחר ל\"חסידות ערב\"","\"ברעתודיסח\"לרחיא,22:15-ברזח"],
  ["ז׳ בכסלו, חסידות בוקר: ביקור רופא (חוזר ב-22:00)",")22:00-ברזוח(אפוררוקיב:רקובתודיסח,ולסכב׳ז"],
  ["ז׳ בכסלו, חסידות בוקר: ביקור רופא (טופס 12/3)",")12/3ספוט(אפוררוקיב:רקובתודיסח,ולסכב׳ז"],
  ["ז׳ בכסלו, חסידות בוקר: בבית (3 ימים בבית)",")תיבבםימי3(תיבב:רקובתודיסח,ולסכב׳ז"],
  ["ז׳ בכסלו, חסידות בוקר: נסיעה (LY 008)",")LY008(העיסנ:רקובתודיסח,ולסכב׳ז"],
  ["הופק בט׳ בכסלו תשפ״ז באזור האישי של הישיבה: parents.school.example","parents.school.example:הבישיהלשישיאהרוזאבז״פשתולסכב׳טבקפוה"],
  ["פרשת לך לך · ח׳–י״ד חשוון תשפ״ז","ז״פשתןוושחד״י–׳ח·ךלךלתשרפ"],
  ["8 מתוך 22","22ךותמ8"],
  ["עמוד 2 מתוך 5","5ךותמ2דומע"],
  ["שלום דובער מנחם מענדל הלוי רבינוביץ־טייטלבוים…","…םיובלטייט־ץיבוניבריולהלדנעמםחנמרעבודםולש"],
  ["Menachem Mendel Levi","MenachemMendelLevi"],
  ["איחור (דקות)",")תוקד(רוחיא"],
];
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };
/** מה ש־pdfkit מצייר: כל קטע לבד, קטע עם אות עברית מימין לשמאל; הקטעים מימין לשמאל. מחזיר את התווים משמאל לימין, בלי רווחים. */
function drawnOrder(text) {
  const pieces = rtlRuns(text).map(r => {
    const shown = /[\u0590-\u05ff]/.test(r.text) ? [...r.text].reverse() : [...r.text];
    return (r.ltr ? shown : shown.map(c => MIRROR[c] ?? c)).join('');
  });
  return pieces.reverse().join('').replace(/ /g, '');
}

test('B78: כל שורה בקובץ מסודרת כמו בדפדפן: פסיק ונקודה אחרי מספר, סוגריים סביב הערה שמתחילה או נגמרת במספר או באנגלית', () => {
  assert.ok(CHROMIUM.length >= 37);
  for (const [line, browser] of CHROMIUM) assert.equal(drawnOrder(line), browser, line);
  // ההערה של אישור עטופה בסוגריים: שני הסוגריים בכיוון מימין לשמאל (מתהפכים), גם כשההערה נגמרת בשעה
  const runs = rtlRuns('ז׳ בכסלו, חסידות בוקר: ביקור רופא (חוזר ב-22:00)');
  assert.deepEqual(runs.filter(r => /[()]/.test(r.text)).map(r => [r.text, r.ltr]), [[')חוזר', false], ['(', false]]);
  // ואנגלית בתוך סוגריים אחרי עברית: הסוגריים נשארים בכיוון של השורה
  assert.deepEqual(rtlRuns('נסיעה (LY 008)').map(r => [r.text, r.ltr]), [['נסיעה', false], [' ', false], [')', false], ['008', true], [' ', true], ['LY', true], ['(', false]]);
  assert.deepEqual(rtlRuns('Bar Mitzvah').map(r => r.text), ['Mitzvah', ' ', 'Bar'], 'אנגלית לבד: משמאל לימין');
});

// ===== B80 b, c, f =====
// The PDF's design (docs/pdf-design.md, approved 2026-11-23): a continuation page starts with the table's head row, as in the
// approved samples, instead of the name and the period of B80 c; the footer names the portal's site (plan 4.4 R2, 2026-11-25).
test('B80 b, c, f: שם ארוך לא עולה על הקבוצה; בעמודי המשך שורת הכותרת של הטבלה ו"עמוד 2 מתוך N"; בתחתית "האזור האישי" ולא "מערכת הרישום"', async () => {
  // כל מה שהקובץ כותב, עם העמוד והמיקום (בלי לפענח PDF)
  const drawn = [];
  const pages = [];
  const { text, addPage } = PDFDocument.prototype;
  PDFDocument.prototype.addPage = function (...a) { const r = addPage.apply(this, a); pages.push(this.page); return r; };
  PDFDocument.prototype.text = function (s, x, y, o) { drawn.push({ s: String(s), x, y, page: pages.indexOf(this.page) + 1 }); return text.call(this, s, x, y, o); };
  try {
    const days = [];
    for (let d = '2026-10-12'; d <= '2027-01-31'; d = addDays(d, 1)) days.push({ date: d, hebrew: d, sessions: [{ sederId: 'chb', bucket: 'chb', name: 'חסידות בוקר', status: 'present' }] });
    const attendance = { sedarim: [{ id: 'chb', name: 'חסידות בוקר' }], bySeder: { chb: { percent: 100, attended: days.length, of: days.length, color: 'green' } }, overall: { percent: 100, attended: days.length, of: days.length, color: 'green' }, days, rules: {} };
    const name = 'שלום דובער מנחם מענדל הלוי רבינוביץ־טייטלבוים שניאורסאהן';
    const kvutzaYear = 'תשפ״ז, מחזור ארשינוב (שנה ב׳) 2026/27';   // a long line: the group goes under the name
    const pdf = await attendancePdf({ student: { name, kvutzaYear }, kind: 'custom', period: { from: '2026-10-12', to: '2027-01-31', title: 'התקופה לבדיקה' }, attendance, paper: 'a4', generatedAt: at('2026-11-25T16:00:00Z'), portalUrl: 'https://parents.school.example' });
    assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
    const total = pages.length;
    assert.ok(total >= 3, `עמודים: ${total}`);
    const onPage = (p, word) => drawn.filter(d => d.page === p && d.s === word);
    // c: בכל עמוד "עמוד n מתוך total"; בעמודי ההמשך שורת הכותרת של טבלת הימים בראש העמוד
    for (let p = 1; p <= total; p++) {
      assert.equal(onPage(p, 'מתוך').length >= 1, true, `עמוד ${p}: "מתוך"`);
      assert.ok(onPage(p, String(total)).length >= 1 && onPage(p, String(p)).length >= 1, `עמוד ${p} מתוך ${total}`);
    }
    for (let p = 2; p <= total; p++) {
      const first = Math.min(...drawn.filter(d => d.page === p).map(d => d.y));
      assert.ok(onPage(p, 'תאריך').some(d => d.y === first) && onPage(p, 'יום').some(d => d.y === first), `עמוד ${p}: שורת הכותרת של הטבלה למעלה`);
    }
    // b: הקבוצה מתחת לשם, לא באותה שורה
    const nameY = onPage(1, 'שניאורסאהן')[0].y, groupY = onPage(1, 'ארשינוב')[0].y;
    assert.ok(groupY > nameY + 10, `השם ב־${nameY}, הקבוצה ב־${groupY}`);
    // f: התחתית (the user, 2026-11-25): "הופק ב{the date} באמצעות האתר {the portal's address}"
    const footer = drawn.filter(d => d.page === 1 && d.y > 760).map(d => d.s);
    assert.ok(footer.join(' ').includes('הופק ביום ד׳, ט״ו כסלו ה׳תשפ״ז באמצעות האתר parents.school.example'), footer.join(' '));
    assert.ok(!drawn.some(d => d.s === 'הרישום'), 'אין "מערכת הרישום" בקובץ להורים');
  } finally { PDFDocument.prototype.text = text; PDFDocument.prototype.addPage = addPage; }
});

// ===== סבב 3: ההחלטות של המנהל =====
test('Q10 (B73): שבועי = השבוע של הישיבה, ראשון עד שבת, בשם הפרשה; בחמישי בלילה ובשישי "השבוע עד כה"; כותרות', async () => {
  assert.equal(periodTitle('weekly', '2026-11-22', '2026-11-28'), 'פרשת וישלח · י״ב–י״ח כסלו תשפ״ז');
  assert.equal(periodTitle('weekly', '2026-11-22', '2026-11-26'), 'השבוע עד כה · פרשת וישלח · י״ב–ט״ז כסלו תשפ״ז');
  assert.equal(periodTitle('weekly', '2026-11-18', '2026-11-24'), 'ח׳–י״ד כסלו תשפ״ז', 'שבעה ימים שאינם שבוע של הישיבה: בלי שם פרשה');
  assert.equal(periodTitle('weekly', '2027-04-18', '2027-04-24'), 'שבוע י״א–י״ז ניסן תשפ״ז', 'שבת של חג: "שבוע" ותאריכים, כמו בכרטיס');
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-12-12');
    // ראשון 20:00: השבוע שהסתיים, שלם
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 0, sendTime: '20:00', timezone: 'America/New_York' });
    const w = await walk(t, 2);
    assert.deepEqual(w.rows.filter(r => r.status === 'sent').map(r => [r.f, r.t]), [['2026-11-22', '2026-11-28'], ['2026-11-29', '2026-12-05']]);
    assert.match(t.mails()[0].text, /\nפרשת וישלח · י״ב–י״ח כסלו תשפ״ז\n/);
    // שישי 08:00: השבוע עד כה (ראשון עד חמישי)
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 5, sendTime: '08:00', timezone: 'America/New_York' });
    const f = await walk(t, 1);
    assert.deepEqual(f.rows.filter(r => r.status === 'sent').map(r => [r.f, r.t]), [['2026-12-06', '2026-12-10']]);
    assert.match(t.mails().at(-1).text, /\nהשבוע עד כה · פרשת מקץ · /);
  } finally { await t.close(); }
});

test('Q10 (B73): שבועי ביום חמישי 08:00 בפסח תשפ״ז: שום שבוע לא נשמט ושום שבוע לא נשלח פעמיים, גם כשהשליחה חיכתה לצאת החג', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2027-03-21', '2027-05-08');
    t.setClock('2027-04-02T15:00:00Z');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 4, sendTime: '08:00', timezone: 'America/New_York' });
    const w = await walk(t, 5);
    const sent = w.rows.filter(r => r.status === 'sent');
    assert.deepEqual(sent.map(r => [r.f, r.t]), [['2027-03-28', '2027-04-03'], ['2027-04-04', '2027-04-10'], ['2027-04-11', '2027-04-17'], ['2027-04-18', '2027-04-24'], ['2027-04-25', '2027-05-01']]);
    assert.match(sent[2].ranAt, /^Sat/, 'חמישי 22.4 הוא יום טוב: יצא במוצאי שבת, על השבוע שלפניו');
    assert.deepEqual([w.gaps, w.twice], [[], []]);
  } finally { await t.close(); }
});

test('Q10: המספרים של סיכום שבועי זהים לשבוע בכרטיס של האזור האישי', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-11-28', (date, seder) => (seder === 'chb' && date.endsWith('3') ? 'absent' : seder === 'na' && date === '2026-11-24' ? 'absent' : 'present'));
    await t.mark('s005', '2026-11-15', '2026-11-28');                       // תלמיד נוסף באותה קבוצה, כדי שהסדרים ייחשבו כסדרים שהתקיימו
    t.setClock('2026-11-30T01:00:00Z');                                    // ראשון 20:00
    const p = await t.notify.periodFor('weekly', { at: t.clock() });
    assert.deepEqual([p.from, p.to], ['2026-11-22', '2026-11-28']);
    const r = await t.notify.report('s002', { kind: 'weekly', fixed: p });
    const card = await buildAttendance(t.db, 's002', { today: '2026-11-29', now: t.clock(), from: '2026-11-15', to: '2026-11-29' });
    const week = card.weeks.find(x => x.from === '2026-11-22');
    assert.equal(week.title, 'פרשת וישלח');
    const o = r.attendance.overall;
    assert.deepEqual([o.attended, o.of, o.percent], [week.overall.attended, week.overall.of, week.overall.percent]);
    assert.ok(week.overall.of > week.overall.attended, 'יש בשבוע חיסורים, כך שההשוואה אומרת משהו');
  } finally { await t.close(); }
});

test('Q6: ברירת המחדל של האדמין רק למי שנכנס לאזור האישי; מייל מתיבת ההנהלה (קבוע מסבב 21), וגודל הדף לפי מקום המגורים', async () => {
  const seen = [];
  const t = await setup({ email: (demo, to, subject, text, opts) => { seen.push({ to, opts }); return demo(to, subject, text, opts); } });
  try {
    await t.mark('s002', '2026-11-15', '2026-12-05');
    await t.db.query("UPDATE families SET country = 'ארץ הקודש' WHERE id = 'fam-s002'");
    // אבא של s002 נכנס פעם אחת; אבא של s004 לא נכנס מעולם (ויש לו שורת ברירת מחדל ישנה)
    await t.db.query("INSERT INTO portal_activity (viewer, viewer_kind, role, student_id, action, detail) VALUES ($1,'email','parent','s002','login','{\"method\":\"email\"}'), ('parent3@example.test','email','unknown',NULL,'denied','{}')", [P1]);
    await t.db.query("INSERT INTO portal_subscriptions (student_id, viewer, viewer_kind, frequency, source, next_at) VALUES ('s004', 'parent3@example.test', 'email', 'weekly', 'default', now())");
    await t.saveSettings({ notifications: { defaultFrequency: 'weekly', defaultWeekday: 0, defaultTime: '08:00' } });
    await t.notify.syncDefaults();
    const subs = await t.subs();
    assert.deepEqual(subs.filter(s => s.frequency !== 'off').map(s => [s.viewer, s.frequency, s.weekday, s.send_time, s.timezone, s.channels]),
      [[P1, 'weekly', 0, '08:00', 'America/New_York', ['email']]], 'רק מי שנכנס; השעה של ברירת המחדל לפי שעון ניו יורק (סבב 4)');
    assert.equal(subs.find(s => s.viewer === 'parent3@example.test').frequency, 'off', 'שורה של מי שלא נכנס מעולם נכבית');
    await t.db.query('UPDATE portal_subscriptions SET next_at = $1 WHERE viewer = $2', [new Date(t.clock().getTime() - MIN), P1]);
    await t.notify.tick();
    assert.equal(seen.length, 1);
    assert.deepEqual([seen[0].to, seen[0].opts.account, seen[0].opts.replyTo], [P1, '', 'hanhala@school.example'], 'the hanhala mailbox (the empty account)');
    assert.equal(seen[0].opts.attachments[0].mime, 'application/pdf');
    // round 21: the page of a mailed summary follows where the family lives, not the clock the parent chose
    assert.equal(homePaper([{ country: 'ארץ הקודש' }]), 'a4');
    for (const c of ['USA', 'United States', 'ארה"ב', 'ארצות הברית', 'Canada', 'קנדה']) assert.equal(homePaper([{ country: c }]), 'letter', c);
    assert.equal(homePaper([{ country: 'France' }]), 'a4');
    assert.equal(homePaper([{ country: null, father_phone: '+17185550100', mother_phone: '+13475550100' }]), 'letter', 'no country: by the phones of the parents');
    assert.equal(homePaper([{ country: '', father_phone: '+972501234567' }]), 'a4');
    assert.equal(homePaper([]), 'a4');
  } finally { await t.close(); }
});

test('Q2: תלמיד מושהה: לא נשלח סיכום (שורה "התלמיד מושהה"), הבחירה נשמרת, וכשההשהיה מסתיימת הסיכומים חוזרים', async () => {
  const t = await setup();
  try {
    await t.mark('s002', '2026-11-15', '2026-12-05');
    await t.sub(P1, 's002', { frequency: 'weekly', weekday: 3, sendTime: '10:00', timezone: 'America/New_York' });
    await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s002', 'suspended', '2026-11-23'), ('s002', 'active', '2026-11-30')");
    await t.due();
    await t.notify.tick();
    assert.equal(t.mails().length, 0);
    assert.deepEqual((await t.deliveries()).map(d => [d.status, d.detail]), [['skipped', SKIP.suspended]]);
    assert.equal(SKIP.suspended, 'התלמיד מושהה');
    assert.equal((await t.subs())[0].frequency, 'weekly');
    await assert.rejects(t.notify.test(await t.access('s002'), { kind: 'email', value: P1 }), e => e.status === 403 && /מושהה/.test(e.message));
    t.setClock('2026-12-02T15:00:20Z');                                    // ההשהיה הסתיימה ב־30.11
    await t.notify.tick();
    assert.equal(t.mails().length, 1);
    assert.match(t.mails()[0].text, /נוכחות כללית: \d+% \(\d+ מתוך \d+\)\n/);
    assert.ok(!/כולל אישורים/.test(t.mails()[0].text + t.mails()[0].html), 'אין "כולל אישורים" במייל (R8)');
  } finally { await t.close(); }
});

test('R8: בקובץ רק האחוז של מערכת הרישום (אישורים לא נספרים לשום כיוון), בלי "כולל אישורים"', async () => {
  const drawn = [];
  const { text } = PDFDocument.prototype;
  PDFDocument.prototype.text = function (s, x, y, o) { drawn.push({ s: String(s), x, y }); return text.call(this, s, x, y, o); };
  try {
    const overall = { percent: 57, withApprovals: 73, attended: 8, of: 14, approved: 8, color: 'red' };
    const days = [{ date: '2026-11-23', hebrew: 'י״ג כסלו', sessions: [{ sederId: 'chb', bucket: 'chb', name: 'חסידות בוקר', status: 'approved' }] }];
    const attendance = { sedarim: [{ id: 'chb', name: 'חסידות בוקר' }], bySeder: { chb: { percent: 17, attended: 1, of: 6, color: 'red' } }, overall, days, rules: {} };
    await attendancePdf({ student: { name: 'מנחם מענדל גולדברג', kvutzaYear: 'תשפ״ז' }, kind: 'weekly', period: { from: '2026-11-22', to: '2026-11-28', title: 'פרשת וישלח' }, attendance, paper: 'a4', generatedAt: at('2026-11-25T16:00:00Z') });
    assert.ok(drawn.some(d => d.s === '57%'), 'האחוז הכללי');
    assert.ok(!drawn.some(d => d.s === '73%' || d.s === 'כולל'), 'אין מספר נוסף ואין "כולל אישורים"');
    assert.ok(drawn.some(d => d.s.includes('נספר')), 'שורת החישוב: "איחור נספר כנוכחות"');
  } finally { PDFDocument.prototype.text = text; }
});

test('the user, 2026-11-23: the summary file has no "אישורים בתקופה" list, and nothing of an approval but the "א" in its seder', async () => {
  const t = await setup();
  const drawn = [];
  const { text } = PDFDocument.prototype;
  PDFDocument.prototype.text = function (s, x, y, o) { drawn.push(String(s)); return text.call(this, s, x, y, o); };
  try {
    await t.mark('s002', '2026-11-22', '2026-11-28', (date, seder) => (date === '2026-11-24' && seder === 'chb' ? 'absent' : 'present'));
    await t.mark('s005', '2026-11-22', '2026-11-28');                       // another student of the group, so the sedarim were held
    await t.db.query(`INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, note_parents, note_internal_enc, created_by)
      VALUES ('ap-pdf', 'medical', '2026-11-24', 'chb', '2026-11-24', 'chb', 'ביקור אצל רופא שיניים', $1, 'u-admin')`, [cipher.encrypt('סוד פנימי של הצוות')]);
    await t.db.query("INSERT INTO approval_students VALUES ('ap-pdf', 's002')");
    t.setClock('2026-11-30T01:00:00Z');                                    // Sunday 20:00 in New York
    const p = await t.notify.periodFor('weekly', { at: t.clock() });
    const r = await t.notify.report('s002', { kind: 'weekly', fixed: p });
    assert.equal(r.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
    const day = r.attendance.days.find(d => d.date === '2026-11-24');
    assert.equal(day.sessions.find(x => x.sederId === 'chb').status, 'approved', 'the seder the approval covers');
    assert.ok(drawn.includes('אישור'), 'the "אישור" in the table (docs/pdf-design.md section 6)');
    for (const word of ['אישורים', 'בתקופה', 'רפואי', 'ביקור', 'רופא', 'שיניים', 'סוד', 'פנימי']) assert.ok(!drawn.includes(word), `not in the file: ${word}`);
    const made = JSON.stringify({ ...r, pdf: null });
    assert.ok(!made.includes('ap-pdf') && !made.includes('ביקור'), 'nor in what the summary is made of');
  } finally { PDFDocument.prototype.text = text; await t.close(); }
});

// ===== סבב 4 =====
test('R7: סיכום כולל יום רק אחרי שפורסם להורים (show.publishHour, ברירת מחדל 23:00 ניו יורק), וגם אחרי שהרישום שלו נסגר', async () => {
  assert.equal(publishedDay(at('2026-11-26T03:59:00Z'), 23), '2026-11-24', 'רביעי 22:59: עוד שלישי');
  assert.equal(publishedDay(at('2026-11-26T04:00:00Z'), 23), '2026-11-25', 'רביעי 23:00: רביעי');
  const t = await setup();
  try {
    t.setClock('2026-11-26T03:30:00Z');                                    // רביעי 22:30: הרישום נסגר, אבל עוד לא פורסם
    assert.equal((await t.notify.periodFor('daily')).to, '2026-11-24');
    t.setClock('2026-11-26T04:05:00Z');                                    // 23:05
    assert.equal((await t.notify.periodFor('daily')).to, '2026-11-25');
    // שעת פרסום מוקדמת מסוף הרישום: הסיכום עדיין מחכה שהרישום ייסגר (21:30 + 10 דקות + 30)
    await t.saveSettings({ show: { publishHour: 18 } });
    t.setClock('2026-11-26T00:00:00Z');                                    // 19:00
    assert.equal((await t.notify.periodFor('daily')).to, '2026-11-24');
    const get = await t.notify.get('s002', { kind: 'email', value: P1 }, await portalSettings(t.db));
    assert.equal(get.dailyReady, '22:10', 'השעה שממנה יומי הוא על אותו היום: המאוחרת מבין הפרסום וסוף הרישום');
    await t.saveSettings({ show: { publishHour: 23 } });
    assert.equal((await t.notify.get('s002', { kind: 'email', value: P1 }, await portalSettings(t.db))).dailyReady, '23:00');
  } finally { await t.close(); }
});

test('R9: ברירת המחדל כשהאדמין מדליק: שבועי, יום ראשון 07:00 שעון ניו יורק, A4; על השבוע שעבר, ובשבוע שבו הסתיים חודש גם החודש באותו קובץ', async () => {
  const t = await setup({ settings: { notifications: { defaultFrequency: 'weekly' } } });
  try {
    await t.mark('s002', '2026-11-08', '2026-12-12');
    await t.mark('s005', '2026-11-08', '2026-12-12');
    await t.db.query("INSERT INTO portal_activity (viewer, viewer_kind, role, student_id, action) VALUES ($1,'email','parent','s002','login')", [P1]);
    await t.notify.syncDefaults();
    const [sub] = (await t.subs()).filter(s => s.frequency !== 'off');
    assert.deepEqual([sub.viewer, sub.frequency, sub.weekday, sub.send_time, sub.timezone, sub.paper, sub.source], [P1, 'weekly', 0, '07:00', 'America/New_York', 'a4', 'default']);
    assert.equal(new Date(sub.next_at).toISOString(), '2026-11-29T12:00:00.000Z', 'יום ראשון 07:00 בניו יורק');
    assert.deepEqual(monthEndedIn('2026-12-12'), { from: '2026-11-11', to: '2026-12-10' }, 'ל׳ כסלו (10.12) בשבוע של 6 עד 12 בדצמבר');
    assert.equal(monthEndedIn('2026-12-05'), null);
    const w = await walk(t, 3);
    const sent = w.rows.filter(r => r.status === 'sent');
    assert.deepEqual(sent.map(r => [r.f, r.t]), [['2026-11-22', '2026-11-28'], ['2026-11-29', '2026-12-05'], ['2026-12-06', '2026-12-12']]);
    const mails = t.mails();
    assert.equal(mails.length, 3);
    assert.match(mails[0].subject, /^סיכום נוכחות שבועי – /);
    assert.match(mails[2].subject, /^סיכום נוכחות שבועי וחודשי – /, 'השבוע שבו הסתיים כסלו');
    assert.match(mails[2].text, /סיכום נוכחות חודשי: חודש כסלו תשפ״ז/);
    assert.match(mails[2].attachments[0].name, /וחודש כסלו/);
    const r = await t.notify.report('s002', { kind: 'weekly', fixed: { from: '2026-12-06', to: '2026-12-12' } });
    assert.deepEqual([r.month.period.from, r.month.period.to, r.month.period.title], ['2026-11-11', '2026-12-10', 'חודש כסלו תשפ״ז']);
    assert.ok(r.pdf.length > mails[0].attachments[0].size, 'הקובץ עם החודש גדול יותר');
  } finally { await t.close(); }
});

test('R9: העבודה מכינה את השבוע ומחכה לאישור האדמין; אישור שולח בקצב שבהגדרות; ביטול; עותק לתלמיד שנפתח ב"לכבוד התלמיד"', async () => {
  const t = await setup({ settings: { notifications: { requireApproval: true, copyToStudent: true, ratePerMinute: 2 } } });
  try {
    // s004: לתלמיד יש מייל (student3@example.test); s002 ו־s008: אין
    for (const id of ['s002', 's004', 's008', 's005']) await t.mark(id, '2026-11-15', '2026-12-12');
    t.setClock('2026-11-27T15:00:00Z');
    for (const [viewer, id] of [[P1, 's002'], ['parent3@example.test', 's004'], ['parent7@example.test', 's008']]) await t.sub(viewer, id, { frequency: 'weekly', weekday: 0, sendTime: '07:00', timezone: 'America/New_York' });
    t.setClock('2026-11-29T12:00:30Z');                                    // ראשון 07:00
    await t.notify.tick();
    assert.equal(t.mails().length, 0, 'שום דבר לא יוצא לפני אישור');
    const b = await t.notify.pendingBatch();
    assert.deepEqual([b.id, b.status, b.total, b.emails, b.studentCopies, b.whatsapps, b.withMonthly, b.period.from, b.period.to], ['2026-11-29', 'waiting', 4, 3, 1, 0, false, '2026-11-22', '2026-11-28']);
    assert.equal(b.period.text, 'פרשת וישלח · י״ב–י״ח כסלו תשפ״ז');
    const copyItem = b.items.find(i => i.toStudent);
    assert.deepEqual([copyItem.viewer, copyItem.channel, copyItem.studentId], ['student3@example.test', 'student', 's004']);
    const preview = await t.notify.batchPdf(copyItem.deliveryId);
    assert.equal(preview.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(preview.filename, /^נוכחות .* י״ב–י״ח כסלו תשפ״ז\.pdf$/);
    // אישור: שתיים בדקה (ratePerMinute: 2)
    assert.deepEqual(await t.notify.approveBatch({ id: 'u-admin' }, b.id), { ok: true, queued: 4 });
    assert.equal((await t.notify.pendingBatch()).status, 'sending');
    await t.notify.tick();
    assert.equal(t.mails().length, 2);
    t.setClock(new Date(t.clock().getTime() + MIN));
    await t.notify.tick();
    assert.equal(t.mails().length, 4);
    assert.equal((await t.notify.pendingBatch()).status, 'done');
    const copy = t.mails().find(m => m.to === 'student3@example.test');
    assert.match(copy.text, /^לכבוד התלמיד מנחם מענדל גולדברג,\n/, 'העותק לתלמיד נפתח בשמו המלא');
    assert.match(copy.html, /לכבוד התלמיד מנחם מענדל גולדברג/);
    assert.match(t.mails().find(m => m.to === 'parent3@example.test').text, /^שלום,\n/);
    // שבוע אחר: האדמין מבטל
    t.setClock('2026-12-06T12:00:30Z');
    await t.notify.tick();
    const next = await t.notify.pendingBatch();
    assert.equal(next.id, '2026-12-06');
    assert.deepEqual(await t.notify.cancelBatch({ id: 'u-admin' }, next.id), { ok: true, cancelled: 4 });
    const after = await t.notify.pendingBatch();
    assert.deepEqual([after.id, after.status, after.skipped], ['2026-12-06', 'cancelled', 4]);
    t.setClock(new Date(t.clock().getTime() + 10 * MIN));
    await t.notify.tick();
    assert.equal(t.mails().length, 4, 'השבוע שבוטל לא נשלח');
    // כשהאישור כבוי, נשלח מיד
    await t.saveSettings({ notifications: { requireApproval: false } });
    t.setClock('2026-12-13T12:00:30Z');
    await t.notify.tick();
    assert.equal(t.mails().length, 6, 'שתיים בדקה הראשונה');
  } finally { await t.close(); }
});

test('R9: תלמיד יכול לבחור שהסיכום שלו יישלח גם להורים (בעותק); הורה לא יכול לבחור זאת', async () => {
  const t = await setup();
  try {
    await t.mark('s004', '2026-11-15', '2026-11-28');
    await t.mark('s005', '2026-11-15', '2026-11-28');
    const settings = await portalSettings(t.db);
    const student = { kind: 'email', value: 'student3@example.test' };
    assert.equal((await t.notify.get('s004', student, settings)).canSendToParents, true);
    assert.equal((await t.notify.get('s004', { kind: 'email', value: 'parent3@example.test' }, settings)).canSendToParents, false);
    await assert.rejects(t.notify.set({ id: 's004', relation: 'parent', settings }, { kind: 'email', value: 'parent3@example.test' }, { frequency: 'weekly', toParents: true }), e => e.status === 403);
    const saved = await t.notify.set({ id: 's004', relation: 'student', settings }, student, { frequency: 'weekly', weekday: 0, sendTime: '07:00', timezone: 'America/New_York', toParents: true });
    assert.equal(saved.toParents, true);
    t.setClock('2026-11-29T12:00:30Z');
    await t.notify.tick();
    const mail = t.transports.log.find(m => m.to === 'student3@example.test');
    assert.deepEqual(mail.cc, ['parent3@example.test']);
    assert.match(mail.text, /^לכבוד התלמיד /);
    assert.match((await t.deliveries()).at(-1).detail, /גם להורים \(1\)/);
    // שמירה בלי השדה משאירה את הבחירה; האדמין יכול לסגור את האפשרות
    assert.equal((await t.notify.set({ id: 's004', relation: 'student', settings }, student, { frequency: 'weekly' })).toParents, true);
    await t.saveSettings({ notifications: { studentToParents: false } });
    const off = await portalSettings(t.db);
    assert.equal((await t.notify.get('s004', student, off)).canSendToParents, false);
    assert.equal((await t.notify.set({ id: 's004', relation: 'student', settings: off }, student, { frequency: 'weekly' })).toParents, false);
  } finally { await t.close(); }
});

test('R10: וואטסאפ מותר לכל מספר שההורה כותב (ההגדרה דולקת כברירת מחדל); התבנית עדיין צריכה אישור של Meta', async () => {
  const calls = [];
  const t = await setup();
  const wa = { sendTemplate: async (to, name, lang, params) => { calls.push([to, name, params]); return { id: 'w1' }; } };
  const notify = portalNotify({ db: t.db, cipher, transports: t.transports, whatsapp: () => wa, now: () => t.clock() });
  try {
    assert.equal((await portalSettings(t.db)).notifications.whatsapp, true, 'ברירת המחדל: דולק');
    await t.mark('s002', '2026-11-15', '2026-12-05');
    await t.mark('s005', '2026-11-15', '2026-12-05');
    const access = await t.access('s002');
    const saved = await notify.set(access, { kind: 'email', value: P1 }, { frequency: 'weekly', weekday: 0, sendTime: '07:00', timezone: 'America/New_York', channels: ['whatsapp'], whatsappPhone: '+1 347 555 0199' });
    assert.deepEqual([saved.channels, saved.whatsappPhone], [['whatsapp'], '+1-347-555-0199'], 'מספר שאינו בכרטיס המשפחה נשמר');
    t.setClock('2026-11-29T12:00:30Z');
    await notify.tick();
    assert.match((await t.deliveries()).at(-1).detail, /תבנית הסיכום עוד לא אושרה/, 'בלי תבנית מאושרת: מדולג, עם הסיבה');
    await t.db.query("INSERT INTO wa_templates (name, language, category, body, examples, status) VALUES ('ezor_ishi_sikum_nochechut_v1','he','UTILITY','x','[]','APPROVED')");
    t.setClock('2026-12-06T12:00:30Z');
    await notify.tick();
    assert.deepEqual(calls.map(c => c[0]), ['+13475550199']);
  } finally { await t.close(); }
});

test('Q5: הקובץ "כל התקופה" לא כולל סדר שהרישום שלו עוד פתוח', async () => {
  // שעת פרסום 0, כדי שהיום עצמו "מפורסם" ונבדק כאן רק הכלל של רישום פתוח (שעת הפרסום נבדקת ב־R7)
  const t = await setup({ settings: { show: { publishHour: 0 } } });
  try {
    await t.mark('s002', '2026-11-15', '2026-11-25');
    await t.db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ('s002','chb','2026-11-26','present',$1,gen_random_uuid())", [at('2026-11-26T14:02:00Z')]);   // חסידות בוקר של היום
    t.setClock('2026-11-26T14:05:00Z');                                    // חמישי 09:05: חסידות בוקר הסתיימה ב־09:00, הרישום פתוח עד 09:10
    const r = await t.notify.report('s002', { kind: 'custom', from: '2026-11-15', to: '2026-11-26' });
    assert.equal(r.period.to, '2026-11-25');
    assert.ok(!r.attendance.days.some(d => d.date === '2026-11-26'), 'היום לא בקובץ');
    // וגם תקופה שהייתה מגיעה עד היום לא הייתה סופרת אותו: הסדר "הרישום עדיין פתוח" (open) ואינו בסיכום
    const reaching = await t.notify.report('s002', { kind: 'custom', fixed: { from: '2026-11-26', to: '2026-11-26' } });
    assert.equal(reaching.attendance.days[0].sessions.find(s => s.sederId === 'chb').status, 'open');
    assert.equal(reaching.attendance.overall.of, 0, 'חסידות בוקר של היום לא נספרת');
    t.setClock('2026-11-27T03:30:00Z');                                    // 22:30: כל סדרי היום נסגרו לפני יותר מחצי שעה
    assert.equal((await t.notify.report('s002', { kind: 'custom', from: '2026-11-15', to: '2026-11-26' })).period.to, '2026-11-26');
  } finally { await t.close(); }
});
