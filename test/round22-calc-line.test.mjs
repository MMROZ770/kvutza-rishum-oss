// calc-line round (the user): how an approved absence and a late count in the attendance percentage, the calculation
// line, and lates hidden from the parents and the students.
// - One switch, "היעדרות באישור אינה נספרת כנוכחות": off = excluded (the default), on = separate. The old present is gone.
// - Both states, on the same data: the same percentage and the same calculation line in every place (the staff's student card,
//   the attendance report, the portal card, the PDF, the summary mail, the staff bot, the API, the MCP connector, and the
//   students' bot, which gives the parents' numbers).
// - Nothing of a late anywhere the parents and the students see (the portal card, the PDF's text, the mail, WhatsApp and the
//   students' bot), also a long late under the rule "a late of more than X minutes is not counted as attendance", which is the
//   staff's alone (to the parents the card's rules.lateAbsentAfter is always null).
// The data is made here (no randomness): every Sunday to Thursday the student is present in חסידות בוקר, 45 minutes late in
// נגלה בוקר, absent with a standing approval in נגלה אחה"צ, and absent in חסידות ערב. So every period of whole days has the same
// percentage: off 2 of 3 (67%), on 2 of 4 (50%); with the long-late rule the staff's figure is 1 of 3 / 1 of 4, the parents' unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { setupBot, toolUse, endTurn, ADMIN_PHONE, cipher } from './bot-setup.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { portalNotify, SUMMARY_TEMPLATE } from '../src/portal-notify.mjs';
import { resetPortalApiCache } from '../src/portal-api.mjs';
import { portalSettings } from '../src/portal-settings.mjs';
import { calcLine } from '../src/attendance.mjs';
import { addDays, localDate, zonedTime } from '../src/schedule.mjs';
import { assistantToolset } from '../src/ai.mjs';
import { loadPrincipal } from '../src/store.mjs';
import { studentsChannel } from '../src/bot-students.mjs';
import { studentsInScope } from '../src/staff.mjs';
import { SYSTEM } from '../src/bot-access.mjs';
import { cleanBotConfig } from '../public/bot-shared.mjs';
import { buildXlsx } from '../public/xlsx.mjs';
import { weekdayIndex } from '../public/hebrew.mjs';

const PORTAL_TOKEN = 'test-calc-line-token-' + 'c'.repeat(30);     // a test key only (not real)
const P1 = 'parent1@example.test';                                  // the father of s002 (demo data)
const WA_PHONE = '+972501234567';                                   // a test number only
const STAFF = { enabled: true, shabbat: 'answer', quiet: { enabled: false }, limits: { burst: 100, perDay: 1000 } };
const OFF = 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור, וסדר שלא התקיים בו רישום, אינם נכללים בחישוב כלל.';
const ON = 'חישוב אחוז הנוכחות: איחור נספר כנוכחות. היעדרות באישור אינה נספרת כנוכחות. סדר שלא התקיים בו רישום אינו נכלל בחישוב כלל.';
const lastResult = t => JSON.parse(t.calls.at(-1).messages.at(-1).content.find(b => b.type === 'tool_result').content[0].text);

test.before(() => { process.env.RISHUM_PORTAL_TOKEN = PORTAL_TOKEN; });
test.after(() => { delete process.env.RISHUM_PORTAL_TOKEN; });

// The server's clock: today (New York) at 06:00, before the first seder. A seder of today still open for registration is "open" in
// the parents' card (src/portal-card.mjs, openSedarim), so with the real clock the card test failed Sunday to Thursday from 11:30 to
// 14:25, while today's נגלה בוקר was open (CI on main, 2026-11-24 at 12:02).
const CLOCK = '06:00';

