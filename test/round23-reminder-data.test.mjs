// Round 23, stage ת1 of the plan "נתונים בלי רשת ותזכורת לרושם" (24.11.2026): the data behind the reminder to a registrar who did not
// sign "סיימתי לרשום". The shared rule (public/shared/reminder-rule.mjs) and the roster's field (src/store.mjs, rosterFor). What the
// device keeps in IndexedDB is checked in a real browser (test/round23-reminder-data.e2e.test.mjs). Everything here is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo } from '../src/seed-demo.mjs';
import { loadPrincipal, rosterFor } from '../src/store.mjs';
import * as declarations from '../src/declarations.mjs';
import { localDate } from '../src/schedule.mjs';
import {
  REMINDER_DAYS, nyDate, weekStart, windowStart, inWindow, requiredByConfig, covers, unsignedFor, mergeShown, shownCounts, reminderFactsFrom,
} from '../public/shared/reminder-rule.mjs';

const TODAY = '2026-11-24';                    // a Tuesday
const U = 'u-reg-a', OTHER = 'u-reg-b';
const act = (over = {}) => ({ userId: U, date: '2026-11-23', sederId: 'nb', groupId: 'friedman', marks: 3, required: true, ...over });
const device = (over = {}) => ({ source: 'device', activity: [], signed: [], shown: [], ...over });
const server = (over = {}) => ({ source: 'server', unsigned: [], signed: [], shown: [], ...over });
const slots = rows => rows.map(r => `${r.date}|${r.sederId}|${r.groupId}`);

test('dates: the New York date, the week from Sunday to Saturday, and the 8 days kept', () => {
  assert.equal(REMINDER_DAYS, 8);
  assert.equal(nyDate(Date.parse('2026-11-24T03:00:00Z')), '2026-11-23');      // 22:00 in New York, the day before
  assert.equal(nyDate(Date.parse('2026-11-24T05:30:00Z')), '2026-11-24');
  assert.equal(nyDate(Date.parse('2026-07-01T03:30:00Z')), '2026-06-30');      // summer time: 23:30
  assert.equal(weekStart('2026-11-22'), '2026-11-22');                          // Sunday
  assert.equal(weekStart('2026-11-24'), '2026-11-22');
  assert.equal(weekStart('2026-11-28'), '2026-11-22');                          // Saturday closes the same week
  assert.equal(weekStart('2026-11-29'), '2026-11-29');
  assert.equal(weekStart('2027-01-01'), '2026-12-27');                          // across a year
  assert.equal(windowStart(TODAY), '2026-11-17');
  assert.ok(inWindow('2026-11-17', TODAY) && inWindow(TODAY, TODAY));
  assert.ok(!inWindow('2026-11-16', TODAY) && !inWindow('2026-11-25', TODAY) && !inWindow('2026-11-31', TODAY) && !inWindow(null, TODAY));
});

test('the requirement from the register screen\'s settings: only from the start date, per group; without the date, not known', () => {
  const config = { mode: 'required', from: '2026-11-01', required: { friedman: true, bogrim: false } };
  assert.equal(requiredByConfig(config, TODAY, 'friedman'), true);
  assert.equal(requiredByConfig(config, TODAY, 'bogrim'), false);
  assert.equal(requiredByConfig(config, TODAY, 'arshinov'), null);               // a group the settings do not name: not known
  assert.equal(requiredByConfig(config, TODAY, null), null);
  assert.equal(requiredByConfig(null, TODAY, 'friedman'), null);
  assert.equal(requiredByConfig({ ...config, mode: 'off' }, TODAY, 'friedman'), false);   // the server refuses every declaration
  assert.equal(requiredByConfig({ ...config, from: '2026-11-25' }, TODAY, 'friedman'), false);
  assert.equal(requiredByConfig({ ...config, from: '2026-11-24' }, TODAY, 'friedman'), true);
  // what /api/roster sends today: no start date. The server's rule (requiredFor) then asks for nothing, and the device does not
  // guess: no "unsigned" from it
  const { from, ...noDate } = config;
  assert.equal(requiredByConfig(noDate, TODAY, 'friedman'), null);
  assert.equal(requiredByConfig({ ...config, from: 'soon' }, TODAY, 'friedman'), null);
  assert.deepEqual(unsignedFor(U, TODAY, [device({ activity: [act({ required: requiredByConfig(noDate, '2026-11-23', 'friedman') })] })]), []);
});

