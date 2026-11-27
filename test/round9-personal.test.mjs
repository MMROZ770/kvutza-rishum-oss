// סבב 9, אישי: לוח בקרה אישי, תזכורות מכל מקום, משימות לצוות, התראות קבועות, דוח בוקר, תצוגות שמורות, וחיבור לעוזר ול־MCP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { personalAiTools } from '../src/personal-tools.mjs';
import { remindersModule, nextRun, deliverAt, nextRepeat, cleanSchedule } from '../src/reminders.mjs';
import { normalizeLayout, SYSTEM_LAYOUT } from '../public/dashboard-core.mjs';
import { localDate, weekdayOf, zonedTime } from '../src/schedule.mjs';

const cipher = internalCipher('91'.repeat(32));
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

async function app() {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 24 });
  // משגיח בלי הרשאה לקבוע ברירות מחדל לכולם
  await db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ('u-mash', 'משגיח (בדיקה)', 'mash@example.test', '+19295550111', 'mashgiach', $1)", [await hashPassword('demo-mash-pass')]);
  await db.query("UPDATE users SET phone = '+19295550100' WHERE id = 'u-admin'");
  const transports = demoTransports();
  const server = createApp({ db, demo: true, cipher, transports }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
    const text = await res.text(); let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  const users = { ...DEMO_USERS, mash: { email: 'mash@example.test', password: 'demo-mash-pass' } };
  const login = who => call('POST', '/api/login/password', { email: users[who].email, password: users[who].password }, who);
  const outside = async (method, path, { body, form, token } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  let rpcId = 0;
  const rpc = async (token, method, params) => (await outside('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).body;
  const connect = async who => {
    const client = (await outside('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [CALLBACK] } })).body;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const approve = await call('POST', '/api/oauth/approve', { client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' }, who);
    const code = new URL(approve.body.redirect).searchParams.get('code');
    return (await outside('POST', '/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: CALLBACK, code_verifier: verifier } })).body.access_token;
  };
  return { db, transports, call, login, rpc, connect, close: async () => { server.close(); await db.close(); } };
}

test('schedules: daily skips the days not chosen, weekly runs on Shabbat at 02:00 New York and is delivered on Sunday', () => {
  const friday = zonedTime('2026-11-20', '10:00');                    // יום שישי
  const daily = nextRun({ every: 'daily', time: '08:00' }, friday);     // ברירת מחדל: ראשון עד שישי, כלומר לא בשבת
  assert.equal(localDate(daily), '2026-11-22');
  assert.equal(weekdayOf(localDate(daily)), 0);
  const weekly = nextRun({ every: 'weekly', time: '07:30' }, friday);
  assert.equal(weekdayOf(localDate(weekly)), 6);
  assert.equal(weekly.toISOString(), zonedTime('2026-11-21', '02:00').toISOString());
  assert.equal(deliverAt({ every: 'weekly', time: '07:30' }, weekly).toISOString(), zonedTime('2026-11-22', '07:30').toISOString());
  assert.deepEqual(cleanSchedule({ every: 'daily', time: '25:00', days: [6, 6, 9] }), { every: 'daily', time: '08:00', days: [6] });
  // תזכורת חוזרת: אותה שעה מקומית, גם אחרי מעבר לשעון חורף
  const next = nextRepeat(zonedTime('2026-10-30', '09:00'), 'weekly', zonedTime('2026-11-02', '12:00'));
  assert.equal(next.toISOString(), zonedTime('2026-11-06', '09:00').toISOString());
});

test('reminders by WhatsApp: the approved reminder template when one is set, otherwise plain text; a failed channel is a fault, not a lost reminder', async () => {
  const db = await openMemoryDb();
  await seedDemo(db, { students: 6 });
  await db.query("UPDATE users SET phone = '+19295550100' WHERE id = 'u-admin'");
  const sent = [];
  let down = false;
  const wa = { sendText: async (to, text) => { if (down) throw new Error('down'); sent.push({ kind: 'text', to, text }); }, sendTemplate: async (to, name, lang, params) => { sent.push({ kind: 'template', to, name, params }); } };
  const mod = remindersModule({ db, transports: demoTransports(), whatsapp: () => wa });
  try {
    const me = await loadPrincipal(db, 'u-admin');
    const add = async title => { const { id } = await mod.save(me, { title, dueAt: new Date(Date.now() + 3_600_000).toISOString(), channels: ['whatsapp'] }); await db.query("UPDATE reminders SET due_at = now() - interval '1 minute' WHERE id = $1", [id]); return id; };
    await add('בדיקה בטקסט');
    await mod.fireDue();
    assert.deepEqual(sent.map(x => [x.kind, x.to]), [['text', '+19295550100']]);
    assert.match(sent[0].text, /בדיקה בטקסט/);
    await db.query(`INSERT INTO settings (key, value) VALUES ('wa_reminder_template', '{"name":"tizkoret","language":"he"}')`);
    await add('בדיקה בתבנית');
    await mod.fireDue();
    assert.equal(sent[1].kind, 'template');
    assert.equal(sent[1].name, 'tizkoret');
    assert.match(sent[1].params[1], /בדיקה בתבנית/);
    await db.query("DELETE FROM settings WHERE key = 'wa_reminder_template'");
    down = true;
    const id = await add('נכשל');
    await mod.fireDue();
    assert.ok((await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'reminder'")).rows[0].n >= 1);
    assert.ok((await mod.alertsFor(me)).items.some(x => x.id === id), 'still shown in the system');
  } finally { await db.close(); }
});

test('dashboard layout: the default stays as it was, cleaning is strict, and the personal layout, admin default and reset work', async () => {
  assert.equal(normalizeLayout({ widgets: [{ type: 'hero' }, { type: 'hero' }, { type: 'nope' }, { type: 'kpi', period: 'bad' }, { type: 'list' }] }).widgets.map(w => `${w.type}:${w.period ?? ''}`).join(','), 'hero:,kpi:today');
  const t = await app();
  try {
    await t.login('admin');
    let d = (await t.call('GET', '/api/dashboard')).body;
    assert.equal(d.personal.source, 'system');
    assert.deepEqual(d.personal.layout, normalizeLayout(SYSTEM_LAYOUT));
    for (const k of ['absentAllDay', 'cutoff', 'returned', 'progress', 'kpis', 'attention', 'studentCount']) assert.ok(k in d, k);
    // the three default tiles are computed exactly like the fixed ones
    assert.deepEqual(d.personal.widgets['kpi-today'].ratio, d.kpis.today.ratio);
    assert.deepEqual(d.personal.widgets['kpi-30'].denominator, d.kpis.month.denominator);
    const students = (await t.call('GET', '/api/students')).body.students;
    const g0 = students[0].groupId;
    const layout = { widgets: [{ type: 'kpi', id: 'k', period: 'lastweek', groups: [g0], title: 'שבוע שעבר בקבוצה' }, { type: 'attention', show: { streaks: true, faults: false }, streakMin: 2,
      rules: [{ title: 'הקבוצה הראשונה', filter: { op: 'and', rules: [{ field: 'group', values: [g0] }] } }] }, { type: 'list', id: 'l', title: 'בלי טלפון', filter: { op: 'and', rules: [{ field: 'hasPhone', value: false }] } }, { type: 'mine' }] };
    assert.equal((await t.call('POST', '/api/dashboard/layout', { layout })).status, 200);
    d = (await t.call('GET', '/api/dashboard')).body;
    assert.equal(d.personal.source, 'user');
    assert.deepEqual(d.personal.layout.widgets.map(w => w.type), ['kpi', 'attention', 'list', 'mine']);
    assert.equal(d.personal.widgets.attention.rules[0].count, students.filter(s => s.groupId === g0).length);
    assert.ok(Array.isArray(d.personal.widgets.attention.streaks));
    assert.ok('ratio' in d.personal.widgets.k && d.personal.widgets.k.from < d.personal.widgets.k.to);
    assert.equal(typeof d.personal.widgets.l.count, 'number');

    // admin default for everyone: the manager (no layout of his own) gets it; the mashgiach can't set one
    assert.equal((await t.call('POST', '/api/dashboard/layout', { layout: { widgets: [{ type: 'hero' }, { type: 'absent' }] }, asDefault: true })).status, 200);
    await t.login('manager');
    d = (await t.call('GET', '/api/dashboard', null, 'manager')).body;
    assert.equal(d.personal.source, 'admin');
    assert.deepEqual(d.personal.layout.widgets.map(w => w.type), ['hero', 'absent']);
    await t.login('mash');
    assert.equal((await t.call('POST', '/api/dashboard/layout', { layout, asDefault: true }, 'mash')).status, 403);
    // reset: back to the admin default; the admin clears the default: back to the system layout
    assert.equal((await t.call('POST', '/api/dashboard/layout', { reset: true })).body.source, 'admin');
    assert.equal((await t.call('POST', '/api/dashboard/layout', { reset: true, asDefault: true })).status, 200);
    assert.equal((await t.call('GET', '/api/dashboard')).body.personal.source, 'system');
    // a registrar has no dashboard
    await t.login('registrar');
    assert.equal((await t.call('POST', '/api/dashboard/layout', { layout }, 'registrar')).status, 403);
  } finally { await t.close(); }
});

test('reminders: free and on a student, fire once on every chosen channel with the content, repeat, snooze and done', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const sid = (await t.call('GET', '/api/students')).body.students[0].id;
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    assert.equal((await t.call('POST', '/api/reminders', { title: 'לבדוק', dueAt: new Date(Date.now() - 3_600_000).toISOString() })).status, 400);
    assert.equal((await t.call('POST', '/api/reminders', { title: '' , dueAt: soon })).status, 400);
    assert.equal((await t.call('POST', '/api/reminders', { title: 'x', dueAt: soon, channels: ['email'], targets: { email: ['not-an-email'] } })).status, 400);
    const free = (await t.call('POST', '/api/reminders', { title: 'להתקשר לרב', dueAt: soon, context: { type: 'free' } })).body.id;
    const onStudent = (await t.call('POST', '/api/reminders', { title: 'לדבר איתו על הנוכחות', note: 'אחרי שיחרית', dueAt: soon, channels: ['email', 'sms'], targets: { email: ['me@example.test'], sms: ['929-555-0123'] },
      context: { type: 'student', studentId: sid, label: 'תלמיד' } })).body.id;
    let list = (await t.call('GET', '/api/reminders')).body.items;
    assert.deepEqual(list.map(x => x.id).sort(), [free, onStudent].sort());
    assert.equal(list.find(x => x.id === onStudent).studentId, sid);
    assert.equal(list.find(x => x.id === onStudent).link, `/student/${sid}`);
    assert.equal((await t.call('GET', '/api/reminders/alerts')).body.count, 0);

    await t.db.query("UPDATE reminders SET due_at = now() - interval '1 minute' WHERE id = $1", [onStudent]);
    let alerts = (await t.call('GET', '/api/reminders/alerts')).body;
    assert.deepEqual(alerts.items.map(x => x.id), [onStudent]);
    const mail = t.transports.log.filter(m => m.channel === 'email' && /תזכורת/.test(m.subject));
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, 'me@example.test');
    assert.match(mail[0].text, /אחרי שיחרית/);
    assert.match(mail[0].text, /נוכחות מתחילת השנה|·/);
    assert.match(mail[0].text, new RegExp(`/student/${sid}`));
    assert.equal(t.transports.log.filter(m => m.channel === 'sms' && m.to === '+19295550123').length, 1);
    await t.call('GET', '/api/reminders/alerts');
    assert.equal(t.transports.log.filter(m => /תזכורת/.test(m.subject ?? m.text)).length, 2, 'fires once only');
    // snooze: back in an hour, then done
    assert.equal((await t.call('POST', '/api/reminders/snooze', { id: onStudent, minutes: 60 })).status, 200);
    assert.equal((await t.call('GET', '/api/reminders/alerts')).body.count, 0);
    assert.equal((await t.call('POST', '/api/reminders/done', { id: onStudent })).status, 200);
    assert.ok(!(await t.call('GET', '/api/reminders')).body.items.some(x => x.id === onStudent));

    // repeating reminder: fires, moves to the next day, "done" only acknowledges it
    const daily = (await t.call('POST', '/api/reminders', { title: 'סבב בפנימייה', dueAt: soon, repeat: 'daily' })).body.id;
    await t.db.query("UPDATE reminders SET due_at = now() - interval '2 minutes' WHERE id = $1", [daily]);
    assert.ok((await t.call('GET', '/api/reminders/alerts')).body.items.some(x => x.id === daily));
    const row = (await t.db.query('SELECT due_at, status FROM reminders WHERE id = $1', [daily])).rows[0];
    assert.ok(new Date(row.due_at) > new Date());
    assert.equal((await t.call('POST', '/api/reminders/done', { id: daily })).body.repeat, true);
    assert.equal((await t.db.query('SELECT status FROM reminders WHERE id = $1', [daily])).rows[0].status, 'open');
    assert.equal((await t.call('GET', '/api/reminders/alerts')).body.count, 0);
    // cancel stops it
    await t.call('POST', '/api/reminders/cancel', { id: daily });
    assert.equal((await t.db.query('SELECT status FROM reminders WHERE id = $1', [daily])).rows[0].status, 'cancelled');

    // a reminder on an SMS conversation carries the last messages of the conversation
    const conv = (await t.call('GET', '/api/sms/inbox')).body.conversations[0];
    const onSms = (await t.call('POST', '/api/reminders', { title: 'לענות לו', dueAt: soon, channels: ['email'], targets: { email: ['me@example.test'] },
      context: { type: 'sms', userId: conv.contact.id, phone: conv.contact.phone, label: 'שיחה' } })).body.id;
    assert.equal((await t.call('GET', '/api/reminders')).body.items.find(x => x.id === onSms).link, `/sms?tab=inbox&conv=${conv.contact.id}`);
    await t.db.query("UPDATE reminders SET due_at = now() - interval '1 minute' WHERE id = $1", [onSms]);
    await t.call('GET', '/api/reminders/alerts');
    const smsMail = t.transports.log.filter(m => m.channel === 'email' && /לענות לו/.test(m.subject)).at(-1);
    assert.ok(smsMail && smsMail.text.includes(conv.text.slice(0, 20)), 'the conversation is in the reminder');
    await t.call('POST', '/api/reminders/done', { id: onSms });

    // somebody else's reminder: not visible and not editable
    await t.login('manager');
    assert.equal((await t.call('POST', '/api/reminders/done', { id: free }, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/reminders', { id: free, title: 'שלי' }, 'manager')).status, 403);
    assert.equal((await t.call('GET', '/api/reminders', null, 'manager')).body.items.length, 0);

    // the old mail reminders appear in the same list
    await t.db.query("INSERT INTO mail_reminders (account, thread_id, subject, user_id, due_at) VALUES ('hanhala', 't1', 'שאלה מהורים', 'u-admin', now() + interval '1 day')");
    const legacy = (await t.call('GET', '/api/reminders')).body.items.find(x => x.legacy);
    assert.equal(legacy.title, 'שאלה מהורים');
    assert.match(legacy.link, /\/mail\?account=hanhala&label=ALL&thread=t1/);
    assert.equal((await t.call('POST', '/api/reminders/done', { id: legacy.id })).status, 200);
    assert.ok(!(await t.call('GET', '/api/reminders')).body.items.some(x => x.legacy));
  } finally { await t.close(); }
});

test('tasks: assigned to another staff member, who is told at once and may only change the status; the creator hears when it is done', async () => {
  const t = await app();
  try {
    await t.login('admin');
    await t.login('manager');
    const staff = (await t.call('GET', '/api/reminders/staff')).body.staff;
    assert.ok(staff.some(u => u.id === 'u-manager') && !staff.some(u => u.id === 'u-registrar'));
    assert.equal((await t.call('POST', '/api/reminders', { kind: 'task', title: 'x', assignee: 'u-registrar' })).status, 400);
    const sid = (await t.call('GET', '/api/students')).body.students[1].id;
    const id = (await t.call('POST', '/api/reminders', { kind: 'task', title: 'לבדוק את תיק התלמיד', note: 'לפני האסיפה', dueDate: localDate(new Date(Date.now() + 2 * 86_400_000)), allDay: true,
      assignee: 'u-manager', studentId: sid, channels: ['email'] })).body.id;
    // the manager: a notice right away (in the system and by email to his own address), and the task in his list
    const alerts = (await t.call('GET', '/api/reminders/alerts', null, 'manager')).body.items;
    assert.ok(alerts.some(x => x.kind === 'notice' && /משימה חדשה/.test(x.title)));
    assert.ok(t.transports.log.some(m => m.channel === 'email' && m.to === DEMO_USERS.manager.email && /משימה חדשה/.test(m.subject)));
    const mine = (await t.call('GET', '/api/reminders', null, 'manager')).body.items.find(x => x.id === id);
    assert.equal(mine.kind, 'task');
    assert.equal(mine.allDay, true);
    assert.equal(mine.createdByName, 'אדמין (הדגמה)');
    assert.equal((await t.call('POST', '/api/reminders', { id, title: 'שיניתי' }, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/reminders/cancel', { id }, 'manager')).status, 403);
    assert.equal((await t.call('POST', '/api/reminders/status', { id, status: 'doing' }, 'manager')).status, 200);
    // the admin sees it as a task he created, with its status
    assert.equal((await t.call('GET', '/api/reminders')).body.items.find(x => x.id === id).status, 'doing');
    assert.equal((await t.call('POST', '/api/reminders/done', { id }, 'manager')).status, 200);
    assert.ok((await t.call('GET', '/api/reminders/alerts')).body.items.some(x => x.kind === 'notice' && /בוצעה/.test(x.title)));
    // the notice closes once seen
    const n = (await t.call('GET', '/api/reminders/alerts')).body.items.find(x => x.kind === 'notice');
    await t.call('POST', '/api/reminders/seen', { ids: [n.id] });
    assert.equal((await t.call('GET', '/api/reminders/alerts')).body.count, 0);
    // calendar: tasks, approvals and vacations in a range
    const today = localDate();
    const cal = (await t.call('GET', `/api/reminders/calendar?from=${today}&to=${localDate(new Date(Date.now() + 5 * 86_400_000))}&done=1`)).body;
    assert.ok(cal.items.some(x => x.id === id));
    assert.ok(Array.isArray(cal.approvals) && Array.isArray(cal.vacations));
    assert.equal((await t.call('GET', '/api/reminders/calendar?from=2026-01-01&to=2026-12-31')).status, 400);
  } finally { await t.close(); }
});

test('alert rules and the morning report: by the advanced filter, only new students, run now, and the scheduled run', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const students = (await t.call('GET', '/api/students')).body.students;
    const g0 = students[0].groupId;
    const inGroup = students.filter(s => s.groupId === g0);
    assert.equal((await t.call('POST', '/api/reminders/rules', { kind: 'filter', title: 'x', filter: { op: 'and', rules: [] } })).status, 400);
    const rule = (await t.call('POST', '/api/reminders/rules', { kind: 'filter', title: 'הקבוצה הראשונה', filter: { op: 'and', rules: [{ field: 'group', values: [g0] }] },
      schedule: { every: 'weekly', time: '07:00' }, channels: ['sms'], options: { onlyNew: true } })).body;
    assert.equal(weekdayOf(localDate(new Date(rule.nextRunAt))), 6, 'weekly checks run on Shabbat');
    // run now: a notice with the matching students, sent by SMS to the user's own number
    assert.equal((await t.call('POST', '/api/reminders/rules/run', { id: rule.id })).status, 200);
    const notice = (await t.call('GET', '/api/reminders/alerts')).body.items.find(x => x.kind === 'notice');
    assert.match(notice.title, new RegExp(`${inGroup.length} תלמידים`));
    assert.ok(t.transports.log.some(m => m.channel === 'sms' && m.to === '+19295550100' && m.text.includes(notice.title)));
    // only new: a second scheduled run finds nobody new, and makes no notice
    const mod = remindersModule({ db: t.db, transports: t.transports });
    await t.db.query("UPDATE reminder_rules SET next_run_at = now() - interval '1 minute' WHERE id = $1", [rule.id]);
    const before = (await t.db.query("SELECT count(*)::int AS n FROM reminders WHERE kind = 'notice'")).rows[0].n;
    await mod.tick();
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM reminders WHERE kind = 'notice'")).rows[0].n, before);
    const after = (await t.db.query('SELECT next_run_at FROM reminder_rules WHERE id = $1', [rule.id])).rows[0].next_run_at;
    assert.ok(new Date(after) > new Date(), 'the next run is scheduled');

    // morning report: one per user, preview without sending
    const m1 = (await t.call('POST', '/api/reminders/rules', { kind: 'morning', schedule: { every: 'daily', time: '07:15' }, options: { sections: { reminders: false } } })).body.id;
    const m2 = (await t.call('POST', '/api/reminders/rules', { kind: 'morning', schedule: { every: 'daily', time: '07:30', days: [0, 1, 2, 3, 4] } })).body.id;
    assert.equal(m1, m2);
    const rules = (await t.call('GET', '/api/reminders/rules')).body.rules;
    assert.equal(rules.filter(r => r.kind === 'morning').length, 1);
    assert.deepEqual(rules.find(r => r.kind === 'morning').schedule, { every: 'daily', time: '07:30', days: [0, 1, 2, 3, 4] });
    await t.call('POST', '/api/reminders', { kind: 'task', title: 'משימה פתוחה לבדיקה' });
    const preview = (await t.call('GET', '/api/reminders/morning/preview')).body.text;
    assert.match(preview, /בוקר טוב/);
    assert.match(preview, /משימה פתוחה לבדיקה/);
    assert.match(preview, /אתמול/);
    assert.equal((await t.call('POST', '/api/reminders/rules/delete', { id: rule.id })).status, 200);
    assert.equal((await t.call('GET', '/api/reminders/rules')).body.rules.length, 1);
  } finally { await t.close(); }
});

test('saved views: per user, shared only by whoever may set defaults, with the students of the advanced filter', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const g0 = (await t.call('GET', '/api/students')).body.students[0].groupId;
    const filter = { op: 'and', rules: [{ field: 'group', values: [g0] }] };
    assert.equal((await t.call('POST', '/api/views', { screen: 'students', name: '' })).status, 400);
    assert.equal((await t.call('POST', '/api/views', { screen: 'Bad Screen', name: 'x' })).status, 400);
    const mineId = (await t.call('POST', '/api/views', { screen: 'students', name: 'הקבוצה שלי', state: { search: '?group=a&sort=pct', filter } })).body.id;
    const sharedId = (await t.call('POST', '/api/views', { screen: 'attendance', name: 'לכולם', state: { search: '?preset=week' }, shared: true })).body.id;
    let views = (await t.call('GET', '/api/views?screen=students')).body.views;
    assert.deepEqual(views.map(v => v.name), ['הקבוצה שלי']);
    assert.equal(views[0].link, '/students?group=a&sort=pct');
    const st = (await t.call('GET', `/api/views/students?id=${mineId}`)).body;
    assert.ok(st.count > 0 && st.students.length === st.count);
    await t.login('mash');
    views = (await t.call('GET', '/api/views', null, 'mash')).body.views;
    assert.deepEqual(views.map(v => v.name), ['לכולם']);
    assert.equal(views[0].canEdit, false);
    assert.equal((await t.call('POST', '/api/views', { screen: 'students', name: 'שלי', shared: true }, 'mash')).status, 403);
    assert.equal((await t.call('POST', '/api/views/delete', { id: sharedId }, 'mash')).status, 403);
    assert.equal((await t.call('GET', `/api/views/students?id=${mineId}`, null, 'mash')).status, 404);
    const own = (await t.call('POST', '/api/views', { screen: 'students', name: 'שלי' }, 'mash')).body.id;
    assert.equal((await t.call('POST', '/api/views/delete', { id: own }, 'mash')).status, 200);
    assert.equal((await t.call('POST', '/api/views', { id: mineId, name: 'גנבתי' }, 'mash')).status, 403);
  } finally { await t.close(); }
});

test('MCP and the assistant: reminders, tasks, alert rules and saved views, with the right hints and no forced confirmation', async () => {
  const t = await app();
  try {
    await t.login('admin');
    const token = await t.connect('admin');
    const { tools } = (await t.rpc(token, 'tools/list')).result;
    const by = new Map(tools.map(x => [x.name, x]));
    for (const n of ['reminders_list', 'staff_list', 'alert_rules_list', 'saved_views_list', 'saved_view_students']) assert.equal(by.get(n).annotations.readOnlyHint, true, n);
    for (const n of ['reminder_create', 'reminder_update', 'reminder_done', 'alert_rule_save', 'saved_view_save']) { assert.equal(by.get(n).annotations.readOnlyHint, false, n); assert.equal(by.get(n).annotations.destructiveHint, false, n); }
    for (const n of ['reminder_cancel', 'alert_rule_delete', 'saved_view_delete']) assert.equal(by.get(n).annotations.destructiveHint, true, n);
    for (const x of tools.filter(x => !x.annotations.readOnlyHint)) assert.ok(!(x.inputSchema.required ?? []).includes('confirm'), x.name);
    const callTool = async (name, args) => { const r = await t.rpc(token, 'tools/call', { name, arguments: args }); return { error: r.result.isError, data: r.result.structuredContent ?? JSON.parse(r.result.content[0].text) }; };
    const day = localDate(new Date(Date.now() + 3 * 86_400_000));
    const created = await callTool('reminder_create', { kind: 'task', title: 'משימה מ־Claude', date: day, assigneeId: 'u-manager' });
    assert.ok(!created.error, JSON.stringify(created.data));
    const listed = (await callTool('reminders_list', {})).data.items;
    assert.ok(listed.some(x => x.id === created.data.id && x.assignee === 'מנהל (הדגמה)'));
    assert.ok(!(await callTool('reminder_update', { id: created.data.id, title: 'משימה מעודכנת' })).error);
    assert.equal((await t.db.query('SELECT title FROM reminders WHERE id = $1', [created.data.id])).rows[0].title, 'משימה מעודכנת');
    assert.ok(!(await callTool('reminder_cancel', { id: String(created.data.id) })).error);
    const g0 = (await t.call('GET', '/api/students')).body.students[0].groupId;
    assert.ok(!(await callTool('alert_rule_save', { title: 'מהחיבור', filter: { op: 'and', rules: [{ field: 'group', values: [g0] }] }, every: 'daily', time: '08:00' })).error);
    const view = await callTool('saved_view_save', { name: 'תצוגה מהחיבור', filter: { op: 'and', rules: [{ field: 'group', values: [g0] }] } });
    assert.ok(!view.error);
    assert.ok((await callTool('saved_view_students', { id: view.data.id })).data.count > 0);
    assert.ok((await callTool('saved_views_list', {})).data.views.some(v => v.name === 'תצוגה מהחיבור' && v.url.endsWith('/students')));

    // the assistant: proposing a reminder shows a card (nothing saved), and the approved card goes through the same route, with the edited wording
    const me = await loadPrincipal(t.db, 'u-admin');
    const proposals = [];
    const sid = (await t.call('GET', '/api/students')).body.students[0].id;
    const ai = personalAiTools({ db: t.db, me, propose: async (kind, exec, card) => { proposals.push({ kind, exec, card }); return { waiting_for_user: true }; }, nameOf: async id => (id === sid ? 'התלמיד' : null) });
    const tool = name => ai.find(x => x.name === name);
    await assert.rejects(tool('propose_reminder').run({ title: 'בלי תאריך' }), /תאריך/);
    await assert.rejects(tool('propose_reminder').run({ kind: 'task', title: 'x', assignee: 'אין כזה' }), /לא נמצא/);
    const before = (await t.db.query('SELECT count(*)::int AS n FROM reminders')).rows[0].n;
    await tool('propose_reminder').run({ kind: 'task', title: 'לשוחח עם ההורים', date: day, time: '10:00', student_id: sid, assignee: 'מנהל', channels: ['email'] });
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM reminders')).rows[0].n, before);
    const p = proposals[0];
    assert.equal(p.kind, 'reminder');
    assert.equal(p.card.to, 'מנהל (הדגמה)');
    assert.ok(p.card.fields.some(([k, v]) => k === 'תלמיד' && v === 'התלמיד'));
    const saved = await t.call('POST', p.exec.route.split(' ')[1], { ...p.exec.body, text: 'לשוחח עם ההורים מחר' });
    assert.equal(saved.status, 200);
    const row = (await t.db.query('SELECT title, user_id, student_id FROM reminders WHERE id = $1', [saved.body.id])).rows[0];
    assert.deepEqual(row, { title: 'לשוחח עם ההורים מחר', user_id: 'u-manager', student_id: sid });
    assert.ok((await tool('my_reminders_tasks').run({})).items.some(x => x.id === saved.body.id));
    assert.ok((await tool('saved_views').run({})).views.some(v => v.name === 'תצוגה מהחיבור'));
  } finally { await t.close(); }
});
