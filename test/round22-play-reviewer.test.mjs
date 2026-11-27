// Round 22: the Google Play reviewer account (docs/decisions.md, "חריג יחיד: חשבון הבודקים"; src/play-reviewer.mjs).
// Everything here runs the server in production mode (demo: false), where nobody else signs in with a password.
// This file is also the guard for removing the passwords (round 22, task 7): whatever is removed, the reviewer account must
// still sign in through POST /api/login/password while it is on, and the sign-in page must still offer "Reviewer sign-in".
// The group, the students and the passwords are invented here, inside the test. No real data, no real password.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { createSession, loadPrincipal } from '../src/store.mjs';
import { can, canAccessStudent } from '../src/permissions.mjs';
import { checkSigninMethod, codeEligible } from '../src/tablet-signin.mjs';
import { REVIEWER_POST, REVIEWER_GET, REVIEWER_TEXT } from '../src/play-reviewer.mjs';
import { playReviewerRoutes, playReviewerMcpTools, playReviewerAiTools } from '../src/play-reviewer-routes.mjs';

const sha256 = text => createHash('sha256').update(text).digest('hex');
const TEST_STUDENTS = ['t-play-1', 't-play-2'];
const USERNAME = 'play.reviewer';
/** a password made here, for this run only (never a real one) */
const inventedPassword = () => `T-${randomBytes(18).toString('base64url')}`;

async function prodApp() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  // the test group and its invented students (in production the manager makes them through the API, after the deploy)
  await db.query("INSERT INTO registration_groups (id, name, sort_order) VALUES ('play-test', 'Play test group', 9)");
  for (const [i, id] of TEST_STUDENTS.entries()) {
    await db.query("INSERT INTO students (id, last_name, first_name, group_id, enrolled_on) VALUES ($1, $2, $3, 'play-test', '2026-10-12')", [id, `Tester${i + 1}`, 'Sample']);
    await db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'active', '2026-10-12')", [id]);
  }
  // the reviewer's user, saved with everything an admin might give it by mistake: all students, a real group, a real student,
  // write permissions, AI and MCP. None of it may count.
  await db.query("INSERT INTO users (id, display_name, role, scope_all) VALUES ('u-play', 'Google Play review', 'readonly', true)");
  await db.query("INSERT INTO user_scopes VALUES ('u-play', 'group', 'friedman')");
  for (const p of ['students.edit', 'notes.add', 'messages.send', 'ai.use', 'ai.connect', 'users.manage', 'settings.manage', 'attendance.mark', 'attendance.fix_past', 'export']) {
    await db.query('INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, $2, true)', ['u-play', p]);
  }
  await db.query("INSERT INTO user_student_overrides (user_id, student_id, allowed) VALUES ('u-play', 's001', true)");
  let skew = 0;
  const server = createApp({ db, demo: false, cipher: internalCipher('9a'.repeat(32)), transports: demoTransports(), now: () => new Date(Date.now() + skew) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  // warm up: in production the server reads and hashes all its files once (the build id), on the first request that needs it.
  // Under the load of the whole test run that first request took more than 15 seconds once.
  await fetch(`${base}/sw.js`, { signal: AbortSignal.timeout(120_000) }).then(r => r.arrayBuffer());
  const jar = {};
  const call = async (method, p, body, who = 'admin', { timeout = 60_000 } = {}) => {
    const send = () => fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    // a busy machine sometimes drops a connection (ECONNRESET) before any answer: one more try, only where repeating changes
    // nothing (a read, or a request of the reviewer account, which is refused anyway). A timeout or a wrong answer is not retried.
    let res;
    try { res = await send(); } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError' || !(method === 'GET' || who.startsWith('reviewer'))) throw error;
      res = await send();
    }
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed, text };
  };
  // staff sessions as after a one-time code (in production nobody else signs in with a password)
  for (const [who, id] of [['admin', 'u-admin'], ['manager', 'u-manager']]) jar[who] = `__Host-rishum=${(await createSession(db, id, null, { method: 'code' })).key}`;
  /** the invisible check (ALTCHA) of the sign-in, solved like the browser does; the server's clock moves past the 2 seconds */
  const altcha = async () => {
    const c = await (await fetch(base + '/api/altcha/challenge')).json();
    let n = 0;
    while (n <= c.maxnumber && sha256(c.salt + n) !== c.challenge) n++;
    skew += 2500;
    return Buffer.from(JSON.stringify({ algorithm: c.algorithm, challenge: c.challenge, number: n, salt: c.salt, signature: c.signature })).toString('base64');
  };
  const signIn = async (username, password, who = 'reviewer', extra = {}) => call('POST', '/api/login/password', { username, password, botToken: await altcha(), ...extra }, who);
  /** the admin's part, as on the screen: user, group, username, a password, on */
  const setUp = async (password = inventedPassword()) => {
    const cfg = await call('POST', '/api/play-reviewer', { userId: 'u-play', groupId: 'play-test', username: USERNAME });
    assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
    const pw = await call('POST', '/api/play-reviewer/password', { password });
    assert.equal(pw.status, 200, JSON.stringify(pw.body));
    const on = await call('POST', '/api/play-reviewer', { enabled: true });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    return password;
  };
  return { db, base, call, jar, signIn, setUp, close: async () => { server.closeAllConnections(); server.close(); await db.close(); } };
}

