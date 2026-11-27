// סבב 10 (שמות): זיהוי שמות, חברותות, ורישום נוכחות מרשימה בסמס / וואטסאפ / חיבורים.
// כל ההודעות יוצאות דרך לקוחות מדומים בלבד. השעון של השרת קבוע (יום חול לאחרונה), כדי שהסדר "הנוכחי" יהיה ידוע.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openMemoryDb } from '../src/db.mjs';
import { seedDemo, DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { zonedTime, addDays, localDate } from '../src/schedule.mjs';
import { matchName, parseNameList } from '../public/name-match.mjs';
import { commandOf, readHeader } from '../src/attendance-text.mjs';
import { hebrewParts, gematria } from '../public/hebrew.mjs';

const cipher = internalCipher('7b'.repeat(32));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = async (fn, what = 'condition', ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await sleep(40);
  }
};

// ===== זיהוי שמות =====
const S = [
  { id: 'a', last_name: 'כהן', first_name: 'מ"מ', first_name_full: 'מנחם מענדל' },
  { id: 'b', last_name: 'כהן', first_name: 'שמואל' },
  { id: 'c', last_name: 'לוי', first_name: 'יוסף יצחק' },
  { id: 'd', last_name: 'לוי', first_name: 'שניאור זלמן' },
  { id: 'e', last_name: 'פרידמן', first_name: 'יהודה לייב', first_name_en: 'Leib', last_name_en: 'Friedman' },
  { id: 'f', last_name: 'וייס', first_name: 'יצחק' },
  { id: 'g', last_name: 'גולדברג', first_name: 'מרדכי' },
  { id: 'h', last_name: 'שפירא', first_name: 'שלום דובער' },
  { id: 'i', last_name: 'רוזן', first_name: 'שלמה' },
  { id: 'k', last_name: 'לוי', first_name: 'לוי יצחק' },
  { id: 'm', name: 'קליין משה (הגדול)', lastName: 'קליין', firstName: 'משה', nickname: 'הגדול' },
  { id: 'n', name: 'קליין משה (הקטן)', lastName: 'קליין', firstName: 'משה', nickname: 'הקטן' },
];
const top = q => matchName(q, S, { limit: 3 })[0]?.studentId ?? null;

test('matcher: nicknames, initials, abbreviations, spelling, order, typos and English', () => {
  assert.equal(top('מענדי כהן'), 'a', 'nickname מענדי = מנחם מענדל');
  assert.equal(top('כהן מ"מ'), 'a', 'the display abbreviation itself');
  assert.equal(top('מ.מ. כהן'), 'a', 'abbreviation with dots');
  assert.equal(top('מ.כ'), 'a', 'initials with a dot (first + last)');
  assert.equal(top('כ.מ'), 'a', 'initials last-name first');
  assert.equal(top('מכ'), 'a', 'initials without a mark');
  assert.equal(top('שמ׳ כהן'), 'b', 'abbreviation with geresh: שמ׳ = שמואל');
  assert.equal(top('שמוליק כהן'), 'b');
  assert.equal(top('זלמן לוי'), 'd', 'זלמן is part of שניאור זלמן');
  assert.equal(top('לוי יוסי'), 'c', 'last name first, nickname יוסי');
  assert.equal(top('לייבי פרידמן'), 'e');
  assert.equal(top('איצי וייס'), 'f');
  assert.equal(top('מוטי גולדברג'), 'g');
  assert.equal(top('ברל שפירא'), 'h', 'ברל = דובער');
  assert.equal(top('שפירה שלום'), 'h', 'spelling: final ה / א');
  assert.equal(top('פרידמאן'), 'e', 'spelling: extra א');
  assert.equal(top('גולדבערג מרדכי'), 'g', 'Yiddish spelling with ע');
  assert.equal(top('גולדברד מרדכי'), 'g', 'a small typo');
  assert.equal(top('Leib Friedman'), 'e', 'English name');
  assert.equal(top('Mendy Cohen'), 'a', 'English nickname and transliteration');
  assert.equal(top('קליין משה הקטן'), 'n', 'a stored nickname tells two identical names apart');
  // the display name comes back, and the score is between 0 and 1, best first
  const r = matchName('כהן', S, { limit: 5 });
  assert.ok(r.length >= 2 && r.every(x => x.score > 0 && x.score <= 1 && typeof x.name === 'string'));
  assert.ok(r[0].score >= r[1].score);
  assert.equal(matchName('מענדי כהן', S)[0].name, 'כהן מ"מ');
  // typing in a dropdown: one or two letters already suggest names
  assert.ok(matchName('כ', S).some(x => x.studentId === 'a'));
});

