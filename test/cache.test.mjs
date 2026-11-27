// המטמון של השרת, התשובות הדחוסות, החיפוש עם קיצורים, דירוגי המכשירים והעוזר שרץ ברקע.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { expandName, nameMatches } from '../src/names.mjs';

const cipher = internalCipher('ab'.repeat(32));

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = null;
  const raw = (method, path, body, headers = {}) => fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
  const call = async (method, path, body) => { const res = await raw(method, path, body); return { status: res.status, body: await res.json() }; };
  const res = await raw('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });
  cookie = res.headers.get('set-cookie').split(';')[0];
  return { db, base, raw, call, close: async () => { server.close(); await db.close(); } };
}

test('המטמון מתעדכן מכל שינוי במסד, גם כזה שלא עבר דרך המערכת (ייבוא, תיקון ידני)', async () => {
  const t = await setup();
  try {
    const ids = (await t.db.query("SELECT id FROM students WHERE group_id = 'friedman' ORDER BY id")).rows.map(r => r.id);
    await t.call('POST', '/api/settings/save', { groupThresholds: [{ id: 'friedman', kind: 'count', value: 3 }] });
    const day = '2026-11-16';
    const cell = async id => { const r = await t.call('GET', `/api/attendance?from=${day}&to=${day}`); const i = r.body.slots.findIndex(s => s.sederId === 'nb'); return r.body.students.find(s => s.id === id).cells[i]; };
    assert.equal(await cell(ids[0]), '-');                                     // המטמון נבנה: עדיין אין רישום
    // כתיבה ישירה למסד (כמו הייבוא מדעתא): הבקשה הבאה כבר רואה אותה
    for (const id of ids.slice(0, 4)) await t.db.query("INSERT INTO attendance_marks VALUES ($1, 'nb', $2, 'present', $3, gen_random_uuid())", [id, day, `${day}T17:00:00Z`]);
    assert.equal(await cell(ids[0]), 'P');
    assert.equal(await cell(ids[5]), 'A');
    await t.db.query("UPDATE attendance_marks SET status = 'late', late_minutes = 12 WHERE student_id = $1 AND on_date = $2", [ids[1], day]);
    assert.equal(await cell(ids[1]), 'L');
    await t.db.query('DELETE FROM attendance_marks WHERE student_id = $1 AND on_date = $2', [ids[2], day]);
    assert.equal(await cell(ids[2]), 'A');
    // שינוי בטבלה "קטנה" (סטטוס תלמיד): מושהה לא נספר
    await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on, created_by) VALUES ($1, 'suspended', '2026-11-01', 'test')", [ids[5]]);
    assert.equal(await cell(ids[5]), 'S');
    // הדקות נשלחות רק היכן שיש איחור, והתאים כמחרוזת אחת
    const r = await t.call('GET', `/api/attendance?from=${day}&to=${day}`);
    const late = r.body.students.find(s => s.id === ids[1]);
    assert.equal(typeof late.cells, 'string');
    assert.deepEqual(Object.values(late.minutes), [12]);
    // גם רשימת התלמידים מגיעה מהמטמון ומתעדכנת
    await t.db.query("UPDATE students SET first_name = 'שם־חדש' WHERE id = $1", [ids[0]]);
    const list = await t.call('GET', '/api/students?att=1');
    assert.equal(list.body.students.find(s => s.id === ids[0]).firstName, 'שם־חדש');
    assert.ok((await t.db.query('SELECT count(*)::int AS n FROM change_log')).rows[0].n > 0);
  } finally { await t.close(); }
});

test('תשובות דחוסות, ו־304 כשהדפדפן כבר מחזיק את אותה תשובה', async () => {
  const t = await setup();
  try {
    const first = await t.raw('GET', '/api/students', null, { 'accept-encoding': 'br' });
    assert.equal(first.headers.get('content-encoding'), 'br');
    const etag = first.headers.get('etag');
    assert.ok(etag);
    await first.arrayBuffer();
    const again = await t.raw('GET', '/api/students', null, { 'if-none-match': etag });
    assert.equal(again.status, 304);
    // אחרי שינוי: תשובה מלאה חדשה
    await t.db.query("UPDATE students SET nickname = 'x' WHERE id = (SELECT min(id) FROM students)");
    assert.equal((await t.raw('GET', '/api/students', null, { 'if-none-match': etag })).status, 200);
    // קובצי האפליקציה: דחוסים, עם ETag, וה־Service Worker מקבל מזהה גרסה ורשימת קבצים
    const css = await t.raw('GET', '/app.css', null, { 'accept-encoding': 'gzip' });
    assert.equal(css.headers.get('content-encoding'), 'gzip');
    assert.equal((await t.raw('GET', '/app.css', null, { 'if-none-match': css.headers.get('etag') })).status, 304);
    const sw = await (await t.raw('GET', '/sw.js')).text();
    assert.match(sw, /const BUILD = '[0-9a-f]{12}'/);
    assert.match(sw, /"\/screens\/students\.mjs"/);
    assert.equal((await t.raw('GET', '/favicon.png')).status, 200);
  } finally { await t.close(); }
});