test('production: the reviewer account signs in with its password while it is on; turned off it is refused and its sessions end', async () => {
  const t = await prodApp();
  try {
    assert.equal((await t.call('GET', '/api/login/options', null, 'nobody')).body.reviewer, false, 'no link before it is on');
    // the admin's part: nothing turns on before a user, a group, a username and a password of 16 characters and more
    assert.equal((await t.call('POST', '/api/play-reviewer', { userId: 'u-play', groupId: 'play-test', username: USERNAME })).status, 200);
    const early = await t.call('POST', '/api/play-reviewer', { enabled: true });
    assert.equal(early.status, 400);
    assert.match(early.body.error, /סיסמה/);
    assert.equal((await t.call('POST', '/api/play-reviewer/password', { password: 'x'.repeat(15) })).status, 400, '15 characters are not enough');
    const password = inventedPassword();
    assert.equal((await t.call('POST', '/api/play-reviewer/password', { password })).status, 200);
    const row = (await t.db.query("SELECT password_hash, can_change_password, username FROM users WHERE id = 'u-play'")).rows[0];
    assert.match(row.password_hash, /^scrypt\$/, 'the same hash as every password');
    assert.ok(!row.password_hash.includes(password));
    assert.equal(row.can_change_password, false, 'no reset by a code');
    assert.equal(row.username, USERNAME);
    assert.equal((await t.call('POST', '/api/play-reviewer', { enabled: true })).status, 200);
    const options = (await t.call('GET', '/api/login/options', null, 'nobody')).body;
    assert.equal(options.reviewer, true);
    assert.equal(options.password, false, 'no password form for anyone else');

    // in production the sign-in passes the same invisible check as the one-time code
    assert.equal((await t.call('POST', '/api/login/password', { username: USERNAME, password }, 'bot')).status, 403);
    const signed = await t.signIn(USERNAME, password);
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    const me = (await t.call('GET', '/api/me', null, 'reviewer')).body;
    assert.equal(me.id, 'u-play');
    assert.equal(me.role, 'readonly');
    assert.equal(me.readOnly, true);
    assert.deepEqual(me.permissions, ['students.view_full'], 'whatever was saved for it');
    assert.equal(me.personalCode.prompt, false);
    assert.equal(me.idleMinutes, 60, 'signed out after an hour without activity, like every person');

    // turned off: refused, and every session of the account ends now
    const off = await t.call('POST', '/api/play-reviewer', { enabled: false });
    assert.equal(off.status, 200);
    assert.ok(off.body.sessionsEnded >= 1);
    assert.equal((await t.call('GET', '/api/me', null, 'reviewer')).status, 401);
    const refused = await t.signIn(USERNAME, password, 'reviewer2');
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, REVIEWER_TEXT.off);
    assert.equal((await t.call('GET', '/api/login/options', null, 'nobody')).body.reviewer, false);
    // while it is off no session of that user works at all, not even one made some other way
    assert.equal(await loadPrincipal(t.db, 'u-play'), null);
    const other = await createSession(t.db, 'u-play', null, { method: 'code' });
    assert.equal((await fetch(`${t.base}/api/me`, { headers: { cookie: `__Host-rishum=${other.key}` } })).status, 401);

    // on again: the same password works again
    assert.equal((await t.call('POST', '/api/play-reviewer', { enabled: true })).status, 200);
    assert.equal((await t.signIn(USERNAME, password, 'reviewer3')).status, 200);

    // the log: sign-ins, the refused one, on, off and the password; never the password itself
    const log = (await t.db.query('SELECT user_id, action, entity_id, before, after FROM audit_log ORDER BY id')).rows;
    const actions = log.map(r => r.action);
    for (const a of ['auth.reviewer_config', 'auth.reviewer_password', 'auth.reviewer_on', 'auth.reviewer_off', 'auth.reviewer_refused']) assert.ok(actions.includes(a), a);
    assert.ok(log.some(r => r.action === 'user.login' && r.user_id === 'u-play' && r.after?.method === 'password'));
    assert.ok(!JSON.stringify(log).includes(password), 'the password is never written in the log');
  } finally { await t.close(); }
});

