// Round 23 (the user, 25.11): one signature for a seder and a group, and one count everywhere (src/declaration-rule.mjs).
// - A registrar who closed the tablet in the middle and signed in again is one row, not "another registration without a signature".
// - A signature holds only for a seder and group its signer marked in; it covers what he (from any device) and another registrar
//   marked there, before and after it. A signature by someone who marked nothing there does not count.
// - A seder and group counts once: for the signer (two signers: the one who marked more); approved afterwards: for whoever marked the
//   most. Pay per mark: every registrar his own marks. Below the "registration held" threshold and approved: pay only, never the
//   attendance table.
// - "Waiting for an approval afterwards" is one row per seder and group.
// One scenario, checked in every place that counts: the registrars' count, a registrar's own count, the signatures and what waits,
// the attendance table, the staff channel of the bot (its tools) and MCP. Everything is invented; nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, toolUse, endTurn, ADMIN_PHONE } from './bot-setup.mjs';
import { createSession } from '../src/store.mjs';
import { signatureUnits } from '../src/declaration-rule.mjs';
import { zonedTime } from '../src/schedule.mjs';

const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false }, limits: { burst: 100, perDay: 1000 } };
const PNG = `data:image/png;base64,${'A'.repeat(800)}`;
const nyDay = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + offset * 86_400_000));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** a Monday to Thursday in the last week (every weekday seder takes place), at least a day ago */
function recentWeekday() {
  for (let i = 1; i <= 7; i++) { const d = nyDay(-i); const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w >= 1 && w <= 4) return d; }
  throw new Error('no weekday');
}
const lastResult = t => JSON.parse(t.calls.at(-1).messages.at(-1).content.find(b => b.type === 'tool_result').content[0].text);

test('the rule itself: holds only where the signer marked, "all groups" per group, ties, an approval for every group', () => {
  const marks = [
    { userId: 'a', role: 'registrar', sederId: 's', date: 'd', groupId: 'g1', n: 4, first: '2026-11-20T10:00:00Z' },
    { userId: 'b', role: 'registrar', sederId: 's', date: 'd', groupId: 'g1', n: 4, first: '2026-11-20T09:00:00Z' },
    { userId: 'a', role: 'registrar', sederId: 's', date: 'd', groupId: 'g2', n: 2 },
    { userId: 'm', role: 'mashgiach', sederId: 's', date: 'd', groupId: 'g3', n: 9 },
    { userId: 'b', role: 'registrar', sederId: 's', date: 'd', groupId: 'g3', n: 1 },
  ];
  const required = () => true;
  // "all groups" by a: holds for g1 and g2 (he marked there), not for g3; c marked nothing: does not hold
  let r = signatureUnits({ marks, signatures: [{ userId: 'c', sederId: 's', date: 'd', groupId: 'g1' }, { userId: 'a', sederId: 's', date: 'd', groupId: null }], waivers: [], required });
  assert.equal(r.holds(0), false);
  assert.equal(r.holds(1), true);
  assert.deepEqual([r.unitOf('d', 's', 'g1').covered, r.unitOf('d', 's', 'g2').covered, r.unitOf('d', 's', 'g3').covered], [true, true, false]);
  assert.equal(r.unitOf('d', 's', 'g1').creditTo, 'a', 'the signer, though b marked as many');
  // both signed with the same number of marks: the earlier signer
  r = signatureUnits({ marks, signatures: [{ userId: 'b', sederId: 's', date: 'd', groupId: 'g1' }, { userId: 'a', sederId: 's', date: 'd', groupId: 'g1' }], waivers: [], required });
  assert.equal(r.unitOf('d', 's', 'g1').creditTo, 'b');
  // approved for every group: the most marks (a tie: who marked first); staff marks never get the seder
  r = signatureUnits({ marks, signatures: [], waivers: [{ sederId: 's', date: 'd', groupId: '*' }], required });
  assert.equal(r.unitOf('d', 's', 'g1').creditTo, 'b', 'a tie goes to whoever marked first');
  assert.equal(r.unitOf('d', 's', 'g3').creditTo, 'b', 'the mashgiach marked more, but staff marks are not paid');
  // not required: counted without anything, still once
  r = signatureUnits({ marks, signatures: [], waivers: [], required: () => false });
  assert.equal(r.unitOf('d', 's', 'g2').counted, true);
  assert.equal(r.unitOf('d', 's', 'g2').creditTo, 'a');
});

