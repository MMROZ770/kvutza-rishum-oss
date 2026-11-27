// Round 22: the conflict rules (docs/decisions.md, "עבודה בלי רשת וסנכרון"): in a concurrent change staff wins over a
// registrar, present over late over absent, an approval's cancellation over the approval; otherwise the latest wins. Only
// for marks signed from the deploy on. A mark carries the cell version its device saw; an older page is judged by its time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { decideCell, writerRank } from '../src/marks.mjs';
import { sealItem } from '../src/mesh-crypto.mjs';
import { setup, device, mark, cell, DAY } from './mesh-helpers.mjs';

const at = iso => new Date(iso);
const RULES = at('2026-11-01T00:00:00Z');
const cur = (o = {}) => ({ status: 'present', marked_at: '2026-11-17T17:10:00Z', event_id: 'e-cur', written_at: '2026-11-17T17:10:00Z', writer: 'u-admin', writer_role: 'admin', writer_device: 'dev-staff', ...o });
const inc = (o = {}) => ({ id: 'e-new', deviceId: 'dev-reg', status: 'absent', markedAt: at('2026-11-17T17:20:00Z'), rank: 'registrar', ...o });

test('decideCell: every branch', () => {
  assert.deepEqual(decideCell(undefined, inc(), RULES), { apply: true, reason: null });
  // before the rules: the latest time wins (the bug the rules fix: a later registrar mark over a staff correction)
  assert.equal(decideCell(cur(), inc({ baseVersion: null }), null).apply, true);
  assert.equal(decideCell(cur(), inc({ baseVersion: null }), at('2026-11-18T00:00:00Z')).apply, true);
  // staff over registrar, both ways
  assert.deepEqual(decideCell(cur(), inc({ baseVersion: null }), RULES), { apply: false, reason: 'concurrent-kept:staff:present' });
  assert.deepEqual(decideCell(cur({ writer: 'u-registrar', writer_role: 'registrar' }), inc({ rank: 'staff', status: 'absent', markedAt: at('2026-11-17T17:00:00Z'), baseVersion: null }), RULES),
    { apply: true, reason: 'concurrent-won:staff:present' });
  // the device saw the staff value: an ordinary change, it applies
  assert.deepEqual(decideCell(cur(), inc({ baseVersion: 'e-cur' }), RULES), { apply: true, reason: null });
  // an older page: concurrent only when signed before the current value was written
  assert.equal(decideCell(cur({ written_at: '2026-11-17T17:30:00Z' }), inc(), RULES).apply, false);
  assert.equal(decideCell(cur(), inc(), RULES).apply, true);
  // present over late over absent between equals
  const reg = { writer: 'u-registrar', writer_role: 'registrar', writer_device: 'dev-r1' };
  assert.deepEqual(decideCell(cur({ ...reg, status: 'late' }), inc({ status: 'absent', baseVersion: null }), RULES), { apply: false, reason: 'concurrent-kept:status:late' });
  assert.deepEqual(decideCell(cur({ ...reg, status: 'late' }), inc({ status: 'present', markedAt: at('2026-11-17T17:00:00Z'), baseVersion: null }), RULES), { apply: true, reason: 'concurrent-won:status:late' });
  // otherwise the latest: the same status (other minutes), or a clear
  assert.equal(decideCell(cur({ ...reg, status: 'late' }), inc({ status: 'late', baseVersion: null }), RULES).apply, true);
  assert.equal(decideCell(cur({ ...reg, status: 'late' }), inc({ status: 'late', markedAt: at('2026-11-17T17:00:00Z'), baseVersion: null }), RULES).apply, false);
  assert.equal(decideCell(cur({ ...reg }), inc({ status: 'cleared', baseVersion: null }), RULES).apply, true);
  // two marks of one device are never concurrent
  assert.equal(decideCell(cur({ ...reg, writer_device: 'dev-reg', status: 'absent', marked_at: '2026-11-17T17:30:00Z' }), inc({ status: 'present', baseVersion: null }), RULES).apply, false);
  // old data with an unknown writer: no rank, the statuses decide
  assert.equal(decideCell(cur({ writer: null, writer_role: null, writer_device: null }), inc({ status: 'absent', baseVersion: null }), RULES).apply, false);
  assert.deepEqual([writerRank('registrar'), writerRank('mashgiach'), writerRank(null, 'import:daata'), writerRank(null, null)], ['registrar', 'staff', 'staff', null]);
});

