// round 11, P5 and P6 of the staff channel: attendance reports (day, period, threshold), complete lists in numbered parts with
// "המשך" / "שלח שוב חלק N", follow-up on the last list, a student by phone or e-mail; approvals listed with ids, new (weekday,
// full day by the weekday's schedule, overlap, already covered), update / cancel / restore by code, recent actions and the fixed words.
// End to end through the Evant webhook with a fake model (test/bot-setup.mjs). The numbers are compared with the app's own route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, toolUse, endTurn, codeOf, ADMIN_PHONE, MASHGIACH } from './bot-setup.mjs';
import { cleanBotConfig, REPORT_TEXTS, SEDER_ALIASES, accessModeLabel } from '../public/bot-shared.mjs';
import { splitParts, resolveSedarim, daySederIn, contactMatch, parseAliases } from '../src/staff-reports.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { loadPrincipal } from '../src/store.mjs';

const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false }, limits: { burst: 100, perDay: 1000 } };
const D = '2026-11-16';          // a Monday in the past (the demo students are enrolled from 2026-10-12)
const WED = '2026-12-09', SAT = '2026-12-05', THU = '2026-12-10', SUN = '2026-12-13', SAT2 = '2026-12-12';
/** the JSON of the last tool result the model saw */
const lastResult = t => JSON.parse(t.calls.at(-1).messages.at(-1).content.find(b => b.type === 'tool_result').content[0].text);
const CAT = { P: 'present', L: 'late', R: 'approved', A: 'absent', '-': 'noRegistration', p: 'noRegistration', l: 'noRegistration' };