test('one signature per seder and group, one count: stats, a registrar\'s own count, signatures, the attendance table, the bot and MCP', async () => {
  const t = await setupBot({ students: 90 });
  try {
    const D = recentWeekday();
    const [S1, S2, S3, S4] = (await t.db.query('SELECT id FROM sedarim WHERE is_active AND NOT is_one_time ORDER BY sort_order LIMIT 4')).rows.map(r => r.id);
    const groupOf = async g => (await t.db.query('SELECT id FROM students WHERE group_id = $1 AND deleted_at IS NULL AND exit_on IS NULL ORDER BY id', [g])).rows.map(r => r.id);
    const F = await groupOf('friedman'), A = await groupOf('arshinov'), B = await groupOf('bogrim');
    assert.ok(F.length >= 15 && A.length >= 10 && B.length >= 5, `enough students (${F.length}, ${A.length}, ${B.length})`);
    // three registrars: R1 (the demo's), R2, and R3 who marks nothing
    await t.db.query("INSERT INTO users (id, display_name, role) VALUES ('u-r2', 'רושם שני', 'registrar'), ('u-r3', 'רושם שלישי', 'registrar')");
    await t.db.query("INSERT INTO user_scopes VALUES ('u-r2', 'group', 'friedman'), ('u-r2', 'group', 'arshinov'), ('u-r2', 'group', 'bogrim'), ('u-r3', 'group', 'friedman')");
    const R1 = (await t.db.query("SELECT display_name FROM users WHERE id = 'u-registrar'")).rows[0].display_name;
    const cookie = {};
    for (const id of ['u-registrar', 'u-r2', 'u-r3']) cookie[id] = `rishum=${(await createSession(t.db, id, null, { method: 'code' })).key}`;
    const as = async (id, method, path, body) => {
      const res = await fetch(t.base + path, { method, headers: { 'content-type': 'application/json', origin: t.base, cookie: cookie[id] }, body: body && JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    // a signature is required from ten days before; signing a past seder is allowed for a week; bogrim needs 15 for "registration held"
    const s = await t.call('POST', '/api/declaration/settings', { mode: 'required', from: addDays(D, -10), backDays: 7 });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    await t.db.query("UPDATE registration_groups SET threshold_kind = 'count', threshold_value = 15 WHERE id = 'bogrim'");
    /** a mark made on a device, as the tablet sends it: the event and the cell */
    const mark = async (user, device, sederId, ids, at = 'now()') => {
      for (const sid of ids) {
        const ev = (await t.db.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, device_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', ${at}, $4, $5, 'applied') RETURNING id, marked_at`, [sid, sederId, D, user, device])).rows[0];
        await t.db.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1, $2, $3, 'present', $4, $5)
          ON CONFLICT (student_id, seder_id, on_date) DO UPDATE SET status = EXCLUDED.status, marked_at = EXCLUDED.marked_at, event_id = EXCLUDED.event_id`, [sid, sederId, D, ev.marked_at, ev.id]);
      }
    };
    const sign = (user, sederId, groupId, extra = {}) => as(user, 'POST', '/api/declaration', { sederId, date: D, registrar: 'x', signature: PNG, groupId, clientKey: `k-${user}-${sederId}-${groupId}-${Math.random()}`, ...extra });

    // S1, friedman: R1 marks 10 on one tablet, signs, closes it, signs in on another and marks 2 more; R2 marks 3 there and does not sign
    await mark('u-registrar', 'dev-a', S1, F.slice(0, 10), "now() - interval '2 hours'");
    const r1s1 = await sign('u-registrar', S1, 'friedman');
    assert.equal(r1s1.status, 200, JSON.stringify(r1s1.body));
    await mark('u-registrar', 'dev-b', S1, F.slice(10, 12), "now() + interval '1 minute'");
    await mark('u-r2', 'dev-c', S1, F.slice(12, 15));
    // S2, arshinov: two signatures, R1 marked 3 and R2 marked 7
    await mark('u-registrar', 'dev-a', S2, A.slice(0, 3));
    await mark('u-r2', 'dev-c', S2, A.slice(3, 10));
    assert.equal((await sign('u-registrar', S2, 'arshinov')).status, 200);
    assert.equal((await sign('u-r2', S2, 'arshinov')).status, 200);
    // S3, friedman: R1 marks 5 and does not sign; R3, who marked nothing, is refused online, and his queued (offline) signature is
    // kept and does not count. S3, bogrim: R2 marks 5 of the 15 the group needs, so nobody can sign it.
    await mark('u-registrar', 'dev-a', S3, F.slice(0, 5));
    const r3 = await sign('u-r3', S3, 'friedman');
    assert.equal(r3.status, 409, 'someone who marked nothing there does not sign it');
    assert.equal((await sign('u-r3', S3, 'friedman', { queued: true })).status, 200, 'a declaration signed offline is kept');
    await mark('u-r2', 'dev-c', S3, B.slice(0, 5));
    const below = await sign('u-r2', S3, 'bogrim');
    assert.equal(below.status, 409, JSON.stringify(below.body));
    assert.match(below.body.error, /לפחות 15/);
    // S4, friedman: R1 marks 2 and R2 marks 3, nobody signs
    await mark('u-registrar', 'dev-a', S4, F.slice(5, 7));
    await mark('u-r2', 'dev-c', S4, F.slice(7, 10));

    const statsOf = async () => { const r = await t.call('GET', `/api/registrars/stats?from=${D}&to=${D}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
    const person = (st, name) => st.registrars.find(p => p.name === name);
    const rowOf = (p, sederId) => p.rows.filter(r => r.sederId === sederId);
    const brief = st => st.registrars.map(p => [p.name, p.sedarim, p.marks, p.unsignedSedarim, p.unsignedMarks]).sort((a, b) => a[0].localeCompare(b[0]));

    // ===== before any approval =====
    let st = await statsOf();
    const r1 = person(st, R1), r2 = person(st, 'רושם שני');
    assert.equal(rowOf(r1, S1).length, 1, 'two sign-ins on two tablets: one row');
    assert.deepEqual(rowOf(r1, S1).map(r => [r.marks, r.counted, r.credited, r.signed]), [[12, true, true, true]], 'what he marked after signing is covered too');
    assert.deepEqual(rowOf(r2, S1)[0].groups.map(g => [g.marks, g.counted, g.credited, g.creditTo]), [[3, true, false, R1]], 'another registrar in the signed group: counted, the seder is the signer\'s');
    assert.deepEqual(rowOf(r1, S2)[0].groups.map(g => [g.counted, g.credited, g.creditTo]), [[true, false, 'רושם שני']], 'two signed: the seder goes to who marked more');
    assert.equal(rowOf(r2, S2)[0].credited, true);
    assert.deepEqual(rowOf(r1, S3).map(r => [r.marks, r.counted]), [[5, false]], 'a signature by someone who marked nothing there does not count');
    assert.equal(person(st, 'רושם שלישי'), undefined, 'he marked nothing');
    assert.deepEqual(brief(st), [[R1, 1, 15, 2, 7], ['רושם שני', 1, 10, 2, 8]].sort((a, b) => a[0].localeCompare(b[0])));
    assert.deepEqual([st.total.sedarim, st.total.marks, st.total.unsignedSedarim, st.total.unsignedMarks], [2, 25, 3, 15], 'each seder and group waits once');

    // the signatures: R3's does not count; what waits for an approval is one row per seder and group
    const day = (await t.call('GET', `/api/declarations?date=${D}`)).body;
    assert.deepEqual(day.declarations.map(d => [d.user, d.sederId, d.groupId, d.valid]).sort(), [
      [R1, S1, 'friedman', true], [R1, S2, 'arshinov', true], ['רושם שני', S2, 'arshinov', true], ['רושם שלישי', S3, 'friedman', false]].sort());
    const waiting = m => m.map(x => [x.sederId, x.groupId, x.users, x.marks]).sort();
    assert.deepEqual(waiting(day.missing), [[S3, 'bogrim', 'רושם שני', 5], [S3, 'friedman', R1, 5], [S4, 'friedman', [R1, 'רושם שני'].sort().join(', '), 5]].sort());
    const ranged = (await t.call('GET', `/api/declarations?from=${addDays(D, -1)}&to=${D}`)).body;
    assert.deepEqual(waiting(ranged.missing), waiting(day.missing), 'the "all" view: the same rows');

    // the attendance table: R3's signature does not count; R2's marks in the group R1 signed do
    const cells = async () => {
      const r = (await t.call('GET', `/api/attendance?from=${D}&to=${D}`)).body;
      const k = sid => r.slots.findIndex(x => x.date === D && x.sederId === sid);
      return (student, sid) => r.students.find(x => x.id === student).cells[k(sid)];
    };
    let cell = await cells();
    assert.equal(cell(F[0], S3), 'p', 'not counted');
    assert.equal(cell(F[13], S1), 'P', 'covered by R1\'s signature');

    // the registrar's own count, and MCP in his name
    const mine = await as('u-registrar', 'GET', `/api/registrars/mine?from=${D}&to=${D}`);
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.deepEqual([mine.body.total.sedarim, mine.body.total.marks, mine.body.total.unsignedSedarim, mine.body.total.unsignedMarks], [1, 15, 2, 7]);
    assert.deepEqual(mine.body.rows.map(r => [r.seder, r.marks, r.counted, r.credited]).length, 4, 'one row per seder');
    assert.ok(!JSON.stringify(mine.body).includes('רושם שני'), 'he learns nothing about the other registrar');
    // (a registrar has no outside assistant and no internal one: "רושם: רק רישום נוכחות"; my_registrations reads this same route)

    // the staff channel of the bot and MCP (the admin): the same numbers and the same waiting rows
    await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
    t.out.staff = [toolUse('registrars_stats', { from: D, to: D }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'כמה רשמו הרושמים?');
    const viaBot = lastResult(t);
    assert.deepEqual([brief(viaBot), viaBot.total], [brief(st), st.total], 'the bot: registrars_stats');
    t.out.staff = [toolUse('signatures_list', { date: D }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה ממתין לאישור בדיעבד?');
    assert.deepEqual(waiting(lastResult(t).missing), waiting(day.missing), 'the bot: signatures_list');
    const token = (await t.call('POST', '/api/mcp/token', { name: 'test' })).body.token;
    const rpc = async (name, args) => {
      const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      const result = (await r.json()).result;
      assert.equal(result?.isError, false, JSON.stringify(result));
      return result.structuredContent;
    };
    const viaMcp = await rpc('registrars_stats', { from: D, to: D });
    assert.deepEqual([brief(viaMcp), viaMcp.total], [brief(st), st.total], 'MCP: registrars_stats');
    assert.deepEqual(waiting((await rpc('signatures_list', { from: D, to: D })).missing), waiting(day.missing), 'MCP: signatures_list');

    // ===== approved afterwards: counts as a signature =====
    for (const [sederId, groupId] of [[S3, 'friedman'], [S3, 'bogrim'], [S4, 'friedman']]) assert.equal((await t.call('POST', '/api/declaration/waive', { sederId, date: D, groupId })).status, 200);
    st = await statsOf();
    assert.deepEqual(rowOf(person(st, R1), S4)[0].groups.map(g => [g.counted, g.credited, g.creditTo]), [[true, false, 'רושם שני']], 'approved: the seder goes to who marked the most');
    assert.equal(rowOf(person(st, 'רושם שני'), S3)[0].credited, true, 'below the threshold and approved: counted for his pay');
    assert.deepEqual(brief(st), [[R1, 2, 22, 0, 0], ['רושם שני', 3, 18, 0, 0]].sort((a, b) => a[0].localeCompare(b[0])));
    assert.deepEqual([st.total.sedarim, st.total.marks, st.total.unsignedSedarim, st.total.unsignedMarks], [5, 40, 0, 0]);
    assert.deepEqual((await t.call('GET', `/api/declarations?date=${D}`)).body.missing, [], 'nothing waits');
    cell = await cells();
    assert.equal(cell(F[0], S3), 'P', 'approved: the attendance table counts it');
    assert.equal(cell(B[0], S3), 'p', 'below the "registration held" threshold: never in the attendance');
    // the pay: per seder (the number of sedarim is never doubled), and per mark (every registrar his own marks)
    assert.equal((await t.call('POST', '/api/registrars/pay', { rate: 10, unit: 'seder', currency: '$' })).status, 200);
    st = await statsOf();
    assert.deepEqual([person(st, R1).pay, person(st, 'רושם שני').pay, st.total.pay], [20, 30, 50]);
    assert.equal((await as('u-registrar', 'GET', `/api/registrars/mine?from=${D}&to=${D}`)).body.total.pay, 20);
    assert.equal((await t.call('POST', '/api/registrars/pay', { rate: 1, unit: 'mark', currency: '$' })).status, 200);
    st = await statsOf();
    assert.deepEqual([person(st, R1).pay, person(st, 'רושם שני').pay, st.total.pay], [22, 18, 40]);
    t.out.staff = [toolUse('registrars_stats', { from: D, to: D }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'ומה עכשיו?');
    assert.deepEqual(lastResult(t).total, st.total, 'the bot after the approvals');
    assert.deepEqual((await rpc('registrars_stats', { from: D, to: D })).total, st.total, 'MCP after the approvals');

    // a declaration signed online passed the threshold when it was signed: a later threshold does not change it (pay of past months,
    // and the attendance table the parents see)
    await t.db.query("UPDATE registration_groups SET declaration_threshold = 50 WHERE id = 'friedman'");
    assert.deepEqual((await statsOf()).total, st.total, 'a higher threshold later: the same count');
    assert.equal((await cells())(F[13], S1), 'P', 'and the same attendance');
    await t.db.query("UPDATE registration_groups SET declaration_threshold = NULL WHERE id = 'friedman'");

    // the register screen's facts: where he marked himself (it asks him to sign nothing else)
    const roster = await as('u-r3', 'GET', '/api/roster');
    assert.equal(roster.status, 200, JSON.stringify(roster.body));
    assert.deepEqual(roster.body.myMarked, [], 'R3 marked nothing');
    const r2roster = (await as('u-r2', 'GET', '/api/roster')).body;
    assert.ok(r2roster.myMarked.includes(`${D}|${S1}|friedman`) || D < nyDay(-1), 'R2 marked in S1 friedman (yesterday and today only)');
  } finally { await t.close(); }
});

test('a declaration signed on the device before its marks arrived (queued) is kept; below the threshold it counts only after an approval, and by itself once the marks reach it', async () => {
  const t = await setupBot({ students: 60 });
  try {
    const D = recentWeekday();
    const S1 = (await t.db.query('SELECT id FROM sedarim WHERE is_active AND NOT is_one_time ORDER BY sort_order LIMIT 1')).rows[0].id;
    // active students only: "registration held" counts the active ones (a suspended student's mark shows and does not count)
    const B = (await t.db.query(`SELECT id FROM students s WHERE group_id = 'bogrim' AND deleted_at IS NULL AND exit_on IS NULL
      AND (SELECT status FROM student_status_periods p WHERE p.student_id = s.id ORDER BY starts_on DESC, id DESC LIMIT 1) = 'active' ORDER BY id`)).rows.map(r => r.id);
    assert.ok(B.length >= 15, `enough active students in bogrim (${B.length})`);
    await t.db.query("INSERT INTO user_scopes VALUES ('u-registrar', 'group', 'bogrim')");
    await t.db.query("UPDATE registration_groups SET threshold_kind = 'count', threshold_value = 15 WHERE id = 'bogrim'");
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'required', from: addDays(D, -10), backDays: 7 })).status, 200);
    const cookie = `rishum=${(await createSession(t.db, 'u-registrar', null, { method: 'code' })).key}`;
    const post = body => fetch(`${t.base}/api/declaration`, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base, cookie }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
    const body = { sederId: S1, date: D, registrar: 'x', signature: PNG, groupId: 'bogrim', clientKey: 'k-queued-1' };
    assert.equal((await post(body)).status, 409, 'a direct call: below the threshold, refused as before');
    const kept = await post({ ...body, queued: true });
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    const day = async () => (await t.call('GET', `/api/declarations?date=${D}`)).body;
    assert.deepEqual((await day()).declarations.map(d => d.valid), [false], 'kept, and not counted while his marks are not there');
    /** his marks (the event and the cell, as the tablet sends them) */
    const mark = async ids => {
      for (const sid of ids) {
        const ev = (await t.db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), 'u-registrar', 'applied') RETURNING id, marked_at", [sid, S1, D])).rows[0];
        await t.db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1, $2, $3, 'present', $4, $5) ON CONFLICT (student_id, seder_id, on_date) DO UPDATE SET status = 'present', event_id = EXCLUDED.event_id", [sid, S1, D, ev.marked_at, ev.id]);
      }
    };
    const stats = async () => (await t.call('GET', `/api/registrars/stats?from=${D}&to=${D}`)).body.total;
    const cell = async sid => { const r = (await t.call('GET', `/api/attendance?from=${D}&to=${D}`)).body; return r.students.find(x => x.id === sid).cells[r.slots.findIndex(x => x.sederId === S1)]; };
    // his marks arrive: 5 of the 15 the group needs. The seder "could not be signed": no pay until an approval afterwards
    await mark(B.slice(0, 5));
    let now = await day();
    assert.deepEqual(now.declarations.map(d => d.valid), [false], 'below the threshold the declaration does not count');
    assert.deepEqual(now.missing.map(m => [m.sederId, m.groupId]), [[S1, 'bogrim']], 'it waits for an approval like an unsigned seder');
    let total = await stats();
    assert.deepEqual([total.sedarim, total.marks, total.unsignedMarks], [0, 0, 5], 'no pay without an approval');
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId: S1, date: D, groupId: 'bogrim' })).status, 200);
    total = await stats();
    assert.deepEqual([total.sedarim, total.marks, total.unsignedMarks], [1, 5, 0], 'approved afterwards: counted for his pay');
    assert.equal(await cell(B[0]), 'p', 'and never in the attendance table');
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId: S1, date: D, groupId: 'bogrim', undo: true })).status, 200);
    // the rest of the marks arrive and pass the threshold: the declaration counts by itself
    await mark(B.slice(5, 15));
    now = await day();
    assert.deepEqual(now.declarations.map(d => d.valid), [true], 'counts once the marks reach the threshold');
    assert.deepEqual(now.missing, []);
    total = await stats();
    assert.deepEqual([total.sedarim, total.marks, total.unsignedMarks], [1, 15, 0]);
    assert.equal(await cell(B[0]), 'P', 'and the attendance table counts the seder');
  } finally { await t.close(); }
});

