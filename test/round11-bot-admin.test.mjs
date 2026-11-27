// round 11, P7 of the staff channel and WP5 / WP6 of the students' inventory: fixed commands (help by topics x permissions, "?",
// what is waiting, the last action, permissions), managing the bot by SMS with the 3-digit code (and silence without settings.manage),
// the greeting and phrases, the daily audit with its report (fake clock, Shabbat, modes, recipients) and the retention of stored texts.
// End to end through the Evant webhook with the shared setup (test/bot-setup.mjs); the audit runs on its own clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupBot, toolUse, endTurn, codeOf, ADMIN_PHONE, MASHGIACH, cipher } from './bot-setup.mjs';
import { cleanBotConfig, ADMIN_COMMANDS, AUDIT_CHECKS, fillText } from '../public/bot-shared.mjs';
import { matchWords, nameForGreeting, permissionsAnswer, ADMIN_GUIDE, adminMcpTools } from '../src/staff-tools/admin.mjs';
import { botAudit, purgeBotTexts } from '../src/bot-audit.mjs';
import { botConfig } from '../src/bot-config.mjs';
import { botMcpTools, botAiTools } from '../src/bot-tools.mjs';
import { STAFF_RULES, staffToolMap } from '../src/bot-staff.mjs';
import { FEATURES } from '../src/features.mjs';
import { zonedTime } from '../src/schedule.mjs';

const STAFF = { enabled: true, live: true, shabbat: 'answer', quiet: { enabled: false }, limits: { burst: 100, perDay: 1000 } };
const configOf = async t => (await t.call('GET', '/api/bot/config')).body.config;

test('settings: the defaults are the old bot\'s (words, 08:00 e-mail, 48 hours = 2 days, phrases off, "הרב" and surname); bad values are cleaned', () => {
  const c = cleanBotConfig({});
  assert.deepEqual(c.admin.commands.help.words, ['עזרה', 'מה אפשר לעשות', 'help', 'מה אתה יכול לעשות']);
  assert.deepEqual(c.admin.commands.studentsOff.words.slice(0, 1), ['כבה תלמידים']);
  assert.ok(Object.values(c.admin.commands).every(x => x.enabled));
  assert.equal(c.admin.texts.noPending, 'אין טיוטה שממתינה לאישור.');
  assert.equal(c.admin.greetStyle, 'rav');
  assert.deepEqual(c.admin.greetMorning, { from: '05:00', to: '12:00' });
  assert.equal(c.admin.phrases.enabled, false);
  assert.equal(c.admin.phrases.preview[0], 'בשמחה, רק לוודא:');
  assert.deepEqual([c.audit.enabled, c.audit.time, c.audit.mode, c.audit.channels, c.audit.userIds, c.audit.recheckHours], [true, '08:00', 'daily', ['email'], [], 0]);
  assert.deepEqual(Object.keys(c.audit.checks), AUDIT_CHECKS.map(x => x[0]));
  assert.equal(c.audit.checks.silence, false, 'off by default');
  assert.equal(c.audit.limits.canaryHours, 26);
  assert.equal(c.audit.limits.stuckMinutes, 5);
  assert.match(c.audit.texts.subjectOk, /^בדיקת מערכת עוזר הישיבה — אין צורך בפעולה — \{תאריך\}$/);
  assert.equal(c.retention.days, 2);
  assert.ok(c.staff.topics.admin, 'the admin topic is on (only managers get it)');
  const bad = cleanBotConfig({ admin: { commands: { help: { enabled: 'x', words: ['  עזרה   נא ', '', 5] } }, greetStyle: 'x', greetMorning: { from: '25:00' } },
    audit: { time: '8', mode: 'x', channels: ['fax'], limits: { costDay: -3, lagMinutes: 30 }, recheckHours: 99 }, retention: { days: 3 } });
  assert.deepEqual(bad.admin.commands.help, { enabled: true, words: ['עזרה נא'] });
  assert.deepEqual([bad.admin.greetStyle, bad.admin.greetMorning.from], ['rav', '05:00']);
  assert.deepEqual([bad.audit.time, bad.audit.mode, bad.audit.channels, bad.audit.limits.costDay, bad.audit.limits.lagMinutes, bad.audit.recheckHours], ['08:00', 'daily', ['email'], 5, 30, 0]);
  assert.equal(bad.retention.days, 2);
  assert.equal(cleanBotConfig({ retention: { days: 0 } }).retention.days, 0, '0 = keep');
  assert.equal(fillText('{א} ו{ב} {לא_ידוע}', { א: 1, ב: 'x' }), '1 וx {לא_ידוע}');
  // two feature switches; the model's admin rules are one exported text, not part of STAFF_RULES
  assert.ok(FEATURES.some(f => f.key === 'bot_commands') && FEATURES.some(f => f.key === 'bot_audit'));
  assert.match(ADMIN_GUIDE, /propose_bot_channel/);
  assert.ok(!STAFF_RULES.includes('propose_bot_channel'));
  assert.deepEqual(staffToolMap().admin, ['bot_overview', 'propose_bot_access', 'propose_bot_channel', 'propose_bot_phone', 'staff_permissions', 'bot_audit_report']);
});

