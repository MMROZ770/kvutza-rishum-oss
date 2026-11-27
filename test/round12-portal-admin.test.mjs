// סבב 12, תיקונים (חלק "ניהול והודעות"): הממשק של האזור האישי, ההודעות להורים, ההגדרות, המסך "האזור האישי" והמחברים.
// כל בדיקה כאן נכשלה לפני התיקון שלה (מספרי הבאגים הם של הרשימה המאוחדת של צוות הבדיקה).
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { cleanPortalSettings, PORTAL_DEFAULTS } from '../src/portal-settings.mjs';
import { downloadName } from '../src/documents.mjs';
import { portalMcpTools, portalAiTools } from '../src/portal-tools.mjs';
import { portalModule } from '../src/portal-admin.mjs';
import { checkReadOnly } from '../src/readonly.mjs';
import { portalProfile } from '../src/portal-profile.mjs';

const cipher = internalCipher('cd'.repeat(32));
// מפתח בדיקה בלבד (לא אמיתי)
const PORTAL_TOKEN = 'test-portal-token-' + 'z'.repeat(30);
const P1 = 'parent1@example.test';          // אבא של s002 (קבוצת ארשינוב)
const P3 = 'parent3@example.test';          // אבא של s004 (קבוצת פרידמן)
const PDF = Buffer.from('%PDF-1.4 test');