test('students without a group: a queued "all groups" declaration holds only once their marks reach the general threshold', async () => {
  const t = await setupBot({ students: 30 });
  try {
    const D = recentWeekday();
    const S1 = (await t.db.query('SELECT id FROM sedarim WHERE is_active AND NOT is_one_time ORDER BY sort_order LIMIT 1')).rows[0].id;
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'default_threshold'", [JSON.stringify({ kind: 'count', value: 3 })]);
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'required', from: addDays(D, -10), backDays: 7 })).status, 200);
    const N = ['t-nog-1', 't-nog-2', 't-nog-3'];
    for (const id of N) {
      await t.db.query("INSERT INTO students (id, last_name, first_name, group_id, enrolled_on) VALUES ($1, 'בלי קבוצה', 'דוגמה', NULL, '2026-10-12')", [id]);
      await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'active', '2026-10-12')", [id]);
    }
    const cookie = `rishum=${(await createSession(t.db, 'u-registrar', null, { method: 'code' })).key}`;
    const kept = await fetch(`${t.base}/api/declaration`, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base, cookie },
      body: JSON.stringify({ sederId: S1, date: D, registrar: 'x', signature: PNG, groupId: null, clientKey: 'k-no-group-1', queued: true }) });
    assert.equal(kept.status, 200);
    assert.equal((await t.db.query("SELECT threshold_pending FROM seder_declarations WHERE client_key = 'k-no-group-1'")).rows[0].threshold_pending, true, 'it arrived below the threshold');
    const mark = async ids => { for (const sid of ids) {
      const ev = (await t.db.query("INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, outcome) VALUES (gen_random_uuid(), $1, $2, $3, 'present', now(), 'u-registrar', 'applied') RETURNING id, marked_at", [sid, S1, D])).rows[0];
      await t.db.query("INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id) VALUES ($1, $2, $3, 'present', $4, $5)", [sid, S1, D, ev.marked_at, ev.id]);
    } };
    const total = async () => (await t.call('GET', `/api/registrars/stats?from=${D}&to=${D}`)).body.total;
    await mark(N.slice(0, 2));
    assert.deepEqual([(await total()).marks, (await total()).unsignedMarks], [0, 2], 'two of the three the general threshold needs: not counted');
    await mark(N.slice(2));
    assert.deepEqual([(await total()).marks, (await total()).unsignedMarks], [3, 0], 'the third: counted');
  } finally { await t.close(); }
});

