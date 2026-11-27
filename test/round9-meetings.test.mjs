// סבב 9: אסיפות ומבחנים (מודל "אירועים"): מוזמנים לפי סינון, רישום נוכחות בין קבוצות, ציונים, סריקות, כרטיס התלמיד, MCP והעוזר.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { localDate, addDays } from '../src/schedule.mjs';
import { matchScanNames, normalizeAudience } from '../src/events.mjs';
import { eventAiTools } from '../src/events-tools.mjs';
import { can } from '../src/permissions.mjs';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const today = localDate();
const pdf = text => `data:application/pdf;base64,${Buffer.from(`%PDF-1.4 ${text}`).toString('base64')}`;

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const server = createApp({ db, demo: true, cipher: internalCipher('5a'.repeat(32)), transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = who => call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  const outside = async (method, path, { body, form, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  let rpcId = 0;
  const rpc = async (token, method, params) => (await outside('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).body;
  const tool = async (token, name, args = {}) => { const r = await rpc(token, 'tools/call', { name, arguments: args }); return { ...r.result, data: r.result?.structuredContent ?? null, error: r.error }; };
  const connect = async who => {
    const client = (await outside('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [CALLBACK] } })).body;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const approve = await call('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'x' }, who);
    const code = new URL(approve.body.redirect).searchParams.get('code');
    return (await outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: verifier } })).body.access_token;
  };
  return { db, call, login, rpc, tool, connect, close: async () => { server.close(); await db.close(); } };
}

const activeIn = (students, groups) => students.filter(s => groups.includes(s.groupId) && !['left', 'suspended'].includes(s.status)).map(s => s.id).sort();

test('events: a meeting by registration groups is previewed, saved with its filter and its invitee list, and listed with a Hebrew date', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const students = (await t.call('GET', '/api/students')).body.students;
    const expected = activeIn(students, ['bogrim', 'friedman']);
    assert.ok(expected.length >= 2);
    const audience = { mode: 'groups', groups: ['bogrim', 'friedman'] };
    const preview = await t.call('POST', '/api/events/preview', { audience });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.count, expected.length);

    const saved = await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אסיפת הורים', date: today, time: '20:30', place: 'האולם הגדול', notes: 'בהשתתפות ראש הישיבה', audience });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.counts.invited, expected.length);
    const ev = (await t.call('GET', `/api/event?id=${saved.body.id}`)).body;
    assert.deepEqual(ev.invitees.map(s => s.id).sort(), expected);
    assert.equal(ev.event.audience.mode, 'groups');
    assert.equal(ev.event.audience.filter.rules[0].field, 'group');          // the filter is stored, not only the list
    assert.match(ev.event.hebrewDate, /^יום .+, .+ ב.+ תשפ/);
    assert.match(ev.event.audienceText, /בוגרי קבוצה/);
    assert.equal(ev.event.time, '20:30');
    assert.ok(ev.canManage && ev.canMark && !ev.canGrade);                   // grades only for exams
    const list = (await t.call('GET', '/api/events')).body;
    assert.equal(list.events.find(e => e.id === saved.body.id).counts.invited, expected.length);

    // the advanced filter: (group friedman) OR (name contains the last name of a bogrim student)
    const other = students.find(s => s.groupId === 'arshinov' && s.status === 'active');
    const adv = await t.call('POST', '/api/events/preview', { audience: { mode: 'filter', filter: { op: 'or', rules: [{ field: 'group', values: ['friedman'] }, { field: 'name', value: other.lastName }] } } });
    assert.ok(adv.body.students.some(s => s.id === other.id));
    assert.ok(adv.body.count >= activeIn(students, ['friedman']).length + 1);
    // "everyone": everybody who has not left and is not suspended
    const all = await t.call('POST', '/api/events/preview', { audience: { mode: 'all' } });
    assert.equal(all.body.count, students.filter(s => !['left', 'suspended'].includes(s.status)).length);

    // validation
    assert.equal((await t.call('POST', '/api/events/save', { kind: 'meeting', title: '', date: today, audience })).status, 400);
    assert.equal((await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'x', date: today, time: '25:00', audience })).status, 400);
    assert.equal((await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'x', date: today, audience: { mode: 'groups', groups: [] } })).status, 400);
    assert.equal((await t.call('POST', '/api/events/save', { kind: 'party', title: 'x', date: today, audience })).status, 400);
    // editing the details keeps the list
    const edited = await t.call('POST', '/api/events/save', { id: saved.body.id, title: 'אסיפת הורים (עודכן)', place: 'בית המדרש' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.counts.invited, expected.length);
    assert.equal((await t.call('GET', `/api/event?id=${saved.body.id}`)).body.event.place, 'בית המדרש');
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action IN ('event.create', 'event.update')")).rows.length >= 2);
  } finally { await t.close(); }
});