test('matcher: a list with commas, lines, numbering and ו, with ambiguous and unknown names', () => {
  const r = parseNameList('נוכחים:\n1. מענדי כהן\n2) שמוליק כהן, יוסי לוי ולייבי פרידמן\nגולדברג מרדכי וייס יצחק\nלוי\nבלבלה', S);
  assert.deepEqual(r.matched.map(m => m.studentId).sort(), ['a', 'b', 'c', 'e', 'f', 'g']);
  assert.ok(r.matched.every(m => m.token && m.score >= 0.6));
  assert.equal(r.ambiguous.length, 1, 'לוי alone fits three students');
  assert.equal(r.ambiguous[0].token, 'לוי');
  assert.deepEqual(r.ambiguous[0].candidates.map(c => c.studentId).sort(), ['c', 'd', 'k']);
  assert.deepEqual(r.unknown, ['בלבלה']);
  // a last name that starts with ו is not split ("וייס"), the joining ו is ("ולוי")
  const w = parseNameList('וייס יצחק ושמוליק כהן', S);
  assert.deepEqual(w.matched.map(m => m.studentId).sort(), ['b', 'f']);
  // two students with the same name and nothing to tell them apart: ambiguous, never a guess
  const same = parseNameList('קליין משה', S);
  assert.equal(same.matched.length, 0);
  assert.equal(same.ambiguous[0].candidates.length, 2);
});

// ===== שרת לבדיקה =====
const PASSWORD = 'names-pass-12345';
const M = { id: 'u-mash', name: 'הרב משגיח', phone: '+12125550201', email: 'mash@example.test' };
const R = { id: 'u-registrar', phone: '+12125550202' };