test('matching: exact words, punctuation at the end ignored, "?" alone, an argument after the word (glued after ל), never a prefix of a word', () => {
  const words = ADMIN_COMMANDS.find(c => c.id === 'block').words;
  assert.deepEqual(matchWords('עזרה?', ['עזרה']), { word: 'עזרה', rest: '' });
  assert.deepEqual(matchWords('  Help ! ', ['help']), { word: 'help', rest: '' });
  assert.equal(matchWords('עזרה בבקשה עם אישור', ['עזרה']), null, 'without arg: the whole text');
  assert.deepEqual(matchWords('??', ['?']), { word: '?', rest: '' });
  assert.equal(matchWords('?', ['עזרה']), null);
  assert.deepEqual(matchWords('חסום תלמיד 917-123-4567.', words, true), { word: 'חסום תלמיד', rest: '917-123-4567' });
  assert.deepEqual(matchWords('חסום כהן', words, true), { word: 'חסום', rest: 'כהן' });
  assert.equal(matchWords('חסומים בבוט', words, true), null, '"חסום" is not a prefix of "חסומים"');
  assert.deepEqual(matchWords('פתח גישה לכהן משה', ['פתח גישה ל'], true), { word: 'פתח גישה ל', rest: 'כהן משה' });
  assert.deepEqual(matchWords('חסום', words, true), { word: 'חסום', rest: '' }, 'no argument: the command answers what is missing');
});

test('greeting: "בוקר טוב הרב" and surname as the old bot (a rabbi by name or role), the name in the card otherwise; the words are settings', () => {
  assert.equal(nameForGreeting('rav', { name: 'הרב משה פרידמן', role: 'manager' }), 'הרב פרידמן');
  assert.equal(nameForGreeting('rav', { name: 'יוסף קליין', role: 'mashgiach' }), 'הרב קליין');
  assert.equal(nameForGreeting('rav', { name: 'מנהל המערכת', role: 'admin' }), 'מנהל המערכת');
  assert.equal(nameForGreeting('name', { name: 'יוסף קליין', role: 'mashgiach' }), 'יוסף קליין');
});

test('help: built by code from the enabled topics x the sender\'s permissions, no model call; "?" and the texts and words come from the settings', async () => {
  const t = await setupBot();
  try {
    await t.db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ('u-ro', 'צופה', 'ro@example.test', '+12125550166', 'readonly', 'x')");
    await t.config({ staff: STAFF });
    const n = t.calls.length;
    let row = await t.sms(ADMIN_PHONE, 'עזרה');
    assert.equal(row.outcome, 'command');
    assert.equal(row.reason, 'admin.help');
    const admin = t.lastTo(ADMIN_PHONE);
    assert.match(admin, /אפשר לכתוב בשפה חופשית\. מה זמין לך כאן:/);
    assert.match(admin, /- מתן אישורים: /);
    assert.match(admin, /- ניהול הבוט והרשאות: לניהול הבוט: כתוב ״ניהול הבוט״\./);
    assert.match(admin, /לפני כל שליחה או עדכון אשלח את הפרטים עם קוד בן 3 ספרות/);
    assert.match(admin, /כשממתינה לך הצעה אחת, אפשר לענות גם "כן" או "לא"\./);
    assert.match(admin, /פקודות: "\?" · "מה ממתין לאישור" · "בדוק מצב" · "מה ההרשאות שלי" · "איזה הרשאות יש ל" ושם/);
    assert.ok(!/- תיבת המייל/.test(admin), 'mail topic is off by default');
    // a mashgiach: no admin topic (no settings.manage); he adds registrars, so the permissions command is his too
    row = await t.sms(MASHGIACH.phone, 'מה אפשר לעשות?');
    const ma = t.lastTo(MASHGIACH.phone);
    assert.match(ma, /- מתן אישורים/);
    assert.ok(!/ניהול הבוט/.test(ma), ma);
    // read-only: only notes may be written (the read-only policy), so: no approvals, fixes or messages
    row = await t.sms('+12125550166', 'עזרה');
    let ro = t.lastTo('+12125550166');
    assert.match(ro, /- תלמידים ונוכחות/);
    assert.match(ro, /- הערות בתיק/);
    assert.ok(!/- מתן אישורים|- תיקון רישום|- הודעות לתלמידים/.test(ro), ro);
    // without notes either: nothing to write, so the read-only line instead of the code rules
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ('u-ro', 'notes.add', false)");
    row = await t.sms('+12125550166', 'עזרה');
    ro = t.lastTo('+12125550166');
    assert.ok(!/- הערות בתיק/.test(ro), ro);
    assert.match(ro, /הגישה היא לקריאה בלבד/);
    assert.equal(t.calls.length, n, 'no model call');
    // a topic switched off disappears; texts, topic lines and words are settings
    await t.config({ staff: { topics: { approvals: false } }, admin: { texts: { helpIntro: 'מה יש כאן:', helpYes: '-' }, topicHelp: { students: 'שאלות על נוכחות.' }, commands: { help: { words: ['תפריט'] } } } });
    row = await t.sms(ADMIN_PHONE, 'עזרה');
    assert.notEqual(row.outcome, 'command', 'the old word is no longer a command');
    row = await t.sms(ADMIN_PHONE, 'תפריט');
    const custom = t.lastTo(ADMIN_PHONE);
    assert.equal(row.outcome, 'command');
    assert.match(custom, /^מה יש כאן:\n- תלמידים ונוכחות: שאלות על נוכחות\./);
    assert.ok(!/מתן אישורים/.test(custom) && !/אפשר לענות גם "כן"/.test(custom), '"-" leaves the line out');
    // the command switched off: goes on to the model
    await t.config({ admin: { commands: { help: { enabled: false } } } });
    t.out.staff = [endTurn('IGNORE')];
    row = await t.sms(ADMIN_PHONE, 'תפריט');
    assert.equal(row.outcome, 'ignored');
    // the feature switch turns every fixed command off
    await t.config({ admin: { commands: { help: { enabled: true } } } });
    await t.call('POST', '/api/features', { key: 'bot_commands', enabled: false });
    t.out.staff = [endTurn('IGNORE')];
    row = await t.sms(ADMIN_PHONE, 'תפריט');
    assert.equal(row.outcome, 'ignored');
    await t.call('POST', '/api/features', { key: 'bot_commands', enabled: true });
    // the simulator answers the same, and changes nothing
    const sim = await t.call('POST', '/api/bot/simulate', { userId: MASHGIACH.id, text: 'תפריט' });
    assert.equal(sim.body.outcome, 'command');
    assert.match(sim.body.reply, /^מה יש כאן:/);
  } finally { await t.close(); }
});

