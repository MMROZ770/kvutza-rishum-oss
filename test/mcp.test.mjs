// חיבור MCP (Claude, ChatGPT): גילוי, רישום, אישור במסך, מפתחות, פעולות קריאה וכתיבה, רענון וניתוק.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { redirectAllowed } from '../src/mcp.mjs';

const cipher = internalCipher('ef'.repeat(32));
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

async function setup({ now } = {}) {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const server = createApp({ db, demo: true, cipher, transports: demoTransports(), ...(now ? { now } : {}) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const site = async (method, path, body, who) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    return { status: res.status, body: await res.json() };
  };
  const login = who => site('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who);
  // בקשה מבחוץ: בלי עוגיה ובלי כותרת Origin, כמו שרת של Claude או ChatGPT
  const outside = async (method, path, { body, form, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  let rpcId = 0;
  const rpc = async (token, method, params) => (await outside('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).body;
  const tool = async (token, name, args = {}) => { const r = await rpc(token, 'tools/call', { name, arguments: args }); return { ...r.result, data: r.result?.structuredContent ?? null, error: r.error }; };
  /** כל מהלך החיבור, כמו ש־Claude עושה אותו: רישום, אישור של משתמש מחובר, והחלפת הקוד במפתחות */
  const connect = async who => {
    const client = (await outside('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [CALLBACK] } })).body;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const approve = await site('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' }, who);
    if (approve.status !== 200) return { approve };
    const back = new URL(approve.body.redirect);
    const code = back.searchParams.get('code');
    const tokens = await outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: verifier } });
    return { client, verifier, code, back, tokens: tokens.body, tokenStatus: tokens.status };
  };
  return { db, base, site, login, outside, rpc, tool, connect, close: async () => { server.close(); await db.close(); } };
}

test('MCP: גילוי, רישום, אישור במסך והחלפת קוד במפתחות', async () => {
  const t = await setup();
  try {
    // בלי מפתח: 401 עם הפניה למסמך הגילוי
    const anon = await t.outside('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    assert.equal(anon.status, 401);
    assert.match(anon.headers.get('www-authenticate'), /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);
    const prm = (await t.outside('GET', '/.well-known/oauth-protected-resource/mcp')).body;
    assert.equal(prm.resource, `${t.base}/mcp`);
    const meta = (await t.outside('GET', '/.well-known/oauth-authorization-server')).body;
    assert.equal(meta.registration_endpoint, `${t.base}/oauth/register`);
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);

    // רישום: רק כתובת חזרה של שירות מוכר או של המחשב המקומי
    assert.equal((await t.outside('POST', '/oauth/register', { body: { client_name: 'רע', redirect_uris: ['https://evil.example/cb'] } })).status, 400);
    assert.equal(redirectAllowed('https://claude.ai/api/mcp/auth_callback'), true);
    assert.equal(redirectAllowed('https://chatgpt.com/connector_platform_oauth_redirect'), true);
    assert.equal(redirectAllowed('http://localhost:6274/oauth/callback'), true);
    assert.equal(redirectAllowed('http://claude.ai/x'), false);
    assert.equal(redirectAllowed('https://claude.ai.evil.example/x'), false);

    // בלי כניסה למערכת אי אפשר לאשר; רושם (בלי ההרשאה) לא יכול לאשר
    const client = (await t.outside('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [CALLBACK] } })).body;
    assert.equal((await t.site('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' }, 'nobody')).status, 401);
    await t.login('registrar');
    assert.equal((await t.connect('registrar')).approve.status, 403);

    // מנהל מאשר: מסך האישור מציג את שם התוכנה ואת הפעולות, והקוד מוחלף במפתחות
    await t.login('admin');
    const info = await t.site('GET', `/api/oauth/request?client_id=${client.client_id}&redirect_uri=${encodeURIComponent(CALLBACK)}`, null, 'admin');
    assert.equal(info.body.clientName, 'Claude');
    assert.equal(info.body.redirectHost, 'claude.ai');
    assert.ok(info.body.read.length > 10 && info.body.write.length > 5);
    assert.equal((await t.site('GET', `/api/oauth/request?client_id=${client.client_id}&redirect_uri=${encodeURIComponent('https://claude.ai/other')}`, null, 'admin')).status, 400);
    const c = await t.connect('admin');
    assert.equal(c.back.origin + c.back.pathname, CALLBACK);
    assert.equal(c.back.searchParams.get('state'), 'xyz');
    assert.equal(c.tokenStatus, 200);
    assert.equal(c.tokens.token_type, 'Bearer');
    assert.ok(c.tokens.access_token && c.tokens.refresh_token);

    // אימות PKCE שגוי נדחה; קוד שנוצל פעם שנייה נדחה ומבטל את החיבור שנוצר ממנו
    const again = await t.outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code: c.code, client_id: c.client.client_id, redirect_uri: CALLBACK, code_verifier: c.verifier } });
    assert.equal(again.status, 400);
    assert.equal((await t.outside('POST', '/mcp', { token: c.tokens.access_token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
    // במסד נשמרים רק גיבובים
    const stored = JSON.stringify((await t.db.query('SELECT * FROM mcp_tokens')).rows) + JSON.stringify((await t.db.query('SELECT * FROM oauth_codes')).rows);
    assert.ok(!stored.includes(c.tokens.access_token) && !stored.includes(c.tokens.refresh_token) && !stored.includes(c.code));
  } finally { await t.close(); }
});

// main went red on 25.11 (round22-fix-default, a clock fixed on 24.11): the approval swept old codes by the database's clock,
// while the code's expiry was set by the server's, so a server clock a day behind deleted the code it had just made
test('MCP: the approval code is set and swept by the same clock (a server clock days behind the database\'s)', async () => {
  const t = await setup({ now: () => new Date(Date.now() - 3 * 86_400_000) });
  try {
    await t.login('admin');
    const c = await t.connect('admin');
    assert.equal(c.tokenStatus, 200, JSON.stringify(c.tokens));
    const ping = await t.outside('POST', '/mcp', { token: c.tokens.access_token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } });
    assert.equal(ping.status, 200);
  } finally { await t.close(); }
});

test('MCP: פעולות קריאה וכתיבה לפי ההרשאות של המשתמש, עם סימון לכל פעולה', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const { tokens } = await t.connect('admin');
    const tk = tokens.access_token;
    const init = await t.rpc(tk, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.ok(init.result.capabilities.tools);
    assert.equal((await t.outside('POST', '/mcp', { token: tk, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202);
    assert.deepEqual((await t.rpc(tk, 'ping')).result, {});

    const { tools } = (await t.rpc(tk, 'tools/list')).result;
    const byName = new Map(tools.map(x => [x.name, x]));
    for (const x of tools) { assert.equal(x.inputSchema.type, 'object', x.name); assert.equal(typeof x.annotations.readOnlyHint, 'boolean', x.name); assert.ok(x.description.length > 20, x.name); }
    assert.equal(byName.get('students_list').annotations.readOnlyHint, true);
    assert.equal(byName.get('mail_send').annotations.readOnlyHint, false);
    assert.equal(byName.get('mail_send').annotations.openWorldHint, true);
    assert.equal(byName.get('user_delete').annotations.destructiveHint, true);
    assert.ok(tools.length >= 35);

    // קריאה
    const who = await t.tool(tk, 'whoami');
    assert.equal(who.data.role, 'admin');
    const list = await t.tool(tk, 'students_list', { limit: 5 });
    assert.equal(list.isError, false);
    assert.equal(list.data.students.length, 5);
    assert.equal(list.data.total, 30);
    const id = list.data.students[0].id;
    const one = await t.tool(tk, 'student_get', { id });
    assert.equal(one.data.student.id, id);
    const days = await t.tool(tk, 'student_attendance_days', { id });
    assert.ok(Array.isArray(days.data.days));
    const report = await t.tool(tk, 'attendance_report', { limit: 3 });
    assert.equal(report.data.students.length, 3);
    assert.equal((await t.tool(tk, 'approvals_list', {})).isError, false);
    assert.equal((await t.tool(tk, 'smart_devices_list', { stage: 'suspect' })).isError, false);
    assert.equal((await t.tool(tk, 'mail_threads', {})).isError, false);
    // round 22: mail_send takes a formatted body, cleaned on the same route as the composer (and plain text still works)
    assert.ok(byName.get('mail_send').inputSchema.properties.html, 'mail_send takes html');
    assert.deepEqual(byName.get('mail_send').inputSchema.required, ['to', 'subject']);
    const formatted = await t.tool(tk, 'mail_send', { to: ['parent-mcp@example.test'], subject: 'מעוצב', html: '<p>שלום <b>רב</b></p><ol><li>אחת</li></ol><img src=x onerror=alert(1)>' });
    assert.equal(formatted.isError, false, JSON.stringify(formatted));
    const sentThread = await t.tool(tk, 'mail_thread_get', { threadId: formatted.data.threadId });
    assert.equal(JSON.stringify(sentThread.data).includes('שלום רב\\n\\n1. אחת'), true, 'the text part is made from the HTML');
    assert.equal((await t.tool(tk, 'mail_send', { to: ['parent-mcp@example.test'], subject: 'טקסט', text: 'רגיל' })).isError, false);
    assert.equal((await t.tool(tk, 'mail_send', { to: ['parent-mcp@example.test'], subject: 'ריק' })).isError, true, 'neither text nor html');
    assert.equal((await t.tool(tk, 'lookups_get')).isError, false);
    const found = await t.tool(tk, 'search', { query: list.data.students[0].name.split(' ')[0] });
    assert.ok(found.data.results[0].id.startsWith('student:'));
    assert.match((await t.tool(tk, 'fetch', { id: found.data.results[0].id })).data.text, /student/);

    // כתיבה: עוברת באותן בדיקות כמו המסכים, ונרשמת ביומן על שם המשתמש
    assert.equal((await t.tool(tk, 'student_note_add', { id, text: 'הערה מהחיבור' })).isError, false);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM student_notes WHERE student_id = $1', [id])).rows[0].n, 1);
    const badPhone = await t.tool(tk, 'student_update', { id, changes: { phone: '12' } });
    assert.equal(badPhone.isError, true);
    assert.match(badPhone.content[0].text, /אמריקאי/);
    assert.equal((await t.tool(tk, 'student_update', { id, changes: { nickname: 'בדיקה' } })).isError, false);
    assert.equal((await t.tool(tk, 'student_get', { id })).data.student.nickname, 'בדיקה');      // הקריאה הבאה כבר רואה את השינוי
    const missing = await t.tool(tk, 'attendance_set', { studentId: id });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /חסרים שדות חובה/);
    assert.equal((await t.tool(tk, 'attendance_set', { studentId: id, sederId: 'nb', date: '2026-11-17', status: 'late', lateMinutes: 7 })).isError, false);
    assert.equal((await t.db.query("SELECT late_minutes FROM attendance_marks WHERE student_id = $1 AND seder_id = 'nb' AND on_date = '2026-11-17'", [id])).rows[0].late_minutes, 7);
    assert.equal((await t.rpc(tk, 'tools/call', { name: 'no_such_tool', arguments: {} })).error.code, -32602);
    const audit = (await t.db.query("SELECT action, user_id FROM audit_log WHERE action IN ('mcp.call', 'mcp.connect', 'note.create', 'attendance.edit') ORDER BY id")).rows;
    assert.ok(audit.some(a => a.action === 'mcp.connect') && audit.some(a => a.action === 'mcp.call') && audit.some(a => a.action === 'attendance.edit'));
    assert.ok(audit.every(a => a.user_id === 'u-admin'));

    // משתמש עם פחות הרשאות רואה פחות פעולות: אין לו פעולות ניהול
    await t.site('POST', '/api/users/save', { displayName: 'רב כיתה', emails: ['rk@example.test'], role: 'mashgiach', password: 'rk-pass-12345', mustChangePassword: false, scopeAll: false,
      scopes: [{ kind: 'group', id: 'arshinov' }], overrides: { 'ai.connect': true, 'mail.view': false } }, 'admin');
    assert.equal((await t.site('POST', '/api/login/password', { email: 'rk@example.test', password: 'rk-pass-12345' }, 'rk')).status, 200);
    const rk = (await t.connect('rk')).tokens.access_token;
    const rkTools = (await t.rpc(rk, 'tools/list')).result.tools.map(x => x.name);
    assert.ok(rkTools.includes('students_list') && !rkTools.includes('user_save') && !rkTools.includes('settings_save') && !rkTools.includes('mail_threads'));
    const mine = (await t.tool(rk, 'students_list', {})).data;
    const expected = (await t.db.query("SELECT count(*)::int AS n FROM students WHERE group_id = 'arshinov'")).rows[0].n;
    assert.equal(mine.total, expected);                                           // רק הקבוצה שלו
    assert.equal((await t.rpc(rk, 'tools/call', { name: 'user_delete', arguments: { id: 'u-admin' } })).error.code, -32602);
  } finally { await t.close(); }
});

test('MCP: רענון מפתחות, מפתח אישי וניתוק', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const { tokens, client } = await t.connect('admin');
    // רענון: מפתח גישה חדש, והישן מפסיק לעבוד
    const r1 = await t.outside('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id } });
    assert.equal(r1.status, 200);
    assert.notEqual(r1.body.access_token, tokens.access_token);
    assert.equal((await t.outside('POST', '/mcp', { token: tokens.access_token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
    assert.deepEqual((await t.rpc(r1.body.access_token, 'ping')).result, {});
    // תשובה שאבדה בדרך: גם מפתח הרענון הקודם מתקבל לזמן קצר, כדי שהחיבור לא יתנתק
    const r2 = await t.outside('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token } });
    assert.equal(r2.status, 200);
    assert.deepEqual((await t.rpc(r2.body.access_token, 'ping')).result, {});
    assert.equal((await t.outside('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: 'rsr_unknown' } })).status, 400);

    // רשימת החיבורים וניתוק
    const list = (await t.site('GET', '/api/mcp/connections', null, 'admin')).body;
    assert.equal(list.connections.length, 1);
    assert.equal(list.connections[0].client, 'Claude');
    assert.ok(list.url.endsWith('/mcp'));
    assert.equal((await t.site('POST', '/api/mcp/revoke', { id: list.connections[0].id }, 'admin')).status, 200);
    assert.equal((await t.outside('POST', '/mcp', { token: r2.body.access_token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
    assert.equal((await t.outside('POST', '/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: r2.body.refresh_token } })).status, 400);

    // מפתח אישי: מוצג פעם אחת, עובד בכותרת Authorization, ומתבטל בניתוק
    const personal = await t.site('POST', '/api/mcp/token', { name: 'Claude Code' }, 'admin');
    assert.match(personal.body.token, /^rsm_/);
    assert.equal((await t.tool(personal.body.token, 'whoami')).data.role, 'admin');
    assert.equal((await t.site('POST', '/api/mcp/revoke', { id: personal.body.id }, 'admin')).status, 200);
    assert.equal((await t.outside('POST', '/mcp', { token: personal.body.token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);

    // משתמש שנמחק: החיבורים שלו מפסיקים לעבוד
    await t.site('POST', '/api/users/save', { displayName: 'מנהל שני', emails: ['m2@example.test'], role: 'manager', password: 'm2-pass-12345', mustChangePassword: false }, 'admin');
    await t.site('POST', '/api/login/password', { email: 'm2@example.test', password: 'm2-pass-12345' }, 'm2');
    const m2 = (await t.connect('m2')).tokens.access_token;
    assert.deepEqual((await t.rpc(m2, 'ping')).result, {});
    const m2id = (await t.db.query("SELECT id FROM users WHERE email = 'm2@example.test'")).rows[0].id;
    await t.site('POST', '/api/users/delete', { id: m2id }, 'admin');
    assert.equal((await t.outside('POST', '/mcp', { token: m2, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
  } finally { await t.close(); }
});