async function setup() {
  resetPortalApiCache();
  const today = localDate();
  const offset = zonedTime(today, CLOCK).getTime() - Date.now();
  const now = () => new Date(Date.now() + offset);
  const t = await setupBot({ students: 30, now });
  const from = addDays(today, -20) < '2026-10-12' ? '2026-10-12' : addDays(today, -20);
  // only the data of this test: no demo marks and no demo approval
  await t.db.query('DELETE FROM attendance_marks');
  await t.db.query('DELETE FROM approval_students');
  await t.db.query('DELETE FROM approvals');
  const group = (await t.db.query("SELECT group_id FROM students WHERE id = 's002'")).rows[0].group_id;
  const mate = (await t.db.query("SELECT id FROM students WHERE group_id = $1 AND id <> 's002' ORDER BY id LIMIT 1", [group])).rows[0].id;
  const days = [];
  for (let d = from; d < today; d = addDays(d, 1)) if (weekdayIndex(d) <= 4) days.push(d);
  const mark = (id, seder, day, status, late = null) => t.db.query('INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,now(),gen_random_uuid(),$5)', [id, seder, day, status, late]);
  for (const day of days) {
    await mark('s002', 'chb', day, 'present');
    await mark('s002', 'nb', day, 'late', 45);
    await mark('s002', 'na', day, 'absent');
    await mark('s002', 'che', day, 'absent');
    for (const seder of ['chb', 'nb', 'na', 'che']) await mark(mate, seder, day, 'present');     // so every seder was held
  }
  await t.db.query("INSERT INTO approvals (id, reason, starts_on, start_seder, ends_on, end_seder, recurrence_weekdays, recurrence_until, note_parents, created_by) VALUES ('ap-calc', 'medical', $1, 'na', $1, 'na', '{0,1,2,3,4}', $2, 'הערה להורים', 'u-admin')", [from, addDays(today, 30)]);
  await t.db.query("INSERT INTO approval_students VALUES ('ap-calc', 's002')");
  await t.db.query("INSERT INTO settings (key, value) VALUES ('portal', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [JSON.stringify({ open: 'open', show: { publishHour: 0 }, notifications: { enabled: true, requireApproval: false, copyToStudent: false, email: true, whatsapp: true } })]);
  await t.config({ testPhones: [ADMIN_PHONE], staff: STAFF });
  const rules = value => t.db.query("INSERT INTO settings (key, value) VALUES ('attendance_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(value)]);
  // the portal card, as the portal app gets it (a staff member viewing as a parent)
  const portalCard = async id => {
    const who = { viewer: DEMO_USERS.admin.email, role: 'staff' };
    const r = await fetch(`${t.base}/api/v1/portal/card?${new URLSearchParams({ id, ...who })}`, { headers: { authorization: `Bearer ${PORTAL_TOKEN}`, 'x-portal-viewer': encodeURIComponent(who.viewer), 'x-portal-role': who.role } });
    assert.equal(r.status, 200);
    return r.json();
  };
  // the API (a client with the attendance scope)
  const key = (await t.call('POST', '/api/integrations/clients/create', { name: 'בדיקת שורת החישוב', scopes: ['students', 'attendance'] })).body.token;
  const v1 = async (path, params) => { const r = await fetch(`${t.base}${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${key}` } }); assert.equal(r.status, 200, path); return r.json(); };
  // the MCP connector, with a personal key
  const token = (await t.call('POST', '/api/mcp/token', { name: 'calc-line' })).body.token;
  const mcp = async (name, args) => {
    const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const out = (await r.json()).result;
    assert.equal(out.isError, false, JSON.stringify(out));
    return out.structuredContent;
  };
  // the staff bot: the period summary, with the student's own line; the list by percentage and the follow-up on it (sent as rendered)
  const staffBot = async () => {
    t.out.staff = [toolUse('attendance_summary', { from, to: addDays(today, -1), student_ids: ['s002'] }), endTurn('.')];
    await t.sms(ADMIN_PHONE, 'מה הנוכחות של התלמיד?');
    return lastResult(t);
  };
  const staffLists = async () => {
    t.out.staff = [toolUse('attendance_threshold_list', { comparison: 'lte', threshold: 100, from, to: addDays(today, -1) })];
    await t.sms(ADMIN_PHONE, 'מי עד 100%?');
    const list = t.lastTo(ADMIN_PHONE);
    t.out.staff = [toolUse('last_list', { from, to: addDays(today, -1) })];
    await t.sms(ADMIN_PHONE, 'ומה האחוזים שלהם?');
    return { list, followup: t.lastTo(ADMIN_PHONE) };
  };
  // the students' bot: the data block its model receives for "מה הנוכחות שלי?" (the student channel, with a model in memory)
  const studentBot = async () => {
    const seen = [];
    const ai = { configured: true, run: async ({ messages }) => { seen.push(messages.at(-1).content); return { content: [{ type: 'text', text: '<reply>בסדר</reply><kind>attendance</kind><followup>no</followup><lang>he</lang>' }], usage: { input_tokens: 1, output_tokens: 1 } }; } };
    const student = (await studentsInScope(t.db, SYSTEM)).find(s => s.id === 's002');
    await studentsChannel({ db: t.db, ai, now }).answer({ student, text: 'מה הנוכחות שלי?', history: [], cfg: cleanBotConfig({ students: { enabled: true } }) });
    return String(seen.at(-1));
  };
  // the summaries: a WhatsApp client in memory (the parent wrote within 24 hours, so the file goes with a caption)
  const wa = [];
  const client = { sendDocument: async (to, pdf, o) => { wa.push({ to, caption: o.caption }); return { id: `wa-${wa.length}` }; }, sendTemplate: async (to, name, lang, params) => { wa.push({ to, params }); return { id: `wa-${wa.length}` }; } };
  await t.db.query("INSERT INTO portal_subscriptions (student_id, viewer, viewer_kind, frequency, channels, whatsapp_phone) VALUES ('s002', $1, 'email', 'weekly', '{email,whatsapp}', $2)", [P1, WA_PHONE]);
  await t.db.query("INSERT INTO wa_messages (direction, phone, kind, body_enc) VALUES ('in', $1, 'text', NULL)", [WA_PHONE]);
  /** "send me a test now": on the last weekday (Tuesday to Thursday) that is not a rest day; returns the mail, the WhatsApp caption and the PDF's words */
  const summary = async () => {
    const drawn = [];
    const { text } = PDFDocument.prototype;
    PDFDocument.prototype.text = function (s, x, y, o) { drawn.push(String(s)); return text.call(this, s, x, y, o); };
    try {
      for (let d = addDays(today, -1), n = 0; n < 21; d = addDays(d, -1), n++) {
        if (![2, 3, 4].includes(weekdayIndex(d))) continue;
        const notify = portalNotify({ db: t.db, cipher, transports: t.transports, whatsapp: () => client, now: () => new Date(`${d}T16:00:00Z`) });
        const mails = t.transports.log.length;
        drawn.length = 0; wa.length = 0;
        await t.db.query("DELETE FROM portal_deliveries WHERE kind = 'test'");
        try { await notify.test({ id: 's002', relation: 'parent', settings: await portalSettings(t.db) }, { kind: 'email', value: P1 }); }
        catch (error) { if (error.status === 400) continue; throw error; }                 // a rest day there: the day before
        const mail = t.transports.log.slice(mails).find(m => m.channel === 'email');
        assert.ok(mail, 'the summary mail');
        return { mail, wa: [...wa], drawn: [...drawn] };
      }
      throw new Error('no weekday to send on');
    } finally { PDFDocument.prototype.text = text; }
  };
  return { ...t, today, from, rules, portalCard, v1, mcp, staffBot, staffLists, studentBot, summary };
}

