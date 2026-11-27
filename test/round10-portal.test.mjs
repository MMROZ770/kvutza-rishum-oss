// סבב 10 (האזור האישי): ממשק הקריאה של האזור האישי, מסונן לפי משפחה (src/portal-api.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher } from '../src/security.mjs';
import { parseViewer, phoneKey, resetPortalApiCache } from '../src/portal-api.mjs';

const cipher = internalCipher('ab'.repeat(32));
// מפתח בדיקה בלבד (לא אמיתי). השרת קורא אותו מ־RISHUM_PORTAL_TOKEN בכל בקשה.
const PORTAL_TOKEN = 'test-portal-token-' + 'x'.repeat(30);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const PDF = Buffer.from('%PDF-1.4\n% demo scan\n', 'utf8');

async function setup() {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  // round 12: the portal is closed until the admin opens it (the setting portal), and a staff viewer must be a user of this system
  // כניסה בסמס כבויה כברירת מחדל (Q4); כאן נכנסים גם בטלפון של תלמיד
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify({ open: 'open', login: { sms: true }, requests: { enabled: true }, notifications: { enabled: true } })]);
  // טבלת המסמכים של האזור האישי (באותו מסד, סכמה אחרת): המערכת מציגה אותם כמסמכים חיצוניים
  await db.query('CREATE TABLE IF NOT EXISTS public.portal_documents (id text PRIMARY KEY, student text NOT NULL, mime text NOT NULL, data bytea NOT NULL, local_name text, local_date text)');
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = null;
  const raw = (method, path, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) });
  const call = async (method, path, body) => { const res = await raw(method, path, body); return { status: res.status, body: await res.json() }; };
  const login = await raw('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password });
  cookie = login.headers.get('set-cookie').split(';')[0];
  /** בקשה לממשק של האזור האישי */
  const portal = async (path, params, token = PORTAL_TOKEN) => {
    const res = await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, type, body: type.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  return { db, base, call, portal, close: async () => { server.close(); await db.close(); } };
}

// בהדגמה: s002 (i=1) — מייל אבא parent1@example.test, טלפון 9295551001. s004 (i=3) — אבא parent3, מייל תלמיד student3.
// s006 (i=5) — מושהה, אבא parent5. s003 (i=2) — בלי מייל הורים.
const P1 = 'parent1@example.test';

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

test('המבקש מתפרש נכון: מייל, טלפון של תלמיד, ותפקיד', () => {
  const v = (viewer, role) => parseViewer(new URL(`http://x/?${new URLSearchParams({ viewer, ...(role ? { role } : {}) })}`));
  assert.deepEqual(v(' Parent1@Example.TEST '), { kind: 'email', value: P1, role: 'family' });
  // round 22: a phone viewer also keeps its E.164 and whether it was typed with a country code (a foreign number counts only by its E.164)
  assert.deepEqual(v('+1 929-555-1001'), { kind: 'phone', value: '9295551001', role: 'family', e164: '+19295551001', local: false });
  assert.deepEqual(v('929-555-1001'), { kind: 'phone', value: '9295551001', role: 'family', e164: '+19295551001', local: true });
  assert.equal(phoneKey('19295551001'), '9295551001');
  assert.throws(() => v('+1 929-555-1001', 'staff'), /bad viewer/);
  assert.throws(() => v('nobody'), /bad viewer/);
  assert.throws(() => v(P1, 'admin'), /bad role/);
  assert.throws(() => parseViewer(new URL('http://x/')), /missing viewer/);
});

test('הורה רואה רק את הילדים שלו; תלמיד רואה את עצמו לפי מייל או טלפון; מושהה ומי שעזב לא מופיעים (מושהה: לפי ההגדרה)', async () => {
  const t = await setup();
  try {
    assert.equal((await t.portal('family', { viewer: P1 }, null)).status, 401);
    assert.equal((await t.portal('family', { viewer: P1 }, 'rsh_wrong')).status, 401);
    assert.deepEqual((await t.portal('family', { viewer: P1 })).body.students.map(s => [s.id, s.relation]), [['s002', 'parent']]);
    assert.deepEqual((await t.portal('family', { viewer: 'student3@example.test' })).body.students.map(s => [s.id, s.relation]), [['s004', 'student']]);
    assert.deepEqual((await t.portal('family', { viewer: '+1 (929) 555-1001' })).body.students.map(s => [s.id, s.relation]), [['s002', 'student']]);
    assert.deepEqual((await t.portal('family', { viewer: 'parent5@example.test' })).body.students, [], 'תלמיד מושהה: ההורים לא נכנסים (ברירת המחדל, R4)');
    assert.deepEqual((await t.portal('family', { viewer: 'stranger@example.test' })).body.students, []);

    assert.equal((await t.portal('student', { id: 's002', viewer: P1 })).status, 200);
    for (const id of ['s003', 's004', 's006', 'nope']) assert.equal((await t.portal('student', { id, viewer: P1 })).status, 404, `${id}: לא של המשפחה`);
    assert.equal((await t.portal('student', { id: 's006', viewer: 'parent5@example.test' })).status, 404, 'מושהה (ברירת המחדל)');

    // אם שנוספה למשפחה (טבלת families) מקבלת גישה; תלמיד שעזב נעלם מיד
    await t.db.query("UPDATE families SET mother_email = 'Mother1@Example.test' WHERE id = 'fam-s002'");
    assert.equal((await t.portal('student', { id: 's002', viewer: 'mother1@example.test' })).status, 200);
    await t.db.query("INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s002', 'left', '2026-11-01')");
    assert.equal((await t.portal('student', { id: 's002', viewer: P1 })).status, 404, 'עזב');
    assert.deepEqual((await t.portal('family', { viewer: P1 })).body.students, []);
    // תאריך עזיבה שעבר, ותלמיד בסל המחזור
    await t.db.query("UPDATE students SET exit_on = '2026-11-02' WHERE id = 's004'");
    assert.equal((await t.portal('student', { id: 's004', viewer: 'student3@example.test' })).status, 404);
    await t.db.query("UPDATE students SET deleted_at = now() WHERE id = 's008'");
    assert.equal((await t.portal('student', { id: 's008', viewer: 'parent7@example.test' })).status, 404);
  } finally { await t.close(); }
});

test('צוות: רק עם המפתח של האזור האישי; מפתח שנוצר במערכת צריך תחום מסמכים ולא רואה ציונים בלי תחום ציונים', async () => {
  const t = await setup();
  try {
    const staff = await t.portal('student', { id: 's003', viewer: 'admin@example.test', role: 'staff' });
    assert.equal(staff.status, 200);
    assert.ok(Array.isArray(staff.body.documents));
    assert.equal((await t.portal('student', { id: 'nope', viewer: 'admin@example.test', role: 'staff' })).status, 404);
    assert.equal((await t.portal('student', { id: 's003', viewer: 'office@example.test', role: 'staff' })).status, 404, 'round 12: a staff viewer who is not a user here sees nothing');

    const narrow = (await t.call('POST', '/api/integrations/clients/create', { name: 'גיליון', scopes: ['students'] })).body.token;
    assert.equal((await t.portal('student', { id: 's002', viewer: P1 }, narrow)).status, 403, 'בלי תחום מסמכים');
    const key = (await t.call('POST', '/api/integrations/clients/create', { name: 'מערכת אחרת', scopes: ['students', 'documents'] })).body.token;
    const family = await t.portal('student', { id: 's002', viewer: P1 }, key);
    assert.equal(family.status, 200);
    assert.equal(family.body.grades, null, 'בלי תחום ציונים');
    assert.equal((await t.portal('student', { id: 's003', viewer: 'admin@example.test', role: 'staff' }, key)).status, 403, 'צוות רק עם המפתח של האזור האישי');
    assert.equal((await t.portal('student', { id: 's003', viewer: P1 }, key)).status, 404, 'גם עם מפתח אחר: רק הילדים של המבקש');

    // קריאה בלבד: אין נתיבי כתיבה
    const post = await fetch(`${t.base}/api/v1/portal/student?id=s002&viewer=${P1}`, { method: 'POST', headers: { authorization: `Bearer ${PORTAL_TOKEN}`, origin: t.base, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(post.status, 404);
  } finally { await t.close(); }
});

test('ציונים ומבחנים סרוקים: רק מבחנים פעילים עם ציון או סריקה חיצונית, אחוז לפי הציון המרבי, ממוצע', async () => {
  const t = await setup();
  try {
    const exam = (id, title, day, extra = '') => t.db.query(`INSERT INTO events (id, kind, title, on_date, max_grade, created_by${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ($1, 'exam', $2, $3, $4, 'u-admin'${extra ? ', now()' : ''})`, [id, title, day, id === 'e-half' ? 50 : null]);
    await exam('e-tanya', 'מבחן תניא', '2026-11-10');
    await exam('e-half', 'מבחן גמרא', '2026-11-15');
    await exam('e-open', 'מבחן שעוד לא נבדק', '2026-11-17');
    await exam('e-cancel', 'מבחן שבוטל', '2026-11-11', 'cancelled_at=now()');
    await exam('e-deleted', 'מבחן שנמחק', '2026-11-12', 'deleted_at=now()');
    await t.db.query("INSERT INTO events (id, kind, title, on_date, created_by) VALUES ('m-1', 'meeting', 'אסיפה', '2026-11-13', 'u-admin')");
    // מבחן סרוק חיצוני, ומסמך פנימי שמקושר למבחן (לא יוצא)
    await t.db.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain) VALUES ('doc-scan', 's002', 'מבחן גמרא סרוק', 'מבחן', 'external', 'application/pdf', $1, $2)`, [PDF.length, PDF]);
    await t.db.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_enc) VALUES ('doc-internal', 's002', 'הערת בוחן', 'מבחן', 'internal', 'application/pdf', 3, $1)`, [Buffer.from('enc')]);
    await t.db.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain) VALUES ('doc-other', 's004', 'מבחן של תלמיד אחר', 'מבחן', 'external', 'application/pdf', $1, $2)`, [PDF.length, PDF]);
    const invite = (event, student, grade, doc = null, removed = false) => t.db.query(`INSERT INTO event_invitees (event_id, student_id, grade, grade_note, document_id, removed_at) VALUES ($1,$2,$3,'הערה לצוות בלבד',$4,$5)`,
      [event, student, grade, doc, removed ? new Date() : null]);
    await invite('e-tanya', 's002', 92);
    await invite('e-half', 's002', 40, 'doc-scan');
    await invite('e-open', 's002', null, 'doc-internal');
    await invite('e-cancel', 's002', 70);
    await invite('e-deleted', 's002', 70);
    await invite('m-1', 's002', null);
    await invite('e-tanya', 's004', 55, 'doc-other');

    const r = await t.portal('student', { id: 's002', viewer: P1 });
    assert.equal(r.status, 200);
    const g = r.body.grades;
    assert.deepEqual(g.exams.map(e => e.id), ['e-half', 'e-tanya'], 'חדש קודם; בלי מבחן שבוטל, שנמחק, שאין לו ציון ולא סריקה חיצונית, ובלי אסיפה');
    assert.deepEqual(g.exams[0], { id: 'e-half', title: 'מבחן גמרא', date: '2026-11-15', hebrewDate: g.exams[0].hebrewDate, maxGrade: 50, grade: 40, percent: 80,
      scan: { documentId: 'doc-scan', title: 'מבחן גמרא סרוק', mime: 'application/pdf' } });
    assert.match(g.exams[0].hebrewDate, /כסלו|מרחשון/);
    assert.equal(g.exams[1].scan, null);
    assert.equal(g.average, 86);
    assert.ok(!JSON.stringify(r.body).includes('הערה לצוות'), 'הערת הציון לא יוצאת');
    assert.ok(!JSON.stringify(r.body).includes('doc-internal'), 'מסמך פנימי לא יוצא');
    const scanDoc = r.body.documents.find(d => d.id === 'doc-scan');
    assert.equal(scanDoc.exam.id, 'e-half');

    // הקובץ עצמו: רק של התלמיד הזה, ורק חיצוני
    const file = await t.portal('document', { student: 's002', id: 'doc-scan', viewer: P1 });
    assert.equal(file.status, 200);
    assert.equal(file.type, 'application/pdf');
    assert.ok(file.body.equals(PDF));
    assert.equal((await t.portal('document', { student: 's002', id: 'doc-internal', viewer: P1 })).status, 404);
    assert.equal((await t.portal('document', { student: 's002', id: 'doc-other', viewer: P1 })).status, 404, 'מסמך של תלמיד אחר');
    assert.equal((await t.portal('document', { student: 's004', id: 'doc-other', viewer: P1 })).status, 404, 'תלמיד של משפחה אחרת');
    assert.equal((await t.portal('document', { student: 's004', id: 'doc-other', viewer: 'student3@example.test' })).status, 200);

    // תלמיד שהוסר מהמבחן: הציון שלו לא מוצג
    await invite('e-open', 's004', 77, null, true);
    assert.deepEqual((await t.portal('student', { id: 's004', viewer: 'parent3@example.test' })).body.grades.exams.map(e => e.id), ['e-tanya']);

    // הגדרת "הציונים מוצגים להורים" (מיגרציה 026): מבחן שהוסתר לא יוצא, וגם לא הסריקה שלו בתוך הציונים
    await t.db.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS grades_to_parents boolean NOT NULL DEFAULT true');
    await t.db.query("UPDATE events SET grades_to_parents = false WHERE id = 'e-half'");
    resetPortalApiCache();
    const hidden = (await t.portal('student', { id: 's002', viewer: P1 })).body.grades;
    assert.deepEqual(hidden.exams.map(e => e.id), ['e-tanya']);
    assert.equal(hidden.average, 92);
  } finally { await t.close(); }
});

test('מסמכים: חיצוניים בלבד, כולל מסמכי האזור האישי, ומסמך שסווג פנימי במערכת נעלם', async () => {
  const t = await setup();
  try {
    await t.db.query("INSERT INTO public.portal_documents (id, student, mime, data, local_name, local_date) VALUES ('p-form', 's002', 'application/pdf', $1, 'טופס_רישום.pdf', '2026-10-20'), ('p-private', 's002', 'application/pdf', $1, 'המלצה.pdf', '2026-10-21')", [PDF]);
    await t.db.query("INSERT INTO document_overrides (doc_id, visibility) VALUES ('portal:p-private', 'internal')");
    await t.db.query(`INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain, deleted_at) VALUES ('doc-gone', 's002', 'נמחק', 'אחר', 'external', 'application/pdf', 3, $1, now())`, [PDF]);
    const docs = (await t.portal('student', { id: 's002', viewer: P1 })).body.documents;
    assert.deepEqual(docs.map(d => d.id), ['portal:p-form']);
    assert.equal(docs[0].source, 'portal');
    assert.equal(docs[0].title, 'טופס רישום');
    assert.equal(docs[0].titled, false, 'השם נגזר משם הקובץ');
    await t.db.query("INSERT INTO document_overrides (doc_id, title) VALUES ('portal:p-form', 'טופס רישום תשפ״ז')");
    assert.deepEqual((await t.portal('student', { id: 's002', viewer: P1 })).body.documents.map(d => [d.title, d.titled]), [['טופס רישום תשפ״ז', true]]);
    assert.equal((await t.portal('document', { student: 's002', id: 'portal:p-form', viewer: P1 })).status, 200);
    assert.equal((await t.portal('document', { student: 's002', id: 'portal:p-private', viewer: P1 })).status, 404);
    assert.equal((await t.portal('document', { student: 's002', id: 'doc-gone', viewer: P1 })).status, 404);
  } finally { await t.close(); }
});

test('מסמך מהאזור האישי הישן נמחק מהמערכת: נעלם בשני האתרים, נכנס לסל ומשוחזר ממנו', async () => {
  const t = await setup();
  try {
    await t.db.query("INSERT INTO public.portal_documents (id, student, mime, data, local_name, local_date) VALUES ('p-old', 's002', 'application/pdf', $1, 'אישור_ישן.pdf', '2026-10-20')", [PDF]);
    assert.deepEqual((await t.portal('student', { id: 's002', viewer: P1 })).body.documents.map(d => d.id), ['portal:p-old']);
    const del = await t.call('POST', '/api/documents/delete', { id: 'portal:p-old' });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.deepEqual((await t.portal('student', { id: 's002', viewer: P1 })).body.documents, []);
    assert.equal((await t.portal('document', { student: 's002', id: 'portal:p-old', viewer: P1 })).status, 404);
    assert.ok(!(await t.call('GET', '/api/documents?studentId=s002')).body.documents.some(d => d.id === 'portal:p-old'));
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM public.portal_documents WHERE id = 'p-old'")).rows[0].n, 1, 'הקובץ עצמו לא נמחק');
    const bin = (await t.call('GET', '/api/bin')).body.items.find(i => i.refId === 'portal:p-old');
    assert.equal(bin.kind, 'portal-document');
    assert.equal((await t.call('POST', '/api/bin/restore', { ids: [bin.id] })).status, 200);
    assert.deepEqual((await t.portal('student', { id: 's002', viewer: P1 })).body.documents.map(d => d.id), ['portal:p-old']);
  } finally { await t.close(); }
});

// round 21: the group's mashgiachs are no longer put first (contactsMashgiach is fixed off; "who sees it" beside each contact instead)
test('אנשי קשר: כמו ספר טלפונים, לפי "למי מוצג" ליד כל איש קשר; המשגיחים של הקבוצה כבר לא נכנסים לבד בראש', async () => {
  const t = await setup();
  try {
    const g = (await t.db.query("SELECT group_id FROM students WHERE id = 's002'")).rows[0].group_id;
    await t.db.query("INSERT INTO users (id, email, display_name, role, phone, is_active) VALUES ('u-msg-test', 'mashgiach-test@example.test', 'הרב בדיקה', 'mashgiach', '+17185550100', true)");
    await t.db.query("INSERT INTO user_scopes (user_id, scope_kind, scope_id) VALUES ('u-msg-test', 'group', $1)", [g]);
    const refused = await t.call('POST', '/api/portal/settings', { settings: { contactsMashgiach: true } });
    assert.equal(refused.status, 400, 'fixed since round 21');
    const other = (await t.db.query("SELECT id FROM registration_groups WHERE id <> $1 LIMIT 1", [g])).rows[0]?.id;
    const set = await t.call('POST', '/api/portal/settings', { settings: { contacts: [{ name: 'משרד הישיבה', role: 'שאלות כלליות', email: 'office@example.test' },
      { name: 'הרב של קבוצה אחרת', role: 'משגיח', phone: '+17185550102', groups: [other] }, { name: 'הרב של הקבוצה', role: 'משגיח', phone: '+17185550103', whatsapp: true, groups: [g] }] } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual(set.body.settings.contacts[2].groups, [g]);
    const list = (await t.portal('card', { id: 's002', viewer: P1 })).body.contacts;
    const names = list.map(c => c.name);
    assert.deepEqual(names, ['משרד הישיבה', 'הרב של הקבוצה'], 'only the list from the settings, in its order, for this family');
    assert.equal(list[1].whatsapp, true);
    assert.ok(!names.includes('הרב בדיקה'), 'the mashgiach of the group is not added by himself');
  } finally { await t.close(); }
});

test('תמונה: JPEG / PNG / WebP בלבד, ורק למשפחה', async () => {
  const t = await setup();
  try {
    await t.db.query("INSERT INTO student_photos (student_id, mime, bytes) VALUES ('s002', 'image/jpeg', $1), ('s004', 'image/svg+xml', $2)", [JPEG, Buffer.from('<svg/>')]);
    const r = await t.portal('student', { id: 's002', viewer: P1 });
    assert.ok(r.body.photo.version > 0);
    const photo = await t.portal('photo', { student: 's002', viewer: P1 });
    assert.equal(photo.status, 200);
    assert.equal(photo.type, 'image/jpeg');
    assert.ok(photo.body.equals(JPEG));
    assert.equal((await t.portal('photo', { student: 's002', viewer: 'parent3@example.test' })).status, 404);
    assert.equal((await t.portal('student', { id: 's004', viewer: 'parent3@example.test' })).body.photo, null, 'SVG לא עובר לאתר אחר');
    assert.equal((await t.portal('photo', { student: 's004', viewer: 'parent3@example.test' })).status, 404);
    assert.equal((await t.portal('photo', { student: 's003', viewer: 'admin@example.test', role: 'staff' })).status, 404, 'אין תמונה');
  } finally { await t.close(); }
});