test('production: any other user with a password is refused with the existing message; the reviewer account signs in with nothing else', async () => {
  const t = await prodApp();
  try {
    await t.setUp();
    const other = await t.signIn(DEMO_USERS.manager.email, DEMO_USERS.manager.password, 'manager2');
    assert.equal(other.status, 403);
    assert.match(other.body.error, /הכניסה בסיסמה בוטלה/);
    for (const role of ['admin', 'manager', 'mashgiach', 'registrar', 'readonly']) {
      await assert.rejects(checkSigninMethod(t.db, { id: `u-${role}`, role }, 'password', { production: true }), /הכניסה בסיסמה בוטלה/, role);
    }
    // the reviewer account itself: a password only (no one-time code, no passkey), and only while it is on
    await checkSigninMethod(t.db, { id: 'u-play', role: 'readonly' }, 'password', { production: true });
    for (const m of ['code', 'passkey']) await assert.rejects(checkSigninMethod(t.db, { id: 'u-play', role: 'readonly' }, m, { production: true }), /Reviewer sign-in/, m);
    // it is marked by its id, not by its name or its username: another user with the same name stays refused
    await t.db.query("UPDATE users SET display_name = 'Google Play review' WHERE id = 'u-manager'");
    await assert.rejects(checkSigninMethod(t.db, { id: 'u-manager', role: 'manager' }, 'password', { production: true }), /הכניסה בסיסמה בוטלה/);
  } finally { await t.close(); }
});

