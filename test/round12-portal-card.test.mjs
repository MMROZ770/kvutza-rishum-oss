// סבב 12, הכרטיס של האזור האישי (src/portal-card.mjs): המספרים שההורה רואה זהים למספרים של מערכת הרישום עצמה,
// תקופה ריקה מחזירה את אותו מבנה, ההורים לא יודעים על איחורים (calc-line round), ושמות הפרשות נכתבים כנהוג.
// הנתונים מומצאים ונבנים כאן (בלי אקראיות), כדי שהבדיקה תרוץ מהר ותיתן אותה תוצאה בכל הרצה.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { buildAttendance, parshaOf, parshaName, lastPublishedDay, publishHourOf } from '../src/portal-card.mjs';
import { addDays, localDate, slotsBetween, zonedTime } from '../src/schedule.mjs';
import { cacheFor } from '../src/cache.mjs';
import { hebrewDate, monthRange, weekdayIndex } from '../public/hebrew.mjs';

const cipher = internalCipher('ab'.repeat(32));
// מפתח בדיקה בלבד (לא אמיתי). השרת קורא אותו מ־RISHUM_PORTAL_TOKEN בכל בקשה.
const PORTAL_TOKEN = 'test-portal-card-token-' + 'k'.repeat(30);
const today = () => localDate();
const back = n => addDays(today(), -n);
/** n ימים אחורה, ואם יצא שישי או שבת: היום החמישי שלפניו (יום שיש בו ארבעה סדרים) */
const weekdayBack = n => { let d = back(n); while ([5, 6].includes(weekdayIndex(d))) d = addDays(d, -1); return d; };

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

/**
 * 30 תלמידים (10 בכל קבוצה), סף "התקיים רישום" של 3, ורישום של שלושה שבועות לפי נוסחה קבועה:
 * בערך אחד מ־11 חסר, אחד מ־11 מאחר (10 עד 49 דקות), והשאר נוכחים.
 */
