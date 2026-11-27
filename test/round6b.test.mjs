// סבב 6, חלק שני: ייצוא ל־Google Sheets, תבניות וואטסאפ, וחיבור וואטסאפ מתוך המערכת.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { waSetup, templateProblem, templateVariables } from '../src/wa-setup.mjs';

const cipher = internalCipher('ef'.repeat(32));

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
  return { db, call, login, close: async () => { server.close(); await db.close(); } };
}

test('ייצוא ל־Google Sheets (הדגמה): נוצר גיליון, ושיתוף לכל מי שיש לו את הקישור דורש אישור מפורש', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const status = (await t.call('GET', '/api/export/sheets/status', null, 'admin')).body;
    assert.equal(status.available, true);
    assert.ok(status.people.length >= 1);
    const made = (await t.call('POST', '/api/export/sheets', { title: 'students.xlsx', sheetName: 'A', columns: [{ header: 'name' }, { header: 'pct', type: 'percent' }], rows: [['x', 0.87], ['y', 0.5]] }, 'admin')).body;
    assert.equal(made.rows, 2);
    assert.match(made.url, /docs\.google\.com\/spreadsheets\/d\//);
    assert.equal((await t.call('POST', '/api/export/sheets/share', { id: made.id, mode: 'link', role: 'reader' }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/export/sheets/share', { id: made.id, mode: 'link', role: 'reader', confirm: true }, 'admin')).status, 200);
    assert.equal((await t.call('POST', '/api/export/sheets/share', { id: made.id, mode: 'people', emails: ['not-an-address'] }, 'admin')).status, 400);
    assert.equal((await t.call('POST', '/api/export/sheets/share', { id: made.id, mode: 'people', role: 'writer', emails: ['a@example.test'] }, 'admin')).body.people, 1);
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/export/sheets', { title: 'x', columns: [{ header: 'a' }], rows: [] }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('תבניות וואטסאפ: הכללים של Meta נבדקים לפני השמירה; טיוטה נשלחת לאישור פעם אחת, והמצב שלה מתעדכן', async () => {
  assert.deepEqual(templateVariables('a {{1}} b {{2}} c'), { count: 2, ok: true });
  assert.equal(templateVariables('a {{1}} b {{3}} c').ok, false);
  const good = { name: 'ishur_nesia', language: 'he', category: 'UTILITY', body: 'שלום {{1}}, הנסיעה ביום {{2}} אושרה. הנהלת הישיבה', examples: ['ישראל', 'ראשון'] };
  assert.equal(templateProblem(good), null);
  assert.ok(templateProblem({ ...good, name: 'Bad Name' }));
  assert.ok(templateProblem({ ...good, body: '{{1}} שלום וברכה לכולם' }), 'תבנית לא מתחילה במשתנה');
  assert.ok(templateProblem({ ...good, examples: ['רק אחת'] }), 'דוגמה לכל משתנה');
  const t = await setup();
  try {
    await t.login('admin');
    assert.equal((await t.call('POST', '/api/wa/templates/save', { ...good, name: 'X y' }, 'admin')).status, 400);
    const id = (await t.call('POST', '/api/wa/templates/save', { ...good, draftOnly: true }, 'admin')).body.id;
    assert.equal((await t.call('POST', '/api/wa/templates/save', { ...good, draftOnly: true }, 'admin')).status, 409, 'אותו שם ואותה שפה פעמיים');
    let list = (await t.call('GET', '/api/wa/templates/manage', null, 'admin')).body;
    assert.equal(list.templates.find(x => x.name === 'ishur_nesia').status, 'draft');
    assert.equal(list.templates.find(x => x.name === 'hodaa_klalit').status, 'APPROVED');
    assert.equal((await t.call('POST', '/api/wa/templates/submit', { id }, 'admin')).body.status, 'PENDING');
    assert.equal((await t.call('POST', '/api/wa/templates/submit', { id }, 'admin')).status, 409);
    list = (await t.call('GET', '/api/wa/templates/manage', null, 'admin')).body;
    assert.equal(list.templates.filter(x => x.name === 'ishur_nesia').length, 1);
    assert.equal(list.templates.find(x => x.name === 'ishur_nesia').status, 'PENDING');
    assert.equal((await t.call('POST', '/api/wa/templates/delete', { id }, 'admin')).status, 409, 'תבנית שנשלחה לא נמחקת מכאן');
    // סבב 9: תבנית חדשה נשלחת לאישור מיד בשמירה; עריכה של תבנית שנשלחה נשמרת כתבנית חדשה (גרסה 2) ונשלחת
    const auto = (await t.call('POST', '/api/wa/templates/save', { ...good, name: 'tizkoret_auto' }, 'admin')).body;
    assert.equal(auto.submitted, 'PENDING');
    const edited = (await t.call('POST', '/api/wa/templates/save', { ...good, id: auto.id, name: 'tizkoret_auto', body: `${good.body} תודה.` }, 'admin')).body;
    assert.equal(edited.renamed, 'tizkoret_auto_v2');
    assert.equal(edited.submitted, 'PENDING');
    list = (await t.call('GET', '/api/wa/templates/manage', null, 'admin')).body;
    assert.ok(list.templates.some(x => x.name === 'tizkoret_auto') && list.templates.some(x => x.name === 'tizkoret_auto_v2'));
  } finally { await t.close(); }
});

test('חיבור וואטסאפ מתוך המערכת: המפתח נבדק, ה־webhook נרשם אצל Meta, והסודות נשמרים מוצפנים', async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 6 });
  try {
    const fetchImpl = async (url, options = {}) => {
      const u = new URL(url);
      const ok = body => ({ ok: true, json: async () => body });
      if (u.pathname.endsWith('/debug_token')) return ok({ data: { is_valid: true, app_id: '123456789', type: 'SYSTEM_USER', expires_at: 0, scopes: ['whatsapp_business_messaging', 'whatsapp_business_management'],
        granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: ['777000111'] }] } });
      if (u.pathname.endsWith('/777000111')) return ok({ id: '777000111', name: 'Yeshiva' });
      if (u.pathname.endsWith('/777000111/phone_numbers')) return ok({ data: [{ id: '555000222', display_phone_number: '+1 718-555-0100', verified_name: 'Yeshiva', status: 'CONNECTED' }] });
      if (u.pathname.endsWith('/123456789/subscriptions')) { assert.match(String(options.body), /callback_url=https%3A%2F%2Frishum\.example%2Fapi%2Fwa%2Fwebhook/); return ok({ success: true }); }
      if (u.pathname.endsWith('/777000111/subscribed_apps')) return ok({ success: true });
      return { ok: false, json: async () => ({ error: { code: 100 } }) };
    };
    let client = null;
    const module = { setClient(c) { client = c; }, client: () => client };
    const wizard = waSetup({ db, cipher, module, env: false, fetchImpl });
    const me = { id: 'admin', role: 'admin' };
    const req = { headers: { host: 'rishum.example', 'x-forwarded-proto': 'https' } };
    const values = { token: 'T'.repeat(120), appId: '123456789', appSecret: 'ab'.repeat(16) };
    assert.equal((await wizard.routes['GET /api/wa/setup']({ me, req })).source, null);
    const seen = await wizard.routes['POST /api/wa/setup/check']({ me, body: values });
    assert.equal(seen.permanent, true);
    assert.deepEqual(seen.accounts.map(a => [a.id, a.phones.map(p => p.id)]), [['777000111', ['555000222']]]);
    await assert.rejects(() => wizard.routes['POST /api/wa/setup/save']({ me, req, body: { ...values, wabaId: '777000111', phoneId: '999999' } }), { status: 400 });
    const saved = await wizard.routes['POST /api/wa/setup/save']({ me, req, body: { ...values, wabaId: '777000111', phoneId: '555000222' } });
    assert.deepEqual(saved.steps.map(s => [s.key, s.ok]), [['webhook', true], ['subscribe', true]]);
    assert.ok(client?.configured && client.hasSecret && client.verifyToken, 'החיבור פעיל מיד אחרי השמירה');
    assert.equal((await wizard.routes['GET /api/wa/setup']({ me, req })).source, 'db');
    const raw = (await db.query('SELECT key, value_enc FROM secrets ORDER BY key')).rows;
    assert.equal(raw.length, 6);
    assert.ok(raw.every(r => !r.value_enc.includes('TTTT') && !r.value_enc.includes('abab')), 'שום ערך לא נשמר גלוי');
    await wizard.routes['POST /api/wa/setup/clear']({ me });
    assert.equal(client, null);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM secrets')).rows[0].n, 0);
    // רושם לא רואה ולא משנה את החיבור
    await assert.rejects(() => wizard.routes['GET /api/wa/setup']({ me: { id: 'r', role: 'registrar' }, req }), { status: 403 });
  } finally { await db.close(); }
});