test('the marks log says the decision in Hebrew (the internal code stays in the database)', async () => {
  const { decisionText } = await import('../public/hebrew.mjs');
  assert.equal(decisionText('concurrent-kept:staff:present'), 'שינוי בו־זמני: נשאר "נוכח" כי צוות גובר על רושם');
  assert.equal(decisionText('concurrent-won:status:late'), 'שינוי בו־זמני: הרישום הזה גבר על "איחור" כי נוכח גובר על איחור, ואיחור על חיסור');
  assert.equal(decisionText('older-than-current'), null);
});

/** a staff tablet (the admin), two registrar tablets, and a relay */
async function scene(t) {
  await t.login('admin');
  const keys = (await t.call('GET', '/api/mesh/keys')).body;
  const staff = await device(t, { label: 'טאבלט משגיח' });
  const r1 = await device(t, { label: 'טאבלט רושם 1' });
  const r2 = await device(t, { label: 'טאבלט רושם 2' });
  const relay = await device(t, { label: 'מעביר' });
  const ss = await t.login('admin', staff.deviceId);
  const s1 = await t.login('registrar', r1.deviceId);
  const s2 = await t.login('registrar', r2.deviceId);
  await t.login('admin');                      // the admin's cookie for the screens again
  return { keys, staff, r1, r2, relay, ss, s1, s2 };
}

test('rule 1, staff over registrar: a registrar who did not see a staff correction does not overwrite it (also an older page), one who saw it does', async () => {
  const t = await setup();
  try {
    const s = await scene(t);
    const fix = await mark(s.staff, { userId: 'u-admin', sessionId: s.ss, studentId: 's001', status: 'present', deviceTime: '2026-11-17T17:10:00Z', baseVersion: null });
    assert.equal((await t.call('POST', '/api/marks', { events: [fix] })).body.results[0].result, 'applied');
    // the registrar's tablet was offline: it marked "absent" later, on the empty cell it saw; it arrives through the mesh
    const blind = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', status: 'absent', deviceTime: '2026-11-17T17:20:00Z', baseVersion: null });
    const r = await s.relay.relay([sealItem(s.keys, blind)]);
    assert.deepEqual(r.body.receipts.map(x => x.result), ['accepted']);        // taken (kept in the log), but the correction stays
    assert.equal((await cell(t, 's001')).status, 'present');
    assert.equal((await t.db.query('SELECT outcome_reason FROM attendance_events WHERE id = $1', [blind.id])).rows[0].outcome_reason, 'concurrent-kept:staff:present');
    // an older page (no version), signed before the correction was written (at 18:00): concurrent too
    const old = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', status: 'absent', deviceTime: '2026-11-17T17:30:00Z' });
    await t.call('POST', '/api/marks', { events: [old] });
    assert.equal((await cell(t, 's001')).status, 'present');
    // the registrar saw the correction (its version) and changed it: an ordinary change
    const seen = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', status: 'late', lateMinutes: 12, deviceTime: '2026-11-17T17:40:00Z', baseVersion: fix.id });
    await t.call('POST', '/api/marks', { events: [seen] });
    assert.deepEqual([(await cell(t, 's001')).status, (await cell(t, 's001')).late_minutes], ['late', 12]);
    // a correction on the site (POST /api/attendance/set) is staff too: a registrar's later blind mark does not overwrite it
    assert.equal((await t.call('POST', '/api/attendance/set', { studentId: 's004', sederId: 'nb', date: DAY, status: 'present' }, 'admin')).status, 200);
    await t.db.query("UPDATE attendance_marks SET marked_at = '2026-11-17T17:10:00Z' WHERE student_id = 's004' AND seder_id = 'nb' AND on_date = $1", [DAY]);   // as if made at 17:10
    const blind2 = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's004', status: 'absent', deviceTime: '2026-11-17T17:20:00Z', baseVersion: null });
    await t.call('POST', '/api/marks', { events: [blind2] });
    assert.equal((await cell(t, 's004')).status, 'present');
  } finally { await t.close(); }
});