test('events: a registrar sees an event only on its day, only with students of his groups, only them, without the internal notes; he marks only them', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('registrar');
    const students = (await t.call('GET', '/api/students')).body.students;
    const bogrim = activeIn(students, ['bogrim']);                 // the demo registrar is assigned to friedman and arshinov only
    const friedman = activeIn(students, ['friedman']);
    const arshinov = students.find(s => s.groupId === 'arshinov' && s.status === 'active');
    assert.ok(bogrim.length >= 2 && friedman.length >= 2);
    const marksBefore = (await t.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n;

    // an event of another group only: the registrar does not see it at all
    const other = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אסיפת בוגרים', date: today, notes: 'הערה פנימית', audience: { mode: 'groups', groups: ['bogrim'] } })).body;
    let list = await t.call('GET', '/api/events', null, 'registrar');
    assert.equal(list.status, 200);
    assert.ok(!list.body.events.some(e => e.id === other.id), 'an event without his students is hidden');
    assert.equal((await t.call('GET', `/api/event?id=${other.id}`, null, 'registrar')).status, 404);
    assert.equal((await t.call('POST', '/api/events/mark', { id: other.id, studentId: bogrim[0], status: 'present' }, 'registrar')).status, 404);

    // a mixed event today: he sees it, with his students only, and nothing internal
    const ev = (await t.call('POST', '/api/events/save', { kind: 'exam', title: 'מבחן משותף', date: today, time: '20:30', place: 'האולם', notes: 'הערה פנימית לצוות', summary: 'סיכום פנימי',
      audience: { mode: 'groups', groups: ['bogrim', 'friedman'] } })).body;
    list = await t.call('GET', '/api/events', null, 'registrar');
    const mine = list.body.events.find(e => e.id === ev.id);
    assert.ok(mine && !list.body.canManage && !list.body.canGrade);
    assert.equal(mine.counts.invited, friedman.length, 'the count is of his students only');
    assert.ok(mine.notes === null && mine.summary === null && mine.audience === null && mine.createdBy === null && mine.audienceText === '');
    assert.ok(!JSON.stringify(list.body).includes('הערה פנימית') && !JSON.stringify(list.body).includes('סיכום פנימי'));
    const view = (await t.call('GET', `/api/event?id=${ev.id}`, null, 'registrar')).body;
    assert.ok(view.canMark && !view.canManage && !view.canGrade && !view.canUpload);
    assert.deepEqual(view.invitees.map(s => s.id).sort(), friedman, 'only the invitees of his groups, not even the names of the others');
    assert.ok(view.event.notes === null && view.event.summary === null && view.event.place === 'האולם' && view.event.time === '20:30');
    assert.ok(view.invitees.every(s => !('grade' in s)));
    assert.ok(!JSON.stringify(view).includes('הערה פנימית'));

    const one = await t.call('POST', '/api/events/mark', { id: ev.id, studentId: friedman[0], status: 'present' }, 'registrar');
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal((await t.call('POST', '/api/events/mark', { id: ev.id, studentId: friedman[1], status: 'late', lateMinutes: 7 }, 'registrar')).status, 200);
    assert.equal((await t.call('POST', '/api/events/mark', { id: ev.id, studentId: bogrim[0], status: 'present' }, 'registrar')).status, 403, 'an invitee of another group');
    assert.equal((await t.call('POST', '/api/events/mark', { id: ev.id, marks: [{ studentId: friedman[0], status: 'absent' }, { studentId: bogrim[0], status: 'absent' }] }, 'registrar')).status, 403, 'all or nothing');
    assert.equal((await t.call('POST', '/api/events/mark', { id: ev.id, studentId: arshinov.id, status: 'present' }, 'registrar')).status, 400);   // not invited
    assert.equal((await t.call('POST', '/api/events/mark', { id: ev.id, studentId: friedman[0], status: 'maybe' }, 'registrar')).status, 400);
    const after = (await t.call('GET', `/api/event?id=${ev.id}`)).body.invitees;
    assert.equal(after.find(s => s.id === friedman[1]).lateMinutes, 7);
    assert.equal(after.find(s => s.id === friedman[0]).attendance, 'present');
    assert.equal(after.find(s => s.id === bogrim[0]).attendance, null);

    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM attendance_marks')).rows[0].n, marksBefore);   // seder attendance unchanged
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM seder_declarations')).rows[0].n, 0);          // no declaration asked
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'event.mark' AND user_id = 'u-registrar'")).rows.length);

    // a registrar does not create, grade, preview, edit lists or change the setting
    assert.equal((await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'x', date: today, audience: { mode: 'all' } }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/events/preview', { audience: { mode: 'all' } }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/events/invitees', { id: ev.id, add: [arshinov.id] }, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/events/grade', { id: ev.id, studentId: friedman[0], grade: 90 }, 'registrar')).status, 403);
    assert.equal((await t.call('GET', '/api/events/settings', null, 'registrar')).status, 403);
    assert.equal((await t.call('POST', '/api/events/settings', { registrarDaysAfter: 1 }, 'registrar')).status, 403);

    // only on the day of the event: not tomorrow's, not yesterday's (whoever manages events can still fix them)
    const tomorrow = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'מחר', date: addDays(today, 1), audience: { mode: 'groups', groups: ['friedman'] } })).body;
    const yesterday = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אתמול', date: addDays(today, -1), audience: { mode: 'groups', groups: ['friedman'] } })).body;
    list = await t.call('GET', '/api/events', null, 'registrar');
    assert.ok(!list.body.events.some(e => [tomorrow.id, yesterday.id].includes(e.id)));
    for (const e of [tomorrow, yesterday]) {
      assert.equal((await t.call('GET', `/api/event?id=${e.id}`, null, 'registrar')).status, 404);
      assert.equal((await t.call('POST', '/api/events/mark', { id: e.id, studentId: friedman[0], status: 'present' }, 'registrar')).status, 404);
    }
    assert.equal((await t.call('POST', '/api/events/mark', { id: yesterday.id, studentId: friedman[0], status: 'present' })).status, 200);
    // the admin may allow the day after too
    assert.equal((await t.call('GET', '/api/events/settings')).body.registrarDaysAfter, 0);
    assert.equal((await t.call('POST', '/api/events/settings', { registrarDaysAfter: 1 })).status, 200);
    assert.equal((await t.call('GET', `/api/event?id=${yesterday.id}`, null, 'registrar')).status, 200);
    assert.equal((await t.call('POST', '/api/events/mark', { id: yesterday.id, studentId: friedman[1], status: 'present' }, 'registrar')).status, 200);
    assert.equal((await t.call('GET', `/api/event?id=${tomorrow.id}`, null, 'registrar')).status, 404, 'never ahead of the day');
    assert.equal((await t.call('POST', '/api/events/settings', { registrarDaysAfter: 0 })).status, 200);

    // a cancelled event takes no attendance, and the registrar no longer sees it
    assert.equal((await t.call('POST', '/api/events/cancel', { id: ev.id })).status, 200);
    assert.equal((await t.call('POST', '/api/events/mark', { id: ev.id, studentId: friedman[0], status: 'present' })).status, 400);
    assert.equal((await t.call('GET', `/api/event?id=${ev.id}`, null, 'registrar')).status, 404);
    assert.equal((await t.call('POST', '/api/events/cancel', { id: ev.id, cancelled: false })).status, 200);
    assert.equal((await t.call('POST', '/api/events/delete', { id: yesterday.id })).status, 200);
    assert.ok(!(await t.call('GET', '/api/events')).body.events.some(e => e.id === yesterday.id));
  } finally { await t.close(); }
});