/** יום חול אחרון (ראשון עד חמישי) שכבר עבר, כדי שכל הסדרים שלו מוגדרים */
function recentWeekday() {
  let d = addDays(localDate(), -1);
  while (![1, 2, 3, 4].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = addDays(d, -1);
  return d;
}

function fakeWhatsApp() {
  const sent = [];
  let n = 0;
  return { sent, configured: true, demo: true, hasSecret: true, verifyToken: 'verify', validSignature: () => true, markRead: async () => null,
    allTemplates: async () => [], templates: async () => [],
    sendText: async (to, text) => { sent.push({ to, text }); return { id: `wa-out-${++n}` }; },
    sendButtons: async (to, text) => { sent.push({ to, text }); return { id: `wa-out-${++n}` }; },
    sendTemplate: async (to, name) => { sent.push({ to, text: name }); return { id: `wa-out-${++n}` }; } };
}

async function setup() {
  const day = recentWeekday();
  const clock = { now: zonedTime(day, '15:00') };     // נגלה בוקר (11:30–14:15) הסתיים, נגלה אחה"צ עוד לא התחיל
  const db = await openMemoryDb();
  await seedDemo(db, { students: 30 });
  await db.query(`UPDATE students SET first_name = 'מ"מ', first_name_full = 'מנחם מענדל' WHERE id = 's001'`);
  await db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash, scope_all) VALUES ($1,$2,$3,$4,'mashgiach',$5,false)", [M.id, M.name, M.email, M.phone, await hashPassword(PASSWORD)]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman')", [M.id]);
  await db.query('UPDATE users SET phone = $2 WHERE id = $1', [R.id, R.phone]);
  const transports = demoTransports();
  const wa = fakeWhatsApp();
  const server = createApp({ db, demo: true, cipher, transports, whatsapp: wa, now: () => clock.now }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const call = async (method, path, body, who = 'admin') => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base, ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };
  await call('POST', '/api/login/password', { email: DEMO_USERS.admin.email, password: DEMO_USERS.admin.password }, 'admin');
  await call('POST', '/api/login/password', { email: M.email, password: PASSWORD }, M.id);
  await call('POST', '/api/login/password', { email: DEMO_USERS.registrar.email, password: DEMO_USERS.registrar.password }, R.id);
  const hook = new URL((await call('POST', '/api/evant/webhook/new', {})).body.url).pathname;
  let n = 0;
  const sms = async (phone, text) => {
    const id = ++n;
    const res = await fetch(base + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inboxID: id, userID: 900 + id, phone_number: phone, message: text, date: Math.floor(Date.now() / 1000) }) });
    assert.equal(res.status, 200);
    return id;
  };
  let w = 0;
  const waIn = async (phone, text) => {
    const from = phone.replace(/\D/g, '');
    const res = await fetch(`${base}/api/wa/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=test' },
      body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'x' } }], messages: [{ id: `wamid.n${++w}`, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }] }) });
    assert.equal(res.status, 200);
  };
  const smsTo = phone => transports.log.filter(m => m.channel === 'sms' && m.to === phone);
  const lastSms = async (phone, count) => (await waitFor(() => smsTo(phone).length >= count && smsTo(phone), `sms #${count} to ${phone}`))[count - 1].text;
  const mark = async (studentId, sederId, date) => (await db.query(`SELECT m.status, m.late_minutes, e.source, e.user_id FROM attendance_marks m JOIN attendance_events e ON e.id = m.event_id
    WHERE m.student_id = $1 AND m.seder_id = $2 AND m.on_date = $3`, [studentId, sederId, date])).rows[0] ?? null;
  const texts = async () => (await db.query('SELECT * FROM attendance_texts ORDER BY id')).rows;
  return { db, day, clock, base, call, sms, waIn, smsTo, lastSms, mark, texts, wa, transports, close: async () => { server.close(); await db.close(); } };
}

const hebDay = iso => { const p = hebrewParts(iso); return `${gematria(p.day)} ${p.month}`; };

// ===== חברותות =====
test('chavrutas: one record per pair, both sides see it, several per seder, labels, asymmetric case, history', async () => {
  const t = await setup();
  try {
    const save = (body, who = 'admin') => t.call('POST', '/api/chavrutas/save', body, who);
    const a = await save({ sederId: 'chb', studentId: 's001', partnerId: 's004', label: 'גירסא' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const b = await save({ sederId: 'chb', studentId: 's007', partnerId: 's001', label: 'גאולה ומשיח' });
    assert.equal(b.status, 200);
    // the same pair written from the other side: no second copy, only the label changes
    const again = await save({ sederId: 'chb', studentId: 's004', partnerId: 's001', label: 'גירסא בעיון' });
    assert.equal(again.body.existed, true);
    assert.equal(again.body.id, a.body.id);
    assert.equal((await t.db.query("SELECT count(*)::int AS n FROM chavrutas WHERE seder_id = 'chb' AND ended_at IS NULL")).rows[0].n, 2);
    // a label even when it is the only chavruta in the seder
    const single = await save({ sederId: 'nb', studentId: 's010', partnerId: 's013', label: 'גמרא' });
    assert.equal(single.status, 200);

    const of = async id => (await t.call('GET', `/api/chavrutas?student=${id}`)).body.pairs;
    const s001 = await of('s001');
    assert.equal(s001.filter(p => p.sederId === 'chb').length, 2, 's001 learns with two in the same seder');
    const s004 = await of('s004');
    assert.equal(s004.length, 1, 'his chavruta has only him in that seder');
    assert.equal(s004[0].label, 'גירסא בעיון');
    assert.deepEqual([s004[0].a, s004[0].b], ['s001', 's004']);
    assert.equal((await of('s013'))[0].label, 'גמרא');

    // validation
    assert.equal((await save({ sederId: 'chb', studentId: 's001', partnerId: 's001' })).status, 400);
    assert.equal((await save({ sederId: 'nope', studentId: 's001', partnerId: 's004' })).status, 400);
    assert.equal((await save({ sederId: 'chb', studentId: 's001', partnerId: 'nobody' })).status, 404);

    // editing the label in place; changing the partner closes the old pair and opens a new one
    assert.equal((await save({ id: single.body.id, sederId: 'nb', studentId: 's013', partnerId: 's010', label: 'תוספות' })).body.id, single.body.id);
    const moved = await save({ id: single.body.id, sederId: 'nb', studentId: 's010', partnerId: 's016', label: 'תוספות' });
    assert.notEqual(moved.body.id, single.body.id);
    assert.equal((await of('s013')).length, 0);
    assert.equal((await t.call('GET', '/api/chavrutas?student=s013&history=1')).body.pairs.length, 1, 'kept in history');

    // a student who left: the pair stays in history, hidden by default
    await t.db.query(`INSERT INTO student_status_periods (student_id, status, starts_on) VALUES ('s007', 'left', $1)`, [addDays(localDate(), -1)]);
    await sleep(1700);       // the server cache notices the change
    assert.equal((await of('s001')).filter(p => p.sederId === 'chb').length, 1);
    const hist = (await t.call('GET', '/api/chavrutas?student=s001&history=1')).body.pairs.find(p => p.b === 's007' || p.a === 's007');
    assert.ok(hist?.left);
    assert.equal((await save({ sederId: 'nb', studentId: 's007', partnerId: 's001' })).status, 400, 'no new pair with a student who left');

    // removal keeps history
    assert.equal((await t.call('POST', '/api/chavrutas/remove', { sederId: 'chb', studentId: 's004', partnerId: 's001' })).status, 200);
    assert.equal((await of('s004')).length, 0);
    assert.equal((await t.call('GET', '/api/chavrutas?student=s004&history=1')).body.pairs[0].ended != null, true);

    // scope: the mashgiach of friedman sees pairs with his students, not a pair of two arshinov students, and cannot change it
    const other = await save({ sederId: 'na', studentId: 's002', partnerId: 's005' });
    const mine = (await t.call('GET', '/api/chavrutas', null, M.id)).body;
    assert.ok(mine.pairs.some(p => p.id === moved.body.id));
    assert.ok(!mine.pairs.some(p => p.id === other.body.id));
    assert.equal((await t.call('POST', '/api/chavrutas/remove', { id: other.body.id }, M.id)).status, 403);
    // a registrar has no access to the chavrutas list
    assert.equal((await t.call('GET', '/api/chavrutas', null, R.id)).status, 403);
    // the partner can come from another group (people includes everyone who did not leave)
    assert.ok(mine.people.some(p => p.id === 's002' && !p.mine));
  } finally { await t.close(); }
});

// ===== רישום נוכחות בסמס =====
test('attendance by SMS: written first, confirmed with the names, unknown and out-of-scope reported, corrections by reply', async () => {
  const t = await setup();
  try {
    const d = t.day;
    // s001 כהן מ"מ, s004 גולדברג, s013 זילבר, s010 שוורץ, s022 לוי יוסף יצחק (friedman) · s023 פרידמן יוסף יצחק (arshinov)
    await t.sms(M.phone, `נוכחים נ״ב ${hebDay(d)}:\nמענדי כהן\nגולדברג מ.מ.\nיוסי לוי\nזילבר - איחור 10\nבלבלה\nפרידמן יוסי`);
    const reply = await t.lastSms(M.phone, 1);
    assert.match(reply, /נרשמו כנוכחים בנגלה בוקר/);
    assert.match(reply, /כהן מ"מ/);
    assert.match(reply, /גולדברג מנחם מענדל/);
    assert.match(reply, /לוי יוסף יצחק/);
    assert.match(reply, /באיחור: זילבר מנחם מענדל \(10 דק׳\)/);
    assert.match(reply, /לא זוהו: "בלבלה"/);
    assert.match(reply, /אינם בקבוצות שלך: פרידמן יוסף יצחק/);
    assert.match(reply, /"בלי" ושם, "גם" ושם, או "ביטול"/);
    for (const id of ['s001', 's004', 's022']) assert.deepEqual(await t.mark(id, 'nb', d), { status: 'present', late_minutes: null, source: 'sms', user_id: M.id }, id);
    assert.equal((await t.mark('s013', 'nb', d)).status, 'late');
    assert.equal((await t.mark('s013', 'nb', d)).late_minutes, 10);
    assert.equal(await t.mark('s023', 'nb', d), null, 'out of scope: not written');
    // the inbox shows the confirmation as the answer that was sent, and the bot did not answer
    const inbox = (await t.db.query("SELECT draft_state, draft_meta FROM sms_incoming WHERE phone = $1 ORDER BY id", [M.phone])).rows[0];
    assert.equal(inbox.draft_state, 'sent');
    assert.ok(inbox.draft_meta.attendanceText);
    // the marks log shows the source and the sender
    const log = (await t.call('GET', '/api/logs?type=marks')).body;
    const row = log.rows.find(x => x.studentId === 's001');
    assert.equal(row.source, 'sms');
    assert.equal(row.user, M.name);

    // "בלי": back to what it was before the list (nothing)
    await t.sms(M.phone, 'בלי יוסי לוי');
    assert.match(await t.lastSms(M.phone, 2), /הוסרו מהרשימה של נגלה בוקר.*לוי יוסף יצחק/);
    assert.equal((await t.mark('s022', 'nb', d)).status, 'cleared');
    // "גם": added to the same list (same seder and date, even without writing them)
    await t.sms(M.phone, 'גם שוורץ');
    assert.match(await t.lastSms(M.phone, 3), /נוספו לרשימה של נגלה בוקר.*שוורץ מנחם מענדל/);
    assert.equal((await t.mark('s010', 'nb', d)).status, 'present');
    // "ביטול": everything the list (and its additions) wrote goes back
    await t.sms(M.phone, 'ביטול');
    assert.match(await t.lastSms(M.phone, 4), /בוטלה\. 4 רישומים חזרו למה שהיה/);
    for (const id of ['s001', 's004', 's013', 's010']) assert.equal((await t.mark(id, 'nb', d)).status, 'cleared', id);
    const rows = await t.texts();
    assert.deepEqual(rows.map(r => r.kind), ['list', 'remove', 'add', 'cancel']);
    assert.equal(rows[0].status, 'cancelled');
    assert.ok(rows.slice(1).every(r => Number(r.parent_id) === Number(rows[0].id)));
    // a correction after the allowed time does not touch the old list
    await t.db.query("UPDATE attendance_texts SET created_at = created_at - interval '1 day'");
    await t.sms(M.phone, 'ביטול');
    await sleep(400);
    assert.equal((await t.texts()).length, 4, '"ביטול" without a recent list is left to the bot');
  } finally { await t.close(); }
});

test('attendance by SMS: only staff with the permission, questions go to the bot, registrar scope and window', async () => {
  const t = await setup();
  try {
    const d = t.day;
    // a question from the mashgiach is not a list
    await t.sms(M.phone, 'כמה נכחו היום בנגלה?');
    // a student's phone
    const student = (await t.db.query("SELECT phone FROM students WHERE id = 's004'")).rows[0].phone;
    await t.sms(student, 'כהן מנחם, גולדברג מנחם');
    // the registrar has no permission by default
    await t.sms(R.phone, 'נוכחים: כהן מנחם, גולדברג מנחם');
    await sleep(500);
    assert.equal((await t.texts()).length, 0);
    assert.equal(t.smsTo(R.phone).length, 0);

    // with the permission: his groups only (friedman, arshinov), and only inside the registration window
    // round 15: a registrar never gets this; a rav kita of the same groups, without fixing past sedarim, has the same scope and window
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'attendance.sms', true) ON CONFLICT (user_id, permission) DO UPDATE SET granted = true", [R.id]);
    assert.equal((await t.sms(R.phone, 'נוכחים: כהן מנחם'), await sleep(300), t.smsTo(R.phone).length), 0, 'a registrar: not even with the exception');
    await t.db.query("UPDATE users SET role = 'rav_kita' WHERE id = $1", [R.id]);
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'attendance.fix_past', false) ON CONFLICT (user_id, permission) DO UPDATE SET granted = false", [R.id]);
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'students.view_full', false) ON CONFLICT (user_id, permission) DO UPDATE SET granted = false", [R.id]);
    t.clock.now = zonedTime(d, '14:20');                 // נגלה בוקר הסתיים ב־14:15, החלון נסגר ב־14:25
    await t.sms(R.phone, 'נוכחים:\nכהן מנחם\nלוי מנחם\nפרידמן מנחם');
    const ok = await t.lastSms(R.phone, 1);
    assert.match(ok, /נרשמו כנוכחים בנגלה בוקר/);
    assert.match(ok, /כהן מ"מ/);
    assert.match(ok, /לוי מנחם מענדל/);
    // bogrim is not his group: the answer repeats what he typed, and does not give the student's full name (round 12)
    assert.match(ok, /לא נמצאו בקבוצות שלך: "פרידמן מנחם"/);
    assert.doesNotMatch(ok, /פרידמן מנחם מענדל/);
    assert.equal((await t.mark('s002', 'nb', d)).source, 'sms');
    t.clock.now = zonedTime(d, '16:00');                 // the window closed: a registrar cannot add any more
    await t.sms(R.phone, 'נוכחים נ״ב: גולדברג מנחם, שפירא מנחם');
    assert.match(await t.lastSms(R.phone, 2), /חלון הרישום נסגר ב־14:25: גולדברג מנחם מענדל, שפירא מנחם מענדל/);
    assert.equal(await t.mark('s004', 'nb', d), null);
    // the mashgiach may mark afterwards
    await t.sms(M.phone, 'נוכחים נ״ב: גולדברג מנחם, דהן מנחם');
    assert.match(await t.lastSms(M.phone, 1), /נרשמו כנוכחים בנגלה בוקר היום \(2\)/);
    // a plain list without "נוכחים" is recognised when it is clearly names
    t.clock.now = zonedTime(d, '19:10');                 // נגלה אחה"צ just ended
    await t.sms(M.phone, 'קליין מנחם, מזרחי מנחם, שפירא יוסי');
    assert.match(await t.lastSms(M.phone, 2), /נרשמו כנוכחים בנגלה אחה"צ היום \(3\)/);
    // the switch: a user who turned the feature off for himself goes to the bot
    await t.call('POST', '/api/prefs', { key: 'features', value: { attendance_text: false } }, M.id);
    await t.sms(M.phone, 'נוכחים: דהן מנחם');
    await sleep(400);
    assert.equal(t.smsTo(M.phone).length, 2);
  } finally { await t.close(); }
});

test('attendance by WhatsApp and from text (assistant / connectors): same parser, same confirmation', async () => {
  const t = await setup();
  try {
    const d = t.day;
    t.clock.now = zonedTime(d, '09:30');                  // חסידות בוקר (07:30–09:00) just ended
    await t.waIn(M.phone, 'נוכחים\nקליין, דהן, מזרחי');
    const msg = await waitFor(() => t.wa.sent.find(m => m.to === M.phone), 'whatsapp reply');
    assert.match(msg.text, /נרשמו כנוכחים בחסידות בוקר היום \(3\)/);
    assert.equal((await t.mark('s007', 'chb', d)).source, 'whatsapp');

    // the same parser through the route (preview first, then write)
    const preview = await t.call('POST', '/api/attendance/text', { text: 'זילבר מ"מ, ברגר יוסי, בלבלה', sederId: 'chb', date: d, dryRun: true }, M.id);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual(preview.body.marked.map(m => m.studentId).sort(), ['s013', 's028']);
    assert.deepEqual(preview.body.unknown, ['בלבלה']);
    assert.match(preview.body.reply, /יירשמו כנוכחים/);
    assert.equal(await t.mark('s013', 'chb', d), null, 'a preview writes nothing');
    const done = await t.call('POST', '/api/attendance/text', { studentIds: preview.body.marked.map(m => m.studentId), sederId: 'chb', date: d, channel: 'assistant' }, M.id);
    assert.equal(done.status, 200);
    assert.equal((await t.mark('s013', 'chb', d)).source, 'assistant');
    // the registrars screen log
    const log = (await t.call('GET', `/api/attendance/texts?from=${addDays(d, -1)}&to=${d}`)).body;
    assert.ok(log.texts.some(x => x.channel === 'whatsapp' && x.marked.length === 3));
    assert.ok(log.texts.some(x => x.channel === 'assistant'));

    // MCP: name match and attendance_from_text through the connector, with a personal key
    const key = (await t.call('POST', '/api/mcp/token', { name: 'test' }, 'admin')).body.token;
    const rpc = async (name, args) => {
      const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return (await r.json()).result;
    };
    const found = await rpc('name_match', { query: 'מענדי כהן' });
    assert.equal(found.structuredContent.candidates[0].studentId, 's001');
    const viaMcp = await rpc('attendance_from_text', { text: 'שוורץ מנחם', sederId: 'chb', date: d });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp));
    assert.equal((await t.mark('s010', 'chb', d)).source, 'connector');
    const pairs = await rpc('chavruta_save', { sederId: 'nb', studentId: 's001', partnerId: 's002', label: 'גירסא' });
    assert.equal(pairs.isError, false);
    const listed = await rpc('chavrutas_list', { studentId: 's002' });
    assert.equal(listed.structuredContent.chavrutas[0].partnerId, 's001');
    assert.equal(listed.structuredContent.chavrutas[0].label, 'גירסא');
  } finally { await t.close(); }
});

test('demo: a simulated inbound message takes the real path (attendance first, otherwise the bot)', async () => {
  const t = await setup();
  try {
    const d = t.day;
    t.clock.now = zonedTime(d, '09:30');
    const r = await t.call('POST', '/api/inbound/simulate', { phone: M.phone, channel: 'sms', text: 'נוכחים: קליין, דהן' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.via, 'attendance');
    assert.match(r.body.reply, /נרשמו כנוכחים בחסידות בוקר היום \(2\)/);
    // everyone already recorded: said in one line
    const again = await t.call('POST', '/api/inbound/simulate', { phone: M.phone, channel: 'whatsapp', text: 'נוכחים: קליין, דהן' });
    assert.match(again.body.reply, /כבר היו רשומים כנוכחים בחסידות בוקר היום: קליין מנחם מענדל, דהן מנחם מענדל/);
    // "גם ..." with no name in it, right after a list, is not a correction: the bot gets it
    const chat = await t.call('POST', '/api/inbound/simulate', { phone: M.phone, channel: 'sms', text: 'גם אני רציתי לשאול משהו' });
    assert.equal(chat.body.via, 'bot');
    // only in the demo, and only for the admin
    assert.equal((await t.call('POST', '/api/inbound/simulate', { phone: M.phone, text: 'נוכחים: קליין' }, M.id)).status, 403);
  } finally { await t.close(); }
});

test('attendance text: commands and header (seder, date, opening words)', () => {
  assert.deepEqual(commandOf('ביטול'), { kind: 'cancel', body: '' });
  assert.deepEqual(commandOf('בלי כהן מנחם'), { kind: 'remove', body: 'כהן מנחם' });
  assert.deepEqual(commandOf('גם: לוי יוסי'), { kind: 'add', body: 'לוי יוסי' });
  assert.equal(commandOf('גמליאל כהן').kind, 'list', 'a name that starts with גם is not "also"');
  const sedarim = [{ id: 'chb', name: 'חסידות בוקר', short_name: 'ח״ב' }, { id: 'nb', name: 'נגלה בוקר', short_name: 'נ״ב' }, { id: 'na', name: 'נגלה אחה"צ', short_name: 'נ״א' }];
  const today = localDate();
  const h = readHeader('נוכחים בח״ב אתמול:\nכהן מנחם', { sedarim, today });
  assert.deepEqual(h.sederIds, ['chb']);
  assert.equal(h.date, addDays(today, -1));
  assert.equal(h.trigger, true);
  assert.equal(h.rest, 'כהן מנחם');
  const g = readHeader('נגלה: כהן, לוי', { sedarim, today });
  assert.deepEqual(g.sederIds.sort(), ['na', 'nb'], 'נגלה alone fits both; the time decides');
  assert.equal(readHeader('נא לרשום את כהן', { sedarim, today }).sederIds, null, '"נא" is not נ״א');
  const heb = readHeader(`${hebDay(addDays(today, -3))} נ״ב כהן`, { sedarim, today });
  assert.equal(heb.date, addDays(today, -3));
});