test('"?" and "מה ממתין": with no proposal the old texts; with one, the code question again, and a bare "כן" confirms it; "בדוק מצב" tells what happened', async () => {
  const t = await setupBot();
  try {
    const [a] = t.students;
    await t.config({ staff: STAFF });
    let row = await t.sms(MASHGIACH.phone, '?');
    assert.equal(row.outcome, 'command');
    assert.equal(t.lastTo(MASHGIACH.phone), 'אפשר לכתוב כאן את השאלה ואבדוק.');
    await t.sms(MASHGIACH.phone, 'מה ממתין לאישור');
    assert.equal(t.lastTo(MASHGIACH.phone), 'אין טיוטה שממתינה לאישור.');
    await t.sms(MASHGIACH.phone, 'בדוק מצב');
    assert.equal(t.lastTo(MASHGIACH.phone), 'אין פעולה קודמת לבדיקה.');
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'הערה מהבוט' }), endTurn('מכין.')];
    row = await t.sms(MASHGIACH.phone, 'תוסיף הערה');
    assert.equal(row.outcome, 'proposal');
    const code = codeOf(t.lastTo(MASHGIACH.phone));
    row = await t.sms(MASHGIACH.phone, '?');
    assert.equal(row.outcome, 'proposal', 'shown again');
    assert.equal(codeOf(t.lastTo(MASHGIACH.phone)), code);
    await t.sms(MASHGIACH.phone, 'בדוק מצב');
    assert.match(t.lastTo(MASHGIACH.phone), new RegExp(`^הפעולה האחרונה \\(${code}\\): הוספת הערה.*ממתינה לקוד ${code} עד \\d\\d:\\d\\d\\.$`));
    await t.sms(MASHGIACH.phone, '?');
    row = await t.sms(MASHGIACH.phone, 'כן');
    assert.equal(row.outcome, 'decided');
    assert.match(t.lastTo(MASHGIACH.phone), /^בוצע: הוספת הערה/);
    await t.sms(MASHGIACH.phone, 'בדוק מצב');
    assert.match(t.lastTo(MASHGIACH.phone), new RegExp(`^הפעולה האחרונה \\(${code}\\): .*בוצעה .+\\.$`));
    // round 22: no students' requests wait for anyone (an old open one from before is not mentioned)
    await t.db.query("INSERT INTO bot_requests (origin, channel, student_id, action, summary, code, recipients, expires_at) VALUES ('student', 'sms', $1, '{\"type\":\"note\"}', 'בקשה', '777', $2, now() + interval '1 day')", [a.id, [MASHGIACH.id]]);
    await t.sms(MASHGIACH.phone, 'מה ממתין');
    assert.equal(t.lastTo(MASHGIACH.phone), 'אין טיוטה שממתינה לאישור.');
  } finally { await t.close(); }
});

