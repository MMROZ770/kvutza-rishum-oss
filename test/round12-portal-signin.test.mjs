// סבב 12, המפתח שבין שתי המערכות (src/integration.mjs, src/portal-link.mjs):
// המפתח של האזור האישי פותח רק את הממשק של האזור האישי, מפתח לא תקין אינו תקלה בשרת, מפתח מוחלף בשני צעדים שקטים,
// ושום דבר כאן כבר לא מדווח על דעתא.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { integrationRoutes, isPortalKey, SCOPES } from '../src/integration.mjs';
import { link } from '../src/portal-link.mjs';
import { familyStudents, resolveViewer, phoneKey } from '../src/portal-core.mjs';
import { portalSettings } from '../src/portal-settings.mjs';
import { localDate } from '../src/schedule.mjs';

const cipher = internalCipher('ab'.repeat(32));
// מפתחות בדיקה בלבד (לא אמיתיים). השרת קורא אותם מהגדרות הסביבה בכל בקשה.
const PORTAL_KEY = 'test-portal-key-' + 's'.repeat(30);
const NEXT_KEY = 'test-next-portal-key-' + 'n'.repeat(30);

async function setup() {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 12 });
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open' })]);
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }) });
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const admin = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, cookie }, body: JSON.stringify(body) })).json();
  /** בקשה של מערכת אחרת: רק מפתח בכותרת */
  const outside = async (path, key) => {
    const res = await fetch(base + path, { headers: key == null ? {} : { authorization: `Bearer ${key}` } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { db, base, admin, outside, close: async () => { server.close(); server.closeAllConnections?.(); await db.close(); } };
}

test.beforeEach(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_KEY; delete process.env.RISHUM_PORTAL_TOKEN_NEXT; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; delete process.env.RISHUM_PORTAL_TOKEN_NEXT; });

test('המפתח של האזור האישי: רק הוא עצמו (או המפתח הבא בזמן החלפה), וכל דבר אחר פשוט אינו המפתח', () => {
  assert.equal(isPortalKey(PORTAL_KEY), true);
  for (const wrong of [null, undefined, '', 'short', PORTAL_KEY + 'x', PORTAL_KEY.slice(1), 'x'.repeat(PORTAL_KEY.length), 'é' + PORTAL_KEY.slice(1), NEXT_KEY]) assert.equal(isPortalKey(wrong), false, String(wrong));
  process.env.RISHUM_PORTAL_TOKEN_NEXT = NEXT_KEY;
  assert.equal(isPortalKey(NEXT_KEY), true, 'בזמן החלפה שני המפתחות מתקבלים');
  assert.equal(isPortalKey(PORTAL_KEY), true);
  process.env.RISHUM_PORTAL_TOKEN_NEXT = 'too-short';
  assert.equal(isPortalKey('too-short'), false, 'מפתח קצר מ־32 תווים אינו מפתח');
  delete process.env.RISHUM_PORTAL_TOKEN;
  assert.equal(isPortalKey(''), false);
  assert.equal(isPortalKey('undefined'), false);
});

test('כל נתיב של הממשק החיצוני מול כל סוג של מפתח: המפתח של האזור האישי פותח רק את /api/v1/portal, ומפתח לא תקין אינו תקלה', async () => {
  const t = await setup();
  try {
    const general = Object.keys(integrationRoutes({ db: t.db })).filter(name => name.startsWith('GET /api/v1/') && !name.includes('/portal/')).map(name => name.slice(4));
    assert.ok(general.length >= 11, 'הנתיבים הכלליים: ' + general.join(', '));
    const made = await t.admin('/api/integrations/clients/create', { name: 'בדיקת מפתחות', scopes: Object.keys(SCOPES) });
    assert.match(made.token, /^rsh_/);
    const query = '?student=s002&id=s002&from=2026-11-01&to=2026-11-07';
    // מפתח באורך הנכון עם תו שאינו ASCII: פעם זה היה תקלה בשרת (500) ושורה ברשימת התקלות
    const odd = 'é' + 'x'.repeat(PORTAL_KEY.length - 1);
    const faultsBefore = (await t.db.query('SELECT count(*)::int AS n FROM faults').catch(() => ({ rows: [{ n: null }] }))).rows[0].n;
    for (const path of general) {
      assert.equal((await t.outside(path + query, null)).status, 401, `${path}: בלי מפתח`);
      assert.equal((await t.outside(path + query, 'x'.repeat(PORTAL_KEY.length))).status, 401, `${path}: מפתח שגוי באותו אורך`);
      assert.equal((await t.outside(path + query, odd)).status, 401, `${path}: מפתח עם תו לא רגיל`);
      const portalKey = await t.outside(path + query, PORTAL_KEY);
      assert.equal(portalKey.status, 403, `${path}: המפתח של האזור האישי נדחה בנתיב כללי`);
      const own = await t.outside(path + query, made.token);
      assert.ok(![401, 403, 500].includes(own.status), `${path}: מפתח שנוצר במערכת עם כל התחומים מתקבל (${own.status})`);
    }
    if (faultsBefore != null) assert.equal((await t.db.query('SELECT count(*)::int AS n FROM faults')).rows[0].n, faultsBefore, 'שום תקלה לא נרשמה');
    // הממשק של האזור האישי: רק המפתח שלו
    assert.equal((await t.outside('/api/v1/portal/config', PORTAL_KEY)).status, 200);
    assert.equal((await t.outside('/api/v1/portal/config', null)).status, 401);
    assert.equal((await t.outside('/api/v1/portal/config', odd)).status, 401);
    assert.equal((await t.outside('/api/v1/portal/config', made.token)).status, 403, 'מפתח שנוצר במערכת, גם עם כל התחומים, לא פותח את הממשק של האזור האישי');
    assert.equal((await t.outside('/api/v1/portal/card?viewer=parent1@example.test&role=family&id=s002', made.token)).status, 403);
    // החלפת מפתח: בזמן ההחלפה שניהם מתקבלים, ואחריה רק החדש
    assert.equal((await t.outside('/api/v1/portal/config', NEXT_KEY)).status, 401);
    process.env.RISHUM_PORTAL_TOKEN_NEXT = NEXT_KEY;
    assert.equal((await t.outside('/api/v1/portal/config', NEXT_KEY)).status, 200);
    assert.equal((await t.outside('/api/v1/portal/config', PORTAL_KEY)).status, 200);
    assert.equal((await t.outside('/api/v1/students', NEXT_KEY)).status, 403, 'גם המפתח הבא פותח רק את הממשק של האזור האישי');
    process.env.RISHUM_PORTAL_TOKEN = NEXT_KEY;
    delete process.env.RISHUM_PORTAL_TOKEN_NEXT;
    assert.equal((await t.outside('/api/v1/portal/config', NEXT_KEY)).status, 200);
    assert.equal((await t.outside('/api/v1/portal/config', PORTAL_KEY)).status, 401, 'המפתח הישן לא מתקבל יותר');
  } finally { await t.close(); }
});

test('בדיקת החיבור של הממשק החיצוני כבר לא מדווחת על סנכרון מדעתא', async () => {
  const t = await setup();
  try {
    const made = await t.admin('/api/integrations/clients/create', { name: 'גיליון', scopes: ['attendance'] });
    const health = await t.outside('/api/v1/health', made.token);
    assert.equal(health.status, 200);
    assert.deepEqual(Object.keys(health.body).sort(), ['client', 'hebrewToday', 'ok', 'scopes', 'time', 'today']);
    assert.ok(!JSON.stringify(health.body).toLowerCase().includes('daata'));
  } finally { await t.close(); }
});

test('הכלי שמחבר את שתי המערכות: רק כתובת ומפתח, החלפה בשני צעדים, והמפתח לא מודפס', async () => {
  const apps = { rishum: {}, portal: { PORTAL_ATTENDANCE_SOURCE: 'compare' } };
  const said = [], waited = [];
  const heroku = async (app, method, body) => {
    if (method === 'PATCH') for (const [k, v] of Object.entries(body)) { if (v === null) delete apps[app][k]; else apps[app][k] = v; }
    return { ...apps[app] };
  };
  let made = 0;
  const run = mode => link({ mode, heroku, rishumApp: 'rishum', portalApp: 'portal', rishumUrl: 'https://rishum.example.test', say: line => said.push(line),
    accepted: async key => { waited.push(key); }, newKey: () => `rsp_test_${++made}_${'k'.repeat(40)}` });
  // חיבור ראשון: נוצר מפתח, ושתי המערכות מקבלות אותו
  assert.equal(await run('connect'), 'connected');
  const first = apps.rishum.RISHUM_PORTAL_TOKEN;
  assert.match(first, /^rsp_test_1_/);
  assert.deepEqual(apps.portal, { PORTAL_ATTENDANCE_SOURCE: 'compare', RISHUM_URL: 'https://rishum.example.test', RISHUM_TOKEN: first }, 'רק הכתובת והמפתח נכתבים; שום "מקור נוכחות"');
  // חיבור שני: המפתח הקיים נשאר
  assert.equal(await run('connect'), 'connected');
  assert.equal(apps.rishum.RISHUM_PORTAL_TOKEN, first);
  assert.equal(made, 1);
  // החלפה, צעד ראשון: המפתח החדש לצד הישן, מחכים שמערכת הרישום תענה לו, ורק אז האזור האישי עובר אליו
  await assert.rejects(run('finish'), /--rotate/);
  assert.equal(await run('rotate'), 'staged');
  const second = apps.rishum.RISHUM_PORTAL_TOKEN_NEXT;
  assert.match(second, /^rsp_test_2_/);
  assert.equal(apps.rishum.RISHUM_PORTAL_TOKEN, first, 'הישן עדיין מתקבל');
  assert.equal(apps.portal.RISHUM_TOKEN, second);
  assert.equal(waited.at(-1), second);
  // צעד ראשון שהופעל שוב ממשיך עם אותו מפתח
  assert.equal(await run('rotate'), 'staged');
  assert.equal(apps.rishum.RISHUM_PORTAL_TOKEN_NEXT, second);
  assert.equal(made, 2);
  // צעד שני: החדש הוא היחיד
  assert.equal(await run('finish'), 'finished');
  assert.deepEqual(apps.rishum, { RISHUM_PORTAL_TOKEN: second });
  // צעד שני לא רץ כשהאזור האישי עוד לא עבר
  apps.rishum.RISHUM_PORTAL_TOKEN_NEXT = 'rsp_another_' + 'z'.repeat(40);
  await assert.rejects(run('finish'), /עדיין לא עובד עם המפתח החדש/);
  await assert.rejects(link({ mode: 'daata', heroku, rishumApp: 'rishum', portalApp: 'portal', rishumUrl: 'x' }), /האפשרויות/);
  assert.ok(said.length >= 5 && said.every(line => !line.includes('rsp_')), 'המפתח לא מודפס');
  assert.ok(said.every(line => !/daata|דעתא|PORTAL_ATTENDANCE_SOURCE/.test(line)));
});

test('תיקוני המנהל, R4, R5, R6: תלמיד מושהה והוריו בחוץ (task 4.4: תמיד); קבוצה סגורה להורים עם היתר לתלמיד אחד; טלפון אחד לשני תלמידים', async () => {
  const t = await setup();
  try {
    const today = localDate();
    // שני תלמידים, כל אחד עם משפחה משלו שאין לה עוד תלמידים
    const [s, u] = (await t.db.query(`SELECT s.id, s.group_id, sf.family_id FROM students s JOIN student_families sf ON sf.student_id = s.id
      WHERE s.group_id IS NOT NULL AND (SELECT count(*) FROM student_families x WHERE x.family_id = sf.family_id) = 1 ORDER BY s.id`)).rows;
    assert.ok(s && u, 'שני תלמידים כאלה בנתוני ההדגמה');
    await t.db.query("UPDATE families SET father_email = 'r4-father@example.test', mother_email = NULL WHERE id = $1", [s.family_id]);
    await t.db.query("UPDATE students SET email = 'r4-student@example.test' WHERE id = $1", [s.id]);
    await t.db.query("UPDATE students SET phone = '9295550188' WHERE id = ANY($1::text[])", [[s.id, u.id]]);
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'portal'", [JSON.stringify({ open: 'open', login: { sms: true } })]);
    const father = { kind: 'email', value: 'r4-father@example.test', role: 'family' };
    const student = { kind: 'email', value: 'r4-student@example.test', role: 'family' };
    const phone = { kind: 'phone', value: phoneKey('9295550188'), role: 'family' };
    const status = async (id, value) => t.db.query('INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, $2, $3)', [id, value, today]);
    await status(s.id, 'active');
    await status(u.id, 'active');
    /** the stored settings, with some of the login fields changed (the screen saves them; here they are handed over) */
    const withLogin = async extra => { const base = await portalSettings(t.db); return { ...base, login: { ...base.login, ...extra } }; };
    const who = async (viewer, extra = {}) => { const r = await resolveViewer(t.db, viewer, { today, settings: await withLogin(extra) }); return [r.role, r.reason ?? null, r.students.map(x => [x.id, x.relation, x.status])]; };
    const api = async (path, viewer) => (await fetch(`${t.base}/api/v1/portal/${path}`, { headers: { authorization: `Bearer ${PORTAL_KEY}`, 'x-portal-viewer': encodeURIComponent(viewer), 'x-portal-role': 'family' } }));

    // R4: מושהה. התלמיד והוריו בחוץ, והסיבה (בפנים, ליומן) היא "מושהה". Task 4.4: the portal is told 'unknown', as for an
    // address that is not on any card, and the old switch (handed over, or stored) is not read
    await status(s.id, 'suspended');
    assert.deepEqual(await who(father), [null, 'suspended', []]);
    assert.deepEqual(await who(student), [null, 'suspended', []]);
    const refused = await (await api('login?as=code', 'r4-father@example.test')).json();
    assert.deepEqual(refused, { role: null, reason: 'unknown', message: null }, 'דרך הממשק של האזור האישי: כמו כתובת שאינה רשומה');
    assert.deepEqual(await who(father, { suspended: true }), [null, 'suspended', []]);
    assert.deepEqual(await who(student, { suspended: true }), [null, 'suspended', []]);
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'portal'", [JSON.stringify({ open: 'open', login: { sms: true, suspended: true } })]);
    assert.equal((await (await api('login?as=code', 'r4-father@example.test')).json()).role, null, 'ההגדרה הישנה שנשמרה דלוקה לא נקראת');
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'portal'", [JSON.stringify({ open: 'open', login: { sms: true } })]);
    // מי שעזב: לעולם לא
    await status(s.id, 'left');
    assert.deepEqual(await who(father, { suspended: true }), [null, 'unknown', []]);
    await status(s.id, 'active');

    // R5: הקבוצה של התלמיד סגורה להורים (נשמר כמו שהמסך שומר). רק התלמיד עצמו נכנס
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'portal'", [JSON.stringify({ open: 'open', login: { sms: true, parentsOffGroups: [String(s.group_id)] } })]);
    assert.deepEqual(await who(father), [null, 'group-off', []]);
    assert.deepEqual(await who(student), ['family', null, [[s.id, 'student', 'active']]]);
    // היתר של הצוות להורים של התלמיד הזה: האב נכנס. היתר לתלמיד אחר לא פותח לו
    assert.deepEqual(await who(father, { parentsAllowedStudents: [s.id] }), ['family', null, [[s.id, 'parent', 'active']]]);
    assert.deepEqual(await who(father, { parentsAllowedStudents: [u.id] }), [null, 'group-off', []]);
    assert.deepEqual(await familyStudents(t.db, father, today, await withLogin({ parentsAllowedStudents: [s.id] })).then(list => list.map(x => x.id)), [s.id]);
    await t.db.query("UPDATE settings SET value = $1 WHERE key = 'portal'", [JSON.stringify({ open: 'open', login: { sms: true, parentsOffGroups: [String(s.group_id)], parentsAllowedStudents: [s.id] } })]);
    assert.equal((await (await api('login?as=code', 'r4-father@example.test')).json()).role, 'family', 'ההיתר כשהוא שמור');
    // R16, round 21: no way around the bot check any more (the portal's check is one a filtered line does not block)
    assert.equal((await (await api('config', 'r4-father@example.test')).json()).login.botFallback, false);

    // R6: טלפון אחד לשני תלמידים: נכנס לשניהם, וכל אחד מהכרטיסים נפתח לו
    const both = await who(phone);
    assert.equal(both[0], 'family');
    assert.deepEqual(both[2].map(([id, relation]) => [id, relation]).sort(), [[s.id, 'student'], [u.id, 'student']].sort());
    const signIn = await (await api('login?as=code', '+19295550188')).json();
    assert.deepEqual([signIn.role, signIn.students.map(x => x.id).sort()], ['family', [s.id, u.id].sort()]);
    for (const id of [s.id, u.id]) assert.equal((await api(`card?id=${encodeURIComponent(id)}`, '+19295550188')).status, 200, `הכרטיס של ${id}`);
    // אחד מהם מושהה: רק השני
    await status(u.id, 'suspended');
    assert.deepEqual((await who(phone))[2].map(([id]) => id), [s.id]);
  } finally { await t.close(); }
});

test('תיקוני המנהל, R19: כל טלפון וכל מייל שרשומים בכרטיס פותחים כניסה לבעליו, התלמיד כתלמיד וההורים כהורים', async () => {
  const t = await setup();
  try {
    const today = localDate();
    const [s, u] = (await t.db.query(`SELECT s.id, sf.family_id FROM students s JOIN student_families sf ON sf.student_id = s.id
      WHERE (SELECT count(*) FROM student_families x WHERE x.family_id = sf.family_id) = 1 ORDER BY s.id`)).rows;
    assert.ok(s && u, 'שני תלמידים כאלה בנתוני ההדגמה');
    // כל פרטי הקשר שיש במסד: לתלמיד מייל, טלפון וטלפון נוסף; למשפחה מייל וטלפון לאב ולאם, וטלפון נוסף להורים
    await t.db.query("UPDATE students SET email = 'r19-student@example.test', phone = '9295550201', phone_alt = '+1 (929) 555-0202' WHERE id = $1", [s.id]);
    await t.db.query(`UPDATE families SET father_email = 'r19-father@example.test', mother_email = 'r19-mother@example.test',
      father_phone = '929-555-0203', mother_phone = '+19295550204', parents_phone_alt = '9295550205' WHERE id = $1`, [s.family_id]);
    for (const id of [s.id, u.id]) await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ($1, 'active', $2)", [id, today]);
    const store = login => t.db.query("UPDATE settings SET value = $1 WHERE key = 'portal'", [JSON.stringify({ open: 'open', login })]);
    await store({ sms: true });
    const withLogin = async extra => { const base = await portalSettings(t.db); return { ...base, login: { ...base.login, ...extra } }; };
    const email = value => ({ kind: 'email', value, role: 'family' });
    const phone = value => ({ kind: 'phone', value: phoneKey(value), role: 'family' });
    /** [role, reason, [[student, relation, parent]]] */
    const who = async (viewer, extra = {}) => {
      const r = await resolveViewer(t.db, viewer, { today, settings: await withLogin(extra) });
      return [r.role, r.reason ?? null, r.students.map(x => [x.id, x.relation, x.parent ?? null])];
    };
    const studentIn = ['family', null, [[s.id, 'student', null]]];
    const parentIn = parent => ['family', null, [[s.id, 'parent', parent]]];

    // הכול פתוח (ברירת המחדל של שתי ההגדרות)
    assert.deepEqual(await who(email('r19-student@example.test')), studentIn);
    assert.deepEqual(await who(phone('9295550201')), studentIn);
    assert.deepEqual(await who(phone('9295550202')), studentIn, 'הטלפון הנוסף של התלמיד (היום רק הראשי)');
    assert.deepEqual(await who(email('r19-father@example.test')), parentIn('father'));
    assert.deepEqual(await who(email('r19-mother@example.test')), parentIn('mother'));
    assert.deepEqual(await who(phone('9295550203')), parentIn('father'), 'האב בסמס, עם הטלפון שבכרטיס');
    assert.deepEqual(await who(phone('9295550204')), parentIn('mother'));
    assert.deepEqual(await who(phone('9295550205')), parentIn(null), 'הטלפון הנוסף של ההורים: "הורה"');
    // וכך גם דרך הממשק של האזור האישי, כשההגדרות שמורות
    const api = async viewer => (await fetch(`${t.base}/api/v1/portal/login?as=code`, { headers: { authorization: `Bearer ${PORTAL_KEY}`, 'x-portal-viewer': encodeURIComponent(viewer) } })).json();
    const viaPortal = await api('+19295550203');
    assert.deepEqual([viaPortal.role, viaPortal.students.map(x => [x.id, x.relation])], ['family', [[s.id, 'parent']]]);
    assert.equal((await api('+19295550202')).role, 'family');

    // login.extraContacts כבוי: רק הפרטים הראשיים
    assert.deepEqual(await who(phone('9295550202'), { extraContacts: false }), [null, 'unknown', []]);
    assert.deepEqual(await who(phone('9295550205'), { extraContacts: false }), [null, 'unknown', []]);
    assert.deepEqual(await who(phone('9295550201'), { extraContacts: false }), studentIn);
    // login.parentPhones כבוי: הורים לא נכנסים בסמס; התלמיד כן, וההורים במייל כן
    for (const number of ['9295550203', '9295550204', '9295550205']) assert.deepEqual(await who(phone(number), { parentPhones: false }), [null, 'unknown', []], number);
    assert.deepEqual(await who(phone('9295550201'), { parentPhones: false }), studentIn);
    assert.deepEqual(await who(email('r19-father@example.test'), { parentPhones: false }), parentIn('father'));
    // כניסה בסמס כבויה (ברירת המחדל במערכת): שום טלפון, והמיילים כרגיל
    assert.deepEqual(await who(phone('9295550203'), { sms: false }), [null, 'sms-off', []]);
    assert.deepEqual(await who(email('r19-mother@example.test'), { sms: false }), parentIn('mother'));

    // טלפון אחד לשני אנשים: הטלפון של האב הוא גם הטלפון הנוסף של תלמיד אחר. נכנס לשניהם, לכל אחד בתפקיד שלו
    await t.db.query("UPDATE students SET phone_alt = '9295550203' WHERE id = $1", [u.id]);
    assert.deepEqual((await who(phone('9295550203')))[2].sort(), [[s.id, 'parent', 'father'], [u.id, 'student', null]].sort());
  } finally { await t.close(); }
});