test('events: the invitee list is edited by hand and refreshed by the stored filter (hand choices are kept)', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const students = (await t.call('GET', '/api/students')).body.students;
    const arsh = activeIn(students, ['arshinov']);
    const extra = students.find(s => s.groupId === 'bogrim' && s.status === 'active');
    const mover = students.find(s => s.groupId === 'friedman' && s.status === 'active');
    const ev = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אסיפה', date: today, audience: { mode: 'groups', groups: ['arshinov'] } })).body;
    const edit = await t.call('POST', '/api/events/invitees', { id: ev.id, add: [extra.id], remove: [arsh[0]] });
    assert.equal(edit.status, 200);
    assert.equal(edit.body.counts.invited, arsh.length);                    // one out, one in

    // a student moves into the group: the refresh offers him, keeps the hand-added one, and does not bring back the hand-removed one
    assert.equal((await t.call('POST', '/api/student/update', { id: mover.id, changes: { groupId: 'arshinov' } })).status, 200);
    const look = await t.call('POST', '/api/events/refresh', { id: ev.id });
    assert.equal(look.status, 200);
    assert.deepEqual(look.body.add.map(s => s.id), [mover.id]);
    assert.deepEqual(look.body.remove, []);
    assert.deepEqual(look.body.skipped.map(s => s.id), [arsh[0]]);
    assert.equal(look.body.applied, false);
    const done = await t.call('POST', '/api/events/refresh', { id: ev.id, apply: true });
    assert.equal(done.body.counts.invited, arsh.length + 1);
    const ids = (await t.call('GET', `/api/event?id=${ev.id}`)).body.invitees.map(s => s.id);
    assert.ok(ids.includes(extra.id) && ids.includes(mover.id) && !ids.includes(arsh[0]));
    // a student who leaves the group is removed by the refresh, unless something was already recorded for him
    const leaver = arsh[1];
    await t.call('POST', '/api/events/mark', { id: ev.id, studentId: leaver, status: 'present' });
    await t.call('POST', '/api/student/update', { id: leaver, changes: { groupId: 'bogrim' } });
    await t.call('POST', '/api/student/update', { id: mover.id, changes: { groupId: 'friedman' } });
    const again = (await t.call('POST', '/api/events/refresh', { id: ev.id, apply: true })).body;
    assert.deepEqual(again.remove.map(s => s.id), [mover.id]);
    assert.deepEqual(again.kept.map(s => s.id), [leaver]);
    // a hand-made list has nothing to refresh by
    const manual = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'שיחה', date: today, audience: { mode: 'manual' }, studentIds: [extra.id] })).body;
    assert.equal(manual.counts.invited, 1);
    assert.equal((await t.call('POST', '/api/events/refresh', { id: manual.id })).status, 400);
  } finally { await t.close(); }
});