/** the words of the calculation line one after the other among the PDF's drawn words (the line may be broken into rows) */
const drawnLine = (drawn, line) => { const w = line.split(' '); return drawn.findIndex((_, k) => w.every((x, j) => drawn[k + j] === x)); };

test('calc-line round: both states of the switch, the same data: the same percentage and calculation line in every place', async () => {
  const t = await setup();
  try {
    for (const [mode, line, pct] of [['excluded', OFF, 67], ['separate', ON, 50]]) {
      await t.rules({ lateAbsentAfter: null, approvalMode: mode });
      const ratio = mode === 'excluded' ? 2 / 3 : 0.5;
      assert.equal(calcLine({ approvalMode: mode }, { audience: 'parents' }).line, line);
      assert.equal(calcLine({ approvalMode: mode }, { audience: 'staff' }).line, line, 'without the long-late rule the staff\'s line is the same');
      // the staff: the student card and the attendance report
      const card = (await t.call('GET', '/api/student?id=s002')).body;
      assert.deepEqual([card.attendance.overall.actual, card.attendance.overall.primary, card.calcLine], [ratio, `${pct}%`, line], `${mode}: the student card`);
      assert.equal(card.attendance.overall.secondary, undefined, 'one percentage only');
      const rep = (await t.call('GET', `/api/attendance?from=${t.from}&to=${t.today}`)).body;
      assert.deepEqual([rep.students.find(s => s.id === 's002').overall.actual, rep.calcLine], [ratio, line], `${mode}: the report`);
      // the parents: the portal card (the contract: rules.calcLine, approvalMode excluded or separate, no showLate, no withApprovals)
      const portal = await t.portalCard('s002');
      assert.deepEqual(portal.attendance.rules, { lateAbsentAfter: null, approvalMode: mode, calcLine: line }, `${mode}: the portal card's rules`);
      assert.equal(portal.attendance.overall.percent, pct, `${mode}: the portal card`);
      assert.equal(portal.attendance.recent.overall.percent, pct);
      assert.equal(portal.attendance.overall.withApprovals, undefined);
      // the summary: the mail and the PDF
      const s = await t.summary();
      assert.match(s.mail.text, new RegExp(`נוכחות כללית: ${pct}% `), `${mode}: the mail`);
      assert.ok(s.mail.text.includes(line) && s.mail.html.includes(line), `${mode}: the calculation line in the mail`);
      assert.ok(s.drawn.includes(`${pct}%`), `${mode}: the PDF`);
      assert.ok(drawnLine(s.drawn, line) >= 0, `${mode}: the calculation line in the PDF`);
      // the PDF's legend is the same in both states (docs/pdf-design.md section 8): only the calculation line follows the switch
      assert.ok(drawnLine(s.drawn, 'אישור – היעדרות באישור המשגיח') >= 0, `${mode}: the approval in the legend`);
      assert.ok(!s.drawn.some(x => /^[()]לא$/.test(x)), `${mode}: no "(לא נספר)" in the legend`);
      assert.ok(s.drawn.includes('באישור'));
      // the staff bot, the API and the connector
      const bot = await t.staffBot();
      assert.equal(bot.calcLine, line, `${mode}: the staff bot`);
      assert.ok(bot.text.includes(line) && new RegExp(`\\(${pct}%\\)`).test(bot.text), bot.text);
      const api = await t.v1('/api/v1/attendance/summary', { from: t.from, to: t.today });
      assert.deepEqual([api.students.find(x => x.id === 's002').overall.percent, api.calcLine], [pct, line], `${mode}: the API`);
      assert.equal(api.students.find(x => x.id === 's002').overall.percentWithApprovals, undefined);
      const viaMcp = await t.mcp('student_get', { id: 's002' });
      assert.deepEqual([viaMcp.attendance.percent, viaMcp.attendance.calcLine], [pct, line], `${mode}: the connector`);
      const days = await t.mcp('student_attendance_days', { id: 's002', from: t.from, to: t.today });
      assert.deepEqual([days.percent, days.calcLine], [pct, line]);
      // the staff bot's list by percentage and its follow-up: the calculation line last
      const lists = await t.staffLists();
      assert.ok(lists.list.trimEnd().endsWith(line), `${mode}: the list by percentage:\n${lists.list}`);
      assert.ok(lists.followup.trimEnd().endsWith(line), `${mode}: the follow-up:\n${lists.followup}`);
      // the students' bot: the parents' percentage and calculation line
      const block = await t.studentBot();
      assert.match(block, new RegExp(`מתחילת השנה [^\\n]*: נוכחות ${pct}% \\(נכח ב־(\\d+) מתוך (\\d+) סדרים\\)`), `${mode}: the students' bot`);
      const [, att, of] = new RegExp(`מתחילת השנה [^\\n]*: נוכחות ${pct}% \\(נכח ב־(\\d+) מתוך (\\d+)`).exec(block);
      assert.deepEqual([Number(att), Number(of)], [portal.attendance.overall.attended, portal.attendance.overall.of], `${mode}: the same counts as the portal`);
      assert.ok(block.includes(line) && !/כולל אישורים|כולל באישור/.test(block), `${mode}: the students' bot's calculation line, one percentage`);
    }
  } finally { await t.close(); }
});