test('"unsigned": he marked a present or late in a group that needed a declaration, and did not sign himself', () => {
  assert.deepEqual(unsignedFor(U, TODAY, [device({ activity: [act()] })]),
    [{ userId: U, date: '2026-11-23', sederId: 'nb', groupId: 'friedman', marks: 3, source: 'device', sources: ['device'] }]);
  // only absences, a group without the requirement, or what is not known: nothing
  assert.deepEqual(unsignedFor(U, TODAY, [device({ activity: [act({ marks: 0 }), act({ groupId: 'bogrim', required: false }), act({ groupId: 'arshinov', required: null }), act({ groupId: null })] })]), []);
  // another user's marks are his own business
  assert.deepEqual(unsignedFor(U, TODAY, [device({ activity: [act({ userId: OTHER })] })]), []);
  // older than the 8 days, or a date to come: not counted
  assert.deepEqual(unsignedFor(U, TODAY, [device({ activity: [act({ date: '2026-11-16' }), act({ date: '2026-11-25' })] })]), []);
});

test('a signature of his own cancels: for the group or for all groups; another group, another registrar or an approval afterwards does not', () => {
  const sig = over => ({ userId: U, date: '2026-11-23', sederId: 'nb', groupId: 'friedman', ...over });
  const run = signed => unsignedFor(U, TODAY, [device({ activity: [act(), act({ groupId: 'arshinov', marks: 2 })], signed })]);
  assert.deepEqual(slots(run([sig()])), ['2026-11-23|nb|arshinov']);
  assert.deepEqual(run([sig({ groupId: null })]), [], '"all groups" covers every group');
  assert.deepEqual(slots(run([sig({ groupId: 'bogrim' })])).length, 2, 'a signature for another group does not cover');
  assert.deepEqual(slots(run([sig({ sederId: 'na' }), sig({ date: '2026-11-22' })])).length, 2, 'another seder or date does not cover');
  // decision 8: another registrar signed the group, a mashgiach approved it afterwards (a waiver has no signer of his own)
  assert.deepEqual(slots(run([sig({ userId: OTHER }), sig({ userId: OTHER, groupId: null }), { date: '2026-11-23', sederId: 'nb', groupId: '*', waiver: true },
    { userId: 'u-mashgiach', date: '2026-11-23', sederId: 'nb', groupId: 'friedman', approvedBy: 'u-mashgiach' }])).length, 2);
  assert.ok(covers(sig({ groupId: null }), { userId: U, date: '2026-11-23', sederId: 'nb', groupId: 'x' }));
  assert.ok(!covers(sig(), { userId: OTHER, date: '2026-11-23', sederId: 'nb', groupId: 'friedman' }));
});

test('joined from the device and the server: once per seder and group, and a signature here beats the server\'s "unsigned"', () => {
  const srv = server({ unsigned: [{ date: '2026-11-23', sederId: 'nb', groupId: 'friedman', marks: 5 }, { userId: U, date: '2026-11-22', sederId: 'chb', groupId: 'arshinov', marks: 1 },
    { userId: OTHER, date: '2026-11-22', sederId: 'na', groupId: 'friedman', marks: 9 }] });
  const rows = unsignedFor(U, TODAY, [srv, device({ activity: [act()] })]);
  assert.deepEqual(rows.map(r => [r.date, r.sederId, r.groupId, r.marks, r.source, r.sources.join('+')]), [
    ['2026-11-22', 'chb', 'arshinov', 1, 'server', 'server'],
    ['2026-11-23', 'nb', 'friedman', 5, 'device', 'device+server'],          // the device names it first; the larger count stays
  ]);
  // signed on this device, not sent yet: the server's "unsigned" for it does not count
  const signedHere = device({ activity: [act()], signed: [{ userId: U, date: '2026-11-23', sederId: 'nb', groupId: 'friedman', clientKey: 'k1' }] });
  assert.deepEqual(slots(unsignedFor(U, TODAY, [signedHere, srv])), ['2026-11-22|chb|arshinov']);
  // and the server's own list of his declarations covers what the device marked (signed on another device)
  assert.deepEqual(unsignedFor(U, TODAY, [device({ activity: [act()] }), server({ signed: [{ userId: U, date: '2026-11-23', sederId: 'nb', groupId: null }] })]), []);
  // the mesh, a later stage, is one more source in the same shape
  const mesh = { source: 'mesh', unsigned: [{ userId: U, date: '2026-11-21', sederId: 'nb', groupId: 'friedman', marks: 2 }] };
  assert.deepEqual(unsignedFor(U, TODAY, [mesh, device()]).map(r => r.source), ['mesh']);
});