test('exams: grades with a note, scanned exams saved in the student file and shown in the personal area, bulk matching by name', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('registrar');
    const students = (await t.call('GET', '/api/students')).body.students;
    const fr = students.filter(s => s.groupId === 'friedman' && s.status === 'active');
    const [a, b] = fr;
    const outsider = students.find(s => s.groupId === 'bogrim' && s.status === 'active');
    const ex = (await t.call('POST', '/api/events/save', { kind: 'exam', title: 'מבחן בגמרא', date: today, time: '10:00', maxGrade: 100, audience: { mode: 'groups', groups: ['friedman'] } })).body;
    const g = await t.call('POST', '/api/events/grade', { id: ex.id, grades: [{ studentId: a.id, grade: 95, note: 'יפה מאוד' }, { studentId: b.id, grade: 70 }] });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.equal(g.body.counts.graded, 2);
    assert.equal((await t.call('POST', '/api/events/grade', { id: ex.id, studentId: a.id, grade: 101 })).status, 400);
    assert.equal((await t.call('POST', '/api/events/grade', { id: ex.id, studentId: outsider.id, grade: 80 })).status, 400);
    assert.equal((await t.call('POST', '/api/events/grade', { id: ex.id, studentId: a.id, note: 'הערה חדשה' })).status, 200);   // the grade stays
    const view = (await t.call('GET', `/api/event?id=${ex.id}`)).body;
    assert.ok(view.canGrade && view.canUpload);
    const ga = view.invitees.find(s => s.id === a.id);
    assert.equal(ga.grade, 95); assert.equal(ga.gradeNote, 'הערה חדשה');
    assert.equal((await t.call('POST', '/api/events/grade', { id: ex.id, studentId: b.id, grade: null })).body.counts.graded, 1);

    // scans
    const up = await t.call('POST', '/api/events/scan', { id: ex.id, studentId: a.id, dataUrl: pdf('first'), fileName: 'scan1.pdf' });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    const doc = (await t.db.query('SELECT * FROM documents WHERE id = $1', [up.body.documentId])).rows[0];
    assert.equal(doc.student_id, a.id); assert.equal(doc.visibility, 'external'); assert.equal(doc.category, 'מבחן');
    assert.ok(doc.bytes_plain && !doc.bytes_enc);
    const docs = (await t.call('GET', `/api/documents?studentId=${a.id}`)).body;
    assert.ok(docs.documents.some(d => d.id === up.body.documentId && d.visibility === 'external') && docs.categories.includes('מבחן'));
    const again = await t.call('POST', '/api/events/scan', { id: ex.id, studentId: a.id, dataUrl: pdf('second') });
    assert.ok((await t.db.query('SELECT deleted_at FROM documents WHERE id = $1', [up.body.documentId])).rows[0].deleted_at);   // replaced
    assert.equal((await t.db.query('SELECT document_id FROM event_invitees WHERE event_id = $1 AND student_id = $2', [ex.id, a.id])).rows[0].document_id, again.body.documentId);
    assert.equal((await t.call('POST', '/api/events/scan', { id: ex.id, studentId: a.id, dataUrl: 'data:text/html;base64,PGI+' })).status, 400);
    assert.equal((await t.call('POST', '/api/events/scan', { id: ex.id, studentId: a.id, dataUrl: pdf('x') }, 'registrar')).status, 403);

    // bulk matching: by name in the file name; the rest are listed for manual assignment
    const m = (await t.call('POST', '/api/events/scans/match', { id: ex.id, files: [`מבחן_${b.lastName}_${b.firstName}.pdf`, 'scan-0001.pdf'] })).body;
    assert.equal(m.matches[0].studentId, b.id); assert.equal(m.matches[0].by, 'name');
    assert.equal(m.matches[1].studentId, null);
    assert.ok(m.students.length === view.invitees.length);
    // grades on a meeting are refused
    const mt = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אסיפה', date: today, audience: { mode: 'groups', groups: ['friedman'] } })).body;
    assert.equal((await t.call('POST', '/api/events/grade', { id: mt.id, studentId: a.id, grade: 90 })).status, 400);
  } finally { await t.close(); }
});