async function setup() {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("UPDATE settings SET value = '{\"kind\":\"count\",\"value\":3}' WHERE key = 'default_threshold'");
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open' })]);
  const first = back(24) < '2026-10-12' ? '2026-10-12' : back(24);
  await db.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes)
    SELECT s.id, sd.id, d::date, CASE WHEN x.k % 11 = 0 THEN 'absent' WHEN x.k % 11 = 1 THEN 'late' ELSE 'present' END, now(), gen_random_uuid(), CASE WHEN x.k % 11 = 1 THEN 10 + (x.k % 40) END
    FROM students s
    CROSS JOIN (SELECT id, sort_order FROM sedarim WHERE id IN ('chb', 'nb', 'na', 'che')) sd
    CROSS JOIN generate_series($1::date, $2::date, interval '1 day') d
    CROSS JOIN LATERAL (SELECT (right(s.id, 3)::int * 7 + extract(doy FROM d)::int * 3 + sd.sort_order) AS k) x
    WHERE extract(dow FROM d) BETWEEN 0 AND 4 OR (extract(dow FROM d) = 5 AND sd.id = 'chb')`, [first, back(1)]);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const staff = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  // מפתח רגיל של חיבור חיצוני (לא המפתח של האזור האישי), עם התחום "נוכחות": כך קוראים את המספרים של מערכת הרישום עצמה
  const key = (await staff('POST', '/api/integrations/clients/create', { name: 'בדיקת הכרטיס', scopes: ['students', 'attendance'] })).body.token;
  const rishum = async params => { const r = await fetch(`${base}/api/v1/attendance/student?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${key}` } }); assert.equal(r.status, 200, `attendance/student ${JSON.stringify(params)}`); return r.json(); };
  /** הכרטיס כפי שהאזור האישי מקבל אותו (איש צוות שצופה כהורה, כדי לראות כל תלמיד) */
  const portalCard = async id => {
    const who = { viewer: DEMO_USERS.admin.email, role: 'staff' };
    const r = await fetch(`${base}/api/v1/portal/card?${new URLSearchParams({ id, ...who })}`, { headers: { authorization: `Bearer ${PORTAL_TOKEN}`, 'x-portal-viewer': encodeURIComponent(who.viewer), 'x-portal-role': who.role } });
    return { status: r.status, body: await r.json() };
  };
  const card = async (id, options = {}) => buildAttendance(db, id, { today: today(), publishHour: null, ...options });
  return { db, base, staff, rishum, portalCard, card, q: (sql, args) => db.query(sql, args), close: async () => { server.close(); await db.close(); } };
}

// one percentage only (calc-line round): no withApprovals in the card, no percentWithApprovals in the API (second is null in both)
const shape = s => ({ attended: s.attended, of: s.of, percent: s.percent, second: s.withApprovals ?? s.percentWithApprovals ?? null });
const rishumShape = shape;
const WORD = { no_registration: 'none' };

/** משווה את הנוכחות שבכרטיס למה שמערכת הרישום עצמה נותנת: כל השנה, כל שבוע, כל חודש עברי, 14 הימים האחרונים, ויום אחר יום */
async function compare(t, id, label) {
  // now = 1970: אף סדר של היום עוד לא התחיל, ולכן שום סדר אינו "הרישום עדיין פתוח" (נבדק לחוד למטה)
  const a = await t.card(id, { now: new Date(0) });
  const year = await t.rishum({ id });
  assert.deepEqual(shape(a.overall), rishumShape(year.overall), `${label}: כל השנה`);
  assert.deepEqual(a.sedarim.map(s => s.id), year.sedarim.map(s => s.id), `${label}: עמודות הסיכום`);
  for (const b of a.sedarim) assert.deepEqual(shape(a.bySeder[b.id]), rishumShape(year.bySeder[b.id]), `${label}: סדר ${b.id}`);
  assert.equal(a.absentStreak, year.absentStreak, `${label}: רצף החיסורים`);
  // יום אחר יום
  const theirs = new Map(year.days.map(d => [d.date, d]));
  assert.deepEqual(a.days.map(d => d.date).sort(), [...theirs.keys()].sort(), `${label}: אותם ימים`);
  for (const d of a.days) {
    const r = theirs.get(d.date);
    assert.equal(d.hebrew, hebrewDate(d.date, { style: 'short' }));
    assert.deepEqual(d.sessions.map(x => x.sederId), r.sessions.map(x => x.sederId), `${label} ${d.date}: אותם סדרים באותו סדר`);
    d.sessions.forEach((x, i) => {
      const y = r.sessions[i];
      const want = WORD[y.status] ?? y.status;
      // a late is presence to the parents, always, with no minutes and no flag (calc-line round)
      if (y.status === 'late') assert.equal(x.status, 'present', `${label} ${d.date} ${x.sederId}: איחור מוצג להורים כנוכח`);
      else assert.equal(x.status, want, `${label} ${d.date} ${x.sederId}`);
      assert.deepEqual([x.lateMinutes, x.countedAbsent], [undefined, undefined], `${label} ${d.date} ${x.sederId}: בלי דקות ובלי סימון`);
    });
  }
  // כל שבוע, כל חודש ו־14 הימים האחרונים: בדיוק מה שמערכת הרישום נותנת לאותם תאריכים
  const sum = { present: 0, late: 0, absent: 0, approved: 0 };
  for (const w of a.weeks) {
    assert.equal(weekdayIndex(w.key), 0, 'שבוע מתחיל ביום ראשון');
    const end = addDays(w.key, 6) < a.to ? addDays(w.key, 6) : a.to;
    const r = await t.rishum({ id, from: w.key < a.from ? a.from : w.key, to: end });
    assert.deepEqual(shape(w.overall), rishumShape(r.overall), `${label}: ${w.title}`);
    for (const b of a.sedarim) assert.deepEqual(shape(w.bySeder[b.id]), rishumShape(r.bySeder[b.id]), `${label}: ${w.title}, סדר ${b.id}`);
    for (const k of Object.keys(sum)) sum[k] += w.overall[k];
  }
  for (const k of Object.keys(sum)) assert.equal(sum[k], a.overall[k], `${label}: השבועות מסתכמים לשנה (${k})`);
  for (const m of a.months) {
    const [ms, me] = monthRange(m.key);
    const r = await t.rishum({ id, from: ms < a.from ? a.from : ms, to: me > a.to ? a.to : me });
    assert.deepEqual(shape(m.overall), rishumShape(r.overall), `${label}: ${m.title}`);
  }
  const r14 = await t.rishum({ id, from: a.recent.from < a.from ? a.from : a.recent.from, to: a.to });
  assert.deepEqual(shape(a.recent.overall), rishumShape(r14.overall), `${label}: 14 הימים האחרונים`);
  return a;
}

test('הנוכחות בכרטיס זהה למה שמערכת הרישום נותנת: שנה, שבוע, חודש, 14 ימים ויום אחר יום, גם במקרי הקצה', async () => {
  const t = await setup();
  try {
    const dCancel = weekdayBack(4), dGroup = weekdayBack(6), dPart = weekdayBack(8), dJoin = weekdayBack(10);
    // סדר שבוטל לכולם, וסדר שבוטל לקבוצה אחת
    await t.q("INSERT INTO seder_day_overrides (seder_id, on_date, cancelled) VALUES ('nb', $1, true)", [dCancel]);
    await t.q("INSERT INTO seder_day_overrides (seder_id, on_date, group_id, cancelled) VALUES ('na', $1, 'friedman', true)", [dGroup]);
    // סדר שלא התקיים בו רישום
    await t.q("DELETE FROM attendance_marks WHERE seder_id = 'che' AND on_date = $1", [weekdayBack(12)]);
    // אישור לחלק מיום (נגלה בוקר עד נגלה אחה"צ), לתלמיד שחסר כל אותו יום
    await t.q("UPDATE attendance_marks SET status = 'absent', late_minutes = NULL WHERE student_id = 's005' AND on_date = $1", [dPart]);
    await t.q("INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, note_parents, created_by) VALUES ('ap-part', 'medical', $1, 'nb', $1, 'na', 'תור לרופא', 'u-admin')", [dPart]);
    await t.q("INSERT INTO approval_students VALUES ('ap-part', 's005')");
    // אישור חוזר: כל יום שלישי, חסידות בוקר
    await t.q("UPDATE attendance_marks SET status = 'absent', late_minutes = NULL WHERE student_id = 's008' AND seder_id = 'chb' AND extract(dow FROM on_date) = 2");
    await t.q("INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, recurrence_weekdays, recurrence_until, created_by) VALUES ('ap-rec', 'shlichus', $1, 'chb', $1, 'chb', '{2}', $2, 'u-admin')", [back(24), addDays(today(), 30)]);
    await t.q("INSERT INTO approval_students VALUES ('ap-rec', 's008')");
    // תלמיד שהצטרף באמצע השנה, ותלמיד שהושהה לשלושה ימים וחזר
    await t.q('UPDATE students SET enrolled_on = $2 WHERE id = $1', ['s010', dJoin]);
    await t.q("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s011', 'suspended', $1), ('s011', 'active', $2)", [back(9), back(6)]);
    // סדר שנספר בתוך סדר אחר (נגלה מוצ"ש בתוך נגלה אחה"צ), במוצאי השבת האחרונה
    await t.q("UPDATE sedarim SET active_from = '2026-10-12' WHERE id = 'nm'");
    let sat = back(1); while (weekdayIndex(sat) !== 6) sat = addDays(sat, -1);
    await t.q(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes)
      SELECT id, 'nm', $1::date, CASE WHEN id = 's013' THEN 'absent' WHEN id = 's019' THEN 'late' ELSE 'present' END, now(), gen_random_uuid(), CASE WHEN id = 's019' THEN 50 END FROM students`, [sat]);

    for (const [id, label] of [['s001', 'סדרים שבוטלו'], ['s005', 'אישור לחלק מיום'], ['s008', 'אישור חוזר'], ['s010', 'הצטרף באמצע השנה'], ['s011', 'הושהה לשלושה ימים'], ['s013', 'סדר בתוך סדר, חסר'], ['s019', 'סדר בתוך סדר, איחור'], ['s002', 'רגיל']]) {
      await compare(t, id, label);
    }
    // האישור מופיע בתוך הסדרים שהוא מכסה, ורק בהם: כ"אישור" בלבד, בלי מזהה ובלי פרטים (the user, 2026-11-23)
    const part = (await t.card('s005')).days.find(d => d.date === dPart);
    assert.deepEqual(part.sessions.map(x => [x.sederId, x.status]), [['chb', 'absent'], ['nb', 'approved'], ['na', 'approved'], ['che', 'absent']]);
    assert.ok(part.sessions.every(x => !('approvalId' in x)));
    assert.ok(!JSON.stringify(await t.card('s005')).includes('תור לרופא') && !JSON.stringify(await t.card('s005')).includes('ap-part'), 'nothing of the approval itself');
    const rec = (await t.card('s008')).days.flatMap(d => d.sessions.filter(x => x.status === 'approved').map(x => [weekdayIndex(d.date), x.sederId]));
    assert.ok(rec.length >= 2 && rec.every(x => x[0] === 2 && x[1] === 'chb'), 'האישור החוזר: רק ימי שלישי, רק חסידות בוקר');
    // מי שהצטרף באמצע: שום יום לפני ההצטרפות. מי שהושהה: הימים מסומנים ואינם נספרים. סדר שבוטל: מסומן כבוטל.
    assert.equal((await t.card('s010')).days.at(-1).date, dJoin);
    assert.ok((await t.card('s011')).days.some(d => d.sessions.every(x => x.status === 'suspended')));
    assert.equal((await t.card('s001')).days.find(d => d.date === dCancel).sessions.find(x => x.sederId === 'nb').status, 'cancelled');
    assert.equal((await t.card('s001')).days.find(d => d.date === dGroup).sessions.find(x => x.sederId === 'na').status, 'cancelled', 'ביטול לקבוצה של התלמיד');
    assert.notEqual((await t.card('s002')).days.find(d => d.date === dGroup).sessions.find(x => x.sederId === 'na').status, 'cancelled', 'קבוצה אחרת: הסדר התקיים');
    // נגלה מוצ"ש: סדר משלו ביום, נספר בעמודה של נגלה אחה"צ
    assert.deepEqual((await t.card('s013')).days.find(d => d.date === sat).sessions.map(x => [x.sederId, x.bucket, x.status]), [['nm', 'na', 'absent']]);
    // אישור שהתאריך שלו שונה, ואישור שבוטל: המשבצות מתעדכנות מיד
    await t.q('UPDATE approvals SET starts_on = $1, ends_on = $1 WHERE id = $2', [addDays(dPart, -1), 'ap-part']);
    assert.ok((await t.card('s005')).days.find(d => d.date === dPart).sessions.every(x => x.status !== 'approved'), 'אחרי שינוי התאריך היום הקודם כבר לא באישור');
    await t.q("UPDATE approvals SET cancelled_at = now() WHERE id = 'ap-part'");
    assert.ok((await t.card('s005')).days.every(d => d.sessions.every(x => x.status !== 'approved')));
    await compare(t, 's005', 'אחרי ביטול האישור');
  } finally { await t.close(); }
});

