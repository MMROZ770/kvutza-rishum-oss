// סבב 10, תוספות: סינון בתיאור חופשי, תבניות אישור, טיוטת אישור מתוך הודעה, רישום לכמה משבצות יחד, וביטול של רישום.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { heuristicFilter, heuristicApproval, SMALL_MODEL } from '../src/extras.mjs';
import { extrasMcpTools } from '../src/extras-tools.mjs';
import { localDate, addDays } from '../src/schedule.mjs';

const cipher = internalCipher('a7'.repeat(32));

/** עוזר מדומה: מחזיר את מה שהבדיקה הכינה, ושומר כל קריאה */
function mockAi() {
  const ai = { configured: true, calls: [], replies: [],
    async run(args) { ai.calls.push(args); const text = ai.replies.shift() ?? ''; return { stop_reason: 'end_turn', usage: { input_tokens: 1200, output_tokens: 90 }, content: [{ type: 'text', text }] }; },
    errorText: () => null };
  return ai;
}

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  // משגיח שרואה רק את קבוצת פרידמן (s001, s004, ...), עם הרשאת תיקון רישום (ברירת המחדל של התפקיד)
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, scope_all) VALUES ('u-mash', 'משגיח (בדיקה)', 'mash@example.test', 'mashgiach', $1, false)", [await hashPassword('demo-mash-pass')]);
  await db.query("INSERT INTO user_scopes VALUES ('u-mash', 'group', 'friedman')");
  const ai = mockAi();
  const server = createApp({ db, demo: true, cipher, transports: demoTransports(), ai }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const users = { ...DEMO_USERS, mash: { email: 'mash@example.test', password: 'demo-mash-pass' } };
  const call = async (method, path, body, who = 'admin') => {
    if (!jar[who]) {
      const res = await fetch(base + '/api/login/password', { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(users[who]) });
      jar[who] = res.headers.get('set-cookie').split(';')[0];
    }
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie: jar[who] }, body: body && JSON.stringify(body) });
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  return { db, ai, call, close: async () => { server.close(); await db.close(); } };
}