test('scan matching: the student number in the file name first, then the full name, then a unique last name', () => {
  const students = [
    { id: 's1', last_name: 'כהן', first_name: 'משה', student_no: 'OY0123' },
    { id: 's2', last_name: 'כהן', first_name: 'מ"מ', first_name_full: 'מנחם מענדל' },
    { id: 's3', last_name: 'לוי', first_name: 'יוסף', last_name_en: 'Levi', first_name_en: 'Yosef' },
    { id: 's4', last_name: 'גולדברג', first_name: 'שמואל' },
  ];
  const names = new Map(students.map(s => [s.id, `${s.last_name} ${s.first_name}`]));
  const r = matchScanNames(['OY123 scan.pdf', 'כהן מנחם מענדל.pdf', 'levi_yosef.jpg', 'גולדברג.pdf', 'כהן.pdf', 'empty.pdf'], students, names);
  assert.deepEqual(r.map(x => [x.studentId, x.by]), [['s1', 'code'], ['s2', 'name'], ['s3', 'name'], ['s4', 'partial'], [null, null], [null, null]]);
  assert.deepEqual(r[4].candidates.map(c => c.id).sort(), ['s1', 's2']);        // two Cohens: listed for manual assignment
  assert.deepEqual(normalizeAudience({ mode: 'attendance', attendance: { max: 60 } }).filter.rules[0], { field: 'attendance', cmp: 'lte', value: 60, period: { kind: 'year' } });
});