test('WhatsApp opt-out: "הסר" blocks sending to the number until it writes "התחל"', async () => {
  const t = await setup();
  try {
    await t.login('admin');
    const { whatsappModule, STOP_WORDS } = await import('../src/whatsapp.mjs');
    assert.ok(STOP_WORDS.test('הסר') && STOP_WORDS.test(' STOP ') && !STOP_WORDS.test('הסר אותי מהקבוצה של יום שני'));
    const wa = whatsappModule({ db: t.db, wa: null, cipher });
    const phone = '+12125550123';
    await wa.store([{ waId: 'w1', phone, kind: 'text', text: 'הסר', at: new Date(), profile: null }], []);
    const send = () => t.call('POST', '/api/wa/send', { phone, text: 'שלום', idempotencyKey: crypto.randomUUID() }, 'admin');
    assert.equal((await send()).status, 409);
    const conv = (await t.call('GET', `/api/wa/conversation?phone=${encodeURIComponent(phone)}`, null, 'admin')).body;
    assert.ok(conv.optedOut);
    assert.equal(conv.canReply, false);
    await wa.store([{ waId: 'w2', phone, kind: 'text', text: 'התחל', at: new Date(), profile: null }], []);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM wa_optouts')).rows[0].n, 0);
  } finally { await t.close(); }
});