test('calc-line round: the parents are blind to lates in the card, the PDF, the mail and WhatsApp, also to a long late under the rule', async () => {
  const t = await setup();
  try {
    const noLate = (text, line, where) => assert.ok(!String(text).split(line).join('').includes('איחור'), `${where}: no "איחור" but the calculation line`);
    for (const mode of ['excluded', 'separate']) {
      for (const lateAbsentAfter of [null, 30]) {
        await t.rules({ lateAbsentAfter, approvalMode: mode });
        const parents = calcLine({ approvalMode: mode }, { audience: 'parents' }).line;
        const pct = mode === 'excluded' ? 67 : 50;
        const where = `${mode}, rule ${lateAbsentAfter ?? 'off'}`;
        // the card: every late is present, no minutes, no flag, no late count; the long late counts as presence (the same percentage)
        const card = await t.portalCard('s002');
        const a = card.attendance;
        assert.equal(a.rules.calcLine, parents, `${where}: the parents' line never speaks of a long late`);
        assert.equal(a.rules.lateAbsentAfter, null, `${where}: the long-late rule is not sent to the parents (an older portal would write a sentence from it)`);
        assert.equal(a.overall.percent, pct, `${where}: the long late is presence to the parents`);
        const sessions = a.days.flatMap(d => d.sessions);
        assert.ok(sessions.length > 0 && sessions.every(x => x.status !== 'late' && x.lateMinutes === undefined && x.countedAbsent === undefined), where);
        // (a day with no register at all, before the data or today, is "none")
        const nb = sessions.filter(x => x.sederId === 'nb' && x.status !== 'none');
        assert.ok(nb.length > 0 && nb.every(x => x.status === 'present'), `${where}: the late seder shows present`);
        const sums = [a.overall, a.recent.overall, ...Object.values(a.bySeder), ...a.weeks.flatMap(w => [w.overall, ...Object.values(w.bySeder)]), ...a.months.map(m => m.overall)];
        assert.ok(sums.every(x => x.late === 0 && x.present === x.attended), where);
        const json = JSON.stringify(card);
        noLate(json, parents, `${where}: the card`);
        assert.ok(!/lateMinutes|countedAbsent|showLate/.test(json), `${where}: the card's keys`);
        assert.equal(card.show.late, undefined, 'no switch "איחורים" in the card');
        assert.ok(!json.includes('הערה להורים') && !json.includes('ap-calc'), 'nothing of the approval itself');
        // the staff: the long late is not attendance under the rule, and their line says so
        const staff = (await t.call('GET', '/api/student?id=s002')).body;
        if (lateAbsentAfter) {
          assert.equal(staff.attendance.overall.actual, mode === 'excluded' ? 1 / 3 : 0.25, `${where}: the staff's percentage`);
          assert.match(staff.calcLine, /איחור של יותר מ־30 דקות, שאינו נספר כנוכחות/);
        } else assert.equal(staff.calcLine, parents);
        // the summary: the PDF's words, the mail and WhatsApp
        const s = await t.summary();
        const lines = s.drawn.filter(x => x.includes('איחור')).length;
        let found = 0;
        for (let k = 0; k < s.drawn.length; k++) if (drawnLine(s.drawn.slice(k), parents) === 0) found++;
        assert.ok(found >= 1 && lines === found, `${where}: in the PDF "איחור" is only in the calculation line (${lines} / ${found})`);
        assert.ok(!s.drawn.some(x => /^\d+׳$/.test(x)), `${where}: no minutes in the PDF`);
        noLate(s.mail.text, parents, `${where}: the mail`);
        noLate(s.mail.html, parents, `${where}: the mail (html)`);
        assert.match(s.mail.text, new RegExp(`נוכחות כללית: ${pct}% `));
        assert.equal(s.wa.length, 1, 'the WhatsApp message');
        noLate(JSON.stringify(s.wa), parents, `${where}: WhatsApp`);
        assert.match(s.wa[0].caption, new RegExp(`נוכחות כללית: ${pct}%`));
        // the students' bot: the parents' numbers, nothing of a late (no long late, no minutes), its line the parents' one
        const block = await t.studentBot();
        noLate(block, parents, `${where}: the students' bot`);
        assert.ok(!/דק׳|נספר כלא נוכח/.test(block), `${where}: the students' bot`);
        assert.match(block, new RegExp(`מתחילת השנה [^\\n]*: נוכחות ${pct}% `), `${where}: the students' bot's percentage is the portal's`);
        // the scheduled messages of the students' channel: their placeholders are the portal's percentage too
        const me = (await t.call('GET', '/api/student?id=s002')).body.student;
        const preview = (await t.call('POST', '/api/bot/schedules/preview', { body: 'שנה {נוכחות_שנה} שבוע {נוכחות_שבוע}', schedule: { every: 'daily', times: ['08:00'] },
          audience: { kind: 'filter', includeNoAccess: true, filter: { op: 'and', rules: [{ field: 'name', cmp: 'eq', value: me.lastName }] } } })).body;
        const mine = preview.sample?.find(x => x.name === me.name);
        assert.ok(mine, `${where}: s002 in the preview: ${JSON.stringify(preview).slice(0, 300)}`);
        assert.equal(mine.text, `שנה ${pct}% שבוע ${pct}%`, `${where}: the scheduled message`);
      }
    }
    assert.ok(!SUMMARY_TEMPLATE.body.includes('איחור'), 'the WhatsApp template');
  } finally { await t.close(); }
});