test('the reviewer account sees only its test group, whatever role, groups, exceptions or students were saved for it', async () => {
  const t = await prodApp();
  try {
    const password = await t.setUp();
    assert.equal((await t.signIn(USERNAME, password)).status, 200);
    const list = await t.call('GET', '/api/students', null, 'reviewer');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.deepEqual(list.body.students.map(s => s.id).sort(), TEST_STUDENTS);
    assert.equal((await t.call('GET', '/api/student?id=s001', null, 'reviewer')).status, 404, 'not even the student allowed to it one by one');
    assert.equal((await t.call('GET', '/api/student?id=t-play-1', null, 'reviewer')).status, 200);
    assert.equal((await t.call('GET', '/api/dashboard', null, 'reviewer')).status, 200);

    const p = await loadPrincipal(t.db, 'u-play');
    assert.equal(p.scopeAll, false);
    assert.deepEqual([...p.scopes.groups], ['play-test']);
    assert.equal(canAccessStudent(p, { id: 's001', groupId: 'friedman' }), false);
    assert.equal(canAccessStudent(p, { id: 't-play-1', groupId: 'play-test' }), true);
    for (const perm of ['students.edit', 'notes.add', 'messages.send', 'ai.use', 'ai.connect', 'users.manage', 'attendance.mark', 'export', 'notes.view_internal']) assert.equal(can(p, perm), false, perm);

    // data made by the staff, on real students and on the test students: a chavruta, a note, a status, attendance, an approval
    const slot = (await t.call('GET', '/api/roster', null, 'admin')).body.slots?.[0];
    for (const [a, b, who] of [['s001', 's002', 'admin'], ['t-play-1', 't-play-2', 'manager']]) {
      assert.equal((await t.call('POST', '/api/chavrutas/save', { sederId: 'chb', studentId: a, partnerId: b, label: 'by the staff' }, who)).status, 200);
      assert.equal((await t.call('POST', '/api/student/note', { id: a, text: 'a note by the staff', visibility: 'external' }, who)).status, 200);
      assert.equal((await t.call('POST', '/api/student/status', { id: a, status: 'trial', startsOn: '2026-11-01', endsOn: '2026-11-10', reason: 'by the staff' }, who)).status, 200);
      if (slot) {
        assert.equal((await t.call('POST', '/api/attendance/bulk-set', { items: [{ studentId: a, sederId: slot.sederId, date: slot.date }], status: 'present' }, who)).status, 200);
        assert.equal((await t.call('POST', '/api/approvals', { studentIds: [b], reasons: ['other'], startsOn: slot.date, startSeder: slot.sederId, endsOn: slot.date, endSeder: slot.sederId }, who)).status, 200);
      }
    }
    // one approval shared by a test student and a real one, with an internal note written for the staff
    const INTERNAL = 'internal note for the staff only';
    const shared = await t.call('POST', '/api/approvals', { studentIds: ['t-play-1', 's003'], reasons: ['other'], startsOn: '2026-11-04', startSeder: 'chb', endsOn: '2026-11-04', endSeder: 'chb', noteInternal: INTERNAL });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    const adminCard = (await t.call('GET', '/api/student?id=t-play-1', null, 'admin')).body;
    assert.ok(adminCard.approvals.some(a => a.noteInternal === INTERNAL && a.studentIds.includes('s003')), 'the staff sees both');
    // what may never reach the reviewer: a real student (an id, a name, a phone, an e-mail), a person of the staff (a name, a
    // username, an e-mail, a phone), the other groups (their names carry the rabbis' names), and an internal note
    const realRows = (await t.db.query(`SELECT s.id, s.last_name, s.first_name, s.phone, s.email, f.father_phone, f.mother_phone, f.father_email FROM students s
      LEFT JOIN student_families sf ON sf.student_id = s.id LEFT JOIN families f ON f.id = sf.family_id WHERE s.group_id <> 'play-test'`)).rows;
    const staff = (await t.db.query("SELECT display_name, username, email, phone FROM users WHERE id <> 'u-play'")).rows;
    const groups = (await t.db.query("SELECT name FROM registration_groups WHERE id <> 'play-test'")).rows;
    const marks = [...realRows.flatMap(r => [`"${r.id}"`, `${r.last_name} ${r.first_name}`, r.phone, r.email, r.father_phone, r.mother_phone, r.father_email]),
      ...staff.flatMap(u => [u.display_name, u.username, u.email, u.phone]), ...groups.map(g => g.name), INTERNAL].filter(Boolean);
    assert.ok(staff.length >= 3 && groups.length >= 3);
    // the check itself finds them where they may be seen (the admin)
    for (const p of ['/api/students', '/api/chavrutas', '/api/student?id=s001', '/api/lookups', '/api/reminders/staff']) {
      const seen = (await t.call('GET', p, null, 'admin')).text;
      assert.ok(marks.some(m => seen.includes(m)), `the admin sees them in ${p}`);
    }
    // every read route: the allowlist answers, everything else is refused, and nothing that answers shows any of the above, also
    // when asked directly about a real student. A route that does not answer in time fails here: silence is not "no leak".
    const gets = routeKeys('GET');
    assert.ok(gets.length > 150, `found ${gets.length} read routes`);
    const q = '?id=s001&studentId=s001&student=s001&sid=s001&ids=s001&from=2026-10-12&to=2026-11-23&date=2026-11-20&group=friedman&groupId=friedman';
    const leaks = [], open = [], failed = [];
    for (const key of gets) {
      if (key === 'GET /api/live') continue;           // a stream that never ends (heartbeats only): on its own, below
      for (const query of ['', q]) {
        let r;
        try { r = await t.call('GET', key.slice(4) + query, null, 'reviewer', { timeout: 30_000 }); } catch (error) { failed.push(`${key}: ${error.name}`); continue; }
        if (!REVIEWER_GET.has(key) && r.status !== 403 && !(r.status === 404 && r.body?.error === 'לא נמצא')) open.push(`${key} -> ${r.status}`);
        const hit = r.status === 200 && marks.find(m => r.text.includes(m));
        if (hit) leaks.push(`${key}${query ? ' (asked about s001)' : ''}: ${hit}`);
      }
    }
    assert.deepEqual(failed, [], 'read routes that did not answer');
    assert.deepEqual(open, [], 'read routes off the allowlist that answered the reviewer account');
    assert.deepEqual(leaks, [], 'read routes that showed the reviewer account a real student, a person of the staff or another group');
    // the screens' own reads answer it
    for (const p of ['/api/me', '/api/prefs', '/api/lookups', '/api/dashboard', '/api/dashboard/day', '/api/students', '/api/student?id=t-play-1', '/api/attendance', '/api/events/student?id=t-play-1', '/api/chavrutas', '/api/sessions']) {
      assert.equal((await t.call('GET', p, null, 'reviewer')).status, 200, p);
    }
    // the shared approval: on its card, with its own student only and without the internal note
    const card = (await t.call('GET', '/api/student?id=t-play-1', null, 'reviewer')).body;
    const sharedSeen = card.approvals.find(a => a.startsOn === '2026-11-04');
    assert.ok(sharedSeen, 'the approval itself is on the card');
    assert.deepEqual(sharedSeen.studentIds, ['t-play-1']);
    assert.equal(sharedSeen.noteInternal, null);
    const chavrutas = (await t.call('GET', '/api/chavrutas', null, 'reviewer')).body;
    assert.deepEqual(chavrutas.pairs.map(x => [x.a, x.b]), [['t-play-1', 't-play-2']], 'only the pair of its own group');
    assert.equal(chavrutas.pairs[0].by, null, 'not who made it');
    assert.deepEqual((await t.call('GET', '/api/lookups', null, 'reviewer')).body.groups.map(g => g.id), ['play-test']);
    // the live channel: its hello and heartbeats only
    const live = await fetch(`${t.base}/api/live`, { headers: { cookie: t.jar.reviewer } });
    const reader = live.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    assert.match(first, /hello/);
    assert.ok(!marks.some(m => first.includes(m)));
  } finally { await t.close(); }
});