test('free text -> filter: the AI answer is validated (names become ids, unknown values dropped), the cost is logged, and a vague answer is a clear error', async () => {
  const t = await app();
  try {
    t.ai.replies.push(`<filter>{"op":"and","rules":[{"field":"attendance","cmp":"lt","value":"40","period":{"kind":"lastmonth"},"sederIds":["חסידות בוקר"]},
      {"field":"yeshiva","cmp":"in","values":["כפר חב״ד","ישיבה שלא קיימת"]},{"field":"nonsense","value":1}]}</filter>`);
    const r = await t.call('POST', '/api/filters/from-text', { text: 'נוכחות מתחת ל־40% בחסידות בוקר בחודש שעבר, מישיבת כפר חב״ד' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.filter, { op: 'and', rules: [
      { field: 'attendance', cmp: 'lt', value: 40, period: { kind: 'lastmonth' }, sederIds: ['chb'] },
      { field: 'yeshiva', cmp: 'in', values: ['y1'] }] });
    assert.match(r.body.text, /אחוז נוכחות/);
    assert.match(r.body.text, /כפר חב"ד/);
    // the cheap model, the data block with the lists, and the cost in the audit log
    const sent = t.ai.calls.at(-1);
    assert.equal(sent.model, SMALL_MODEL);
    assert.match(sent.messages[0].content, /y1 = כפר חב"ד/);
    assert.match(sent.messages[0].content, /chb = חסידות בוקר/);
    const logged = (await t.db.query("SELECT after FROM audit_log WHERE action = 'ai.draft' ORDER BY id DESC LIMIT 1")).rows[0].after;
    assert.equal(logged.kind, 'filter-text');
    assert.equal(logged.model, SMALL_MODEL);
    assert.ok(logged.cost > 0);
    // the filter works as is
    const m = await t.call('POST', '/api/filters/match', { filter: r.body.filter });
    assert.equal(m.status, 200);

    // a question instead of a filter: 422 with the question
    t.ai.replies.push('<reply>לאיזו תקופה הכוונה?</reply>');
    const q = await t.call('POST', '/api/filters/from-text', { text: 'הבעייתיים' });
    assert.equal(q.status, 422);
    assert.match(q.body.error, /לאיזו תקופה/);
    // garbage: 422
    t.ai.replies.push('no idea');
    assert.equal((await t.call('POST', '/api/filters/from-text', { text: 'משהו' })).status, 422);
    // empty text: 400, and no model call
    const before = t.ai.calls.length;
    assert.equal((await t.call('POST', '/api/filters/from-text', { text: '  ' })).status, 400);
    assert.equal(t.ai.calls.length, before);
    // smart-device fields are dropped for someone who may not filter by them
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-mash', 'smart.view', false)");
    t.ai.replies.push('<filter>{"op":"and","rules":[{"field":"smartWeighted","cmp":"gte","value":50},{"field":"absentToday","value":true}]}</filter>');
    const sm = await t.call('POST', '/api/filters/from-text', { text: 'דירוג מכשיר מעל 50 ולא נכחו היום' }, 'mash');
    assert.equal(sm.status, 200);
    assert.deepEqual(sm.body.filter, { op: 'and', rules: [{ field: 'absentToday', value: true }] });
    // a registrar (no student database) may not
    assert.equal((await t.call('POST', '/api/filters/from-text', { text: 'נוכחות מתחת ל־40%' }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('free text -> filter without a model (demo): the simple parser understands the common phrases', () => {
  const lookups = { buckets: [{ id: 'chb', name: 'חסידות בוקר' }], yeshivot: [{ id: 'y1', name: 'כפר חב"ד' }], groups: [] };
  assert.deepEqual(heuristicFilter('נוכחות מתחת ל־40% בחסידות בוקר בחודש שעבר, מישיבת כפר חב״ד', lookups), { op: 'and', rules: [
    { field: 'attendance', cmp: 'lt', value: 40, period: { kind: 'lastmonth' }, sederIds: ['chb'] }, { field: 'yeshiva', cmp: 'in', values: ['y1'] }] });
  assert.deepEqual(heuristicFilter('בין 30% ל־45% השבוע', lookups).rules[0], { field: 'attendance', cmp: 'between', value: 30, value2: 45, period: { kind: 'week' } });
  const a = heuristicApproval('הבן שלי צריך ללכת מחר לרופא', '2026-11-19');
  assert.deepEqual([a.from, a.to, a.reason], ['2026-11-20', '2026-11-20', 'medical']);
});

test('approval templates: personal and shared, who may change what, and the use counter', async () => {
  const t = await app();
  try {
    const mine = await t.call('POST', '/api/approval-templates/save', { name: 'רופא בבוקר', reasons: ['medical'], startSeder: 'chb', endSeder: 'nb', days: 1, note: 'ביקור אצל רופא' }, 'mash');
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    // a mashgiach may not share with everyone
    assert.equal((await t.call('POST', '/api/approval-templates/save', { name: 'לכולם', reasons: ['home'], shared: true }, 'mash')).status, 403);
    const shared = await t.call('POST', '/api/approval-templates/save', { name: 'נסיעה הביתה לשבת', reasons: ['home'], days: 3, startOffset: 1, shared: true });
    assert.equal(shared.status, 200);
    // bad input
    assert.equal((await t.call('POST', '/api/approval-templates/save', { name: '', reasons: ['home'] }, 'mash')).status, 400);
    assert.equal((await t.call('POST', '/api/approval-templates/save', { name: 'x', reasons: ['party'] }, 'mash')).status, 400);
    assert.equal((await t.call('POST', '/api/approval-templates/save', { name: 'x', startSeder: 'nope' }, 'mash')).status, 400);
    assert.equal((await t.call('POST', '/api/approval-templates/save', { name: 'x', days: 0 }, 'mash')).status, 400);

    const list = (await t.call('GET', '/api/approval-templates', null, 'mash')).body;
    assert.deepEqual(list.templates.map(x => [x.name, x.shared, x.canEdit]), [['רופא בבוקר', false, true], ['נסיעה הביתה לשבת', true, false]]);
    assert.equal(list.canShare, false);
    const tpl = list.templates[0];
    assert.deepEqual([tpl.reasons, tpl.startSeder, tpl.endSeder, tpl.days, tpl.note], [['medical'], 'chb', 'nb', 1, 'ביקור אצל רופא']);
    // the admin sees the shared one but not the mashgiach's personal one
    assert.deepEqual((await t.call('GET', '/api/approval-templates')).body.templates.map(x => x.name), ['נסיעה הביתה לשבת']);
    // nobody else can change or delete a personal template; the mashgiach cannot delete the shared one
    assert.equal((await t.call('POST', '/api/approval-templates/save', { id: tpl.id, name: 'גנוב' })).status, 404);
    assert.equal((await t.call('POST', '/api/approval-templates/delete', { id: tpl.id })).status, 404);
    assert.equal((await t.call('POST', '/api/approval-templates/delete', { id: shared.body.id }, 'mash')).status, 403);
    // update, then use: the most used comes first
    assert.equal((await t.call('POST', '/api/approval-templates/save', { id: tpl.id, name: 'רופא', reasons: ['medical'], days: 2 }, 'mash')).status, 200);
    for (let i = 0; i < 2; i++) assert.equal((await t.call('POST', '/api/approval-templates/used', { id: shared.body.id }, 'mash')).status, 200);
    const again = (await t.call('GET', '/api/approval-templates', null, 'mash')).body.templates;
    assert.deepEqual(again.map(x => [x.name, x.days]), [['נסיעה הביתה לשבת', 3], ['רופא', 2]]);
    // delete
    assert.equal((await t.call('POST', '/api/approval-templates/delete', { id: tpl.id }, 'mash')).status, 200);
    assert.deepEqual((await t.call('GET', '/api/approval-templates', null, 'mash')).body.templates.map(x => x.name), ['נסיעה הביתה לשבת']);
    // a registrar (cannot give approvals) gets nothing
    assert.equal((await t.call('GET', '/api/approval-templates', null, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('approval draft from a message: the sender is identified by phone, dates are relative to when it was sent, and nothing is saved', async () => {
  const t = await app();
  try {
    const sent = new Date(Date.now() - 86_400_000);       // yesterday: "tomorrow" in the message is today
    const day = localDate(sent);
    t.ai.replies.push(`<approval>{"student":"s002","from":"${addDays(day, 1)}","fromSeder":"chb","to":"${addDays(day, 1)}","toSeder":"nb","reason":"medical","note":"תור לרופא"}</approval>`);
    const r = await t.call('POST', '/api/approvals/from-message', { text: 'שלום, מחר בבוקר יש לי תור לרופא', phone: '+1 (929) 555-1001', at: sent.toISOString(), channel: 'sms' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.studentIds, ['s002']);
    assert.equal(r.body.identified, true);
    assert.deepEqual(r.body.approval, { startsOn: addDays(day, 1), startSeder: 'chb', endsOn: addDays(day, 1), endSeder: 'nb', reasons: ['medical'], noteParents: 'תור לרופא' });
    const prompt = t.ai.calls.at(-1).messages[0].content;
    assert.match(prompt, new RegExp(`ההודעה נשלחה: ${day}`));
    assert.match(prompt, /s002 = .*\(השולח: תלמיד\)/);
    assert.equal(t.ai.calls.at(-1).model, SMALL_MODEL);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM approvals')).rows[0].n, 0);
    // a parent's email; the model returns rubbish: still a usable draft with defaults
    t.ai.replies.push('<approval>{"from":"not a date","reason":"vacation"}</approval>');
    const p = await t.call('POST', '/api/approvals/from-message', { text: 'Please excuse my son', email: 'Parent1@example.test' });
    assert.equal(p.status, 200);
    assert.deepEqual(p.body.studentIds, ['s002']);
    assert.equal(p.body.approval.reasons[0], 'other');
    assert.match(p.body.approval.startsOn, /^\d{4}-\d{2}-\d{2}$/);
    // a sender outside the user's scope is not revealed: the mashgiach (friedman only) gets no student for s002's phone
    t.ai.replies.push('<approval>{"student":"s002","reason":"home"}</approval>');
    const m = await t.call('POST', '/api/approvals/from-message', { text: 'נוסע הביתה', phone: '9295551001', studentIds: ['s002'] }, 'mash');
    assert.equal(m.status, 200);
    assert.deepEqual(m.body.studentIds, []);
    assert.equal(m.body.identified, false);
    assert.doesNotMatch(t.ai.calls.at(-1).messages[0].content, /s002/);
    // without the AI permission: no model call, the dialog still gets the student and defaults
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-mash', 'ai.use', false)");
    const calls = t.ai.calls.length;
    const noAi = await t.call('POST', '/api/approvals/from-message', { text: 'מחר הוא נוסע', phone: '+1 347 555 1000' }, 'mash');      // s001's mother
    assert.equal(noAi.status, 200);
    assert.equal(noAi.body.aiUnavailable, true);
    assert.deepEqual(noAi.body.studentIds, ['s001']);
    assert.equal(t.ai.calls.length, calls);
    // permission
    assert.equal((await t.call('POST', '/api/approvals/from-message', { text: 'x' }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('bulk set: same permissions and rules as a single fix, all or nothing, and the previous state comes back for undo', async () => {
  const t = await app();
  try {
    const day = addDays(localDate(), -1);
    const items = [{ studentId: 's001', sederId: 'chb', date: day }, { studentId: 's004', sederId: 'chb', date: day }, { studentId: 's004', sederId: 'nb', date: day }];
    // registrar: no permission to fix
    assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items, status: 'present' }, 'registrar')).status, 403);
    // bad input
    assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items, status: 'party' })).status, 400);
    assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items: [], status: 'present' })).status, 400);
    assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items: [{ ...items[0], sederId: 'xx' }], status: 'present' })).status, 400);
    assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items, status: 'late', lateMinutes: 900 })).status, 400);
    assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items: Array.from({ length: 2001 }, () => items[0]), status: 'present' })).status, 400);
    // a scoped mashgiach: one student outside the scope -> nothing is saved at all
    await t.call('POST', '/api/attendance/set', { studentId: 's001', sederId: 'chb', date: day, status: 'absent' });
    const cellOf = async () => { const g = (await t.call('GET', `/api/attendance?from=${day}&to=${day}`)).body; return g.students.find(st => st.id === 's001').cells[g.slots.findIndex(sl => sl.sederId === 'chb')]; };
    const cellBefore = await cellOf();
    const outside = await t.call('POST', '/api/attendance/bulk-set', { items: [...items, { studentId: 's002', sederId: 'chb', date: day }], status: 'present' }, 'mash');
    assert.equal(outside.status, 404);
    const mark = async (sid, seder) => (await t.db.query('SELECT status, late_minutes FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [sid, seder, day])).rows[0] ?? null;
    assert.equal((await mark('s001', 'chb')).status, 'absent');
    assert.equal(await mark('s004', 'chb'), null);
    // in scope: all saved, each cell in the log, and the previous state returned
    const ok = await t.call('POST', '/api/attendance/bulk-set', { items, status: 'late', lateMinutes: 12 }, 'mash');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.count, 3);
    assert.deepEqual((await mark('s004', 'nb')), { status: 'late', late_minutes: 12 });
    assert.deepEqual(ok.body.before.map(b => b.status), ['absent', 'clear', 'clear']);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'attendance.edit' AND after->>'bulk' = $1", [ok.body.batch])).rows[0].n, 3);
    // undo = the same call with the previous states
    const undo = await t.call('POST', '/api/attendance/bulk-set', { items: ok.body.before }, 'mash');
    assert.equal(undo.status, 200);
    assert.equal((await mark('s001', 'chb')).status, 'absent');
    assert.equal((await mark('s004', 'chb')).status, 'cleared');
    // the grid shows the restored state
    assert.equal(await cellOf(), cellBefore);
    // the connector carries the same tool
    assert.ok(extrasMcpTools().some(x => x.name === 'attendance_bulk_set' && x.perm === 'attendance.fix_past' && x.write));
  } finally { await t.close(); }
});