test('calc-line round: the parents are blind to lates (no number, no minutes, no flag), and a long late is presence to them too', async () => {
  const t = await setup();
  try {
    // לתלמיד אחד, ביום החול האחרון: נוכח, חסר, איחור של 45 דקות, חסר. אחרי אותו יום אין רישום כלל (כדי שרצף החיסורים ייגמר בו).
    const d = weekdayBack(1);
    await t.q('DELETE FROM attendance_marks WHERE on_date > $1', [d]);
    for (const [seder, status, minutes] of [['chb', 'present', null], ['nb', 'absent', null], ['na', 'late', 45], ['che', 'absent', null]]) {
      await t.q('UPDATE attendance_marks SET status = $3, late_minutes = $4 WHERE student_id = $1 AND seder_id = $2 AND on_date = $5', ['s004', seder, status, minutes, d]);
    }
    const lates = (await t.rishum({ id: 's004' })).days.flatMap(x => x.sessions).filter(x => x.status === 'late').length;
    assert.ok(lates >= 2, 'בנתוני הבדיקה יש איחורים');
    const summaries = a => [a.overall, a.recent.overall, ...Object.values(a.bySeder), ...a.weeks.flatMap(w => [w.overall, ...Object.values(w.bySeder)]), ...a.months.flatMap(m => [m.overall, ...Object.values(m.bySeder)])];

    // without the long-late rule: exactly the staff's numbers, and not one late in the card
    const plain = await compare(t, 's004', 'בלי הכלל');
    const blind = a => {
      assert.ok(summaries(a).every(s => s.late === 0), 'מספר האיחורים לא נשלח באף סיכום');
      assert.ok(summaries(a).every(s => s.present === s.attended), 'האיחורים נכללים בנוכחות');
      assert.ok(a.days.every(x => x.sessions.every(s => s.status !== 'late' && s.lateMinutes === undefined && s.countedAbsent === undefined)), 'אין סימון של איחור ואין דקות');
      assert.ok(!/"late(Minutes)?":\s*[1-9]|countedAbsent|showLate/.test(JSON.stringify(a)));
    };
    blind(plain);

    // the rule "a late of more than 30 minutes is not counted as attendance": the staff's alone. To the parents the long late is
    // presence (the seder shows present and the percentage counts it), so the card equals the card without the rule.
    for (const approvalMode of ['excluded', 'separate']) {
      const rules = lateAbsentAfter => t.q("INSERT INTO settings (key, value) VALUES ('attendance_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ lateAbsentAfter, approvalMode })]);
      await rules(null);
      const without = await t.card('s004', { now: new Date(0) });
      await rules(30);
      const withRule = await t.card('s004', { now: new Date(0) });
      blind(withRule);
      assert.deepEqual(withRule.days.find(x => x.date === d).sessions.map(s => s.status), ['present', 'absent', 'present', 'absent'], `${approvalMode}: איחור ארוך מוצג להורים כנוכח`);
      assert.deepEqual(summaries(withRule), summaries(without), `${approvalMode}: the long-late rule does not change the parents' numbers`);
      assert.equal(withRule.rules.calcLine, without.rules.calcLine, 'and their calculation line says nothing of it');
      const staff = await t.rishum({ id: 's004' });
      assert.ok(staff.overall.attended < withRule.overall.attended, `${approvalMode}: the staff's numbers do count the long late as not attended`);
      // רצף החיסורים: כמו במערכת הרישום, איחור (גם ארוך) עוצר את הרצף. כאן: חסר, איחור ארוך, חסר => 1 ולא 3
      assert.equal(withRule.absentStreak, 1);
      assert.equal(staff.absentStreak, 1);
    }
  } finally { await t.close(); }
});

test('תחילת השנה בתאריך שעוד לא הגיע, ותלמיד בלי נתונים: הכרטיס נפתח עם אותו מבנה, ריק', async () => {
  const t = await setup();
  try {
    const full = await t.card('s002');
    await t.q("INSERT INTO settings (key, value) VALUES ('report_start', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(addDays(today(), 3))]);
    const empty = await t.card('s002');
    assert.deepEqual(Object.keys(empty).sort(), Object.keys(full).sort(), 'אותם שדות בדיוק');
    const zero = { attended: 0, of: 0, percent: null, color: 'none', present: 0, late: 0, absent: 0, approved: 0, none: 0 };   // none: the PDF's "ללא רישום"
    assert.deepEqual(empty.overall, zero);
    assert.deepEqual(empty.recent.overall, zero);
    assert.deepEqual(empty.sedarim.map(s => s.id), full.sedarim.map(s => s.id), 'עמודות הסיכום נשארות');
    assert.deepEqual(Object.keys(empty.bySeder), full.sedarim.map(s => s.id));
    assert.deepEqual(Object.keys(empty.recent.bySeder), full.sedarim.map(s => s.id));
    assert.deepEqual([empty.days, empty.weeks, empty.months, empty.absentStreak], [[], [], [], 0]);
    // nothing saved: the default rules (the approval switch on since 2026-11-25)
    assert.deepEqual(empty.rules, { lateAbsentAfter: null, approvalMode: 'separate', calcLine: 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור אינה נספרת כנוכחות. סדר שלא התקיים בו רישום אינו נכלל בחישוב כלל.' });
    // וכך גם דרך הממשק של האזור האישי: הכרטיס כולו נשלח, עם נוכחות ריקה ולא עם null
    const viaPortal = await t.portalCard('s002');
    assert.equal(viaPortal.status, 200);
    assert.deepEqual(viaPortal.body.attendance.overall, zero);
    assert.equal(viaPortal.body.attendance.recent.overall.percent, null);
    assert.equal(viaPortal.body.attendance.rules.showLate, undefined);
    assert.equal(viaPortal.body.attendance.rules.calcLine, empty.rules.calcLine);
    assert.equal(viaPortal.body.show.late, undefined, 'no switch "איחורים" in the card');
    await t.q("DELETE FROM settings WHERE key = 'report_start'");
    // תלמיד שמצטרף מחר: אין לו עדיין אף יום
    await t.q("INSERT INTO students (id, last_name, first_name, group_id, enrolled_on) VALUES ('s900', 'חדש', 'תלמיד', 'friedman', $1)", [addDays(today(), 1)]);
    await t.q("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s900', 'active', $1)", [today()]);
    const fresh = await t.card('s900');
    assert.deepEqual([fresh.overall, fresh.days, fresh.weeks], [zero, [], []]);
    // תלמיד שאינו קיים: אותו מבנה (הממשק עצמו עונה 404 עוד לפני כן)
    const nobody = await t.card('no-such-student');
    assert.deepEqual([nobody.overall, nobody.recent.overall, nobody.days], [zero, zero, []]);
  } finally { await t.close(); }
});

test('שמות הפרשות: המקף לא נבלע, והכתיב הוא הנהוג', () => {
  assert.equal(parshaOf('2026-10-24'), 'לך־לך');
  assert.equal(parshaOf('2026-11-21'), 'ויצא');
  assert.equal(parshaOf('2027-02-27'), 'כי תשא');
  assert.equal(parshaOf('2027-04-17'), 'מצורע');
  assert.equal(parshaOf('2027-04-24'), null, 'שבת של פסח: אין פרשה, והשבוע נקרא לפי התאריכים');
  assert.equal(parshaOf('2027-05-08'), 'קדושים');
  assert.equal(parshaOf('2027-05-29'), 'בחוקותי');
  assert.equal(parshaOf('2027-06-26'), 'בהעלותך');
  assert.equal(parshaOf('2027-07-03'), 'שלח');
  assert.equal(parshaOf('2027-07-17'), 'חוקת־בלק', 'שתי פרשות מחוברות: במקף');
  assert.equal(parshaOf('2027-07-31'), 'מטות־מסעי');
  assert.equal(parshaOf('2027-09-11'), 'כי תצא');
  assert.equal(parshaOf('2027-09-18'), 'כי תבוא');
  assert.equal(parshaOf('2027-09-25'), 'ניצבים־וילך');
  // כל שבת בשלוש שנים: אותיות ורווחים בלבד (בלי ניקוד), ואף שם אינו שתי מילים שנדבקו
  const glued = ['לךלך', 'שלחלך', 'כיתצא', 'כיתבוא', 'כיתשא'];
  for (let d = '2026-10-17'; d < '2029-10-01'; d = addDays(d, 7)) {
    const name = parshaOf(d);
    if (name == null) continue;
    assert.match(name, /^[א-ת]+( [א-ת]+)*(־[א-ת]+( [א-ת]+)*)?$/, `${d}: ${name}`);
    assert.ok(!glued.some(g => name.includes(g)), `${d}: ${name}`);
  }
  // "לך־לך" בטבלה, עם מקף (the user, 2026-11-24); פרשה שאינה בטבלה (אם הספרייה תוסיף שם): בלי ניקוד, והמקף הופך לרווח
  assert.equal(parshaName('Lech-Lecha'), 'לך־לך');
  assert.equal(parshaName('Vezot Haberakhah'), 'וזאת הברכה');
});

// סבב 12, שלב 3 (החלטות המשתמש): Q5 ו־Q9
test('סדר של היום שהרישום שלו עדיין פתוח: "open", ולא נספר באף סיכום עד שחלון הרישום נסגר (וחלון לפי הסדר והקבוצה)', async () => {
  const t = await setup();
  try {
    const day = weekdayBack(1);                        // יום חול שיש בו רישום (הרישום בבדיקה מגיע עד אתמול); הוא "היום" של הבדיקה
    await t.q("INSERT INTO settings (key, value) VALUES ('registration_window', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ mode: 'after_end', minutes: 10 })]);
    await t.q("UPDATE attendance_marks SET status = 'absent', late_minutes = NULL WHERE student_id = 's004' AND seder_id = 'chb' AND on_date = $1", [day]);
    const slots = slotsBetween((await cacheFor(t.db).base()).config, day, day);
    const chb = slots.find(s => s.sederId === 'chb');
    assert.ok(chb, 'חסידות בוקר מתקיים ביום הבדיקה');
    const inside = new Date(chb.endsAt.getTime() + 5 * 60_000);
    const after = new Date(chb.endsAt.getTime() + 11 * 60_000);
    const at = now => t.card('s004', { today: day, now });
    const cells = a => a.days.find(d => d.date === day).sessions;
    const during = await at(inside), closed = await at(after);
    // פתוח: כל סדר של אותו יום שכבר התחיל וחלון הרישום שלו עוד לא נסגר; סדר שעוד לא התחיל אינו "פתוח"
    const opened = slots.filter(s => s.startsAt <= inside && inside < new Date(s.endsAt.getTime() + 10 * 60_000)).map(s => s.sederId);
    assert.ok(opened.includes('chb'));
    for (const x of cells(during)) assert.equal(x.status === 'open', opened.includes(x.sederId), `${x.sederId}: ${x.status}`);
    assert.equal(cells(closed).find(x => x.sederId === 'chb').status, 'absent', 'אחרי שהחלון נסגר: חסר');
    assert.ok(cells(closed).every(x => x.status !== 'open'));
    // לא נספר: בשנה, בעמודה, בשבוע, בחודש וב־14 הימים חסרים בדיוק הסדרים הפתוחים
    const counted = cells(closed).filter(x => opened.includes(x.sederId) && ['present', 'late', 'absent', 'approved'].includes(x.status)).length;
    assert.ok(counted >= 1);
    assert.equal(during.overall.of, closed.overall.of - counted);
    assert.equal(during.bySeder.chb.of, closed.bySeder.chb.of - 1);
    assert.equal(during.recent.overall.of, closed.recent.overall.of - counted);
    assert.equal(during.weeks[0].overall.of, closed.weeks[0].overall.of - counted);
    assert.equal(during.months[0].overall.of, closed.months[0].overall.of - counted);
    assert.equal(JSON.stringify(during).includes('"lateMinutes"'), false, 'בסדר פתוח אין דקות איחור');
    // אחרי שהחלון נסגר: בדיוק המספרים של מערכת הרישום עצמה עד אותו יום
    const theirs = await t.rishum({ id: 's004', to: day });
    assert.deepEqual(shape(closed.overall), rishumShape(theirs.overall));
    // לפני שהסדר התחיל הוא אינו "פתוח"
    assert.notEqual(cells(await at(new Date(chb.startsAt.getTime() - 60_000))).find(x => x.sederId === 'chb').status, 'open');
    // חלון של שעה לחסידות בוקר בקבוצה של s004 בלבד: חצי שעה אחרי הסדר הוא עדיין פתוח לו, ולא לתלמיד מקבוצה אחרת
    const group = (await t.q('SELECT group_id FROM students WHERE id = $1', ['s004'])).rows[0].group_id;
    const other = (await t.q('SELECT id FROM students WHERE group_id <> $1 ORDER BY id LIMIT 1', [group])).rows[0].id;
    await t.q("INSERT INTO settings (key, value) VALUES ('registration_window_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify([{ sederId: 'chb', groupId: group, mode: 'after_end', minutes: 60 }])]);
    const half = new Date(chb.endsAt.getTime() + 30 * 60_000);
    assert.equal(cells(await at(half)).find(x => x.sederId === 'chb').status, 'open', 'חלון הקבוצה');
    const theirsCell = (await t.card(other, { today: day, now: half })).days.find(d => d.date === day).sessions.find(x => x.sederId === 'chb');
    assert.notEqual(theirsCell.status, 'open', 'קבוצה אחרת: החלון הכללי כבר נסגר');
  } finally { await t.close(); }
});

test('14 הימים האחרונים בכרטיס התלמיד של מערכת הרישום (לצד אחוז השנה) הם בדיוק המספר של האזור האישי', async () => {
  const t = await setup();
  try {
    for (const id of ['s002', 's005', 's011']) {
      const card = await t.card(id, { now: new Date(0) });
      // מה שהמסך public/screens/student.mjs מבקש: אותו טווח (14 הימים עד היום, לא לפני תחילת השנה), מהמסלול של טבלת הנוכחות
      const from = card.recent.from < card.from ? card.from : card.recent.from;
      const r = await t.staff('GET', `/api/attendance?from=${from}&to=${card.to}`);
      assert.equal(r.status, 200);
      const row = r.body.students.find(s => s.id === id);
      assert.ok(row, id);
      assert.equal(row.overall.actual == null ? null : Math.round(row.overall.actual * 100), card.recent.overall.percent, `${id}: האחוז`);
      assert.deepEqual([row.overall.withApprovals, row.overall.secondary, card.recent.overall.withApprovals], [undefined, undefined, undefined], `${id}: אחוז אחד בלבד`);
      assert.deepEqual([row.overall.attended, row.overall.denominator], [card.recent.overall.attended, card.recent.overall.of], `${id}: מתוך`);
    }
  } finally { await t.close(); }
});

// סבב 12, שלב 4 (תיקוני המשתמש): R7 ו־R17
test('פרסום לילי: ההורים רואים יום רק משעת הפרסום (ברירת המחדל 23:00 ניו יורק, הגדרה show.publishHour), והיום האחרון שפורסם מיוצא', async () => {
  // היום האחרון שפורסם, גם במעבר לשעון קיץ ובשעה 0 (מיד)
  for (const day of ['2026-11-19', '2027-03-14', '2027-11-07']) {
    assert.equal(lastPublishedDay(new Date(zonedTime(day, '22:59').getTime()), 23), addDays(day, -1), `${day} 22:59`);
    assert.equal(lastPublishedDay(zonedTime(day, '23:00'), 23), day, `${day} 23:00`);
    assert.equal(lastPublishedDay(zonedTime(day, '00:30'), 0), day, `${day}: שעה 0, מיד`);
    assert.equal(lastPublishedDay(zonedTime(day, '23:30')), day, 'ברירת המחדל 23');
    assert.equal(lastPublishedDay(zonedTime(day, '12:00'), 99), addDays(day, -1), 'שעה לא תקינה: ברירת המחדל');
  }
  const t = await setup();
  try {
    const day = weekdayBack(1);                                    // יום שיש בו רישום; הוא "היום" של הבדיקה
    const at = (hhmm, extra = {}) => t.card('s004', { today: day, now: zonedTime(day, hhmm), ...extra });
    // לפני 23:00 היום לא מופיע בכלל: לא ביום אחר יום, לא באחוזים ולא ב־14 הימים
    const before = await at('22:30', { publishHour: 23 });
    assert.equal(before.to, addDays(day, -1));
    assert.ok(!before.days.some(d => d.date === day));
    assert.equal(before.recent.to, addDays(day, -1));
    const after = await at('23:05', { publishHour: 23 });
    assert.equal(after.to, day);
    assert.ok(after.days.some(d => d.date === day));
    assert.ok(after.overall.of > before.overall.of, 'היום נספר אחרי הפרסום');
    // והמספרים: בדיוק של מערכת הרישום, עד היום האחרון שפורסם
    assert.deepEqual(shape(before.overall), rishumShape((await t.rishum({ id: 's004', to: addDays(day, -1) })).overall));
    assert.deepEqual(shape(after.overall), rishumShape((await t.rishum({ id: 's004', to: day })).overall));
    // ההגדרה של האדמין (בלי publishHour מפורש): 20:00
    assert.equal(await publishHourOf(t.db), 23, 'ברירת המחדל כשלא נשמר דבר');
    await t.q("INSERT INTO settings (key, value) VALUES ('portal', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ open: 'open', show: { publishHour: 20 } })]);
    assert.equal(await publishHourOf(t.db), 20);
    assert.equal((await at('19:59', { publishHour: undefined })).to, addDays(day, -1));
    assert.equal((await at('20:00', { publishHour: undefined })).to, day);
    // הכרטיס דרך הממשק של האזור האישי עוצר ביום האחרון שפורסם (עכשיו, לפי ההגדרה)
    const viaPortal = await t.portalCard('s002');
    assert.equal(viaPortal.status, 200);
    assert.ok(viaPortal.body.attendance.to <= lastPublishedDay(new Date(), 20), viaPortal.body.attendance.to);
  } finally { await t.close(); }
});

test('איחור: החישוב זהה לזה של מערכת הרישום, ולהורים הוא תמיד "נוכח", בלי דקות (R17, calc-line round)', async () => {
  const t = await setup();
  try {
    // בלי הכלל "איחור ארוך" (ברירת המחדל): איחור נספר תמיד כנוכחות, אצל הצוות ואצל ההורים
    const d = weekdayBack(1);
    await t.q("UPDATE attendance_marks SET status = 'late', late_minutes = 55 WHERE student_id = 's004' AND seder_id = 'chb' AND on_date = $1", [d]);
    const card = await t.card('s004');
    const theirs = await t.rishum({ id: 's004' });
    assert.deepEqual(shape(card.overall), rishumShape(theirs.overall), 'אותו אחוז');
    const cell = card.days.find(x => x.date === d).sessions.find(s => s.sederId === 'chb');
    assert.deepEqual([cell.status, cell.lateMinutes], ['present', undefined], 'נוכח, בלי דקות');
    // the old option showLate is gone: passing it changes nothing
    assert.deepEqual(await t.card('s004', { showLate: true }), card);
  } finally { await t.close(); }
});