test('חיפוש לפי שם מוצא גם קיצורים (מ"מ, יי"צ) ולהפך', () => {
  assert.equal(expandName('אטל מ"מ (בריי"צ)'), 'אטל מנחם מענדל בר יוסף יצחק');
  assert.ok(nameMatches('מיכאלי מ"מ', 'מנחם מענדל'));
  assert.ok(nameMatches('אריה יי"צ', 'אריה יוסף יצחק'));
  assert.ok(nameMatches('כהן מנחם מענדל', 'מ"מ כהן'));
  assert.ok(!nameMatches('כהן יוסף', 'מנחם'));
});

test('מכשירים חכמים: הסבר נפרד לכל דירוג, עריכת דירוג, ורשימת דגמים', async () => {
  const t = await setup();
  try {
    const id = (await t.db.query('SELECT min(id) AS id FROM students')).rows[0].id;
    assert.equal((await t.call('POST', '/api/smart/save', { studentId: id, changes: { scoreTechnical: 140 } })).status, 400);
    const saved = await t.call('POST', '/api/smart/save', { studentId: id, changes: { scoreDeclared: 40, explainDeclared: 'לפי השאלון', scoreTechnical: 93, explainTechnical: 'RCS חיובי', scoreWeighted: 80, explainWeighted: 'שקלול', company: 'Apple', model: 'iPhone 13 מיוחד' } });
    assert.equal(saved.status, 200);
    const one = await t.call('GET', `/api/smart/student?id=${id}`);
    assert.equal(one.body.record.scoreTechnical, 93);
    assert.equal(one.body.record.explainDeclared, 'לפי השאלון');
    assert.equal(one.body.record.explainTechnical, 'RCS חיובי');
    assert.equal(one.body.record.stage, 'suspect');                        // לא הוצהר מכשיר חכם, ודירוג גבוה
    assert.ok(one.body.lists.models.includes('iPhone 13 מיוחד'), 'דגם שהוזן מופיע מאז ברשימת ההצעות');
    await t.call('POST', '/api/smart/lists', { filterKinds: ['א', 'א', 'ב'], companies: ['Apple'], models: ['דגם נוסף'] });
    const lists = await t.call('GET', '/api/smart/lists');
    assert.deepEqual(lists.body.filterKinds, ['א', 'ב']);
    assert.ok((await t.call('GET', `/api/smart/student?id=${id}`)).body.lists.models.includes('דגם נוסף'));
  } finally { await t.close(); }
});

test('עוזר ה־AI: השיחה רצה בשרת ונשמרת גם כשהדפדפן מתנתק באמצע', async () => {
  const t = await setup();
  try {
    // שולחים שאלה וסוגרים את החיבור מיד, בלי לקרוא את התשובה
    const abort = new AbortController();
    const res = await fetch(t.base + '/api/ai/chat', { method: 'POST', signal: abort.signal, headers: { 'content-type': 'application/json', origin: t.base, cookie: (await t.raw('GET', '/api/time')).url ? undefined : undefined },
      body: JSON.stringify({ message: 'מי נוכח הכי מעט?' }) }).catch(() => null);
    assert.equal(res?.status ?? 401, 401);                                    // בלי חיבור: נדחה
    const live = await t.raw('POST', '/api/ai/chat', { message: 'מי נוכח הכי מעט?', context: { screen: 'בדיקה' } });
    assert.equal(live.status, 200);
    const reader = live.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    const convId = /"conversationId":"([^"]+)"/.exec(first)[1];
    await reader.cancel();                                                    // הדפדפן "נסגר"
    // התשובה נשמרת בכל זאת
    let conv;
    for (let i = 0; i < 50; i++) {
      conv = (await t.call('GET', `/api/ai/conversation?id=${convId}`)).body;
      if (!conv.running && conv.messages.length >= 2) break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.deepEqual(conv.messages.map(m => m.role), ['user', 'assistant']);
    assert.match(conv.messages[1].text, /תשובת הדגמה/);
    assert.match(conv.messages[1].text, /\]\(student:/, 'שמות התלמידים נכתבים כקישור לכרטיס');
    // שאלת המשך באותה שיחה
    const next = await t.raw('POST', '/api/ai/chat', { message: 'ועוד?', conversationId: convId });
    const text = await next.text();
    assert.match(text, /"type":"done"/);
    assert.match(text, /"cost":/);
    assert.equal((await t.call('GET', `/api/ai/conversation?id=${convId}`)).body.messages.length, 4);
    assert.equal((await t.call('POST', '/api/ai/stop', { conversationId: convId })).status, 200);
    const status = await t.call('GET', '/api/ai/status');
    assert.equal(status.body.month.answers, 2);
  } finally { await t.close(); }
});