test('managing by SMS: switch a channel, block and unblock a student or a phone, open access: every change only after the code; without settings.manage: silence and nothing changes', async () => {
  const t = await setupBot();
  try {
    const [a, b] = t.students;
    const nameA = `${a.last_name} ${a.first_name}`;
    await t.config({ staff: STAFF, students: { enabled: true } });
    // a mashgiach (no settings.manage): no answer at all, no change, no model call
    const n = t.calls.length;
    let row = await t.sms(MASHGIACH.phone, 'כבה תלמידים');
    assert.deepEqual([row.outcome, row.reason], ['ignored', 'not-permitted']);
    assert.equal(t.smsTo(MASHGIACH.phone).length, 0);
    row = await t.sms(MASHGIACH.phone, `חסום תלמיד ${nameA}`);
    assert.equal(row.outcome, 'ignored');
    assert.equal(t.calls.length, n);
    assert.equal((await configOf(t)).students.enabled, true);

    // switch off by code
    row = await t.sms(ADMIN_PHONE, 'כבה תלמידים');
    assert.equal(row.outcome, 'proposal');
    let msg = t.lastTo(ADMIN_PHONE);
    assert.match(msg, /^לבצע: כיבוי ערוץ התלמידים – ערוץ התלמידים \(עכשיו: פעיל ובבדיקה; אחרי: כבוי\)\?/);
    assert.equal((await configOf(t)).students.enabled, true, 'nothing before the code');
    await t.sms(ADMIN_PHONE, codeOf(msg));
    assert.match(t.lastTo(ADMIN_PHONE), /^בוצע: כיבוי ערוץ התלמידים/);
    assert.equal((await configOf(t)).students.enabled, false);
    await t.sms(ADMIN_PHONE, 'כבה תלמידים');
    assert.equal(t.lastTo(ADMIN_PHONE), 'ערוץ התלמידים כבר כבוי.');
    // to the air, with a bare "כן" (one open proposal, the bot's last word)
    await t.sms(ADMIN_PHONE, 'תלמידים לאוויר');
    await t.sms(ADMIN_PHONE, 'כן');
    assert.equal((await configOf(t)).students.live, true, 'going live needs the explicit confirmation: the code is it');

    // block a student by name, unblock back to the state before
    await t.call('POST', '/api/bot/access', { ids: [a.id], state: 'open' });
    await t.sms(ADMIN_PHONE, `חסום תלמיד ${nameA}`);
    msg = t.lastTo(ADMIN_PHONE);
    assert.match(msg, new RegExp(`^לבצע: חסימה בבוט – ${nameA}`));
    const state = async id => (await t.db.query('SELECT state FROM bot_access WHERE student_id = $1', [id])).rows[0]?.state ?? null;
    assert.equal(await state(a.id), 'open');
    await t.sms(ADMIN_PHONE, codeOf(msg));
    assert.equal(await state(a.id), 'blocked');
    await t.sms(ADMIN_PHONE, `חסום ${nameA}`);
    assert.equal(t.lastTo(ADMIN_PHONE), `${nameA} כבר חסום בבוט.`);
    await t.sms(ADMIN_PHONE, 'תלמידים חסומים');
    assert.match(t.lastTo(ADMIN_PHONE), new RegExp(`^חסומים בבוט:\n- ${nameA}\nלשחרור: שחרר תלמיד ואחריו השם או המספר\\.$`));
    await t.sms(ADMIN_PHONE, `שחרר תלמיד ${nameA}`);
    msg = t.lastTo(ADMIN_PHONE);
    assert.match(msg, /אחרי: גישה פתוחה/);
    await t.sms(ADMIN_PHONE, codeOf(msg));
    assert.equal(await state(a.id), 'open', 'back to open, as before the block');

    // block a phone (the number, both channels); a staff phone is refused; unblock
    await t.sms(ADMIN_PHONE, `חסום ${b.phone}`);
    msg = t.lastTo(ADMIN_PHONE);
    assert.match(msg, /^לבצע: חסימת מספר בבוט – /);
    await t.sms(ADMIN_PHONE, codeOf(msg));
    assert.deepEqual((await configOf(t)).blockedPhones, [b.phone]);
    await t.sms(ADMIN_PHONE, `חסום ${MASHGIACH.phone}`);
    assert.match(t.lastTo(ADMIN_PHONE), /^המספר שייך לאיש צוות \(הרב אהרוני\)/);
    await t.sms(ADMIN_PHONE, 'חסום');
    assert.match(t.lastTo(ADMIN_PHONE), /^יש לציין שם של תלמיד או מספר טלפון אחד, למשל: חסום תלמיד 9171234567\.$/);
    await t.sms(ADMIN_PHONE, `שחרר מספר ${b.phone}`);
    await t.sms(ADMIN_PHONE, codeOf(t.lastTo(ADMIN_PHONE)));
    assert.deepEqual((await configOf(t)).blockedPhones, []);
    await t.sms(ADMIN_PHONE, `שחרר ${b.phone}`);
    assert.match(t.lastTo(ADMIN_PHONE), /אינו חסום בבוט\.$/);

    // open access (list mode: b has none)
    await t.sms(ADMIN_PHONE, `פתח גישה ל${b.last_name} ${b.first_name}`);
    msg = t.lastTo(ADMIN_PHONE);
    assert.match(msg, /^לבצע: פתיחת גישה לבוט – /);
    await t.sms(ADMIN_PHONE, codeOf(msg));
    assert.equal(await state(b.id), 'open');
    await t.sms(ADMIN_PHONE, `פתח גישה ל${b.last_name} ${b.first_name}`);
    assert.match(t.lastTo(ADMIN_PHONE), /כבר יש גישה לבוט\.$/);
    await t.sms(ADMIN_PHONE, 'פתח גישה לאין־כזה');
    assert.equal(t.lastTo(ADMIN_PHONE), 'לא נמצא תלמיד בשם "אין־כזה".');

    // status and admin help
    await t.sms(ADMIN_PHONE, 'מצב');
    assert.match(t.lastTo(ADMIN_PHONE), /^ערוץ התלמידים: כבוי\. היום \d+ נענו, \d+ בלי תשובה, \d+ תקלות, עלות \$\d+\.\d\d\.\nערוץ הרבנים והצוות: פעיל ובאוויר\./);
    await t.sms(ADMIN_PHONE, 'מצב תלמידים');
    assert.match(t.lastTo(ADMIN_PHONE), /^ערוץ התלמידים כבוי\. גישה: רשימה, 2 עם גישה\. חסומים: 0 תלמידים ו־0 מספרים\./);
    await t.sms(ADMIN_PHONE, 'ניהול תלמידים');
    assert.match(t.lastTo(ADMIN_PHONE), /^ניהול הבוט בהודעות: מצב הבוט; מצב תלמידים; תלמידים חסומים; כבה תלמידים; .*חסום תלמיד <שם או מספר>.*\. כל שינוי מתבצע רק אחרי קוד/);
    // the admin topic switched off: the managers' commands go on to the model
    await t.config({ staff: { topics: { admin: false } } });
    t.out.staff = [endTurn('IGNORE')];
    row = await t.sms(ADMIN_PHONE, 'כבה תלמידים');
    assert.equal(row.outcome, 'ignored');
    assert.notEqual(row.reason, 'not-permitted');
    // in the simulator a change is only shown (###) and nothing is saved
    await t.config({ staff: { topics: { admin: true } } });
    const before = (await t.db.query('SELECT count(*)::int AS n FROM bot_requests')).rows[0].n;
    const sim = await t.call('POST', '/api/bot/simulate', { userId: 'u-admin', text: 'הפעל תלמידים' });
    assert.match(sim.body.reply, /לאישור נא להשיב ###/);
    assert.equal((await t.db.query('SELECT count(*)::int AS n FROM bot_requests')).rows[0].n, before);
  } finally { await t.close(); }
});

test('permissions: a users manager asks about a staff member (code-built, no model); only users he manages; "מה ההרשאות שלי" for everyone', async () => {
  const t = await setupBot();
  try {
    await t.config({ staff: STAFF });
    await t.db.query("INSERT INTO user_permission_overrides (user_id, permission, granted) VALUES ($1, 'messages.send', false)", [MASHGIACH.id]);
    const n = t.calls.length;
    await t.sms(ADMIN_PHONE, 'איזה הרשאות יש לרב אהרוני?');
    const r = t.lastTo(ADMIN_PHONE);
    assert.match(r, /^הרב אהרוני \(משגיח \/ רב כיתה\)\. תלמידים: /);
    assert.match(r, /\nיכול: נתוני תלמידים, אישורים, תיקוני רישום, הערות/);
    assert.match(r, /\nבלי: הודעות, /);
    assert.match(r, /\nשונה מהתפקיד: נשלל: שליחת הודעות\./);
    assert.match(r, /\nבבוט: פעיל\.$/);
    assert.equal(t.calls.length, n);
    await t.sms(ADMIN_PHONE, 'הרשאות של מישהו שאינו');
    assert.match(t.lastTo(ADMIN_PHONE), /^לא נמצא איש צוות בשם "מישהו שאינו"/);
    // a mashgiach only adds registrars: the admin is not his user
    await t.sms(MASHGIACH.phone, 'איזה הרשאות יש לאדמין');
    assert.match(t.lastTo(MASHGIACH.phone), /^לא נמצא איש צוות בשם "אדמין"/);
    await t.sms(MASHGIACH.phone, 'מה ההרשאות שלי');
    assert.match(t.lastTo(MASHGIACH.phone), /^הרב אהרוני \(משגיח \/ רב כיתה\)\. תלמידים: .*\nיכול: /);
    // the answer itself, and the tool for the model and the in-app assistant
    const cfg = cleanBotConfig({});
    assert.match(permissionsAnswer(cfg, { id: 'x', display_name: 'רושם', role: 'registrar', overrides: {}, scopeAll: false, scopes: [{ kind: 'group', id: 'g1' }], phones: [] }, { g1: 'פרידמן' }),
      /^רושם \(רושם\)\. תלמידים: קבוצות פרידמן\.\nיכול: —\.\nבלי: נתוני תלמידים.*\nבבוט: לא בערוץ הרבנים/);
    const { loadPrincipal } = await import('../src/store.mjs');
    const me = await loadPrincipal(t.db, 'u-admin');
    const routes = {};
    const tools = botAiTools({ me, propose: async () => ({}), routes: { 'GET /api/users': async () => ({ users: [{ id: 'u1', display_name: 'הרב כהן', role: 'mashgiach', overrides: {}, scopeAll: true, phones: [] }], scopeNames: {} }) } });
    const tool = tools.find(x => x.name === 'staff_permissions');
    const out = await tool.run({ name: 'הרב כהן' });
    assert.equal(out.found, 1);
    assert.ok(out.users[0].permissions.includes('יצירת אישורים'));
    void routes;
  } finally { await t.close(); }
});

test('phrases and greeting: off by default; when on, the old bot\'s phrase before a proposal and after a completed action, in turn', async () => {
  const t = await setupBot();
  try {
    const [a] = t.students;
    await t.config({ staff: STAFF });
    t.out.staff = [endTurn('תשובה.')];
    await t.sms(MASHGIACH.phone, 'שאלה');
    assert.match(t.lastTo(MASHGIACH.phone), /^(בוקר טוב|שלום) הרב אהרוני,\nתשובה\.$/);
    await t.config({ admin: { phrases: { enabled: true } } });
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'א' }), endTurn('מכין.')];
    await t.sms(MASHGIACH.phone, 'הערה');
    assert.match(t.lastTo(MASHGIACH.phone), /^בשמחה, רק לוודא:\nמכין\./);
    await t.sms(MASHGIACH.phone, codeOf(t.lastTo(MASHGIACH.phone)));
    assert.match(t.lastTo(MASHGIACH.phone), /^בוצע: .*\nאשמח לעזור עוד במה שצריך\.$/);
    t.out.staff = [toolUse('propose_note', { student_id: a.id, text: 'ב' }), endTurn('מכין.')];
    await t.sms(MASHGIACH.phone, 'עוד הערה');
    assert.match(t.lastTo(MASHGIACH.phone), /^בשמחה\. אלה הפרטים לאישור:\n/, 'the next phrase');
  } finally { await t.close(); }
});