test('rule 2, present over late over absent: two registrars on two offline tablets, in any order of arrival', async () => {
  const t = await setup();
  try {
    const s = await scene(t);
    // "late" first, then "absent" signed later: late stays
    const late = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', status: 'late', lateMinutes: 8, deviceTime: '2026-11-17T17:05:00Z', baseVersion: null });
    const absent = await mark(s.r2, { userId: 'u-registrar', sessionId: s.s2, studentId: 's001', status: 'absent', deviceTime: '2026-11-17T17:10:00Z', baseVersion: null });
    await s.relay.relay([sealItem(s.keys, late)]);
    await s.relay.relay([sealItem(s.keys, absent)]);
    assert.equal((await cell(t, 's001')).status, 'late');
    // the test plan's case: "late" and "present" for the same student: present, whichever arrives last
    const present = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's004', status: 'present', deviceTime: '2026-11-17T17:05:00Z', baseVersion: null });
    const late2 = await mark(s.r2, { userId: 'u-registrar', sessionId: s.s2, studentId: 's004', status: 'late', lateMinutes: 5, deviceTime: '2026-11-17T17:10:00Z', baseVersion: null });
    await s.relay.relay([sealItem(s.keys, present), sealItem(s.keys, late2)]);
    assert.equal((await cell(t, 's004')).status, 'present');
    const late3 = await mark(s.r2, { userId: 'u-registrar', sessionId: s.s2, studentId: 's007', status: 'late', lateMinutes: 5, deviceTime: '2026-11-17T17:10:00Z', baseVersion: null });
    const present3 = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's007', status: 'present', deviceTime: '2026-11-17T17:05:00Z', baseVersion: null });
    await s.relay.relay([sealItem(s.keys, late3)]);
    await s.relay.relay([sealItem(s.keys, present3)]);
    assert.equal((await cell(t, 's007')).status, 'present');
  } finally { await t.close(); }
});

test('rule 3, an approval\'s cancellation wins: an edit made on the version before the cancellation does not bring it back', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const body = { studentIds: ['s001'], reason: 'home', startsOn: DAY, startSeder: 'chb', endsOn: DAY, endSeder: 'che' };
    const created = await t.call('POST', '/api/approvals', body, 'admin');
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id;
    const version = new Date((await t.db.query('SELECT coalesce(updated_at, created_at) AS v FROM approvals WHERE id = $1', [id])).rows[0].v).toISOString();
    // someone cancels; someone else, who still sees the approval, edits it
    assert.equal((await t.call('POST', '/api/approvals/cancel', { id }, 'admin')).status, 200);
    const edit = await t.call('POST', '/api/approvals/update', { ...body, id, noteParents: 'עריכה במקביל', expectedVersion: version }, 'admin');
    assert.equal(edit.status, 400);
    assert.ok((await t.db.query('SELECT cancelled_at FROM approvals WHERE id = $1', [id])).rows[0].cancelled_at);
    // the other order: edit, then cancel: cancelled
    const created2 = (await t.call('POST', '/api/approvals', { ...body, studentIds: ['s004'] }, 'admin')).body.id;
    assert.equal((await t.call('POST', '/api/approvals/update', { ...body, studentIds: ['s004'], id: created2, noteParents: 'קודם' }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/approvals/cancel', { id: created2 }, 'admin')).status, 200);
    assert.ok((await t.db.query('SELECT cancelled_at FROM approvals WHERE id = $1', [created2])).rows[0].cancelled_at);
  } finally { await t.close(); }
});

test('rule 4, otherwise the latest wins; one device\'s own marks arriving out of order; and the rules only from the deploy', async () => {
  const t = await setup();
  try {
    const s = await scene(t);
    // the same status with other minutes, from two registrars: the latest
    const a = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', status: 'late', lateMinutes: 5, deviceTime: '2026-11-17T17:10:00Z', baseVersion: null });
    const b = await mark(s.r2, { userId: 'u-registrar', sessionId: s.s2, studentId: 's001', status: 'late', lateMinutes: 9, deviceTime: '2026-11-17T17:05:00Z', baseVersion: null });
    await s.relay.relay([sealItem(s.keys, a), sealItem(s.keys, b)]);
    assert.equal((await cell(t, 's001')).late_minutes, 5);
    // one tablet: present, then corrected to absent on top of it; the correction arrives first
    const first = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's004', status: 'present', deviceTime: '2026-11-17T17:05:00Z', baseVersion: null });
    const second = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's004', status: 'absent', deviceTime: '2026-11-17T17:06:00Z', baseVersion: first.id });
    await s.relay.relay([sealItem(s.keys, second)]);
    await s.relay.relay([sealItem(s.keys, first)]);
    assert.equal((await cell(t, 's004')).status, 'absent');
  } finally { await t.close(); }

  // the rules started at 17:15: a blind registrar mark signed at 17:12 keeps the old rule (the latest time wins)
  const u = await setup({ rulesFrom: '2026-11-17T17:15:00Z' });
  try {
    const s = await scene(u);
    const fix = await mark(s.staff, { userId: 'u-admin', sessionId: s.ss, studentId: 's001', status: 'present', deviceTime: '2026-11-17T17:10:00Z', baseVersion: null });
    await u.call('POST', '/api/marks', { events: [fix] });
    const before = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', status: 'absent', deviceTime: '2026-11-17T17:12:00Z', baseVersion: null });
    await u.call('POST', '/api/marks', { events: [before] });
    assert.equal((await cell(u, 's001')).status, 'absent');
    const after = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's004', status: 'absent', deviceTime: '2026-11-17T17:20:00Z', baseVersion: null });
    const fix2 = await mark(s.staff, { userId: 'u-admin', sessionId: s.ss, studentId: 's004', status: 'present', deviceTime: '2026-11-17T17:16:00Z', baseVersion: null });
    await u.call('POST', '/api/marks', { events: [fix2] });
    await u.call('POST', '/api/marks', { events: [after] });
    assert.equal((await cell(u, 's004')).status, 'present');
  } finally { await u.close(); }
});