async function setup({ open = 'open', settings = {} } = {}) {
  resetPortalApiCache();
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  // כניסה בסמס וסיכומים כבויים כברירת מחדל (החלטות המנהל); הבדיקות כאן בודקות אותם, ולכן הם דלוקים בהן.
  // settings מתמזג לתוך זה לפי חלק (login, notifications...), כך שבדיקה שמשנה שדה אחד לא מכבה את השאר.
  const initial = { open, login: { sms: true }, notifications: { enabled: true } };
  for (const [k, v] of Object.entries(settings)) initial[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(initial[k] ?? {}), ...v } : v;
  await db.query("INSERT INTO settings (key, value) VALUES ('portal', $1)", [JSON.stringify(initial)]);
  await db.query("INSERT INTO users (id, display_name, email, role, password_hash, phone) VALUES ('u-mashgiach', 'הרב משגיח לדוגמה', 'mashgiach@example.test', 'mashgiach', $1, '+19295550190')", [await hashPassword('demo-mashgiach-pass')]);
  await db.query("INSERT INTO user_scopes VALUES ('u-mashgiach', 'group', 'friedman'), ('u-mashgiach', 'group', 'arshinov')");
  await db.query("UPDATE users SET scope_all = false WHERE id = 'u-mashgiach'");
  const server = createApp({ db, demo: true, cipher, transports: demoTransports() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  const login = async (who, email, password) => {
    const res = await fetch(`${base}/api/login/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email, password }) });
    cookies[who] = res.headers.get('set-cookie').split(';')[0];
  };
  await login('admin', DEMO_USERS.admin.email, DEMO_USERS.admin.password);
  await login('mashgiach', 'mashgiach@example.test', 'demo-mashgiach-pass');
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, cookie: cookies[who] }, body: body && JSON.stringify(body) });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, headers: res.headers, body: type.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  /** בקשה של האזור האישי. headers: כותרות נוספות (X-Portal-Viewer וכו') */
  const portal = async (path, params, { token = PORTAL_TOKEN, post = false, headers = {} } = {}) => {
    const h = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(post ? { 'content-type': 'application/json' } : {}), ...headers };
    const res = post ? await fetch(`${base}/api/v1/portal/${path}`, { method: 'POST', headers: h, body: JSON.stringify(params) }) : await fetch(`${base}/api/v1/portal/${path}?${new URLSearchParams(params)}`, { headers: h });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, headers: res.headers, body: type.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  const post = (path, body, options = {}) => portal(path, body, { ...options, post: true });
  const adminId = (await db.query('SELECT id FROM users WHERE email = $1', [DEMO_USERS.admin.email])).rows[0].id;
  return { db, base, call, portal, post, adminId, close: async () => { server.close(); await db.close(); } };
}
const count = async (db, sql, params = []) => Number((await db.query(sql, params)).rows[0].n);

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

test('הממשק: רק המפתח של האזור האישי (B5), המבקש בכותרות (B6), שם קובץ עם סיומת (B33), טקסטים בעברית (B47), מה שכבוי לא נשלח (B8, B55), תאריך עברי אחד (B59)', async () => {
  const t = await setup();
  try {
    // B5: מפתח שנוצר במערכת, גם עם כל התחומים, לא קורא כרטיס, סיכום, מסמך או רשימת ילדים, ושום דבר לא נרשם בשמו
    const key = (await t.call('POST', '/api/integrations/clients/create', { name: 'בדיקה', scopes: ['students', 'documents', 'grades', 'attendance'] })).body.token;
    const before = await count(t.db, 'SELECT count(*)::int AS n FROM portal_activity');
    for (const [path, params] of [['card', { id: 's002', viewer: P1 }], ['report', { student: 's002', viewer: P1 }], ['family', { viewer: P1 }], ['document', { student: 's002', viewer: P1, id: 'x' }], ['photo', { student: 's002', viewer: P1 }]]) {
      assert.equal((await t.portal(path, params, { token: key })).status, 403, path);
    }
    assert.equal((await t.post('activity', { viewer: P1, action: 'login' }, { token: key })).status, 403);
    assert.equal(await count(t.db, 'SELECT count(*)::int AS n FROM portal_activity'), before, 'שום דבר לא נרשם ביומן בשם ההורה');
    assert.equal((await t.portal('student', { id: 's002', viewer: P1 }, { token: key })).status, 200, 'הנתיב של סבב 10 נשאר לגרסה אחת');
    // ובכיוון ההפוך: המפתח של האזור האישי לא פותח את שאר הממשק החיצוני (src/integration.mjs)
    assert.equal((await fetch(`${t.base}/api/v1/students`, { headers: { authorization: `Bearer ${PORTAL_TOKEN}` } })).status, 403);

    // B6: המבקש בכותרת (מקודד באחוזים), בלי כתובת מייל בכתובת הבקשה; הכותרת קודמת לכתובת
    const h = (viewer, role) => ({ 'x-portal-viewer': encodeURIComponent(viewer), ...(role ? { 'x-portal-role': role } : {}) });
    const byHeader = await t.portal('card', { id: 's002' }, { headers: h(P1) });
    assert.deepEqual([byHeader.status, byHeader.body.relation], [200, 'parent']);
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 }, { headers: h(P3) })).status, 404, 'הכותרת קובעת, לא הכתובת');
    const found = await t.portal('search', {}, { headers: { ...h('mashgiach@example.test', 'staff'), 'x-portal-q': encodeURIComponent('כהן') } });
    assert.equal(found.status, 200);
    assert.ok(found.body.students.length > 0 && found.body.students.every(s => /פרידמן|ארשינוב/.test(s.group)));
    assert.equal((await t.portal('login', {}, { headers: h(P1) })).body.role, 'family');
    assert.equal((await t.post('activity', { action: 'login', detail: { method: 'email' } }, { headers: h(P1) })).status, 200);
    assert.equal((await t.post('profile', { student: 's002', changes: { city: 'קראון הייטס' } }, { headers: h(P1) })).body.status, 'applied');

    // B33: הקובץ יורד עם הסיומת של הסוג שלו, פעם אחת
    assert.equal(downloadName('אישור רפואי', 'application/pdf'), 'אישור רפואי.pdf');
    assert.equal(downloadName('מכתב.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'מכתב.docx');
    assert.equal(downloadName('צילום.JPEG', 'image/jpeg'), 'צילום.JPEG');
    assert.equal(downloadName('', 'image/png'), 'מסמך.png');
    await t.db.query("INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain) VALUES ('doc-a', 's002', 'אישור רפואי', 'רפואי', 'external', 'application/pdf', $1, $2)", [PDF.length, PDF]);
    const file = await t.portal('document', { student: 's002', viewer: P1, id: 'doc-a', download: '1' });
    assert.equal(file.status, 200);
    assert.equal(decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(file.headers.get('content-disposition'))[1]), 'אישור רפואי.pdf');

    // B47: טווח תאריכים לא תקין: הסבר בעברית
    const bad = await t.portal('report', { student: 's002', viewer: P1, kind: 'custom', from: '2026-10-01', to: 'bad' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /טווח התאריכים/);

    // B59 d: תאריך המבחן באותו כתיב כמו בשאר הכרטיס ("ט׳ בחשוון")
    await t.db.query("INSERT INTO events (id, kind, title, on_date, created_by) VALUES ('e-1', 'exam', 'מבחן', '2026-11-10', $1)", [t.adminId]);
    await t.db.query("INSERT INTO event_invitees (event_id, student_id, grade) VALUES ('e-1', 's002', 90)");
    assert.match((await t.portal('card', { id: 's002', viewer: P1 })).body.grades.exams[0].hebrewDate, /^\S+ ב\S+ /);

    // B8: נוכחות כבויה: אין לשונית התראות (ושום סיכום לא נשלח, src/portal-notify.mjs)
    assert.ok((await t.portal('card', { id: 's002', viewer: P1 })).body.notifications);
    await t.call('POST', '/api/portal/settings', { settings: { show: { attendance: false } } });
    assert.equal((await t.portal('card', { id: 's002', viewer: P1 })).body.notifications, null);
    // B55 a: פרטים כבויים: בלי מצב התלמיד ובלי רשימת השדות לעריכה
    await t.call('POST', '/api/portal/settings', { settings: { show: { details: false } } });
    const off = (await t.portal('card', { id: 's002', viewer: P1 })).body;
    assert.equal(off.student.status, undefined);
    assert.equal(off.student.statusLabel, undefined);
    assert.deepEqual([off.edit.fields, off.edit.labels], [[], {}]);
  } finally { await t.close(); }
});

test('הודעות: קהל חובה ומוכר (B7), תצוגה פרטית (B12), שילובים (B81), תלמיד שנמחק (B82), כותב שאינו פעיל (B83), פעם אחת לכתובת (B84), רק מה שהוצג (B91), אורך (B93 c), קבלות (B93 d), היקף הכותב (B93 f)', async () => {
  const t = await setup();
  try {
    const save = (body, who = 'admin') => t.call('POST', '/api/portal/messages/save', body, who);
    const shown = async (viewer, id, session) => (await t.portal('card', { id, viewer, session })).body.messages;
    const rows = async () => count(t.db, 'SELECT count(*)::int AS n FROM portal_messages');
    // B7: בלי קהל, קהל לא מוכר או סוג לא מוכר: 400, ושום דבר לא נשמר (לא "כל המשפחות"). Task 4.4: a frequency is no longer a
    // choice, so one that is not known is ignored, not refused (round23-portal44-access)
    assert.equal((await save({ title: 'אישי', body: 'x' })).status, 400);
    assert.equal((await save({ title: 'אישי', body: 'x', audience: { kind: 'student', studentIds: ['s002'] } })).status, 400);
    assert.equal((await save({ title: 'אישי', body: 'x', audience: { kind: 'all' }, frequency: 'weekly', tone: 'loud' })).status, 400);
    assert.equal((await save({ title: 'אישי', body: 'x', audience: { kind: 'all' }, tone: 'loud' })).status, 400);
    assert.equal(await rows(), 0);
    const ok = await save({ title: 'לתלמיד אחד', body: 'x', audience: { kind: 'students', studentIds: ['s002'] } });
    assert.deepEqual([ok.status, ok.body.audienceText, ok.body.students], [200, 'תלמיד אחד שנבחר', 1], 'התשובה אומרת למי נשמרה ולכמה תלמידים');
    // המחבר: בלי קהל בהודעה חדשה נדחה עוד לפני הנתיב
    const mcp = portalMcpTools().find(x => x.name === 'portal_message_save');
    await assert.rejects(mcp.run({ title: 'x', body: 'y' }, { call: async () => ({}) }), e => e.status === 400);
    // B93 c: ארוך מדי נדחה, לא נחתך
    assert.equal((await save({ title: 'כ'.repeat(121), body: 'x', audience: { kind: 'all' } })).status, 400);
    assert.equal((await save({ title: 'x', body: 'ת'.repeat(2001), audience: { kind: 'all' } })).status, 400);
    // B81: {אחוז נוכחות} ושילוב לא מוכר נדחים; לכמה תלמידים חסר ערך
    assert.match((await save({ title: 'x', body: 'הנוכחות {אחוז נוכחות}', audience: { kind: 'all' } })).body.error, /אחוז נוכחות/);
    assert.equal((await save({ title: 'x', body: 'כיתה {כיתה}', audience: { kind: 'all' } })).status, 400);
    await t.db.query("UPDATE families SET mother_name = NULL WHERE id = 'fam-s002'");
    const pre = (await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'students', studentIds: ['s002', 's004'] }, text: 'שלום לגב׳ {שם האם}' })).body;
    assert.deepEqual(pre.missing.map(m => [m.placeholder, m.count]), [['{שם האם}', 1]]);

    // B12: תצוגה פרטית של משתמש אחר אינה קהל (לא השם שלה ולא כמה תלמידים); תצוגה משותפת כן
    const filter = { op: 'and', rules: [{ field: 'group', cmp: 'in', values: ['friedman'] }] };
    const privateView = (await t.db.query("INSERT INTO saved_views (user_id, screen, name, state, shared) VALUES ($1, 'students', 'רשימה פרטית', $2, false) RETURNING id", [t.adminId, { filter }])).rows[0].id;
    const sharedView = (await t.db.query("INSERT INTO saved_views (user_id, screen, name, state, shared) VALUES ($1, 'students', 'רשימה משותפת', $2, true) RETURNING id", [t.adminId, { filter }])).rows[0].id;
    const priv = await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'view', viewId: Number(privateView) } }, 'mashgiach');
    assert.equal(priv.status, 400);
    assert.ok(!JSON.stringify(priv.body).includes('רשימה פרטית'));
    assert.equal((await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'view', viewId: Number(sharedView) } }, 'mashgiach')).status, 200);

    // B82: תלמיד שנמחק מאז: העריכה עוברת, והוא מוסר מהרשימה ונספר
    const two = (await save({ title: 'לשניים', body: 'x', audience: { kind: 'students', studentIds: ['s002', 's005'] } })).body.id;
    await t.db.query("UPDATE students SET deleted_at = now() WHERE id = 's005'");
    const edited = await save({ id: two, title: 'לשניים (תוקן)', body: 'x', audience: { kind: 'students', studentIds: ['s002', 's005'] } });
    assert.deepEqual([edited.status, edited.body.dropped, edited.body.students], [200, 1, 1]);
    assert.equal((await save({ title: 'חדשה', body: 'x', audience: { kind: 'students', studentIds: ['s005'] } })).status, 400, 'בהודעה חדשה תלמיד שאינו קיים הוא שגיאה');

    // B84: הודעה בלי שם של תלמיד נספרת לפי הכתובת: אבא לשני בנים רואה אותה פעם אחת ונרשם פעם אחת
    // (task 4.4: every message waits for "הבנתי"; one "הבנתי" closes it in both sons' cards)
    await t.db.query("UPDATE students SET deleted_at = NULL WHERE id = 's005'");
    await t.db.query("UPDATE families SET father_email = $1 WHERE id = 'fam-s005'", [P1]);
    const general = (await save({ title: 'כללית', body: 'אסיפת הורים ביום שלישי', audience: { kind: 'all' } })).body.id;
    const named = (await save({ title: 'אישית', body: 'יישר כח ל{שם פרטי}', audience: { kind: 'all' } })).body.id;
    for (const id of ['s002', 's005']) {
      const ids = (await shown(P1, id, 'A')).map(m => m.id);
      assert.ok(ids.includes(general) && ids.includes(named));
      await t.post('messages/seen', { viewer: P1, student: id, ids, session: 'A' });
    }
    assert.ok((await shown(P1, 's005', 'B')).some(m => m.id === general), 'עד "הבנתי" היא מוצגת גם בחיבור הבא');
    assert.equal((await t.post('messages/seen', { viewer: P1, student: 's002', dismiss: general, session: 'B' })).status, 200);
    assert.ok(!(await shown(P1, 's005', 'C')).some(m => m.id === general), '"הבנתי" בכרטיס של בן אחד סוגר אותה גם בכרטיס של הבן השני');
    const receipts = id => t.call('GET', `/api/portal/messages/receipts?id=${id}`).then(r => r.body);
    assert.equal((await receipts(general)).seen.length, 1, 'שורה אחת להורה');
    assert.equal((await receipts(named)).seen.length, 2, 'הודעה עם שם התלמיד: שורה לכל בן');
    // שינוי בנוסח: "מי ראה" אומר מי ראה את הנוסח הקודם; "להציג שוב לכולם" מחזיר אותה
    await save({ id: general, title: 'כללית', body: 'אסיפת הורים ביום רביעי' });
    const r1 = await receipts(general);
    assert.ok(r1.message.contentChangedAt && r1.seen[0].beforeEdit);
    assert.deepEqual([r1.total, r1.more], [1, false], 'B93 d: המספר הכולל, ואם יש עוד');
    assert.equal((await t.call('POST', '/api/portal/messages/reshow', { id: general })).body.cleared, 1);
    assert.ok((await shown(P1, 's002', 'C')).some(m => m.id === general));
    assert.equal((await receipts(named)).exampleTitle.includes('{'), false, 'הכותרת של "מי ראה" כמו שההורה ראה אותה (B90)');

    // B91: אי אפשר לרשום "ראיתי" על הודעה שלא הוצגה למחובר, ואי אפשר לסגור אותה
    const other = (await save({ title: 'רק ל־s004', body: 'x', audience: { kind: 'students', studentIds: ['s004'] } })).body.id;
    await t.post('messages/seen', { viewer: P1, student: 's002', ids: [other], session: 'A' });
    assert.equal((await receipts(other)).seen.length, 0);
    assert.equal((await t.post('messages/seen', { viewer: P1, student: 's002', dismiss: other, session: 'A' })).status, 404);
    // תלמיד: הודעה לתלמיד בלבד נרשמת כשהוא ראה אותה (הקשר שלו עובר מהממשק)
    const forStudent = (await save({ title: 'לתלמידים', body: 'x', audience: { kind: 'students', studentIds: ['s002'] }, who: ['student'] })).body.id;
    assert.ok((await shown('9295551001', 's002', 'T')).some(m => m.id === forStudent));
    await t.post('messages/seen', { viewer: '9295551001', student: 's002', ids: [forStudent], session: 'T' });
    assert.equal((await receipts(forStudent)).seen.length, 1);

    // B93 f: מנהל שעורך הודעה של משגיח: הספירה בהיקף של המשגיח (s003 בקבוצת הבוגרים, מחוץ להיקף)
    const his = (await save({ title: 'מהמשגיח', body: 'x', audience: { kind: 'students', studentIds: ['s002'] } }, 'mashgiach')).body.id;
    const counted = (await t.call('POST', '/api/portal/messages/preview', { id: his, audience: { kind: 'students', studentIds: ['s002', 's003'] } })).body;
    assert.equal(counted.count, 1);
    assert.equal(counted.author, 'הרב משגיח לדוגמה');

    // B83: הכותב כבר אינו משתמש פעיל: ברשימה "לא מוצגת", ומנהל לוקח אליו את ההודעה
    const all = (await save({ title: 'לכל שלי', body: 'x', audience: { kind: 'all' } }, 'mashgiach')).body.id;
    await t.db.query("UPDATE users SET is_active = false WHERE id = 'u-mashgiach'");
    assert.equal((await t.call('GET', '/api/portal/messages')).body.messages.find(m => m.id === all).state, 'orphan');
    assert.ok(!(await shown(P1, 's002', 'D')).some(m => m.id === all));
    assert.equal((await t.call('POST', '/api/portal/messages/take', { id: all })).status, 200);
    assert.equal((await t.call('GET', '/api/portal/messages')).body.messages.find(m => m.id === all).state, 'live');
    assert.ok((await shown(P1, 's002', 'E')).some(m => m.id === all));
  } finally { await t.close(); }
});

test('הגדרות: ערך לא תקין נדחה ולא מוחלף (B87, B40), רשימת הפיילוט בהוספה והסרה (B16), ההגדרות החדשות, וואטסאפ כבוי, ופתיחה לא במחבר (B88)', async () => {
  const t = await setup();
  try {
    const set = settings => t.call('POST', '/api/portal/settings', { settings });
    const now = async () => (await t.call('GET', '/api/portal/overview')).body.settings;
    // B87: מחוץ לטווח, שעה לא תקינה, כתובת בלי https, הגדרה לא מוכרת, שורה שאינה כתובת: 400 עם הסבר, והערך הקודם נשאר
    assert.equal((await set({ notifications: { ratePerMinute: 30 } })).status, 200);
    const range = await set({ notifications: { ratePerMinute: 500 } });
    assert.equal(range.status, 400);
    assert.match(range.body.error, /בין 1 ל־60/);
    assert.equal((await now()).notifications.ratePerMinute, 30);
    assert.equal((await set({ notifications: { defaultTime: '7:30' } })).status, 400);
    assert.equal((await now()).notifications.defaultTime, '07:00');
    assert.equal((await set({ url: 'parents.school.example' })).status, 400);
    assert.equal((await set({ shoe: { attendance: false } })).status, 400);
    assert.equal((await set({ show: { attendence: false } })).status, 400);
    const pilot = await set({ pilot: [P1, 'not an address'] });
    assert.equal(pilot.status, 400);
    assert.match(pilot.body.error, /not an address/);
    // B40: התפקיד של איש קשר עד 60 תווים; טלפון שלא הובן נדחה ולא נמחק בשקט
    assert.equal((await set({ contacts: [{ name: 'הרב כהן', role: 'ת'.repeat(61) }] })).status, 400);
    assert.equal((await set({ contacts: [{ name: 'הרב כהן', role: 'משגיח', phone: 'abc' }] })).status, 400);
    assert.equal((await set({ contacts: [{ name: 'הרב כהן', role: 'משגיח', phone: '718-555-0123' }] })).status, 200);
    // ההגדרות החדשות של B19, עם ברירות המחדל
    const d = cleanPortalSettings({});
    assert.deepEqual([d.edit.notifyEmail, d.notifications.whatsapp], ['hanhala@school.example', true], 'וואטסאפ דלוק כברירת מחדל (R10)');
    assert.equal(PORTAL_DEFAULTS.notifications.whatsapp, true);
    // round 22: no requests for approval: their settings are gone, and a save of one is refused
    assert.equal((await set({ requests: { maxPerDay: 3 } })).status, 400);
    assert.equal((await set({ notifications: { requestUpdates: false } })).status, 400);
    assert.equal((await now()).requests, undefined);
    // round 21: fixed settings: another value is refused and the fixed one stays; the same value passes (a whole group sent back)
    const fixed = await set({ edit: { notifyEmail: 'Office@Example.test' } });
    assert.equal(fixed.status, 400);
    assert.match(fixed.body.error, /קבועה/);
    assert.equal((await now()).edit.notifyEmail, 'hanhala@school.example');
    assert.equal((await set({ show: { late: false, attendance: true } })).status, 200);
    // calc-line round: the removed switch "איחורים" is ignored in a save, whatever its value (not refused)
    assert.equal((await set({ show: { late: true } })).status, 200);
    for (const patch of [{ show: { notes: false } }, { show: { studentGrades: false } }, { login: { botFallback: true } }, { login: { staffCode: false } },
      { login: { extraContacts: false } }, { edit: { clearsWait: 'all' } }, { edit: { signinWaits: true } }, { notifications: { senderAccount: 'portal' } }]) {
      assert.equal((await set(patch)).status, 400, JSON.stringify(patch));
    }
    // round 21: who still enters when the portal is closed: a list like the pilot one
    assert.equal((await set({ closedAllow: [P1, 'not an address'] })).status, 400);
    assert.equal((await set({ closedAllow: [P1.toUpperCase()] })).status, 200);
    assert.deepEqual((await now()).closedAllow, [P1]);

    // B16: הוספה והסרה ברשימת הפיילוט בלי לשלוח (ובלי לדרוס) את כל הרשימה
    await set({ pilot: [P1, 'parent5@example.test'] });
    assert.equal((await set({ pilotAdd: [P3] })).status, 200);
    assert.deepEqual((await now()).pilot.sort(), [P1, P3, 'parent5@example.test'].sort());
    await set({ pilotRemove: [P1] });
    assert.deepEqual((await now()).pilot.sort(), [P3, 'parent5@example.test'].sort());
    assert.equal((await set({ pilotAdd: ['bad line'] })).status, 400);
    // העוזר: לא שולח את כל הרשימה (הוא לא רואה אותה), והכרטיס אומר כמה מוסיף וכמה נשארות
    const mod = portalModule({ db: t.db, cipher });
    const admin = await loadPrincipal(t.db, t.adminId);
    const cards = [];
    const ai = portalAiTools({ me: admin, propose: (kind, action, card) => { cards.push({ action, card }); return { proposed: true }; }, routes: mod.routes });
    const propose = ai.find(x => x.name === 'propose_portal_settings');
    await assert.rejects(propose.run({ settings: { pilot: [P1] }, summary: 'x' }), e => e.status === 400);
    await propose.run({ settings: { pilotAdd: [P1] }, summary: 'הוספת אבא לפיילוט' });
    assert.deepEqual(cards[0].card.fields[0], ['רשימת הפיילוט', 'מוסיף 1, מסיר 0, נשארות 3 כתובות']);
    assert.deepEqual(cards[0].action.body.settings, { pilotAdd: [P1] });
    assert.deepEqual((await now()).pilot.length, 2, 'הצעה בלבד: שום דבר לא נשמר');

    // B88: פתיחה וסגירה (ומי נכנס כשסגור) לא משתנות דרך המחבר, רק במסך או בעוזר באישור בכרטיס
    const tool = portalMcpTools().find(x => x.name === 'portal_settings_save');
    const api = { call: async () => { throw new Error('should not be called'); } };
    await assert.rejects(tool.run({ settings: { open: 'open' } }, api), e => e.status === 403);
    await assert.rejects(tool.run({ settings: { closedAllow: [P1] } }, api), e => e.status === 403);
  } finally { await t.close(); }
});

test('המסך: חסימה רק לחשבון של התיק ושחרור של תלמיד שנמחק (B93 a, b), יומן בעברית וחיפוש חלקי (B89), היקף ביומן (B93 g), אישור מול כרטיס שהשתנה (B14), היקף ברשימות (B92), קריאה בלבד (B85), מחיקה לצמיתות (B86)', async () => {
  const t = await setup();
  try {
    // B93 a: כתובת שאינה בתיק: 400 (ולא חסימה שלא עושה כלום)
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's002', viewer: 'typo@example.test', mode: 'access' })).status, 400);
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's002', viewer: P1, mode: 'edit' })).status, 200);
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's002', viewer: P1, mode: 'edit', blocked: false })).status, 200);
    // B93 b: חסימה של תלמיד שנמחק מאז אפשר לשחרר
    await t.call('POST', '/api/portal/blocks', { studentId: 's006', mode: 'access' });
    await t.db.query("UPDATE students SET deleted_at = now() WHERE id = 's006'");
    assert.ok((await t.call('GET', '/api/portal/blocks')).body.blocks.find(b => b.studentId === 's006').studentDeleted);
    assert.equal((await t.call('POST', '/api/portal/blocks', { studentId: 's006', mode: 'access', blocked: false })).status, 200);
    assert.ok(!(await t.call('GET', '/api/portal/blocks')).body.blocks.some(b => b.studentId === 's006'));

    // B89: חיפוש לפי חלק מהכתובת, ומשפט בעברית לכל שורה (עם שם המסמך)
    await t.post('activity', { viewer: P1, action: 'login', detail: { method: 'email' } });
    await t.post('activity', { viewer: P3, action: 'login', detail: { method: 'sms' } });
    await t.post('activity', { viewer: 'stranger@example.test', action: 'denied', detail: { reason: 'unknown' } });
    await t.db.query("INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain) VALUES ('doc-b', 's002', 'טופס הרשמה', 'אחר', 'external', 'application/pdf', $1, $2)", [PDF.length, PDF]);
    await t.portal('document', { student: 's002', viewer: P1, id: 'doc-b', download: '1' });
    const mine = (await t.call('GET', '/api/portal/activity?viewer=parent1')).body.rows;
    assert.ok(mine.length >= 2 && mine.every(r => r.viewer === P1), 'רק השורות של הכתובת שחלק ממנה הוקלד');
    assert.ok(mine.some(r => r.text === 'נכנס עם קוד במייל'));
    assert.ok(mine.some(r => r.text === 'הוריד את המסמך "טופס הרשמה"'));
    assert.equal((await t.call('GET', '/api/portal/activity?viewer=x')).status, 400);
    assert.ok((await t.call('GET', '/api/portal/activity')).body.rows.some(r => r.text === 'כניסה נדחתה: הכתובת אינה רשומה בכרטיס של אף תלמיד'));
    assert.ok(!('photo' in (await t.call('GET', '/api/portal/activity')).body.actions), 'בלי אפשרות סינון שאף שורה לא תתאים לה');
    // B93 g: מי שקיבל הרשאת יומן ויש לו היקף מוגבל רואה רק שורות של התלמידים שלו (ולא ניסיונות כניסה בלי תלמיד)
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-mashgiach', 'audit.view', true)");
    await t.post('activity', { viewer: P1, action: 'card', student: 's002' });
    await t.post('activity', { viewer: 'bogrim@example.test', action: 'denied', detail: { reason: 'unknown' } });
    const scoped = (await t.call('GET', '/api/portal/activity', null, 'mashgiach')).body.rows;
    assert.ok(scoped.length >= 1 && scoped.every(r => r.studentId), 'רק שורות עם תלמיד');
    assert.ok(!scoped.some(r => r.action === 'denied'));

    // B14: הפרט שונה בכרטיס מאז העריכה: לא נכתב, והמסך מקבל את שני הערכים; force מאשר בכל זאת.
    // round 21: the portal itself no longer makes waiting edits (only adding, at once); an edit imported from the old portal still waits
    assert.equal((await t.post('profile', { viewer: P1, student: 's002', changes: { fatherEmail: 'new-father@example.test' } })).body.rejected?.[0]?.field, 'fatherEmail', 'a filled field is not changed from the portal');
    await portalProfile({ db: t.db }).addLegacyEdit({ studentId: 's002', changes: { fatherEmail: 'new-father@example.test' } });
    await t.db.query("UPDATE families SET father_email = 'staff-fixed@example.test' WHERE id = 'fam-s002'");
    const id = (await t.call('GET', '/api/portal/edits?status=pending')).body.edits.find(e => e.studentId === 's002').id;
    const conflict = (await t.call('POST', '/api/portal/edits/decide', { id, decision: 'approve' })).body;
    assert.equal(conflict.conflict, true);
    assert.deepEqual(conflict.conflicts.map(c => [c.field, c.current, c.to]), [['fatherEmail', 'staff-fixed@example.test', 'new-father@example.test']]);
    assert.equal((await t.db.query("SELECT father_email FROM families WHERE id = 'fam-s002'")).rows[0].father_email, 'staff-fixed@example.test');
    assert.equal((await t.call('POST', '/api/portal/edits/decide', { id, decision: 'approve', force: true })).status, 200);
    assert.equal((await t.db.query("SELECT father_email FROM families WHERE id = 'fam-s002'")).rows[0].father_email, 'new-father@example.test');
    // B92: משגיח מקבל רק עריכות של התלמידים שבהיקף שלו, ויודע אם יש עוד (round 22: no requests for approval)
    await t.db.query("UPDATE families SET father_email = 'bogrim@example.test' WHERE id = 'fam-s003'");
    await t.call('POST', '/api/portal/settings', { settings: { login: { parentsOffGroups: [] } } });     // כאן צריך הורה של תלמיד מחוץ להיקף של המשגיח
    await portalProfile({ db: t.db }).addLegacyEdit({ studentId: 's003', changes: { city: 'צפת' } });
    const his = (await t.call('GET', '/api/portal/edits', null, 'mashgiach')).body;
    assert.ok(his.edits.length > 0 && !his.edits.some(e => e.studentId === 's003'));
    assert.equal(his.more, false);
    assert.ok((await t.call('GET', '/api/portal/edits')).body.edits.some(e => e.studentId === 's003'), 'למנהל: גם s003');

    // B85: משתמש "קריאה בלבד": "תצוגה כהורה" ותצוגה מקדימה של קהל מותרות; שאר הנתיבים רק עם ההרשאה המפורשת
    await t.db.query("INSERT INTO users (id, display_name, email, role, password_hash) VALUES ('u-ro', 'צופה', 'ro@example.test', 'readonly', $1)", [await hashPassword('ro-pass-1234')]);
    const ro = await loadPrincipal(t.db, 'u-ro');
    await checkReadOnly(t.db, ro, 'POST /api/portal/preview-link', {});
    await checkReadOnly(t.db, ro, 'POST /api/portal/messages/preview', {});
    await assert.rejects(checkReadOnly(t.db, ro, 'POST /api/portal/messages/save', {}), e => e.status === 403);
    await checkReadOnly(t.db, { ...ro, overrides: new Map([['messages.send', true]]) }, 'POST /api/portal/messages/save', {});
    await checkReadOnly(t.db, { ...ro, overrides: new Map([['students.edit', true]]) }, 'POST /api/portal/edits/decide', {});
    await assert.rejects(checkReadOnly(t.db, { ...ro, overrides: new Map([['messages.send', true]]) }, 'POST /api/portal/settings', {}), e => e.status === 403);

    // B86: מחיקה לצמיתות של תלמיד מוחקת גם את השורות שלו בטבלאות של האזור האישי
    const S = 's004';
    await t.post('activity', { viewer: P3, action: 'card', student: S });
    await portalProfile({ db: t.db }).addLegacyEdit({ studentId: S, changes: { city: 'לוד' } });
    await t.call('POST', '/api/portal/blocks', { studentId: S, mode: 'edit' });
    await t.post('subscription', { viewer: P3, student: S, frequency: 'weekly', sendTime: '20:00', weekday: 0, timezone: 'America/New_York' });
    const tables = ['portal_activity', 'portal_edits', 'portal_blocks', 'portal_subscriptions'];
    for (const table of tables) assert.ok(await count(t.db, `SELECT count(*)::int AS n FROM ${table} WHERE student_id = $1`, [S]) > 0, table);
    assert.equal((await t.call('POST', '/api/students/delete', { ids: [S] })).status, 200);
    const bin = (await t.db.query("SELECT id FROM recycle_bin WHERE kind = 'student' AND ref_id = $1", [S])).rows[0].id;
    assert.equal((await t.call('POST', '/api/bin/purge', { ids: [Number(bin)], confirm: true })).status, 200);
    for (const table of [...tables, 'portal_message_seen', 'portal_deliveries', 'portal_requests', 'portal_preview_tokens']) assert.equal(await count(t.db, `SELECT count(*)::int AS n FROM ${table} WHERE student_id = $1`, [S]), 0, table);
  } finally { await t.close(); }
});

// ===== סבב 3 של הצוות: ההחלטות של המנהל =====

test('החלטות המנהל, ההגדרות: סמס כבוי (Q4), קבוצות שההורים שלהן בחוץ (Q2), הערות ומסמכים לתלמיד (Q8, Q13), חשבון השולח (Q6)', async () => {
  const d = cleanPortalSettings({});
  // round 21: external notes always on, the sending account fixed (hanhala@)
  assert.deepEqual([d.login.sms, d.login.parentsOffGroups, d.show.notes, d.show.studentGrades, d.notifications.senderAccount],
    [false, [], true, true, '']);
  const t = await setup();
  try {
    const set = settings => t.call('POST', '/api/portal/settings', { settings });
    const now = async () => (await t.call('GET', '/api/portal/overview')).body;
    assert.equal((await set({ login: { parentsOffGroups: ['nope'] } })).status, 400, 'קבוצה שאינה קיימת');
    assert.equal((await set({ login: { parentsOffGroups: 'bogrim' } })).status, 400);
    assert.equal((await set({ login: { parentsOffGroups: ['bogrim'] } })).status, 200);
    const o = await now();
    assert.deepEqual(o.settings.login.parentsOffGroups, ['bogrim']);
    assert.ok(o.groups.some(g => g.id === 'bogrim' && g.name === 'בוגרי קבוצה'), 'המסך מקבל את רשימת הקבוצות למתגים');
    assert.equal((await set({ notifications: { senderAccount: 'portal' } })).status, 400, 'fixed: the summaries go out from hanhala@');
    assert.equal((await now()).settings.notifications.senderAccount, '');
    for (const k of ['late', 'notes', 'studentDocuments', 'studentGrades']) assert.ok(!o.labels.sections[k] && !o.labels.sectionHints[k], `no switch for ${k} any more`);
  } finally { await t.close(); }
});

test('Q8, Q13 (round 21): תלמיד רואה מסמכים וציונים כמו ההורים, והערות חיצוניות מוצגות תמיד, להורים, לתלמיד ולצוות', async () => {
  const t = await setup();
  try {
    const S = 'student3@example.test';                      // התלמיד s004, שנכנס בעצמו
    await t.db.query("INSERT INTO documents (id, student_id, title, category, visibility, mime, size_bytes, bytes_plain) VALUES ('doc-s', 's004', 'אישור רפואי', 'רפואי', 'external', 'application/pdf', $1, $2), ('doc-scan', 's004', 'מבחן סרוק', 'מבחן', 'external', 'application/pdf', $1, $2)", [PDF.length, PDF]);
    await t.db.query("INSERT INTO events (id, kind, title, on_date, created_by) VALUES ('e-s', 'exam', 'מבחן', '2026-11-10', $1)", [t.adminId]);
    await t.db.query("INSERT INTO event_invitees (event_id, student_id, grade, document_id) VALUES ('e-s', 's004', 88, 'doc-scan')");
    const card = async viewer => (await t.portal('card', { id: 's004', viewer })).body;
    const file = async (viewer, id) => (await t.portal('document', { student: 's004', viewer, id })).status;
    // ברירת המחדל (R11): מה שההורים רואים, התלמיד רואה גם
    let mine = await card(S);
    assert.equal(mine.relation, 'student');
    assert.ok(mine.documents.some(x => x.id === 'doc-s'));
    assert.equal(mine.grades.exams[0].grade, 88);
    assert.deepEqual([await file(S, 'doc-s'), await file(S, 'doc-scan')], [200, 200]);
    // round 21: no switches for what a student sees: trying to hide it is refused, and he keeps seeing it
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { studentDocuments: false } } })).status, 400);
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { studentGrades: false } } })).status, 400);
    mine = await card(S);
    assert.ok(mine.documents.some(x => x.id === 'doc-s') && mine.grades);
    const parent = await card(P3);
    assert.ok(parent.documents.some(x => x.id === 'doc-s') && parent.grades);

    // Q13: הערות חיצוניות
    await t.db.query("INSERT INTO student_notes (student_id, visibility, body_plain, author_id) VALUES ('s004', 'external', 'השבוע התקדם יפה בגמרא', $1), ('s004', 'external', '   ', $1)", [t.adminId]);
    await t.db.query("INSERT INTO student_notes (student_id, visibility, body_enc, author_id) VALUES ('s004', 'internal', $1, $2)", [cipher.encrypt('סוד פנימי'), t.adminId]);
    // round 21: always on (no switch); the internal ones never
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { show: { notes: false } } })).status, 400);
    const notes = (await card(P3)).notes;
    assert.deepEqual(notes.map(n => n.text), ['השבוע התקדם יפה בגמרא']);
    assert.match(notes[0].date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(notes[0].hebrewDate, /תשפ/);
    assert.ok(!JSON.stringify(await card(P3)).includes('סוד פנימי'));
    assert.deepEqual((await card(S)).notes.map(n => n.text), ['השבוע התקדם יפה בגמרא'], 'round 21: to the student as to the parents');
    assert.ok(!JSON.stringify(await card(S)).includes('סוד פנימי'));
    assert.equal((await t.portal('card', { id: 's004', viewer: 'admin@example.test', role: 'staff' })).body.notes.length, 1, 'איש צוות רואה כמו ההורים');
  } finally { await t.close(); }
});

test('Q2, Q4, Q11, Q15: הייבוא משאיר בחוץ את ההורים של "בוגרי קבוצה", בדיקת הטלפונים לפני סמס, ההודעות האוטומטיות הישנות כמושהות, ורשימת מעקב כקהל', async () => {
  const t = await setup();
  try {
    // R5: "בוגרי קבוצה" סגורה להורים כברירת מחדל, כל עוד לא נשמרו המתגים של "הורים לפי קבוצה" (בהדגמה: לפי השם); הייבוא לא צריך להוסיף
    assert.deepEqual((await t.call('GET', '/api/portal/overview')).body.settings.login.parentsOffGroups, ['bogrim']);
    assert.deepEqual((await t.call('GET', '/api/portal/legacy')).body.parentsOffGroups, [{ id: 'bogrim', name: 'בוגרי קבוצה', already: true }]);
    assert.deepEqual((await t.call('POST', '/api/portal/legacy/import-blocks', {})).body.parentsOffGroups, []);
    // ומי שפתח את הקבוצה במסך: הייבוא סוגר אותה שוב, כמו באזור האישי הישן (Q2)
    await t.call('POST', '/api/portal/settings', { settings: { login: { parentsOffGroups: [] } } });
    assert.deepEqual((await t.call('POST', '/api/portal/legacy/import-blocks', {})).body.parentsOffGroups, ['בוגרי קבוצה']);
    assert.deepEqual((await t.call('GET', '/api/portal/overview')).body.settings.login.parentsOffGroups, ['bogrim']);
    await t.db.query("UPDATE families SET father_email = 'bogrim-parent@example.test' WHERE id = 'fam-s003'");
    assert.equal((await t.portal('login', { viewer: 'bogrim-parent@example.test' })).body.role, null, 'ההורה של תלמיד בבוגרים לא נכנס');

    // Q4: טלפון של תלמיד שרשום גם אצל תלמיד אחר, או ששווה לטלפון של הורה
    const phone8 = (await t.db.query("SELECT phone FROM students WHERE id = 's008'")).rows[0].phone;
    await t.db.query("UPDATE students SET phone = (SELECT phone FROM students WHERE id = 's002') WHERE id = 's005'");
    await t.db.query("UPDATE families SET father_phone = $1 WHERE id = 'fam-s004'", [phone8]);
    const check = (await t.call('GET', '/api/portal/phone-check')).body;
    assert.ok(check.checked > 0);
    assert.deepEqual(check.shared.map(x => x.students.map(s => s.id).sort()), [['s002', 's005']]);
    assert.ok(check.parent.some(x => x.student.id === 's008' && x.of.id === 's004' && x.field === 'טלפון האב'));
    assert.equal((await t.call('GET', '/api/portal/phone-check', null, 'mashgiach')).status, 403);

    // Q11: שלוש ההודעות האוטומטיות של האזור האישי הישן, מושהות, בנוסח הישן, וקהל לפי הסינון המתקדם
    const made = (await t.call('POST', '/api/portal/messages/legacy-notices', {})).body;
    assert.deepEqual(made.notices.map(n => [n.key, n.created]), [['praise', true], ['phone', true], ['low', true]]);
    const list1 = (await t.call('GET', '/api/portal/messages')).body.messages;
    const by = title => list1.find(m => m.title === title);
    assert.ok(['כל הכבוד על שמירת הסדרים', 'עדכון מספר טלפון', 'הודעה מהנהלת הישיבה'].every(x => by(x)?.state === 'paused' && by(x).active === false));
    assert.match(by('כל הכבוד על שמירת הסדרים').body, /מקפיד היטב על שמירת הסדרים/);
    assert.match(by('הודעה מהנהלת הישיבה').body, /אחרי ה׳ טבת/);
    assert.equal(by('הודעה מהנהלת הישיבה').audience.kind, 'filter');
    const groupRule = by('הודעה מהנהלת הישיבה').audience.filter.rules.find(r => r.field === 'group');
    assert.ok(groupRule && !groupRule.values.includes('bogrim'), 'ההתראה רק לקבוצות הנוכחיות');
    assert.deepEqual(by('עדכון מספר טלפון').audience.filter.rules.map(r => r.field), ['hasPhone']);
    assert.ok(!(await t.portal('card', { id: 's002', viewer: P1, session: 'Z' })).body.messages.some(m => /שמירת הסדרים|מספר טלפון|הנהלת הישיבה/.test(m.title)), 'מושהות: אף הורה לא רואה');
    assert.deepEqual((await t.call('POST', '/api/portal/messages/legacy-notices', {})).body.notices.map(n => n.created), [false, false, false], 'פעם שנייה: לא נוצרות שוב');
    assert.equal((await t.call('POST', '/api/portal/messages/legacy-notices', {}, 'mashgiach')).status, 403);
    assert.ok(portalMcpTools().some(x => x.name === 'portal_legacy_notices' && x.write));

    // Q15: רשימת מעקב כקהל: רק רשימה שלי, שמשותפת איתי, או לכל מי שמנהל רשימות
    const listId = Number((await t.db.query("INSERT INTO tracking_lists (owner_id, title, created_by) VALUES ($1, 'מעקב חסידות בוקר', $1) RETURNING id", [t.adminId])).rows[0].id);
    await t.db.query("INSERT INTO tracking_members (list_id, student_id) VALUES ($1, 's002'), ($1, 's004')", [listId]);
    const saved = (await t.call('POST', '/api/portal/messages/save', { title: 'למעקב', body: 'שיחה עם המשגיח', audience: { kind: 'list', listId } })).body;
    assert.deepEqual([saved.audienceText, saved.students], ['רשימת מעקב: מעקב חסידות בוקר', 2]);
    assert.ok((await t.portal('card', { id: 's002', viewer: P1, session: 'L' })).body.messages.some(m => m.title === 'למעקב'));
    assert.ok(!(await t.portal('card', { id: 's008', viewer: 'parent7@example.test', session: 'L' })).body.messages.some(m => m.title === 'למעקב'));
    assert.equal((await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'list', listId } }, 'mashgiach')).status, 400, 'רשימה פרטית של משתמש אחר');
    await t.db.query("UPDATE tracking_lists SET shares = $2 WHERE id = $1", [listId, JSON.stringify([{ userId: 'u-mashgiach', edit: false }])]);
    assert.equal((await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'list', listId } }, 'mashgiach')).body.count, 2);
    await t.db.query('DELETE FROM tracking_members WHERE list_id = $1 AND student_id = $2', [listId, 's004']);
    assert.ok(!(await t.portal('card', { id: 's004', viewer: P3, session: 'L2' })).body.messages.some(m => m.title === 'למעקב'), 'מי שיצא מהרשימה כבר לא רואה');
    // R18: אין עוד שורה בסקירה על הודעה שכתב מישהו אחר
    assert.equal((await t.call('GET', '/api/portal/overview')).body.othersLive, undefined);
  } finally { await t.close(); }
});

// ===== סבב 4 של הצוות: התיקונים של המנהל. כל בחירה היא הגדרה במסך, ומה שהוא אמר הוא ברירת המחדל =====

test('סבב 4, ההגדרות: ברירות המחדל של המנהל, ובדיקה של כל ערך חדש', async () => {
  const d = cleanPortalSettings({});
  assert.deepEqual({ signinWaits: d.edit.signinWaits, allowShared: d.edit.allowShared, photo: d.edit.photo, clearsWait: d.edit.clearsWait },
    { signinWaits: false, allowShared: true, photo: 'auto', clearsWait: 'none' }, 'R1, R2; round 21: nothing waits, nothing is deleted');
  assert.deepEqual([d.login.suspended, d.login.parentsAllowedStudents, d.login.botFallback], [false, [], false], 'R4, R5; round 21: no way around the bot check');
  assert.deepEqual([d.show.publishHour, d.show.studentDocuments, d.show.studentGrades], [23, true, true], 'R7, R11');
  assert.equal(d.requests, undefined, 'R12; round 22: no requests for approval at all');
  const n = d.notifications;
  assert.deepEqual([n.enabled, n.defaultFrequency, n.defaultWeekday, n.defaultTime, n.ratePerMinute, n.copyToStudent, n.requireApproval, n.whatsapp, n.onlySignedIn, n.paper, n.studentToParents],
    [false, 'weekly', 0, '07:00', 20, true, true, true, true, 'a4', true], 'R9, R10');
  const t = await setup();
  try {
    const set = settings => t.call('POST', '/api/portal/settings', { settings });
    const now = async () => (await t.call('GET', '/api/portal/overview')).body.settings;
    for (const bad of [{ show: { publishHour: 24 } }, { show: { publishHour: '7.5' } }, { notifications: { ratePerMinute: 61 } }, { notifications: { ratePerMinute: 0 } },
      { edit: { clearsWait: 'all' } }, { notifications: { paper: 'a5' } }, { login: { parentsAllowedStudents: ['nope'] } }, { edit: { signinWaits: 'yes' } }, { login: { botFallback: true } }, { login: { suspended: true } }]) {
      assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
    }
    // task 4.4: login.suspended is no longer a choice (true is refused above; false passes and writes nothing)
    assert.equal((await set({ show: { publishHour: 22 }, notifications: { ratePerMinute: 40, paper: 'letter' }, login: { suspended: false } })).status, 200);
    const s = await now();
    assert.deepEqual([s.show.publishHour, s.notifications.ratePerMinute, s.notifications.paper, s.edit.clearsWait, s.login.suspended, s.login.botFallback], [22, 40, 'letter', 'none', undefined, false], 'login.suspended is no longer shown to the staff');
    const labels = (await t.call('GET', '/api/portal/overview')).body.labels;
    assert.deepEqual(Object.keys(labels.clearsWait), ['some', 'all', 'none']);
    assert.equal(labels.sectionHints.late, undefined, 'round 21: late is shown as presence, with no switch');
    assert.ok(!('publishHour' in labels.sections), 'שעת הפרסום היא שדה, לא מתג');
  } finally { await t.close(); }
});

test('סבב 4, R5: "בוגרי קבוצה" סגורה להורים כברירת מחדל, היתר להורים של תלמיד אחד מכרטיס התלמיד, והודעות לקבוצה סגורה מגיעות לתלמיד בלבד; R18 בלי שורה בסקירה', async () => {
  const t = await setup();
  try {
    await t.db.query("UPDATE families SET father_email = 'bogrim-parent@example.test' WHERE id = 'fam-s003'");
    await t.db.query("UPDATE students SET email = 'bogrim-student@example.test' WHERE id = 's003'");
    assert.deepEqual((await t.call('GET', '/api/portal/overview')).body.settings.login.parentsOffGroups, ['bogrim'], 'ברירת המחדל, לפני שנשמר משהו');
    assert.equal((await t.portal('login', { viewer: 'bogrim-parent@example.test' })).body.role, null);
    assert.equal((await t.portal('login', { viewer: 'bogrim-student@example.test' })).body.role, 'family', 'התלמיד עצמו נכנס');
    // הלוח בכרטיס התלמיד, וההיתר
    const panel = (await t.call('GET', '/api/portal/student?id=s003')).body;
    assert.deepEqual(panel.parentsOff, { group: 'בוגרי קבוצה', allowed: false });
    assert.equal((await t.call('GET', '/api/portal/student?id=s002')).body.parentsOff, null);
    assert.equal((await t.call('POST', '/api/portal/parents-allowed', { studentId: 's003', allowed: true }, 'mashgiach')).status, 403);
    assert.deepEqual((await t.call('POST', '/api/portal/parents-allowed', { studentId: 's003', allowed: true })).body, { ok: true, allowed: true });
    assert.equal((await t.call('GET', '/api/portal/student?id=s003')).body.parentsOff.allowed, true);
    assert.equal((await t.portal('login', { viewer: 'bogrim-parent@example.test' })).body.role, 'family', 'עם ההיתר, ההורה נכנס');
    // הודעה לכולם: התלמיד בקבוצה הסגורה רואה אותה, ההורה (גם עם ההיתר) לא
    const saved = (await t.call('POST', '/api/portal/messages/save', { title: 'לכל המשפחות', body: 'אסיפה', audience: { kind: 'students', studentIds: ['s002', 's003'] } })).body;
    assert.equal(saved.studentsOnly, 1, 'התשובה אומרת לכמה מהם רק התלמיד יראה');
    const shown = async (viewer, id) => (await t.portal('card', { id, viewer, session: 'S' })).body.messages.map(m => m.title);
    assert.ok((await shown('bogrim-student@example.test', 's003')).includes('לכל המשפחות'));
    assert.ok(!(await shown('bogrim-parent@example.test', 's003')).includes('לכל המשפחות'));
    assert.ok((await shown(P1, 's002')).includes('לכל המשפחות'));
    assert.equal((await t.call('POST', '/api/portal/messages/preview', { audience: { kind: 'students', studentIds: ['s003'] } })).body.studentsOnly, 1);
    // ביטול ההיתר
    await t.call('POST', '/api/portal/parents-allowed', { studentId: 's003', allowed: false });
    assert.equal((await t.portal('login', { viewer: 'bogrim-parent@example.test' })).body.role, null);
    // מי שפותח את הקבוצה במסך: ההורים נכנסים, וההודעות מגיעות גם אליהם
    await t.call('POST', '/api/portal/settings', { settings: { login: { parentsOffGroups: [] } } });
    assert.deepEqual((await t.call('GET', '/api/portal/overview')).body.settings.login.parentsOffGroups, [], 'אחרי שנשמר, ריק נשאר ריק');
    assert.ok((await shown('bogrim-parent@example.test', 's003')).includes('לכל המשפחות'));
    // R18
    await t.call('POST', '/api/portal/messages/save', { title: 'מהמשגיח לכולם', body: 'x', audience: { kind: 'all' } }, 'mashgiach');
    assert.equal((await t.call('GET', '/api/portal/overview')).body.othersLive, undefined);
  } finally { await t.close(); }
});

test('סבב 4, R9: השבוע שהוכן מחכה לאישור במסך: רואים אותו, פותחים סיכום, מאשרים או מבטלים', async () => {
  const t = await setup();
  try {
    assert.deepEqual((await t.call('GET', '/api/portal/notifications/batch')).body, { batch: null, requireApproval: true, enabled: true });
    assert.equal((await t.call('GET', '/api/portal/notifications/batch', null, 'mashgiach')).status, 403);
    // שבוע שהוכן (כמו שעבודת הרקע מכינה אותו): שתי שליחות שמחכות לאישור, של יום ראשון אחד
    for (const [student, viewer, channel] of [['s002', P1, 'email'], ['s004', P3, 'email']]) {
      await t.db.query("INSERT INTO portal_deliveries (student_id, viewer, channel, kind, status, period_from, period_to, batch) VALUES ($1, $2, $3, 'weekly', 'awaiting', '2026-11-08', '2026-11-14', '2026-11-15')", [student, viewer, channel]);
    }
    const b = (await t.call('GET', '/api/portal/notifications/batch')).body.batch;
    assert.deepEqual([b.id, b.status, b.total, b.emails], ['2026-11-15', 'waiting', 2, 2]);
    assert.ok(b.items.every(x => x.deliveryId && x.studentName));
    const pdf = await t.call('GET', `/api/portal/notifications/batch/pdf?id=${b.items[0].deliveryId}`);
    assert.ok([200, 404].includes(pdf.status), 'הסיכום עצמו (או 404 כשאין מה לסכם בהדגמה)');
    assert.equal((await t.call('POST', '/api/portal/notifications/batch/approve', { id: b.id }, 'mashgiach')).status, 403);
    assert.deepEqual((await t.call('POST', '/api/portal/notifications/batch/approve', { id: b.id })).body, { ok: true, queued: 2 });
    assert.equal((await t.call('GET', '/api/portal/notifications/batch')).body.batch.status, 'sending');
    // שבוע אחר, שמבוטל
    await t.db.query("INSERT INTO portal_deliveries (student_id, viewer, channel, kind, status, period_from, period_to, batch) VALUES ('s002', $1, 'email', 'weekly', 'awaiting', '2026-11-15', '2026-11-21', '2026-11-22')", [P1]);
    assert.equal((await t.call('GET', '/api/portal/notifications/batch')).body.batch.id, '2026-11-22');
    assert.deepEqual((await t.call('POST', '/api/portal/notifications/batch/cancel', { id: '2026-11-22' })).body, { ok: true, cancelled: 1 });
    assert.equal((await t.call('GET', '/api/portal/notifications/batch')).body.batch.status, 'cancelled');
  } finally { await t.close(); }
});

test('סבב 4, R19: מיילים וטלפונים נוספים, וטלפון של הורה בסמס: שתי הגדרות דלוקות כברירת מחדל, ובדיקת הטלפונים כוללת את הנוספים ואת של ההורים', async () => {
  const d = cleanPortalSettings({});
  assert.deepEqual([d.login.extraContacts, d.login.parentPhones], [true, true]);
  const t = await setup();
  try {
    // round 21: both fixed on
    assert.equal((await t.call('POST', '/api/portal/settings', { settings: { login: { extraContacts: false, parentPhones: false } } })).status, 400);
    const l = (await t.call('GET', '/api/portal/overview')).body.settings.login;
    assert.deepEqual([l.extraContacts, l.parentPhones], [true, true]);
    // הפלאפון הנוסף של s005 הוא הפלאפון של s002; והטלפון של האם של s004 הוא הפלאפון הנוסף של s008
    await t.db.query("UPDATE students SET phone_alt = (SELECT phone FROM students WHERE id = 's002') WHERE id = 's005'");
    await t.db.query("UPDATE students SET phone_alt = '+1 718 555 0144' WHERE id = 's008'");
    await t.db.query("UPDATE families SET mother_phone = '+17185550144' WHERE id = 'fam-s004'");
    const r = (await t.call('GET', '/api/portal/phone-check')).body;
    const pair = r.shared.find(x => x.students.some(s => s.id === 's005'));
    assert.deepEqual(pair.students.map(s => [s.id, s.field]).sort(), [['s002', 'פלאפון'], ['s005', 'פלאפון נוסף']]);
    assert.ok(r.parent.some(x => x.student.id === 's008' && x.studentField === 'פלאפון נוסף' && x.of.id === 's004' && x.field === 'טלפון האם'));
  } finally { await t.close(); }
});