test('retention: texts older than N days go (log, sent queue, handled drafts, closed requests); waiting and uncertain ones stay; 0 keeps everything', async () => {
  const t = await setupBot();
  try {
    const old = new Date(Date.now() - 3 * 86_400_000);
    const enc = s => cipher.encrypt(s);
    await t.db.query("INSERT INTO bot_log (channel, via, phone, outcome, in_enc, out_enc, at) VALUES ('students','sms','+1','answered',$1,$2,$3), ('students','sms','+1','held',$1,$2,$3), ('students','sms','+1','answered',$1,$2,now())", [enc('שאלה'), enc('תשובה'), old]);
    await t.db.query("INSERT INTO bot_outbox (kind, channel, phone, text_enc, status, created_at) VALUES ('reply','students','+1',$1,'sent',$2), ('reply','students','+1',$1,'sending',$2), ('reply','students','+1',$1,'waiting',$2)", [enc('טקסט'), old]);
    await t.db.query("INSERT INTO bot_requests (origin, channel, action, summary, code, body_enc, status, created_at, expires_at) VALUES ('student','sms','{}','x','101',$1,'done',$2,$2), ('student','sms','{}','x','102',$1,'open',$2,now() + interval '1 day')", [enc('בקשה'), old]);
    const counts = await purgeBotTexts(t.db, cipher, { days: 2, now: new Date(), dryRun: true });
    assert.deepEqual(counts, { log: 1, outbox: 1, drafts: 0, requests: 1 });
    assert.deepEqual(await purgeBotTexts(t.db, cipher, { days: 0, now: new Date() }), { log: 0, outbox: 0, drafts: 0, requests: 0 });
    const done = await purgeBotTexts(t.db, cipher, { days: 2, now: new Date() });
    assert.deepEqual(done, counts);
    const log = (await t.db.query("SELECT outcome, in_enc IS NULL AS gone FROM bot_log WHERE phone = '+1' ORDER BY id")).rows;
    assert.deepEqual(log.map(r => r.gone), [true, false, false], 'old answered: gone; held: kept; new: kept');
    const box = (await t.db.query("SELECT status, text_enc FROM bot_outbox WHERE phone = '+1' ORDER BY id")).rows;
    assert.deepEqual(box.map(r => cipher.decrypt(r.text_enc)), ['', 'טקסט', 'טקסט'], 'only the sent one');
    assert.deepEqual(await purgeBotTexts(t.db, cipher, { days: 2, now: new Date() }), { log: 0, outbox: 0, drafts: 0, requests: 0 }, 'nothing twice');
    const req = (await t.db.query("SELECT code, body_enc IS NULL AS gone FROM bot_requests WHERE code IN ('101','102') ORDER BY code")).rows;
    assert.deepEqual(req.map(r => r.gone), [true, false]);
    // the screen's route: dry run, then by the settings' parts
    await t.config({ retention: { days: 1, parts: { log: false } } });
    await t.db.query("INSERT INTO bot_log (channel, via, phone, outcome, in_enc, at) VALUES ('staff','sms','+2','answered',$1,$2)", [enc('x'), old]);
    let r = await t.call('POST', '/api/bot/retention', { dryRun: true });
    assert.deepEqual([r.body.days, r.body.counts.log, r.body.dryRun], [1, 0, true], 'the log part is switched off');
    r = await t.call('POST', '/api/bot/retention', { dryRun: false });
    assert.equal(r.body.dryRun, false);
    r = await t.call('POST', '/api/bot/retention', { dryRun: true }, MASHGIACH.id);
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('daily audit: runs at 08:00 New York once a day, e-mails the managers (old monitorNotice_ wording), says what needs action, rechecks only on change, waits for the end of Shabbat', async () => {
  const t = await setupBot();
  try {
    let clock = zonedTime('2026-11-24', '07:59');   // a Tuesday
    const calendar = { rest: false, restAt: () => calendar.rest, nextAllowed: x => x };
    const log = [];
    const transports = { email: async (to, subject, text) => { log.push({ channel: 'email', to, subject, text }); }, sms: async (to, text) => { log.push({ channel: 'sms', to, text }); } };
    const ai = { configured: true, run: async () => ({ content: [{ type: 'text', text: 'OK' }] }) };
    const audit = botAudit({ db: t.db, cipher, ai, transports, now: () => clock, config: () => botConfig(t.db), evant: null, calendar });
    assert.equal((await audit.tick()).ran, false, 'before 08:00');
    clock = zonedTime('2026-11-24', '08:01');
    let r = await audit.tick();
    assert.equal(r.ran, true);
    assert.deepEqual(log.map(m => m.to).sort(), ['admin@example.test', 'manager@example.test'], 'every user who manages the settings (the old bot: the owner)');
    assert.match(log[0].subject, /^בדיקת מערכת עוזר הישיבה — אין צורך בפעולה — /);
    assert.match(log[0].text, /^בדיקות החיבורים והניטור הושלמו בהצלחה\.\nאין צורך בשום פעולה מצדך\./);
    assert.match(log[0].text, /מצב הבוט:\nערוץ התלמידים: כבוי\.\nערוץ הרבנים והצוות: כבוי\./);
    assert.match(log[0].text, /אתמול בבוט:\nערוץ התלמידים: 0 נענו/);
    assert.match(log[0].text, /עלות הבוט החודש: \$0\.00\./);
    clock = zonedTime('2026-11-24', '09:30');
    assert.equal((await audit.tick()).ran, false, 'once a day');
    assert.equal(log.length, 2);

    // problems: a failed reply and a proposal that failed midway (round 22: no students' requests to wait for); mode "problems"; e-mail and SMS to one chosen manager
    await t.db.query("INSERT INTO bot_outbox (kind, channel, phone, text_enc, status, created_at) VALUES ('reply','students','+1',$1,'failed',$2)", [cipher.encrypt('x'), zonedTime('2026-11-24', '20:00')]);
    await t.db.query("INSERT INTO bot_requests (origin, channel, action, summary, code, status, created_at, expires_at, decided_at) VALUES ('staff','sms','{}','x','103','failed',$1,$2,$1)", [zonedTime('2026-11-24', '21:00'), zonedTime('2026-11-24', '21:30')]);
    // an old open request of a student is not a problem any more (it can never be carried out)
    await t.db.query("INSERT INTO bot_requests (origin, channel, action, summary, code, status, created_at, expires_at) VALUES ('student','sms','{}','x','104','open',$1,$2)", [zonedTime('2026-11-20', '10:00'), zonedTime('2026-11-28', '10:00')]);
    await t.config({ audit: { mode: 'problems', channels: ['email', 'sms'], userIds: ['u-admin'] } });
    clock = zonedTime('2026-11-25', '08:00');
    r = await audit.tick();
    assert.equal(r.sent, 2);
    const [mail, sms] = log.slice(2);
    assert.deepEqual([mail.channel, mail.to, sms.channel, sms.to], ['email', 'admin@example.test', 'sms', ADMIN_PHONE]);
    assert.match(mail.subject, /^מערכת עוזר הישיבה — נדרשת פעולה — /);
    assert.match(mail.text, /^נדרשת בדיקה או פעולה:\n• 1 הודעות של הבוט לא נשלחו ביממה האחרונה\.\n• 1 בקשות לא הושלמו ביממה האחרונה\./);
    assert.ok(!/בקשות של תלמידים/.test(mail.text));
    assert.match(sms.text, /^מערכת עוזר הישיבה — נדרשת פעולה/);
    const faults = (await t.db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'bot-audit'")).rows[0].n;
    assert.equal(faults, 2, 'every problem in the faults list');

    // recheck every 2 hours: only a change is reported
    await t.config({ audit: { recheckHours: 2 } });
    clock = zonedTime('2026-11-25', '10:05');
    r = await audit.tick();
    assert.deepEqual([r.ran, r.sent], [true, 0], 'same problems: no report');
    await t.db.query("UPDATE bot_requests SET status = 'done' WHERE code = '103'");
    clock = zonedTime('2026-11-25', '12:10');
    r = await audit.tick();
    assert.equal(r.sent, 2, 'changed: reported');
    assert.match(log.at(-2).text, /^נדרשת בדיקה או פעולה:\n• 1 הודעות של הבוט לא נשלחו/);
    assert.ok(!/בקשות לא הושלמו/.test(log.at(-2).text));

    // the next day, everything fine, mode "problems": a recovery report once, then nothing
    await t.db.query("UPDATE bot_outbox SET created_at = $1 WHERE status = 'failed'", [zonedTime('2026-11-20', '10:00')]);
    await t.config({ audit: { recheckHours: 0 } });
    clock = zonedTime('2026-11-26', '08:00');
    r = await audit.tick();
    assert.equal(r.sent, 2);
    assert.match(log.at(-2).text, /^בדיקות החיבורים והניטור הושלמו בהצלחה\.\nאין צורך בשום פעולה מצדך\.\n\nהבעיות שדווחו קודם נפתרו\./);
    clock = zonedTime('2026-11-27', '08:00');
    r = await audit.tick();
    assert.deepEqual([r.ran, r.sent], [true, 0], 'no problem and nothing to recover: no report in mode "problems"');

    // Shabbat: nothing at 08:00; the day's report after Shabbat ends
    await t.config({ audit: { mode: 'daily', channels: ['email'] } });
    calendar.rest = true;
    clock = zonedTime('2026-11-28', '08:00');
    assert.equal((await audit.tick()).ran, false, 'Shabbat');
    calendar.rest = false;
    clock = zonedTime('2026-11-28', '17:30');
    r = await audit.tick();
    assert.deepEqual([r.ran, r.sent], [true, 1]);
    // switched off (setting, or the feature): no run
    await t.config({ audit: { enabled: false } });
    clock = zonedTime('2026-11-29', '08:00');
    assert.equal((await audit.tick()).ran, false);
    await t.config({ audit: { enabled: true } });
    await t.call('POST', '/api/features', { key: 'bot_audit', enabled: false });
    assert.equal((await audit.tick()).ran, false);
  } finally { await t.close(); }
});

test('audit checks: AI, the model canary, Evant, the webhook against the Evant inbox, faults, uncertain sends, cost; the texts are settings; a failing check is reported, never thrown', async () => {
  const t = await setupBot();
  try {
    const clock = new Date();
    const calendar = { restAt: () => false, nextAllowed: x => x };
    let canaryCalls = 0;
    const ai = { configured: true, run: async () => { canaryCalls++; throw new Error('down'); } };
    const evant = { health: async () => { throw new Error('x'); }, inbox: async () => ({ items: [{ _inbox_date: new Date(clock.getTime() - 60 * 60_000).toISOString(), message: 'שלום' }] }) };
    const audit = botAudit({ db: t.db, cipher, ai, transports: {}, now: () => clock, config: () => botConfig(t.db), evant, calendar });
    await t.db.query("INSERT INTO faults (kind, summary) VALUES ('bot', 'x'), ('bot', 'y')");
    await t.db.query("INSERT INTO bot_log (channel, via, outcome, cost) VALUES ('staff', 'sms', 'answered', 7)");
    let cfg = await botConfig(t.db);
    let r = await audit.runChecks(cfg);
    const keys = r.problems.map(p => p.key);
    assert.deepEqual(keys, ['canary', 'evant', 'webhook', 'errors', 'cost']);
    assert.equal(canaryCalls, 1, 'no successful answer in 26 hours: one canary');
    assert.match(r.problems.find(p => p.key === 'webhook').text, /^קליטת ההודעות מאיבנט דורשת בדיקה: ההודעה האחרונה באיבנט \(.+\) לא הגיעה למערכת \(האחרונה שהגיעה: אף פעם\)/);
    assert.equal(r.problems.find(p => p.key === 'errors').text, '2 תקלות בבוט ביממה האחרונה. אפשר לראות אותן ביומן הבוט וברשימת התקלות.');
    assert.equal(r.problems.find(p => p.key === 'cost').text, 'עלות הבוט ביממה האחרונה $7.00, מעל הסף ($5.00).');
    r = await audit.runChecks(cfg, { canary: false });
    assert.equal(canaryCalls, 1, 'a run from a tool or the screen never calls the model');
    // checks and limits are settings; texts too
    await t.config({ audit: { checks: { evant: false, webhook: false, cost: false, canary: false }, limits: { faults: 5 }, texts: { headBad: 'לטיפול:' } } });
    cfg = await botConfig(t.db);
    r = await audit.runChecks(cfg);
    assert.deepEqual(r.problems, []);
    assert.equal(cfg.audit.texts.headBad, 'לטיפול:');
    // a check that throws becomes a problem line
    const broken = botAudit({ db: { query: async (sql, params) => { if (/message_recipients/.test(sql)) throw new Error('boom'); return t.db.query(sql, params); } }, cipher, ai: { configured: true }, transports: {}, now: () => clock, config: () => botConfig(t.db), calendar });
    r = await broken.runChecks(await botConfig(t.db), { canary: false });
    assert.ok(r.problems.some(p => p.key === 'checkFailed' && /שליחות לא ודאיות/.test(p.text)));
    // the screen's routes: the managers, the last run; running now without sending
    const g = await t.call('GET', '/api/bot/audit');
    assert.equal(g.status, 200);
    assert.ok(g.body.admins.some(u => u.id === 'u-admin'));
    assert.deepEqual(g.body.features, { bot_commands: true, bot_audit: true });
    const run = await t.call('POST', '/api/bot/audit/run', { send: false, canary: false });
    assert.equal(run.status, 200);
    assert.match(run.body.subject, /— (אין צורך בפעולה|נדרשת פעולה) —/);
    assert.equal(run.body.sent, null);
    assert.equal((await t.call('GET', '/api/bot/audit', null, MASHGIACH.id)).status, 403);
    // MCP tools go through the same routes
    const names = botMcpTools().map(x => x.name);
    for (const n of ['bot_audit', 'bot_audit_send', 'bot_retention', 'bot_phone_set']) assert.ok(names.includes(n), n);
    assert.ok(adminMcpTools().every(x => x.perm === 'settings.manage'));
  } finally { await t.close(); }
});

test('phone route: blocks and unblocks one number atomically, settings.manage only', async () => {
  const t = await setupBot();
  try {
    let r = await t.call('POST', '/api/bot/phones', { phone: '+1 212 555 0177', blocked: true });
    assert.deepEqual([r.body.changed, (await configOf(t)).blockedPhones], [true, ['+12125550177']]);
    r = await t.call('POST', '/api/bot/phones', { phone: '+12125550177', blocked: true });
    assert.equal(r.body.changed, false);
    r = await t.call('POST', '/api/bot/phones', { phone: '+12125550177', blocked: false });
    assert.deepEqual((await configOf(t)).blockedPhones, []);
    assert.equal((await t.call('POST', '/api/bot/phones', { phone: '+12125550177' }, MASHGIACH.id)).status, 403);
    assert.equal((await t.call('POST', '/api/bot/phones', { phone: 'abc' })).status, 400);
  } finally { await t.close(); }
});