test('ממשק הקריאה למערכות האחרות: מפתח לכל מערכת, תחומים מותרים, קריאה בלבד, ובלי מידע פנימי', async () => {
  const t = await setup();
  try {
    const get = async (path, token) => { const res = await fetch(t.base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }); return { status: res.status, body: await res.json() }; };
    assert.equal((await get('/api/v1/health')).status, 401);
    assert.equal((await get('/api/v1/students', 'rsh_wrong')).status, 401);
    const made = await t.call('POST', '/api/integrations/clients/create', { name: 'האזור האישי', scopes: ['students', 'attendance'] });
    assert.match(made.body.token, /^rsh_/);
    const token = made.body.token;
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM api_clients WHERE token_hash = $1', [token])).rows[0].n, 0, 'המפתח עצמו לא נשמר במסד, רק גיבוב');
    const health = await get('/api/v1/health', token);
    assert.equal(health.body.ok, true);
    assert.deepEqual(health.body.scopes, ['students', 'attendance']);

    const students = (await get('/api/v1/students', token)).body.students;
    assert.equal(students.length, 30);
    assert.ok(students[0].family && 'fatherEmail' in students[0].family);
    assert.ok(!JSON.stringify(students).includes('notes'), 'בלי הערות');
    const id = students[0].id;

    // נוכחות: רישום ישיר במסד (כמו סנכרון) מופיע מיד, עם אותו חישוב כמו במסכים
    const group = students.filter(s => s.groupId === students[0].groupId).map(s => s.id);
    await t.call('POST', '/api/settings/save', { groupThresholds: [{ id: students[0].groupId, kind: 'count', value: 2 }] });
    for (const sid of group.slice(0, 3)) await t.db.query("INSERT INTO attendance_marks VALUES ($1, 'nb', '2026-11-16', 'present', '2026-11-16T17:00:00Z', gen_random_uuid())", [sid]);
    const one = (await get(`/api/v1/attendance/student?id=${id}&from=2026-11-16&to=2026-11-16`, token)).body;
    assert.equal(one.days[0].sessions.find(x => x.sederId === 'nb').status, 'present');
    assert.equal(one.overall.attended, 1);
    const absent = (await get(`/api/v1/attendance/student?id=${group[5]}&from=2026-11-16&to=2026-11-16`, token)).body;
    assert.equal(absent.days[0].sessions.find(x => x.sederId === 'nb').status, 'absent');
    const grid = (await get('/api/v1/attendance/grid?from=2026-11-16&to=2026-11-16', token)).body;
    const nb = grid.slots.findIndex(s => s.sederId === 'nb');
    assert.equal(grid.students.find(s => s.id === id).cells[nb], 'P');
    const sum = (await get('/api/v1/attendance/summary?from=2026-11-16&to=2026-11-16', token)).body;
    assert.equal(sum.students.find(s => s.id === id).bySeder.nb.percent, 100);
    assert.ok((await get('/api/v1/sedarim', token)).body.sedarim.length >= 4);

    // תחום שלא ניתן, וכתיבה: נחסמים
    assert.equal((await get('/api/v1/approvals', token)).status, 403);
    assert.equal((await get('/api/v1/smart', token)).status, 403);
    const post = await fetch(t.base + '/api/v1/students', { method: 'POST', headers: { authorization: `Bearer ${token}`, origin: t.base, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(post.status, 404);
    // המפתח לא פותח את ממשקי הצוות
    assert.equal((await get('/api/students', token)).status, 401);

    const list = await t.call('GET', '/api/integrations/clients');
    assert.equal(list.body.clients.length, 1);
    await t.call('POST', '/api/integrations/clients/revoke', { id: made.body.id });
    assert.equal((await get('/api/v1/health', token)).status, 401);
  } finally { await t.close(); }
});