test('"reminder shown": once per id from every source, and the counter counts dates (today, and Sunday to Saturday)', () => {
  const shown = (id, date, over = {}) => ({ id, userId: U, date, at: `${date}T14:00:00.000Z`, deviceId: 'd1', ...over });
  const sources = [
    device({ shown: [shown('a', '2026-11-22'), shown('b', '2026-11-24'), shown('x', '2026-11-24', { userId: OTHER })] }),
    server({ shown: [shown('a', '2026-11-22', { deviceId: 'd1' }), shown('c', '2026-11-24', { deviceId: 'd2', at: '2026-11-24T15:00:00.000Z' }), shown('old', '2026-11-16'), shown('sat', '2026-11-21'), { date: '2026-11-24' }] }),
  ];
  const all = mergeShown(U, TODAY, sources);
  assert.deepEqual(all.map(x => [x.id, x.sources.join('+')]), [['sat', 'server'], ['a', 'device+server'], ['b', 'device'], ['c', 'server']]);
  // two showings on the same date (two tablets offline) are one day; last Saturday belongs to the week before
  assert.deepEqual(shownCounts(all, TODAY), { today: true, week: 2, weekStart: '2026-11-22' });
  assert.deepEqual(shownCounts(all, '2026-11-23'), { today: false, week: 1, weekStart: '2026-11-22' });
  assert.deepEqual(shownCounts([], TODAY), { today: false, week: 0, weekStart: '2026-11-22' }, 'nothing heard: none shown');
  const facts = reminderFactsFrom(U, TODAY, [device({ activity: [act()] }), ...sources.slice(1)]);
  assert.equal(facts.today, TODAY);
  assert.equal(facts.unsigned.length, 1);
  assert.equal(facts.counts.week, 2);
});

test('/api/roster (rosterFor): declarationReminder only when src/declarations.mjs gives the facts, and the roster never fails for them', async () => {
  const db = await openMemoryDb();
  try {
    await seedDemo(db, { students: 12 });
    const me = await loadPrincipal(db, 'u-registrar');
    const today = localDate();
    const calls = [];
    const facts = async (q, userId, day) => {
      calls.push([q === db, userId, day]);
      return { unsigned: [{ userId, date: day, sederId: 'nb', groupId: 'friedman', marks: 4 }], shown: [{ id: 'r1', userId, date: day, at: `${day}T13:00:00.000Z`, deviceId: null }], extra: 'not passed on' };
    };
    const withFacts = await rosterFor(db, me, today, {}, { reminderFactsFor: facts });
    assert.deepEqual(calls, [[true, 'u-registrar', today]]);
    assert.deepEqual(withFacts.declarationReminder, {
      unsigned: [{ userId: 'u-registrar', date: today, sederId: 'nb', groupId: 'friedman', marks: 4 }],
      shown: [{ id: 'r1', userId: 'u-registrar', date: today, at: `${today}T13:00:00.000Z`, deviceId: null }],
    });
    assert.ok(withFacts.students.length > 0 && withFacts.slots.length > 0, 'the rest of the roster is as before');

    // no function: no field (the device then sends no "reminder shown")
    const without = await rosterFor(db, me, today, {}, { reminderFactsFor: null });
    assert.equal(Object.hasOwn(without, 'declarationReminder'), false);
    const { declarationReminder, ...rest } = withFacts;
    assert.deepEqual(rest, without);
    // as the module is now: the field is there exactly when src/declarations.mjs exports reminderFactsFor
    const plain = await rosterFor(db, me, today);
    assert.equal(Object.hasOwn(plain, 'declarationReminder'), typeof declarations.reminderFactsFor === 'function');

    // a day of its own (/api/roster/day): not asked for
    calls.length = 0;
    const day = await rosterFor(db, me, today, { from: today, to: today, marksFrom: today, marksTo: today }, { reminderFactsFor: facts });
    assert.deepEqual(calls, []);
    assert.equal(Object.hasOwn(day, 'declarationReminder'), false);

    // the facts fail, or say nothing: the roster still comes, without the field; missing lists come as empty ones
    const quiet = console.error;
    console.error = () => {};
    try {
      const failed = await rosterFor(db, me, today, {}, { reminderFactsFor: async () => { throw new Error('boom'); } });
      assert.equal(Object.hasOwn(failed, 'declarationReminder'), false);
      assert.ok(failed.students.length > 0);
    } finally { console.error = quiet; }
    assert.equal(Object.hasOwn(await rosterFor(db, me, today, {}, { reminderFactsFor: async () => null }), 'declarationReminder'), false);
    assert.deepEqual((await rosterFor(db, me, today, {}, { reminderFactsFor: async () => ({ unsigned: 'x', signed: [{ userId: 'u-registrar' }] }) })).declarationReminder,
      { unsigned: [], shown: [], signed: [{ userId: 'u-registrar' }] });
  } finally {
    await db.close();
  }
});