test('a list of names by message (the bot): the note "a declaration is required" only while the group is not covered', async () => {
  const day = recentWeekday();
  const t = await setupBot({ students: 60, now: () => zonedTime(day, '12:00') });   // a weekday at noon: inside the late-morning seder
  try {
    const groupOf = async g => (await t.db.query('SELECT id FROM students WHERE group_id = $1 AND deleted_at IS NULL AND exit_on IS NULL ORDER BY id', [g])).rows.map(r => r.id);
    const F = await groupOf('friedman'), A = await groupOf('arshinov');
    await t.db.query("INSERT INTO users (id, display_name, role) VALUES ('u-r2', 'רושם שני', 'registrar')");
    await t.db.query("INSERT INTO user_scopes VALUES ('u-r2', 'group', 'friedman'), ('u-r2', 'group', 'arshinov')");
    const cookie = {};
    for (const id of ['u-registrar', 'u-r2']) cookie[id] = `rishum=${(await createSession(t.db, id, null, { method: 'code' })).key}`;
    const as = async (id, method, path, body) => {
      const res = await fetch(t.base + path, { method, headers: { 'content-type': 'application/json', origin: t.base, cookie: cookie[id] }, body: body && JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    assert.equal((await t.call('POST', '/api/declaration/settings', { mode: 'required', from: addDays(day, -10) })).status, 200);
    const list = async (id, studentIds) => { const r = await as(id, 'POST', '/api/attendance/text', { studentIds }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
    const first = await list('u-registrar', F.slice(0, 2));
    assert.match(first.declaration ?? '', /נדרשת הצהרת רושם/, 'nobody signed yet');
    const sederId = (await t.db.query("SELECT seder_id FROM attendance_events WHERE user_id = 'u-registrar' LIMIT 1")).rows[0].seder_id;
    const signed = await as('u-registrar', 'POST', '/api/declaration', { sederId, date: day, registrar: 'x', signature: PNG, groupId: 'friedman', clientKey: 'k-note-1' });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    assert.equal((await list('u-r2', F.slice(2, 3))).declaration, null, 'another registrar in the signed group: covered, no note');
    assert.match((await list('u-r2', A.slice(0, 1))).declaration ?? '', /נדרשת הצהרת רושם/, 'his other group is not covered');
    assert.equal((await t.call('POST', '/api/declaration/waive', { sederId, date: day, groupId: 'arshinov' })).status, 200);
    assert.equal((await list('u-r2', A.slice(1, 2))).declaration, null, 'approved afterwards counts as a signature');
  } finally { await t.close(); }
});
