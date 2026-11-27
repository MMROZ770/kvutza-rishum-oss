// round 11 P0: shared setup for end-to-end tests of the SMS bot (later packages reuse it: import { setupBot } from './bot-setup.mjs').
// The same world as setup() in test/round11-bot.test.mjs: demo data, a mashgiach of group friedman, a fake model, and incoming SMS
// through the real Evant webhook path. The Evant client is the in-memory one (src/integrations/evant.mjs createMemoryEvant), seeded
// with the test students and the staff as contacts, so every connector method works and nothing leaves the process.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openSeededDb, nyDate } from './seeded-db.mjs';
import { DEMO_USERS } from '../src/seed-demo.mjs';
import { createApp, demoTransports } from '../src/server.mjs';
import { internalCipher, hashPassword } from '../src/security.mjs';
import { intlPhone } from '../src/phones.mjs';
import { createMemoryEvant } from '../src/integrations/evant.mjs';

export const cipher = internalCipher('b1'.repeat(32));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const waitFor = async (fn, what = 'condition', ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout waiting for ${what}`); await sleep(30); }
};
export const nyToday = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + offsetDays * 86_400_000));
export const PASSWORD = 'mashgiach-pass-1234';
export const MASHGIACH = { id: 'u-ma', name: 'הרב אהרוני', phone: '+12125550101', email: 'ma@example.test' };
export const ADMIN_PHONE = '+12125550199';
/** fake model steps */
export const toolUse = (name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t-${Math.random()}`, name, input }], usage: { input_tokens: 1000, output_tokens: 50 } });
export const endTurn = text => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: {} });
/** the 3-digit code in the last code question sent to that phone */
export const codeOf = text => /לאישור נא להשיב (\d{3})/.exec(text ?? '')?.[1] ?? null;

/**
 * @param {{ shabbat?: boolean, students?: number, mail?: any, evantGroups?: { id: number, name: string, members?: number[] }[], now?: () => Date }} options   (mail: a fake mail client; default the demo one; evantGroups: more Evant groups; now: the server's clock, default the real one)
 * @returns {Promise<{ db, students, calls, out, transports, evant, calendar, call, sms, smsTo, lastTo, config, base, close }>}
 */
export async function setupBot({ shabbat = false, students: count = 30, mail = undefined, evantGroups = [], now = undefined } = {}) {
  // the demo data (a copy: test/seeded-db.mjs), of the server's New York day: the injected clock's, when there is one
  const db = await openSeededDb({ students: count, day: nyDate(now ? now() : new Date()) });
  await db.query("INSERT INTO settings (key, value) VALUES ('default_threshold', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ kind: 'count', value: 1 })]);
  await db.query("INSERT INTO users (id, display_name, email, phone, role, password_hash) VALUES ($1,$2,$3,$4,'mashgiach',$5)", [MASHGIACH.id, MASHGIACH.name, MASHGIACH.email, MASHGIACH.phone, await hashPassword(PASSWORD)]);
  await db.query("INSERT INTO user_scopes VALUES ($1, 'group', 'friedman')", [MASHGIACH.id]);
  await db.query('UPDATE users SET phone = $1 WHERE id = $2', [ADMIN_PHONE, 'u-admin']);
  const students = (await db.query("SELECT id, first_name, last_name, phone, group_id FROM students WHERE phone IS NOT NULL AND group_id = 'friedman' ORDER BY id LIMIT 6")).rows.map(s => ({ ...s, phone: intlPhone(s.phone) }));
  // the model: tools-less calls (students' channel, corrections) answer out.student(); the staff channel takes out.staff steps in order
  const calls = [];
  const out = { student: () => '<reply>הנוכחות שלך מתחילת השנה 80%.</reply>', staff: [] };
  const ai = { configured: true, errorText: () => null, run: async ({ system, messages, tools, toolChoice }) => {
    const last = messages.at(-1);
    calls.push({ system, messages: structuredClone(messages), tools: (tools ?? []).map(t => t.name), toolChoice: toolChoice ?? null, user: typeof last.content === 'string' ? last.content : '' });
    if (!tools?.length) return { content: [{ type: 'text', text: out.student(typeof last.content === 'string' ? last.content : '') }], usage: { input_tokens: 800, output_tokens: 40 } };
    const step = out.staff.shift();
    return typeof step === 'function' ? step({ messages, tools, toolChoice }) : step ?? endTurn('IGNORE');
  } };
  // Evant in memory: the students and the two staff members are contacts; one group (friedman) and the pilot group 777
  const contacts = [...students.map((s, i) => ({ id: 101 + i, name: `${s.first_name} ${s.last_name}`, phone: s.phone })), { id: 201, name: MASHGIACH.name, phone: MASHGIACH.phone }, { id: 202, name: 'אדמין', phone: ADMIN_PHONE }];
  const evant = createMemoryEvant({ contacts, groups: [{ id: 501, name: 'שיעור פרידמן', members: students.map((_, i) => 101 + i) }, { id: 777, name: 'נסיון', members: [101, 102] }, ...evantGroups] });
  // the webhook checks every incoming message against the Evant conversation: here every message sent to the hook "exists"
  const evantInbox = new Map();
  evant.conversation = async userId => ({ items: (evantInbox.get(Number(userId)) ?? []).map(message => ({ received: true, message })) });
  const transports = demoTransports();
  const calendar = { rest: shabbat, restAt: () => calendar.rest, nextAllowed: t => (calendar.rest ? new Date(new Date(t).getTime() + 26 * 3_600_000) : new Date(t)) };
  const server = createApp({ db, demo: true, cipher, transports, ai, sms: evant, botCalendar: calendar, mail, ...(now ? { now } : {}) }).listen(0, '127.0.0.1');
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
  await call('POST', '/api/login/password', { email: MASHGIACH.email, password: PASSWORD }, MASHGIACH.id);
  const hook = new URL((await call('POST', '/api/evant/webhook/new', {})).body.url).pathname;
  let n = 0;
  /** an incoming SMS through the Evant webhook; returns the bot's log row once it is handled */
  const sms = async (phone, text) => {
    const id = ++n;
    const userId = 9000 + id;
    evantInbox.set(userId, [text]);
    const res = await fetch(base + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inboxID: id, userID: userId, phone_number: phone, message: text, date: Math.floor(Date.now() / 1000) }) });
    assert.equal(res.status, 200);
    return waitFor(async () => (await db.query('SELECT l.* FROM bot_log l JOIN sms_incoming i ON i.id = l.sms_id WHERE i.inbox_id = $1', [id])).rows[0], `bot log for ${id}`);
  };
  const smsTo = (phone, re) => transports.log.filter(m => m.channel === 'sms' && m.to === phone && (!re || re.test(m.text)));
  const lastTo = phone => smsTo(phone).at(-1)?.text ?? '';
  const config = patch => call('POST', '/api/bot/config', { patch, confirmLive: true });
  return { db, students, calls, out, transports, evant, calendar, call, sms, smsTo, lastTo, config, base, close: async () => { server.close(); await db.close(); } };
}