/** marks for one day: friedman in חסידות בוקר (10 present, 3 late, 2 absent, the rest unmarked), arshinov in נגלה בוקר (20 present); bogrim nothing */
async function seedDay(t) {
  const rows = (await t.db.query('SELECT id, group_id FROM students ORDER BY id')).rows;
  const fr = rows.filter(r => r.group_id === 'friedman').map(r => r.id), ar = rows.filter(r => r.group_id === 'arshinov').map(r => r.id);
  const mark = (id, seder, status, late = null) => t.db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,gen_random_uuid(),$6)', [id, seder, D, status, `${D}T13:00:00Z`, late]);
  for (const id of fr.slice(0, 10)) await mark(id, 'chb', 'present');
  for (const id of fr.slice(10, 13)) await mark(id, 'chb', 'late', 6);
  for (const id of fr.slice(13, 15)) await mark(id, 'chb', 'absent');
  for (const id of ar.slice(0, 20)) await mark(id, 'nb', 'present');
  // an approval for one unmarked friedman student, made in the app
  const r = await t.call('POST', '/api/approvals', { studentIds: [fr[20]], reason: 'medical', startsOn: D, startSeder: 'chb', endsOn: D, endSeder: 'che' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { fr, ar };
}
/** the app's own numbers for the day: GET /api/attendance (cells per slot) */
async function appDay(t, who = 'admin') {
  const r = (await t.call('GET', `/api/attendance?from=${D}&to=${D}`, null, who)).body;
  return r.slots.map((sl, j) => {
    const c = { present: 0, late: 0, approved: 0, absent: 0, noRegistration: 0 };
    for (const s of r.students) { const k = CAT[s.cells[j]]; if (k) c[k]++; }
    return { seder: sl.name, ...c };
  });
}

test('settings and helpers: the old bot\'s defaults; parts split at line ends with a marker; seder aliases; full day by the weekday; phone / e-mail', () => {
  const c = cleanBotConfig({}).staff.reports;
  // calc-line round: no includeApprovals (one percentage only, no "כולל אישורים")
  assert.deepEqual([c.partChars, c.partsAtOnce, c.maxParts, c.keepHours, c.contextMinutes, c.recentCount, c.includeApprovals, c.overlapWarning, c.skipCovered], [1500, 32, 32, 2, 30, 5, undefined, true, true]);
  assert.ok(Object.values(c.types).every(Boolean));
  // the students' channel card: the access mode's label from the list itself (the live "unique" showed "גישה: undefined")
  assert.deepEqual(['list', 'filter', 'all', 'unique', 'nope'].map(accessModeLabel), ['רשימה', 'לפי סינון', 'כל התלמידים הפעילים', 'מספר ייחודי באיבנט', 'רשימה']);
  assert.equal(cleanBotConfig({ students: { access: { mode: 'unique' } } }).students.access.mode, 'unique');
  assert.equal(c.texts.partMarker, REPORT_TEXTS.partMarker[1]);
  const bad = cleanBotConfig({ staff: { reports: { partChars: 50, partsAtOnce: 99, types: { day: false }, texts: { partMarker: '({i} מתוך {n})' } } } }).staff.reports;
  assert.deepEqual([bad.partChars, bad.partsAtOnce, bad.types.day, bad.types.lists, bad.texts.partMarker], [1500, 32, false, true, '({i} מתוך {n})']);

  // parts: every line whole, each part within the limit with its marker, numbered [i/N]
  const lines = Array.from({ length: 120 }, (_, i) => `${i + 1}. תלמיד מספר ${i + 1}`);
  const parts = splitParts(`כותרת\n${lines.join('\n')}`, { max: 400 });
  assert.ok(parts.length > 3);
  parts.forEach((p, i) => { assert.ok(p.length <= 400, `${p.length}`); assert.ok(p.startsWith(`[${i + 1}/${parts.length}] `)); });
  const back = parts.map(p => p.replace(/^\[\d+\/\d+\] /, '')).join('\n').split('\n');
  assert.deepEqual(back, ['כותרת', ...lines], 'nothing lost, nothing cut in the middle of a line');
  assert.equal(splitParts('קצר', { max: 400 }).length, 1);
  assert.equal(splitParts(lines.join('\n'), { max: 300, maxParts: 3 }), null, 'too many parts: refused, never a partial list');
  assert.ok(splitParts(lines.join('\n'), { max: 400, marker: '({i} מתוך {n})' })[0].startsWith('(1 מתוך '));

  // sedarim: aliases from the settings, "חסידות" alone = both, quotes do not matter
  const list = [{ id: 'chb', name: 'חסידות בוקר' }, { id: 'nb', name: 'נגלה בוקר' }, { id: 'na', name: 'נגלה אחה"צ' }, { id: 'che', name: 'חסידות ערב' }, { id: 'nm', name: 'נגלה מוצ"ש' }];
  const ids = (text, aliases = SEDER_ALIASES) => resolveSedarim(list, text, aliases).map(s => s.id);
  assert.deepEqual(ids('נגלה א'), ['nb']);
  assert.deepEqual(ids('נגלה ב'), ['na']);
  assert.deepEqual(ids('נגלה אחה״צ'), ['na']);
  assert.deepEqual(ids('חסידות'), ['chb', 'che']);
  assert.deepEqual(ids('מוצ״ש'), ['nm']);
  assert.deepEqual(ids('נגלה א', ''), [], 'without the alias line it is unknown');
  assert.deepEqual(parseAliases('א = ב\nשורה בלי שוויון\n = ריק'), [['א', 'ב']]);

  // a full day by the weekday's schedule: a weekday ends with חסידות ערב, Friday is חסידות בוקר only, Saturday night is נגלה מוצ"ש (in season)
  const config = { sedarim: list.map((s, i) => ({ ...s, sort_order: i + 1, is_active: true, is_one_time: false, active_from: s.id === 'nm' ? '2026-11-21' : null, active_until: s.id === 'nm' ? '2027-03-13' : null })),
    schedules: [...['chb', 'nb', 'na', 'che'].flatMap(id => [0, 1, 2, 3, 4].map(w => ({ seder_id: id, weekday: w, starts_at: { chb: '07:30:00', nb: '11:30:00', na: '15:30:00', che: '20:00:00' }[id] }))),
      { seder_id: 'chb', weekday: 5, starts_at: '08:00:00' }, { seder_id: 'nm', weekday: 6, starts_at: '19:30:00' }] };
  assert.equal(daySederIn(config, WED, 'last').id, 'che', 'not נגלה מוצ"ש');
  assert.equal(daySederIn(config, WED, 'first').id, 'chb');
  assert.equal(daySederIn(config, '2026-12-11', 'last').id, 'chb', 'Friday');
  assert.equal(daySederIn(config, SAT, 'last').id, 'nm', 'motzaei Shabbat');
  assert.equal(daySederIn(config, '2026-11-14', 'last').id, 'che', 'a Saturday before the season: the last active seder');

  // a student by phone or e-mail
  const s = { phone: '9295551001', father_phone: '7185551001', email: 'Student@Example.test', mother_email: 'mom@example.test' };
  assert.equal(contactMatch(s, '(929) 555-1001'), 'התלמיד');
  assert.equal(contactMatch(s, '+1 718 555 1001'), 'האב');
  assert.equal(contactMatch(s, 'student@example.test'), 'התלמיד');
  assert.equal(contactMatch(s, 'mom@example.test'), 'האם');
  assert.equal(contactMatch(s, '1001'), null, 'too few digits');
  assert.equal(contactMatch(s, 'כהן'), null);
});

test('reports: the day report has the app\'s numbers per seder and for the whole day; the period summary and the threshold list too; a list is sent as code rendered it', async () => {
  const t = await setupBot({ students: 90 });
  try {
    const { fr } = await seedDay(t);
    await t.db.query('UPDATE users SET scope_all = false WHERE id = $1', [MASHGIACH.id]);   // the mashgiach sees only his group
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    const app = await appDay(t);

    // the day report (all sedarim): every count equals the app's cells
    t.out.staff = [toolUse('attendance_day', { date: D }), endTurn('הנה הדוח.')];
    await t.sms(ADMIN_PHONE, 'מה הנוכחות ביום שני?');
    const day = lastResult(t);
    assert.equal(day.sedarim.length, app.length);
    for (const [i, s] of day.sedarim.entries()) {
      const a = app[i];
      assert.deepEqual([s.seder, s.present, s.late, s.approved, s.absent, s.noRegistration], [a.seder, a.present, a.late, a.approved, a.absent, a.noRegistration], s.seder);
      assert.equal(s.state, 'ended');
    }
    const chb = day.sedarim.find(s => s.seder === 'חסידות בוקר');
    assert.deepEqual([chb.present, chb.late, chb.approved], [10, 3, 1]);
    assert.ok(chb.groupsNotRegistered.some(g => g.startsWith('קבוצת הרב ארשינוב')), 'the groups without a register are named');
    assert.match(day.text, /^יום ב׳ .+ — כל הקבוצות\nחסידות בוקר: נוכחים 10, מאחרים 3, באישור 1, נעדרים \d+/);
    assert.match(day.text, /\nכל היום: נכחו לפחות בסדר אחד \d+;/);
    // the whole day as the app counts it (no P / L / R / p / l, and an A)
    const cells = (await t.call('GET', `/api/attendance?from=${D}&to=${D}`)).body.students.map(s => s.cells);
    const absentAll = cells.filter(c => ![...c].some(x => 'PLRpl'.includes(x) && x !== ' ') && c.includes('A')).length;
    assert.equal(day.day.absentAll, absentAll);
    assert.ok(t.calls.at(-1).system.includes('# דוחות, רשימות ואישורים'), 'the reports guide is a section of its own');

    // one seder, one group, for the scoped mashgiach: only his group
    t.out.staff = [toolUse('attendance_day', { date: D, seder: 'חסידות בוקר' }), endTurn('.')];
    await t.sms(MASHGIACH.phone, 'מה היה בחסידות בוקר ביום שני?');
    const mine = lastResult(t);
    const appMine = (await appDay(t, MASHGIACH.id)).find(s => s.seder === 'חסידות בוקר');
    assert.deepEqual([mine.sedarim.length, mine.sedarim[0].present, mine.sedarim[0].absent, mine.sedarim[0].total], [1, appMine.present, appMine.absent, appMine.present + appMine.late + appMine.approved + appMine.absent + appMine.noRegistration]);
    assert.equal(mine.scope, 'קבוצת הרב פרידמן');

    // the period summary: cohort totals and per seder, from the same summaries as the app
    t.out.staff = [toolUse('attendance_summary', { from: D, to: D }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה אחוז הנוכחות ביום שני?');
    const sum = lastResult(t);
    const rep = (await t.call('GET', `/api/attendance?from=${D}&to=${D}`)).body;
    const total = rep.students.reduce((n, s) => ({ den: n.den + (s.overall.denominator ?? 0), num: n.num + (s.overall.denominator ? Math.round(s.overall.actual * s.overall.denominator) : 0) }), { den: 0, num: 0 });
    assert.deepEqual([sum.total.attended, sum.total.denominator], [total.num, total.den]);
    for (const b of sum.bySeder) {
      const bucket = rep.buckets.find(x => x.name === b.seder);
      const exp = rep.students.reduce((n, s) => { const o = s.byBucket[bucket.id]; return o?.denominator ? { den: n.den + o.denominator, num: n.num + Math.round(o.actual * o.denominator) } : n; }, { den: 0, num: 0 });
      assert.deepEqual([b.attended, b.denominator], [exp.num, exp.den], b.seder);
    }
    assert.match(sum.text, new RegExp(`נרשמה נוכחות ב־${total.num} מתוך ${total.den} רישומים \\(${Math.round(100 * total.num / total.den)}%\\)`));
    assert.match(sum.text, /\nחסידות בוקר: \d+ מתוך \d+ \(\d+%\)/);

    // the threshold list: complete, exact counts, from the lowest; rendered by code and sent as it is (no second model call)
    const n0 = t.calls.length;
    t.out.staff = [toolUse('attendance_threshold_list', { comparison: 'lt', threshold: 50, from: D, to: D })];
    let row = await t.sms(ADMIN_PHONE, 'מי מתחת ל־50% ביום שני?');
    assert.equal(t.calls.length, n0 + 1, 'one model call: the list is the answer');
    assert.equal(row.outcome, 'answered');
    const expected = rep.students.filter(s => s.overall.denominator && 100 * Math.round(s.overall.actual * s.overall.denominator) < 50 * s.overall.denominator);
    const reply = t.lastTo(ADMIN_PHONE);
    assert.match(reply, new RegExp(`נוכחות של פחות מ־50% — יום ב׳ [^\\n]+\\nכל הקבוצות\\n${expected.length} מתוך \\d+ תלמידים\\n1\\. `));
    assert.equal(reply.split('\n').filter(l => /^\d+\. .+ — 0 מתוך 1 \(0%\)$/.test(l)).length, expected.length);
    assert.equal(row.ctx.memory.list.count, expected.length, 'the list is remembered for follow-up questions');
    assert.deepEqual([...row.ctx.memory.list.ids].sort(), expected.map(s => s.id).sort());

    // a list of names for one seder and group (the absent of חסידות בוקר in פרידמן): every name
    t.out.staff = [toolUse('attendance_list', { date: D, seder: 'חסידות בוקר', status: 'absent', group: 'פרידמן' })];
    row = await t.sms(ADMIN_PHONE, 'מי נעדר בחסידות בוקר ביום שני מפרידמן?');
    const absent = t.lastTo(ADMIN_PHONE);
    const appFr = rep.students.filter(s => fr.includes(s.id));
    const chbIdx = rep.slots.findIndex(sl => sl.sederId === 'chb');
    const absentNames = appFr.filter(s => s.cells[chbIdx] === 'A').map(s => s.name).sort((a, b) => a.localeCompare(b, 'he'));
    assert.match(absent, new RegExp(`^נעדרים — חסידות בוקר, יום ב׳ [^\\n]+\\nקבוצת הרב פרידמן\\n${absentNames.length} מתוך \\d+\\n`));
    assert.deepEqual(absent.split('\n').filter(l => /^\d+\. /.test(l)).map(l => l.replace(/^\d+\. /, '')), absentNames);

    // follow-up: the same students in נגלה בוקר (friedman had no register there), from the memory, not from the text
    t.out.staff = [toolUse('last_list', { date: D, seder: 'נגלה בוקר' })];
    row = await t.sms(ADMIN_PHONE, 'ומה איתם בנגלה בוקר?');
    assert.match(t.calls.at(-1).system, /# מהשיחה הקודמת\n(?:.*\n)?הרשימה האחרונה: "נעדרים — חסידות בוקר, יום ב׳ [^"]+" \(\d+ תלמידים\)/);
    const follow = t.lastTo(ADMIN_PHONE);
    assert.match(follow, new RegExp(`^נוכחות — יום ב׳ [^\\n]+\\nנגלה בוקר\\n${absentNames.length} תלמידים מהרשימה הקודמת`));
    assert.equal(follow.split('\n').filter(l => / — לא התקיים רישום$/.test(l)).length, absentNames.length);
    // the same students, their percent in the period; the ids come back for an action on all of them
    t.out.staff = [toolUse('last_list', { from: D, to: D }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'כמה אחוז יש להם?');
    assert.match(t.lastTo(ADMIN_PHONE), new RegExp(`${absentNames.length} תלמידים מהרשימה הקודמת`));
    // without a list in the conversation (another phone): a clear error back to the model
    t.out.staff = [toolUse('last_list', { date: D }), endTurn('אין רשימה.')];
    await t.sms(MASHGIACH.phone, 'ומה איתם?');
    assert.match(t.calls.at(-1).messages.at(-1).content[0].content[0].text, /אין רשימה קודמת/);

    // a student by phone and by e-mail (find_students)
    const [a] = t.students;
    t.out.staff = [toolUse('find_students', { query: a.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3') }), endTurn('.')];
    await t.sms(ADMIN_PHONE, `של מי המספר ${a.phone}?`);
    let found = lastResult(t);
    assert.equal(found.students[0].id, a.id);
    assert.match(found.students[0].matchedBy, /התלמיד/);
    const withMail = (await t.db.query("SELECT id, email FROM students WHERE email IS NOT NULL ORDER BY id LIMIT 1")).rows[0];
    t.out.staff = [toolUse('find_students', { query: withMail.email.toUpperCase() }), endTurn('.')];
    await t.sms(ADMIN_PHONE, `של מי המייל ${withMail.email}?`);
    found = lastResult(t);
    assert.deepEqual(found.students.map(s => s.id), [withMail.id]);

    // a report type switched off: not offered
    await t.config({ staff: { reports: { types: { threshold: false } } } });
    t.out.staff = [endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מי מתחת ל־50%?');
    assert.ok(!t.calls.at(-1).tools.includes('attendance_threshold_list') && t.calls.at(-1).tools.includes('attendance_day'));
  } finally { await t.close(); }
});

test('a long list goes out in numbered parts; "המשך" sends the rest, "שלח שוב חלק 2" resends one, without a model call; nothing is lost', async () => {
  const t = await setupBot({ students: 90 });
  try {
    await seedDay(t);
    await t.config({ testPhones: [ADMIN_PHONE], staff: { ...STAFF, reports: { partChars: 400, partsAtOnce: 2 } } });
    const before = t.smsTo(ADMIN_PHONE).length;
    t.out.staff = [toolUse('attendance_list', { date: D, seder: 'נגלה אחה"צ', status: 'no_registration' })];
    let row = await t.sms(ADMIN_PHONE, 'מי בלי רישום בנגלה אחה"צ ביום שני?');
    const first = t.smsTo(ADMIN_PHONE).slice(before).map(m => m.text);
    assert.equal(first.length, 2, 'two parts at once (setting)');
    const n = Number(/\[1\/(\d+)\]/.exec(first[0])[1]);
    assert.ok(n >= 3, `${n} parts`);
    assert.match(first[0], new RegExp(`^(?:(?:בוקר טוב|שלום) [^\\n]+,\\n)?\\[1/${n}\\] בלי רישום — נגלה אחה"צ`), 'the greeting, then part 1');
    assert.match(first[1], new RegExp(`^\\[2/${n}\\] `));
    for (const p of first) assert.ok(p.length <= 400 + 40, `${p.length}`);
    const kept = (await t.db.query('SELECT ctx, parts_enc FROM bot_log WHERE id = $1', [row.id])).rows[0];
    assert.deepEqual(kept.ctx.parts.status.slice(0, 3), ['sent', 'sent', 'pending']);
    assert.ok(kept.parts_enc && !kept.parts_enc.includes('נגלה'), 'the parts are kept encrypted');

    // "המשך": the next parts, no model call, logged as a command
    const calls = t.calls.length;
    row = await t.sms(ADMIN_PHONE, 'המשך');
    assert.equal(row.outcome, 'command');
    assert.equal(row.reason, 'parts-continue');
    let next = t.smsTo(ADMIN_PHONE).slice(before + 2).map(m => m.text);
    assert.match(next[0], new RegExp(`^\\[3/${n}\\] `));
    while (next.length < n - 2) { await t.sms(ADMIN_PHONE, 'המשך'); next = t.smsTo(ADMIN_PHONE).slice(before + 2).map(m => m.text); }
    const all = [...first, ...next];
    assert.equal(all.length, n);
    // every student exactly once, in order, as the header says
    const names = all.map(p => p.replace(/^[^[]*\[\d+\/\d+\] /s, '')).join('\n').split('\n').filter(l => /^\d+\. /.test(l));
    const header = Number(/\n(\d+) מתוך \d+\n/.exec(all[0])[1]);
    assert.equal(names.length, header);
    assert.deepEqual(names.map(l => Number(l.split('.')[0])), Array.from({ length: header }, (_, i) => i + 1));
    // all sent: says so, sends nothing again
    const count = t.smsTo(ADMIN_PHONE).length;
    await t.sms(ADMIN_PHONE, 'המשך');
    assert.equal(t.lastTo(ADMIN_PHONE), `כל ${n} חלקי המענה כבר נשלחו. לא שלחתי אותם שוב.`);
    assert.equal(t.smsTo(ADMIN_PHONE).length, count + 1);
    // "שלח שוב חלק 2": exactly part 2 again; a part that does not exist: asks
    await t.sms(ADMIN_PHONE, 'שלח שוב חלק 2');
    assert.equal(t.lastTo(ADMIN_PHONE), first[1]);
    await t.sms(ADMIN_PHONE, 'שלח שוב חלק 40');
    assert.equal(t.lastTo(ADMIN_PHONE), `המענה כולל ${n} חלקים. איזה חלק להציג?`);
    assert.equal(t.calls.length, calls, 'no model call for the fixed words');
    // the marker is a setting
    await t.config({ staff: { reports: { partsAtOnce: 32, texts: { partMarker: '({i} מתוך {n})' } } } });
    t.out.staff = [toolUse('attendance_list', { date: D, seder: 'נגלה אחה"צ', status: 'no_registration' })];
    await t.sms(ADMIN_PHONE, 'שוב את הרשימה');
    assert.match(t.lastTo(ADMIN_PHONE), new RegExp(`^\\(${n} מתוך ${n}\\) `), 'all parts at once, with the new marker');
    // a short answer after a long one: "המשך" goes to the assistant again; "שלח שוב חלק 1" has nothing kept
    t.out.staff = [endTurn('יש 30 תלמידים בקבוצה.')];
    await t.sms(ADMIN_PHONE, 'כמה תלמידים בפרידמן?');
    t.out.staff = [endTurn('על מה להמשיך?')];
    row = await t.sms(ADMIN_PHONE, 'המשך');
    assert.equal(row.outcome, 'answered');
    await t.sms(ADMIN_PHONE, 'שלח שוב חלק 1');
    assert.equal(t.lastTo(ADMIN_PHONE), REPORT_TEXTS.noSaved[1]);
    // the simulator shows the parts that would go out, and sends nothing
    const sent = t.transports.log.length;
    t.out.staff = [toolUse('attendance_list', { date: D, seder: 'נגלה אחה"צ', status: 'no_registration' })];
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'רשימה' });
    assert.match(sim.body.reply, new RegExp(`\\(1 מתוך ${n}\\)[\\s\\S]*\\(${n} מתוך ${n}\\)`));
    assert.equal(t.transports.log.length, sent);
  } finally { await t.close(); }
});

test('approvals: weekday in the card; a full day ends by the weekday (not נגלה מוצ"ש); several in one code; overlap warning and "already covered"; the assistant\'s sederOf too', async () => {
  const t = await setupBot();
  try {
    const [a, b] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    const of = async id => (await t.db.query('SELECT a.id, a.start_seder, a.end_seder, a.starts_on::text AS s, a.ends_on::text AS e, a.reason, a.cancelled_at FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1 ORDER BY a.created_at', [id])).rows;

    // a Wednesday, full day: from חסידות בוקר to חסידות ערב, with the weekday
    t.out.staff = [toolUse('propose_approval', { student_ids: [a.id], reason: 'medical', starts_on: WED, ends_on: WED }), endTurn('מכין.')];
    await t.sms(ADMIN_PHONE, 'תכין אישור רפואי?');
    let q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /מתן אישור – .+\(סיבה רפואי; מ־ יום ד׳ [^·]+· חסידות בוקר; עד יום ד׳ [^·]+· חסידות ערב\)\?/);
    assert.ok(!q.includes('מוצ"ש'));
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.deepEqual((await of(a.id)).map(r => [r.s, r.start_seder, r.end_seder]), [[WED, 'chb', 'che']]);

    // two approvals in one code: Saturday (נגלה מוצ"ש only) and Thursday to Sunday
    t.out.staff = [toolUse('propose_approval', { approvals: [{ student_ids: [b.id], reason: 'home', starts_on: SAT, ends_on: SAT }, { student_ids: [b.id], reason: 'family_event', starts_on: THU, ends_on: SUN }] }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תכין שני אישורים?');
    q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /^(?:(?:בוקר טוב|שלום) [^\n]+\n)?(?:.*\n)?לבצע 2 פעולות \(2 אישורים\), בקוד אחד ולפי הסדר:\n1\. מתן אישור – .+מ־ יום ש׳ [^·]+· נגלה מוצ"ש; עד יום ש׳ [^·]+· נגלה מוצ"ש\)\n2\. מתן אישור – .+מ־ יום ה׳ [^·]+· חסידות בוקר; עד יום א׳ [^·]+· חסידות ערב\)/m);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.deepEqual((await of(b.id)).map(r => [r.s, r.e, r.start_seder, r.end_seder]), [[SAT, SAT, 'nm', 'nm'], [THU, SUN, 'chb', 'che']]);

    // already covered (נגלה בוקר on the Wednesday that is approved in full): no new proposal, the tool says so
    const requests = async () => (await t.db.query("SELECT count(*)::int AS n FROM bot_requests WHERE requested_by = 'u-admin'")).rows[0].n;
    let r0 = await requests();
    t.out.staff = [toolUse('propose_approval', { student_ids: [a.id], reason: 'other', starts_on: WED, ends_on: WED, start_seder: 'נגלה בוקר', end_seder: 'נגלה א' }), endTurn('כבר יש אישור.')];
    let row = await t.sms(ADMIN_PHONE, 'עוד אישור?');
    assert.equal(row.outcome, 'answered');
    assert.equal(await requests(), r0, 'no duplicate');
    let res = lastResult(t);
    assert.equal(res.note, REPORT_TEXTS.covered[1]);
    assert.equal(res.already_covered[0].approvals[0].id, (await of(a.id))[0].id);
    // overlapping but not covering (Tuesday to Wednesday): proposed, with the warning and the existing approval's id
    t.out.staff = [toolUse('propose_approval', { student_ids: [a.id], reason: 'other', starts_on: '2026-12-08', ends_on: WED }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'אישור חופף?');
    q = t.lastTo(ADMIN_PHONE);
    assert.ok(q.includes(`שים לב: כבר קיים אישור חופף `) && q.includes(`מס׳ ${(await of(a.id))[0].id}`), q);
    // "חסידות" alone in an action: the tool asks which
    t.out.staff = [toolUse('propose_approval', { student_ids: [a.id], reason: 'other', starts_on: '2026-12-15', ends_on: '2026-12-15', start_seder: 'חסידות', end_seder: 'חסידות' }), endTurn('בוקר או ערב?')];
    await t.sms(ADMIN_PHONE, 'ומה עם האישור הזה?');
    assert.match(t.calls.at(-1).messages.at(-1).content[0].content, /חסידות בוקר או חסידות ערב/);
    // the settings: warning off, duplicates allowed
    await t.config({ staff: { reports: { overlapWarning: false, skipCovered: false } } });
    r0 = await requests();
    t.out.staff = [toolUse('propose_approval', { student_ids: [a.id], reason: 'other', starts_on: WED, ends_on: WED, start_seder: 'נגלה בוקר', end_seder: 'נגלה בוקר' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'ושוב אותו אישור?');
    assert.equal(await requests(), r0 + 1);
    assert.ok(!t.lastTo(ADMIN_PHONE).includes('אישור חופף'));

    // the app's assistant (src/ai.mjs propose_approval): a full day ends by the weekday too
    const me = await loadPrincipal(t.db, 'u-admin');
    let made = null;
    const tools = assistantToolset({ db: t.db, cipher: null, me, touched: new Set(), propose: async (kind, exec, card) => { made = { kind, exec, card }; return { ok: true }; } });
    await tools.find(x => x.name === 'propose_approval').run({ student_ids: [a.id], reason: 'home', starts_on: WED, ends_on: WED });
    assert.deepEqual([made.exec.body.startSeder, made.exec.body.endSeder], ['chb', 'che']);
    await tools.find(x => x.name === 'propose_approval').run({ student_ids: [a.id], reason: 'home', starts_on: THU, ends_on: SAT2 });
    assert.equal(made.exec.body.endSeder, 'nm', 'ends on Saturday night');
  } finally { await t.close(); }
});

test('approvals: listed with ids; update (the "5 we just gave"), cancel and restore by code; a change since the proposal is refused; scope; recent actions and the fixed words', async () => {
  const t = await setupBot();
  try {
    const [a, b, c] = t.students;
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    const give = async (sid, day) => (await t.call('POST', '/api/approvals', { studentIds: [sid], reason: 'home', startsOn: day, startSeder: 'chb', endsOn: day, endSeder: 'che' })).body.id;
    const ids = [await give(a.id, WED), await give(b.id, WED), await give(c.id, THU)];
    await t.db.query('UPDATE users SET scope_all = false WHERE id = $1', [MASHGIACH.id]);   // the mashgiach sees only his group
    const row = async id => (await t.db.query('SELECT reason, ends_on::text AS e, end_seder, cancelled_at FROM approvals WHERE id = $1', [id])).rows[0];

    // listed with ids, weekday and seder
    t.out.staff = [toolUse('approvals_of', { student_ids: [a.id] }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'אילו אישורים יש לו?');
    let list = lastResult(t);
    assert.equal(list.approvals[0].id, ids[0]);
    assert.match(list.approvals[0].from, /^יום ד׳ .+ · חסידות בוקר$/);
    // "the approvals we just gave": mine = created, newest first, the default count from the settings
    t.out.staff = [toolUse('approvals_of', { mine: 'created' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה האישורים שנתנו עכשיו?');
    list = lastResult(t);
    assert.deepEqual(list.approvals.map(x => x.id), [...ids].reverse());

    // one update for all three, one code
    t.out.staff = [toolUse('propose_approval_update', { approval_ids: ids, reason: 'shlichus' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תעדכן את סיבת האישור לשליחות עבור 3 האישורים שנתנו עכשיו?');
    let q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /לבצע 3 פעולות \(עדכון 3 אישורים\)/);
    assert.ok(q.includes(`עדכון אישור מס׳ ${ids[0]}`) && q.includes('סיבה שליחות (במקום נסיעה הביתה)'));
    assert.equal((await row(ids[0])).reason, 'home', 'nothing before the code');
    await t.sms(ADMIN_PHONE, codeOf(q));
    for (const id of ids) assert.equal((await row(id)).reason, 'shlichus');

    // a new end date for a full-day approval: still full day (Saturday → נגלה מוצ"ש), "from X to Y" shown
    t.out.staff = [toolUse('propose_approval_update', { approval_ids: [ids[0]], ends_on: SAT2 }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תאריך סיום אחר?');
    q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /עד יום ש׳ [^·]+· נגלה מוצ"ש; במקום יום ד׳ [^·]+· חסידות בוקר עד יום ד׳ [^·]+· חסידות ערב/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.deepEqual([(await row(ids[0])).e, (await row(ids[0])).end_seder], [SAT2, 'nm']);

    // changed in the app after the proposal: the code refuses, nothing is overwritten
    t.out.staff = [toolUse('propose_approval_update', { approval_ids: [ids[1]], reason: 'medical' }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תשנה לרפואי?');
    q = t.lastTo(ADMIN_PHONE);
    await t.call('POST', '/api/approvals/update', { id: ids[1], studentIds: [b.id], reason: 'ohel', startsOn: WED, startSeder: 'chb', endsOn: WED, endSeder: 'che' });
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.match(t.lastTo(ADMIN_PHONE), /^לא עודכן: האישור השתנה מאז שהוצע העדכון/);
    assert.equal((await row(ids[1])).reason, 'ohel');

    // cancel and restore by code
    t.out.staff = [toolUse('propose_approval_cancel', { approval_ids: [ids[2]] }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תבטל את האישור?');
    q = t.lastTo(ADMIN_PHONE);
    assert.match(q, new RegExp(`ביטול אישור מס׳ ${ids[2]} – .+\\(סיבה שליחות; מ־ יום ה׳ `));
    assert.equal((await row(ids[2])).cancelled_at, null);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.ok((await row(ids[2])).cancelled_at);
    t.out.staff = [toolUse('propose_approval_cancel', { approval_ids: [ids[2]] }), endTurn('כבר בוטל.')];
    await t.sms(ADMIN_PHONE, 'תבטל שוב?');
    assert.match(t.calls.at(-1).messages.at(-1).content[0].content, /כבר בוטל/);
    t.out.staff = [toolUse('propose_approval_restore', { approval_ids: [ids[2]] }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תחזיר אותו?');
    q = t.lastTo(ADMIN_PHONE);
    assert.match(q, /החזרת אישור שבוטל מס׳/);
    await t.sms(ADMIN_PHONE, codeOf(q));
    assert.equal((await row(ids[2])).cancelled_at, null);

    // scope: an approval of another group is not his (the tool says so, and the route refuses too)
    const other = (await t.db.query("SELECT id FROM students WHERE group_id = 'arshinov' ORDER BY id LIMIT 1")).rows[0].id;
    const foreign = await give(other, WED);
    t.out.staff = [toolUse('propose_approval_cancel', { approval_ids: [foreign] }), endTurn('.')];
    await t.sms(MASHGIACH.phone, 'תבטל?');
    assert.match(t.calls.at(-1).messages.at(-1).content[0].content, /אינם בהרשאתך/);
    assert.equal((await t.call('POST', '/api/approvals/cancel', { id: foreign }, MASHGIACH.id)).status, 403);
    assert.equal((await row(foreign)).cancelled_at, null);

    // the fixed words: "מה ממתין לאישור" shows the open proposal again, "בדוק מצב" the last actions; no model call
    t.out.staff = [toolUse('propose_approval_cancel', { approval_ids: [ids[1]] }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'תבטל את האישור של השני?');
    const code = codeOf(t.lastTo(ADMIN_PHONE));
    const calls = t.calls.length;
    let r = await t.sms(ADMIN_PHONE, 'מה ממתין לאישור?');
    assert.equal(r.reason, 'admin.pending');   // the admin module's fixed command
    assert.match(t.lastTo(ADMIN_PHONE), new RegExp(`ביטול אישור מס׳ ${ids[1]}[\\s\\S]*לאישור נא להשיב ${code}`));
    r = await t.sms(ADMIN_PHONE, 'בדוק מצב');
    assert.match(r.reason, /^admin./);   // the admin module's fixed command
    // as the old bot (reviewLastOperation_): the last action and its state
    assert.match(t.lastTo(ADMIN_PHONE), new RegExp(`\\(${code}\\): ביטול אישור[\\s\\S]*ממתינה לקוד ${code}`));
    assert.equal(t.calls.length, calls);
    await t.sms(ADMIN_PHONE, `${code} לא`);
    await t.sms(ADMIN_PHONE, 'מה ממתין לאישור');   // the admin module's fixed command
    assert.match(t.lastTo(ADMIN_PHONE), /ממתינה לאישור/);
    // my_recent_actions for the model: statuses and codes
    t.out.staff = [toolUse('my_recent_actions', {}), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה עשינו היום?');
    const recent = lastResult(t);
    assert.equal(recent.count, 5);
    assert.equal(recent.actions[0].status, 'בוטלה');
    // the recent-actions type off: the words go to the assistant
    await t.config({ staff: { reports: { types: { recent: false } } } });
    t.out.staff = [endTurn('.')];
    r = await t.sms(ADMIN_PHONE, 'מה עשינו היום?');
    assert.equal(r.outcome, 'answered');
    assert.ok(!t.calls.at(-1).tools.includes('my_recent_actions'));
  } finally { await t.close(); }
});
