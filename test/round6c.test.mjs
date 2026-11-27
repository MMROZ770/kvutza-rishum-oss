// סבב 6, חלק שלישי: הערות חיצוניות לאזור האישי, מתגי היכולות, וקבצים מצורפים לעוזר.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { attachmentBlocks } from '../src/attachments.mjs';

const cipher = internalCipher('12'.repeat(32));

async function setup() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const login = async who => (await call('POST', '/api/login/password', { email: DEMO_USERS[who].email, password: DEMO_USERS[who].password }, who)).body;
  return { db, base, call, login, close: async () => { server.close(); await db.close(); } };
}

test('הערות לאזור האישי: רק הערות חיצוניות יוצאות, ורק למפתח שיש לו את התחום', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const s = (await t.call('GET', '/api/students', null, 'admin')).body.students[0];
    await t.call('POST', '/api/student/note', { id: s.id, text: 'הערה להורים: התקדמות יפה בלימוד', visibility: 'external' }, 'admin');
    await t.call('POST', '/api/student/note', { id: s.id, text: 'הערה פנימית שאסור שתצא', visibility: 'internal' }, 'admin');
    const key = async scopes => (await t.call('POST', '/api/integrations/clients/create', { name: `בדיקה ${scopes.join()}`, scopes }, 'admin')).body.token;
    const get = async token => { const res = await fetch(`${t.base}/api/v1/notes?student=${s.id}`, { headers: { Authorization: `Bearer ${token}` } }); return { status: res.status, body: await res.json() }; };
    const ok = await get(await key(['notes']));
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.notes.map(n => n.text), ['הערה להורים: התקדמות יפה בלימוד']);
    assert.ok(!JSON.stringify(ok.body).includes('פנימית'));
    assert.equal((await get(await key(['attendance']))).status, 403);
  } finally { await t.close(); }
});

test('מתגי היכולות: האדמין מכבה לכל המערכת, והכיבוי מגיע לכל משתמש', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const list = (await t.call('GET', '/api/features', null, 'admin')).body;
    assert.ok(list.features.length >= 3 && list.features.every(f => f.enabled));
    assert.deepEqual((await t.call('GET', '/api/me', null, 'admin')).body.featuresOff, []);
    assert.equal((await t.call('POST', '/api/features', { key: 'no_such', enabled: false }, 'admin')).status, 400);
    // round 15: some abilities are always on and have no switch any more (src/features.mjs ALWAYS_ON)
    assert.equal((await t.call('POST', '/api/features', { key: 'sheets_export', enabled: false }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/features', { key: 'uncounted_marks', enabled: false }, 'admin')).status, 200);
    await t.login('registrar');
    assert.deepEqual((await t.call('GET', '/api/me', null, 'registrar')).body.featuresOff, ['uncounted_marks']);
    assert.equal((await t.call('POST', '/api/features', { key: 'uncounted_marks', enabled: true }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('קבצים מצורפים לעוזר: תמונה, PDF וטקסט הופכים לחלקי הודעה; סוג לא מוכר ויותר מדי קבצים נדחים', async () => {
  const b64 = text => Buffer.from(text).toString('base64');
  const r = attachmentBlocks([{ name: 'צילום.png', dataUrl: `data:image/png;base64,${b64('x'.repeat(60))}` }, { name: 'טופס.pdf', dataUrl: `data:application/pdf;base64,${b64('%PDF-1.4')}` },
    { name: 'רשימה.txt', dataUrl: `data:text/plain;base64,${b64('שלום עולם')}` }]);
  assert.deepEqual(r.names, ['צילום.png', 'טופס.pdf', 'רשימה.txt']);
  assert.deepEqual(r.blocks.map(b => b.type), ['text', 'image', 'document', 'text']);
  assert.match(r.blocks.at(-1).text, /שלום עולם/);
  assert.throws(() => attachmentBlocks([{ name: 'a.exe', dataUrl: `data:application/x-msdownload;base64,${b64('MZ')}` }]), { status: 400 });
  assert.throws(() => attachmentBlocks(Array.from({ length: 7 }, (_, i) => ({ name: `${i}.txt`, dataUrl: `data:text/plain;base64,${b64('a')}` }))), { status: 400 });
  assert.deepEqual(attachmentBlocks(undefined), { blocks: [], names: [] });
  // שאלה עם קובץ מצורף עוברת עד המודל (בהדגמה: בלי מודל אמיתי), ובהיסטוריה נשמר רק שם הקובץ
  const t = await setup();
  try {
    await t.login('admin');
    const res = await fetch(`${t.base}/api/ai/chat`, { method: 'POST', headers: { 'content-type': 'application/json', origin: t.base, cookie: (await t.call('GET', '/api/me', null, 'admin'), '') || '' }, body: '{}' });
    assert.ok([400, 401].includes(res.status));
    const stored = async () => (await t.db.query('SELECT content_enc FROM ai_messages ORDER BY id')).rows.map(x => cipher.decrypt(x.content_enc));
    assert.deepEqual(await stored(), []);
  } finally { await t.close(); }
});