test('student card: his meetings and exams (invited, attended, grade) next to his summons history', async () => {
  const t = await app();
  try {
    await t.login('admin'); await t.login('registrar');
    const students = (await t.call('GET', '/api/students')).body.students;
    const s = students.find(x => x.groupId === 'friedman' && x.status === 'active');
    const mt = (await t.call('POST', '/api/events/save', { kind: 'meeting', title: 'אסיפה', date: today, audience: { mode: 'manual' }, studentIds: [s.id] })).body;
    const ex = (await t.call('POST', '/api/events/save', { kind: 'exam', title: 'מבחן', date: today, audience: { mode: 'manual' }, studentIds: [s.id] })).body;
    await t.call('POST', '/api/events/mark', { id: mt.id, studentId: s.id, status: 'present' });
    await t.call('POST', '/api/events/grade', { id: ex.id, studentId: s.id, grade: 88 });
    await t.db.query("INSERT INTO messages (id, body, kind, created_by, status) VALUES ('m1', 'נא לגשת', 'summons', 'u-admin', 'done')");
    await t.db.query("INSERT INTO summons (id, message_id, title, columns, created_by) VALUES ('sm1', 'm1', 'נקראו לגשת למשגיח', '[]', 'u-admin')");
    await t.db.query("INSERT INTO summons_students (summons_id, student_id, appeared) VALUES ('sm1', $1, true)", [s.id]);
    const card = await t.call('GET', `/api/events/student?id=${s.id}`);
    assert.equal(card.status, 200);
    assert.equal(card.body.events.length, 2);
    assert.equal(card.body.events.find(e => e.id === mt.id).attendance, 'present');
    assert.equal(card.body.events.find(e => e.id === ex.id).grade, 88);
    assert.deepEqual(card.body.summons.map(x => [x.title, x.appeared, x.messageId]), [['נקראו לגשת למשגיח', true, 'm1']]);
    assert.equal((await t.call('GET', `/api/events/student?id=${s.id}`, null, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('MCP and the internal assistant: event tools with the right hints, create by filter, attendance and grades, within permissions', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const students = (await t.call('GET', '/api/students')).body.students;
    const fr = activeIn(students, ['friedman']);
    const token = await t.connect('admin');
    const { tools } = (await t.rpc(token, 'tools/list')).result;
    const by = new Map(tools.map(x => [x.name, x.annotations]));
    assert.equal(by.get('events_list').readOnlyHint, true);
    assert.equal(by.get('event_get').readOnlyHint, true);
    assert.deepEqual([by.get('event_create').readOnlyHint, by.get('event_create').destructiveHint], [false, false]);
    assert.deepEqual([by.get('event_attendance_set').readOnlyHint, by.get('event_attendance_set').destructiveHint, by.get('event_attendance_set').idempotentHint], [false, true, true]);
    assert.equal(by.get('event_grades_set').destructiveHint, true);
    assert.equal(by.get('event_invitees_update').destructiveHint, true);

    const created = await t.tool(token, 'event_create', { kind: 'exam', title: 'מבחן בחסידות', date: today, time: '09:30', audience: { mode: 'groups', groups: ['friedman'] } });
    assert.ok(!created.isError, JSON.stringify(created));
    const id = created.data.id;
    assert.equal(created.data.counts.invited, fr.length);
    assert.ok(!(await t.tool(token, 'event_attendance_set', { id, marks: [{ studentId: fr[0], status: 'present' }, { studentId: fr[1], status: 'absent' }] })).isError);
    assert.ok(!(await t.tool(token, 'event_grades_set', { id, grades: [{ studentId: fr[0], grade: 91, note: 'טוב' }] })).isError);
    const got = (await t.tool(token, 'event_get', { id })).data;
    assert.equal(got.invitees.find(s => s.id === fr[0]).attendance, 'present');
    assert.equal(got.invitees.find(s => s.id === fr[0]).grade, 91);
    assert.ok((await t.tool(token, 'events_list', { kind: 'exam' })).data.events.some(e => e.id === id));
    const byAttendance = await t.tool(token, 'event_create', { kind: 'meeting', title: 'שיחה למי שנוכחותו נמוכה', date: today, audience: { mode: 'attendance', attendanceMax: 100 } });
    // the test seed has no attendance yet, so nobody has a percentage: a clear refusal, not an empty event
    assert.ok(byAttendance.isError && /אין אף תלמיד/.test(byAttendance.content[0].text), JSON.stringify(byAttendance));
    assert.ok((await t.tool(token, 'event_attendance_set', { id, marks: [{ studentId: 'nobody', status: 'present' }] })).isError);

    // the internal assistant: reads directly; every change is a proposal card
    const admin = await loadPrincipal(t.db, 'u-admin');
    const proposed = [];
    const propose = async (kind, exec, card) => { proposed.push({ kind, exec, card }); return { waiting_for_user: true }; };
    const nameOf = async sid => students.find(x => x.id === sid)?.name ?? null;
    const aiTools = eventAiTools({ db: t.db, me: admin, propose, nameOf });
    const names = aiTools.map(x => x.name);
    assert.deepEqual(names, ['list_events', 'get_event', 'propose_event', 'propose_event_attendance', 'propose_event_grades']);
    const listed = await aiTools.find(x => x.name === 'list_events').run({ kind: 'exam' });
    assert.ok(listed.events.some(e => e.id === id));
    await aiTools.find(x => x.name === 'propose_event').run({ kind: 'meeting', title: 'אסיפה', date: today, audience: { mode: 'groups', groups: ['bogrim'] } });
    assert.equal(proposed[0].exec.route, 'POST /api/events/save');
    assert.equal(proposed[0].card.to, `${activeIn(students, ['bogrim']).length} מוזמנים`);
    await aiTools.find(x => x.name === 'propose_event_attendance').run({ event_id: id, marks: [{ student_id: fr[2], status: 'late' }, { student_id: 'nobody', status: 'present' }] });
    assert.deepEqual(proposed[1].exec.body.marks, [{ studentId: fr[2], status: 'late' }]);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM events WHERE title = 'אסיפה'")).rows[0].n, 0);   // nothing saved before approval
    const registrar = await loadPrincipal(t.db, 'u-registrar');
    assert.ok(!can(registrar, 'events.manage'));
    assert.deepEqual(eventAiTools({ db: t.db, me: registrar, propose, nameOf }).map(x => x.name), ['list_events', 'get_event', 'propose_event_attendance']);
  } finally { await t.close(); }
});