test('the roster gives every cell its version, which a new mark carries', async () => {
  const t = await setup();
  try {
    const s = await scene(t);
    const m = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', deviceTime: '2026-11-17T17:00:00Z', baseVersion: null });
    await t.call('POST', '/api/marks', { events: [m] });
    const roster = (await t.call('GET', '/api/roster', null, 'registrar')).body;
    const row = roster.marks.find(x => x.studentId === 's001' && x.sederId === 'nb' && x.date === DAY);
    assert.equal(row.v, m.id);
    // a mark carrying a version that is not a version id is malformed
    const bad = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's004', baseVersion: 'not-a-version' });
    assert.equal((await t.call('POST', '/api/marks', { events: [bad] })).body.results[0].reason, 'malformed');
    // the version has its own signature: changed on the way, or without it, the mark is refused
    const signed = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's007', baseVersion: m.id });
    const changed = { ...signed, baseVersion: null };
    assert.equal((await t.call('POST', '/api/marks', { events: [changed] })).body.results[0].reason, 'bad-signature');
    const { versionSignature, ...unsigned } = signed;
    assert.ok(versionSignature);
    assert.equal((await t.call('POST', '/api/marks', { events: [unsigned] })).body.results[0].reason, 'bad-signature');
    assert.equal((await t.call('POST', '/api/marks', { events: [signed] })).body.results[0].result, 'applied');
  } finally { await t.close(); }
});

test('rollback safety: a new mark (with its version) is still valid for the signature check of the version before (origin/main)', async () => {
  const t = await setup();
  try {
    const s = await scene(t);
    const m = await mark(s.r1, { userId: 'u-registrar', sessionId: s.s1, studentId: 's001', baseVersion: null });
    // the check exactly as it was before this round: SIGNED_FIELDS of origin/main, over the eleven fields only
    const OLD_FIELDS = ['id', 'deviceId', 'userId', 'sessionId', 'studentId', 'sederId', 'date', 'status', 'lateMinutes', 'deviceTime', 'clockOffsetMs'];
    const jwk = (await t.db.query('SELECT public_key FROM devices WHERE id = $1', [s.r1.deviceId])).rows[0].public_key;
    const key = await webcrypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const oldCheck = await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(m.signature, 'base64'), new TextEncoder().encode(JSON.stringify(OLD_FIELDS.map(f => m[f] ?? null))));
    assert.equal(oldCheck, true);
    assert.equal((await t.call('POST', '/api/marks', { events: [m] })).body.results[0].result, 'applied');
  } finally { await t.close(); }
});
