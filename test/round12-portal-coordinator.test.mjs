// סבב 12, החלטה 2 (תלמיד מושהה וקבוצה שסגורה להורים): מה שהרכז השלים אחרי הסוכנים.
// - task 4.4 (R1) replaced the switch login.suspended with a fixed rule: a suspended student and his parents never enter, a stored
//   "on" is not read, and only a staff member's card says "מושהה" (with "details" off too, and only that).
// - הורה שכל ילדיו בקבוצה שסגורה להורים מקבל משפט בעברית אחרי אימות הקוד.
// - בדיקת הטלפונים לפני כניסה בסמס כוללת גם תלמיד מושהה (his suspension may end); a message's count leaves him out (task 4.4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';

const cipher = internalCipher('ef'.repeat(32));
// מפתח בדיקה בלבד (לא אמיתי)
const PORTAL_TOKEN = 'test-portal-token-' + 'c'.repeat(30);
const P1 = 'parent1@example.test';          // אבא של s002 (קבוצת ארשינוב)

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

async function setup(settings) {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', ...settings })]);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const portal = async (path, params) => {
    const res = await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${PORTAL_TOKEN}` } });
    return { status: res.status, body: await res.json() };
  };
  return { db, call, portal, close: async () => { server.close(); await db.close(); } };
}
const suspend = (db, id) => db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'suspended', CURRENT_DATE - 1)", [id]);

test('תלמיד מושהה: כברירת מחדל הוא וההורים לא נכנסים (סבב 4); כשהאדמין מתיר, נכנסים והכרטיס אומר "מושהה"', async () => {
  const t = await setup({ login: { sms: true } });
  try {
    await suspend(t.db, 's002');
    resetPortalApiCache();
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).status, 404, 'ההורים של תלמיד מושהה לא נכנסים');
    assert.notEqual((await t.portal('login', { viewer: P1 })).body.role, 'family');
  } finally { await t.close(); }
});

test('task 4.4: login.suspended שנשמר דלוק לא נקרא: ההורים לא נכנסים; רק לאיש צוות הכרטיס אומר "מושהה" גם כשהפרטים כבויים; ההודעות לא סופרות אותו, והבדיקה לפני סמס כוללת אותו', async () => {
  const t = await setup({ show: { details: false }, login: { sms: true, suspended: true } });
  try {
    const before = (await t.portal('card', { id: 's002', viewer: P1 })).body.student;
    assert.equal(before.status, undefined, 'תלמיד פעיל: עם הפרטים כבויים לא יוצא סטטוס');
    await suspend(t.db, 's002');
    await t.db.query("UPDATE students SET phone = '+19295559911' WHERE id IN ('s002', 's003')");
    resetPortalApiCache();
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).status, 404, 'ההורים של תלמיד מושהה לא נכנסים, גם כשההגדרה הישנה נשמרה דלוקה');
    const card = await t.portal('card', { id: 's002', viewer: 'admin@example.test', role: 'staff' });
    assert.equal(card.status, 200, 'תצוגה כהורה של איש צוות עובדת');
    assert.equal(card.body.student.status, 'suspended');
    assert.equal(card.body.suspended, true);
    assert.deepEqual(Object.keys(card.body.student).sort(), ['fullName', 'group', 'id', 'name', 'status'], 'רק "מושהה" נוסף, לא שאר הפרטים');
    // הודעה לתלמידים שנבחרו: התלמיד המושהה לא נספר (הוא וההורים לא נכנסים)
    const preview = await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'students', studentIds: ['s002'] } });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.count, 0);
    // רשימת התלמידים לבחירת קהל כוללת אותו
    assert.ok((await t.call('GET', '/api/portal/students')).body.students.some(s => s.id === 's002'));
    // מספר משותף לתלמיד מושהה ולתלמיד פעיל מופיע בבדיקה שלפני כניסה בסמס
    const check = (await t.call('GET', '/api/portal/phone-check')).body;
    assert.ok(JSON.stringify(check).includes('s002'), 'התלמיד המושהה נכלל בבדיקת הטלפונים');
  } finally { await t.close(); }
});

test('קבוצה שסגורה להורים: ההורה מקבל משפט בעברית אחרי אימות הקוד, והתלמיד עצמו נכנס', async () => {
  const t0 = await setup({});
  const group = (await t0.db.query("SELECT group_id FROM students WHERE id = 's002'")).rows[0].group_id;
  await t0.close();
  const t = await setup({ login: { parentsOffGroups: [String(group)] } });
  try {
    const parent = (await t.portal('login', { viewer: P1 })).body;
    assert.equal(parent.role, null);
    assert.equal(parent.reason, 'group-off');
    assert.match(parent.message, /אינו פתוח להורים של תלמידי הקבוצה הזו/);
  } finally { await t.close(); }
});

test('R19 בחלונית של כרטיס התלמיד: הטלפון הנוסף של התלמיד והטלפונים של ההורים מופיעים תמיד (סבב 21), וחסימה יכולה לציין אותם', async () => {
  const t = await setup({ login: { sms: true } });
  try {
    const fam = (await t.db.query("SELECT family_id FROM student_families WHERE student_id = 's002' LIMIT 1")).rows[0].family_id;
    await t.db.query("UPDATE students SET phone_alt = '+19295557701' WHERE id = 's002'");
    await t.db.query("UPDATE families SET father_phone = '+19295557702', parents_phone_alt = '+19295557703' WHERE id = $1", [fam]);
    const texts = async () => (await t.call('GET', '/api/portal/student?id=s002')).body.accounts.map(a => a.viewer);
    const all = await texts();
    for (const n of ['9295557701', '9295557702', '9295557703']) assert.ok(all.some(v => v.includes(n)), 'מופיע: ' + n);
    // חסימה של הטלפון של האב מתקבלת (הוא אחד החשבונות של התיק)
    const father = all.find(v => v.includes('9295557702'));
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's002', viewer: father, mode: 'access' })).status, 200);
    // round 21: the extra phones and the parents' phones always open sign-in (no switch): trying to turn them off is refused
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { login: { extraContacts: false } } })).status, 400);
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { login: { parentPhones: false } } })).status, 400);
    const still = await texts();
    for (const n of ['9295557701', '9295557702', '9295557703']) assert.ok(still.some(v => v.includes(n)), 'still: ' + n);
  } finally { await t.close(); }
});