test('calc-line round: saving present is refused with a code; a stored present reads as excluded; show.late and show.approvals are ignored', async () => {
  const t = await setup();
  try {
    for (const approvalMode of ['present', 'bad', undefined]) {
      const r = await t.call('POST', '/api/settings/save', { attendanceRules: { lateAbsentAfter: null, approvalMode } });
      assert.deepEqual([r.status, r.body.code], [400, 'E_APPROVAL_MODE'], String(approvalMode));
    }
    // the connector: the same route, and the same refusal
    const token = (await t.call('POST', '/api/mcp/token', { name: 'calc-line-2' })).body.token;
    const raw = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'settings_save', arguments: { attendanceRules: { approvalMode: 'present' } } } }) });
    assert.equal((await raw.json()).result.isError, true, 'the connector refuses present');
    // on and off through the connector; a long-late rule that was not sent stays
    await t.rules({ lateAbsentAfter: 25, approvalMode: 'excluded' });
    await t.mcp('settings_save', { attendanceRules: { approvalMode: 'separate' } });
    assert.deepEqual((await t.call('GET', '/api/settings')).body.attendanceRules, { lateAbsentAfter: 25, approvalMode: 'separate' });
    const settings = (await t.call('GET', '/api/settings')).body;
    assert.deepEqual(settings.calcLines, { excluded: OFF, separate: ON }, 'the line of each state, for the screen');
    // the export to Google Sheets takes the calculation line too, under the table (as the Excel file and the PDF)
    const sheet = (await t.call('POST', '/api/export/sheets', { title: 'נוכחות', sheetName: 'נוכחות', columns: [{ header: 'שם' }, { header: 'כללי', type: 'percent' }], rows: [['א', 0.5]], note: ON })).body;
    assert.deepEqual([sheet.ok, sheet.note, sheet.lastRow], [true, ON, 4], 'header, one row, a blank row, the line');
    // the internal assistant: a card on the same route, only excluded or separate, the long-late rule kept when not given
    const me = await loadPrincipal(t.db, 'u-admin');
    let made = null;
    const tools = assistantToolset({ db: t.db, cipher: null, me, touched: new Set(), propose: async (kind, exec, card) => { made = { kind, exec, card }; return { waiting_for_user: true }; } });
    const tool = tools.find(x => x.name === 'propose_attendance_rules');
    assert.deepEqual(tool.input_schema.properties.approval_mode.enum, ['excluded', 'separate']);
    await tool.run({ approval_mode: 'excluded' });
    assert.deepEqual([made.exec.route, made.exec.body], ['POST /api/settings/save', { attendanceRules: { lateAbsentAfter: 25, approvalMode: 'excluded' } }]);
    assert.ok(made.card.alwaysConfirm && made.card.fields.some(([, v]) => v === OFF), 'always a card, with the parents\' line of the new state');
    await assert.rejects(tool.run({ approval_mode: 'present' }), e => e.code === 'E_APPROVAL_MODE');
    const readonly = await loadPrincipal(t.db, 'u-readonly');
    assert.ok(!assistantToolset({ db: t.db, cipher: null, me: readonly, touched: new Set(), propose: async () => ({}) }).some(x => x.name === 'propose_attendance_rules'), 'only with settings.manage');
    // a stored present (from before the round): read as excluded, everywhere
    await t.rules({ lateAbsentAfter: null, approvalMode: 'present' });
    assert.deepEqual((await t.call('GET', '/api/settings')).body.attendanceRules, { lateAbsentAfter: null, approvalMode: 'excluded' });
    const portal = await t.portalCard('s002');
    assert.deepEqual([portal.attendance.rules.approvalMode, portal.attendance.rules.calcLine, portal.attendance.overall.percent], ['excluded', OFF, 67]);
    assert.equal((await t.call('GET', '/api/student?id=s002')).body.attendance.overall.actual, 2 / 3);
    // the portal settings: show.late and show.approvals in a save are ignored (no 400), and their stored values stay
    const saved = await t.call('POST', '/api/portal/settings', { settings: { show: { late: true, approvals: false, photo: true } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.ok(!('late' in saved.body.settings.show) && !('approvals' in saved.body.settings.show));
    const stored = (await t.db.query("SELECT value FROM settings WHERE key = 'portal'")).rows[0].value;
    const show = (typeof stored === 'string' ? JSON.parse(stored) : stored).show;
    assert.deepEqual([show.late, show.approvals], [false, true]);
  } finally { await t.close(); }
});

test('calc-line round: the Excel file of an attendance report has the calculation line under the table, outside the filter', async () => {
  const sheet = { sheetName: 'נוכחות', columns: [{ header: 'שם' }, { header: 'כללי', type: 'percent' }], rows: [['א', 0.5], ['ב', 1]], note: ON };
  const xml = Buffer.from(await buildXlsx(sheet).arrayBuffer()).toString('utf8');
  assert.ok(xml.includes(`<row r="5"><c r="A5" t="inlineStr"><is><t xml:space="preserve">${ON}</t></is></c></row>`), 'two data rows, a blank row, then the line');
  assert.ok(xml.includes('<autoFilter ref="A1:B3"/>'), 'the filter covers the table only');
  assert.ok(!Buffer.from(await buildXlsx({ ...sheet, note: '' }).arrayBuffer()).toString('utf8').includes('r="A5"'), 'no note: no extra row');
});