test('undo: a single mark returns its previous state, a status change returns its row, and a deleted note can be restored', async () => {
  const t = await app();
  try {
    const day = addDays(localDate(), -2);
    const first = await t.call('POST', '/api/attendance/set', { studentId: 's001', sederId: 'nb', date: day, status: 'late', lateMinutes: 7 });
    assert.deepEqual(first.body.before, { status: 'clear', lateMinutes: null });
    const second = await t.call('POST', '/api/attendance/set', { studentId: 's001', sederId: 'nb', date: day, status: 'absent' });
    assert.deepEqual(second.body.before, { status: 'late', lateMinutes: 7 });
    // undo the second: back to late 7
    await t.call('POST', '/api/attendance/set', { studentId: 's001', sederId: 'nb', date: day, status: second.body.before.status, lateMinutes: second.body.before.lateMinutes });
    assert.deepEqual((await t.db.query('SELECT status, late_minutes FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', ['s001', 'nb', day])).rows[0], { status: 'late', late_minutes: 7 });

    const st = await t.call('POST', '/api/student/status', { id: 's001', status: 'suspended', startsOn: localDate() });
    assert.ok(Number.isInteger(st.body.periodId));
    assert.equal((await t.call('POST', '/api/student/status/delete', { periodId: st.body.periodId })).status, 200);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM student_status_periods WHERE student_id = $1', ['s001'])).rows[0].n, 1);

    const note = await t.call('POST', '/api/student/note', { id: 's004', text: 'הערה לבדיקה' }, 'mash');
    const card = (await t.call('GET', '/api/student?id=s004', null, 'mash')).body;
    assert.equal(card.notes[0].mine, true);
    // someone who did not write it and is not a manager may not delete it
    await t.db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ('u-m2', 'משגיח 2', 'm2@example.test', 'mashgiach', 'x')");
    assert.equal((await t.call('POST', '/api/student/note/delete', { id: note.body.id }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/student/note/delete', { id: note.body.id }, 'mash')).status, 200);
    assert.equal((await t.call('GET', '/api/student?id=s004', null, 'mash')).body.notes.length, 0);
    assert.equal((await t.call('POST', '/api/student/note/delete', { id: note.body.id }, 'mash')).status, 404);
    assert.equal((await t.call('POST', '/api/student/note/restore', { id: note.body.id }, 'mash')).status, 200);
    assert.equal((await t.call('GET', '/api/student?id=s004', null, 'mash')).body.notes[0].body, 'הערה לבדיקה');
    // a manager may delete anyone's note
    assert.equal((await t.call('POST', '/api/student/note/delete', { id: note.body.id }, 'manager')).status, 200);
  } finally { await t.close(); }
});