test('every route that writes, every AI and MCP route, is refused to the reviewer account, and nothing changes in the database', async () => {
  const t = await prodApp();
  try {
    const password = await t.setUp();
    assert.equal((await t.signIn(USERNAME, password)).status, 200);
    const snapshot = async () => {
      const out = {};
      for (const table of ['students', 'student_notes', 'student_status_periods', 'approvals', 'users', 'user_scopes', 'user_permission_overrides', 'settings', 'devices', 'passkeys', 'mcp_tokens', 'reminders', 'messages', 'attendance_marks', 'saved_views', 'user_prefs']) {
        out[table] = (await t.db.query(`SELECT md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM ${table} t`).catch(() => ({ rows: [{ h: 'none' }] }))).rows[0].h;
      }
      return out;
    };
    const before = await snapshot();
    const posts = routeKeys('POST').filter(k => !REVIEWER_POST.has(k));
    assert.ok(posts.length > 300, `found ${posts.length} write routes`);
    const wrong = [];
    let refused = 0;
    for (const key of posts) {
      const r = await t.call('POST', key.slice(5), { id: 's001', studentId: 's001', text: 'x', password: inventedPassword() }, 'reviewer', { timeout: 8000 });
      if (r.status === 403) refused++;
      else if (!(r.status === 404 && r.body?.error === 'לא נמצא')) wrong.push(`${key} -> ${r.status}`);   // a prefix in a list, not a route
    }
    assert.deepEqual(wrong, [], 'write routes the reviewer account was not refused');
    assert.ok(refused > 300, `refused ${refused}`);
    assert.deepEqual(await snapshot(), before, 'nothing changed');
    assert.equal((await t.call('GET', '/api/me', null, 'reviewer')).status, 200, 'still signed in: refused, not signed out');

    // AI and MCP: refused even for reading, and a connection made before it became the reviewer account stops working
    for (const [m, p] of [['GET', '/api/ai/conversations'], ['GET', '/api/ai/status'], ['GET', '/api/mcp/connections'], ['POST', '/api/ai/chat'], ['POST', '/api/mcp/token'], ['POST', '/api/oauth/approve']]) {
      const r = await t.call(m, p, m === 'POST' ? { text: 'x', name: 'x' } : null, 'reviewer');
      assert.equal(r.status, 403, p);
      assert.equal(r.body.error, REVIEWER_TEXT.noAi, p);
    }
    const token = `rsm_${randomBytes(24).toString('hex')}`;
    const session = await createSession(t.db, 'u-play');
    await t.db.query("INSERT INTO mcp_tokens (id, kind, user_id, session_id, client_name, access_hash) VALUES ('mt-play', 'personal', 'u-play', $1, 'old', $2)", [session.id, sha256(token)]);
    const mcp = await fetch(t.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(mcp.status, 401);

    // never on the tablets' personal-code list, even with a code and "everyone" on
    await t.db.query("INSERT INTO settings (key, value) VALUES ('personal_code_all', 'true') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
    await t.db.query("UPDATE users SET personal_code_allowed = true, tablet_pin = '{\"salt\":\"00\",\"hash\":\"00\"}' WHERE id = 'u-play'");
    assert.equal(await codeEligible(t.db, 'u-play'), false);
    assert.equal(await codeEligible(t.db, 'u-admin'), true, 'the switch works for others');
  } finally { await t.close(); }
});

test('the reviewer account: after five free wrong passwords it waits (the usual password limit), every failure written in the log', async () => {
  const t = await prodApp();
  try {
    const password = await t.setUp();
    for (let i = 0; i < 6; i++) assert.equal((await t.signIn(USERNAME, `wrong-${inventedPassword()}`, `try${i}`)).status, 401, `attempt ${i + 1}`);
    const blocked = await t.signIn(USERNAME, password, 'late');
    assert.equal(blocked.status, 429, JSON.stringify(blocked.body));
    assert.ok(blocked.body.retryAfter > 0);
    const failed = (await t.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.login_failed' AND user_id = 'u-play'")).rows[0].n;
    assert.equal(failed, 6, 'every failure in the log');
    assert.ok((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'auth.blocked'")).rows.length, 'the block in the log');
  } finally { await t.close(); }
});

test('only the admin sees and changes the reviewer account; the password is set on the screen only, never through a tool', async () => {
  const t = await prodApp();
  try {
    for (const [m, p, b] of [['GET', '/api/play-reviewer'], ['POST', '/api/play-reviewer', { enabled: false }], ['POST', '/api/play-reviewer/password', { password: inventedPassword() }]]) {
      assert.equal((await t.call(m, p, b, 'manager')).status, 403, `manager ${p}`);
    }
    const password = await t.setUp();
    // the users screen's own forms cannot set its password, and only the admin changes its username
    const viaForm = await t.call('POST', '/api/users/save', { id: 'u-play', password: inventedPassword() }, 'admin');
    assert.equal(viaForm.status, 403);
    assert.equal((await t.call('POST', '/api/users/rename', { id: 'u-play', username: 'other.name' }, 'manager')).status, 403);
    assert.equal((await t.signIn(USERNAME, password)).status, 200, 'the password set in its section still works');

    // the route itself refuses any call that is not the screen (the assistant's card and MCP call routes without a request)
    const admin = await loadPrincipal(t.db, 'u-admin');
    const routes = playReviewerRoutes({ db: t.db });
    await assert.rejects(routes['POST /api/play-reviewer/password']({ me: admin, body: { password: inventedPassword() }, req: { headers: {} }, res: null }), /רק במסך/);
    // the tools: state and on / off, for the admin only; none of them sets a password
    const mcpTools = playReviewerMcpTools();
    assert.deepEqual(mcpTools.map(x => x.name).sort(), ['play_reviewer_set', 'play_reviewer_status']);
    assert.ok(mcpTools.every(x => x.perm === 'role:admin'));
    assert.ok(mcpTools.every(x => !String(x.run).includes('/password') && !JSON.stringify(x.input).includes('password')));
    const manager = await loadPrincipal(t.db, 'u-manager');
    assert.deepEqual(playReviewerAiTools({ me: manager, propose: async () => ({}), routes }).map(x => x.name), []);
    const aiTools = playReviewerAiTools({ me: admin, propose: async (kind, exec, card) => ({ kind, exec, card }), routes });
    assert.deepEqual(aiTools.map(x => x.name).sort(), ['play_reviewer_status', 'propose_play_reviewer']);
    assert.ok(aiTools.every(x => !JSON.stringify(x.input_schema).includes('password')));
    const card = await aiTools.find(x => x.name === 'propose_play_reviewer').run({ enabled: false });
    assert.equal(card.exec.route, 'POST /api/play-reviewer');
    assert.equal(card.card.alwaysConfirm, true, 'always a card the admin approves');
    assert.equal((await aiTools.find(x => x.name === 'play_reviewer_status').run()).enabled, true);

    // another user becomes the account: the account turns off, the password set for the old one no longer counts, the old user's
    // sessions end, and so do the sessions the new user had from before
    await t.db.query("INSERT INTO users (id, display_name, role) VALUES ('u-play2', 'Second review user', 'readonly')");
    const before = await createSession(t.db, 'u-play2', null, { method: 'code' });
    const switched = await t.call('POST', '/api/play-reviewer', { userId: 'u-play2' });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    assert.equal(switched.body.enabled, false);
    assert.equal(switched.body.passwordSet, false);
    assert.ok(switched.body.sessionsEnded >= 2);
    assert.equal((await t.call('GET', '/api/me', null, 'reviewer')).status, 401, 'the old user is out');
    assert.equal((await fetch(`${t.base}/api/me`, { headers: { cookie: `__Host-rishum=${before.key}` } })).status, 401, 'the new user starts clean');
    assert.equal((await t.call('POST', '/api/play-reviewer', { userId: 'u-admin' })).status, 400, 'not the admin itself, nor any staff account');
  } finally { await t.close(); }
});

test('the sign-in page offers "Reviewer sign-in" to the password route (removing the passwords must keep it)', () => {
  const app = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../public/reviewer-signin.mjs', import.meta.url), 'utf8');
  assert.match(app, /import\('\.\/reviewer-signin\.mjs'\)/);
  assert.match(app, /o\.reviewer/);
  assert.match(page, /Reviewer sign-in/);
  assert.match(page, /'POST', '\/api\/login\/password'/);
  assert.match(page, /altcha/i, 'the same invisible check as in production');
});

/** every route key of one method, as written in src/ (a new route is checked here by itself) */
function routeKeys(method) {
  const keys = new Set();
  const dir = new URL('../src/', import.meta.url);
  const files = readdirSync(dir, { recursive: true }).filter(f => String(f).endsWith('.mjs'));
  for (const f of files) {
    for (const m of readFileSync(new URL(String(f).split('\\').join('/'), dir), 'utf8').matchAll(new RegExp(`'(${method} /api/[^'\\s?]+)'\\s*:`, 'g'))) keys.add(m[1]);
  }
  return [...keys].sort();
}
