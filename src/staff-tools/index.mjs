// round 11, P0: the registry of the staff (rabbis') channel of the bot.
// The staff channel offers the in-app assistant's tools (src/ai.mjs, chosen per topic in STAFF_TOOLS of src/bot-staff.mjs)
// plus the tools and fixed text commands that the work packages add here. Each package adds ONE file in this folder and
// ONE import line + ONE entry in MODULES below; nothing else in bot-staff.mjs or bot.mjs has to change.
//
// A module (default export of its file):
//   {
//     id: 'messages',                                          // unique, shown in errors and tests
//     topics: { messages: ['propose_message_bulk'] },          // topic → tool names. A topic is a switch on the bot screen
//                                                              // (STAFF_TOPICS in public/bot-shared.mjs; a new topic needs one line there).
//     tools: ctx => [{ name, description, input_schema, run: async input => result }],
//                                                              // built for every message, with the staff member's context (below).
//                                                              // Only names declared in `topics` are offered. A name equal to an
//                                                              // assistant tool replaces that tool in the bot (not in the app),
//                                                              // also for a person the module offers nothing to (staffDeclaredTools).
//     commands: [{ id, channel: 'staff', match: /^עזרה$/ | (text, ctx) => boolean, run: async ctx => ({ reply }) | null }],
//                                                              // fixed text commands, checked in src/bot.mjs handle() before the model:
//                                                              // no model call, not counted in the daily limit, logged with outcome
//                                                              // 'command' and reason = id. null from run = not handled (goes on).
//   }
//
// Tool context (same as the assistant tools get, plus the bot's own): { db, cipher, me, propose, routes, now, ai, spend, mail, evant,
//   cfg, channel, phone, previewOnly, training, touched, channels, scope, nameOf, can, text, history }
//   - text / history: the staff member's message (a correction comes as 'תיקון להצעה הקודמת ("…"): …') and the conversation before it.
//   - propose(kind, exec, card): the ONLY way to write. exec = { route, body } or a bundle [{ route, body, kind?, card? }, ...]
//     (one code, executed in order; see src/bot-requests.mjs createAssistant). Use kind 'message' for a step that sends: it gets a
//     stable UUID idempotencyKey. card: { title, to, fields: [[label, value]], text, textLabel, footer } (shown in the code question).
//   - previewOnly: simulator in someone's name: propose() returns ### and nothing is saved. Never write in a tool's run().
// Command context: { db, cipher, me, student, phone, via, sim, text, cfg, now, requests, routes, evant, history }. In the simulator
//   (sim = true) a command must not change anything.

import attendance from './attendance.mjs';   // round 11 P5: attendance reports, lists in parts, follow-up
import approvals from './approvals.mjs';     // round 11 P6: approvals (list, new, update, cancel, restore), recent actions
import messages from './messages.mjs';      // P1 + P2: messages to students, Evant groups, self / staff / a phone; scheduling
import phones from './phones.mjs';          // P3: student phones and the Evant contact
import admin from './admin.mjs';   // P7: managing the bot, help, status and permissions commands
import mail from './mail.mjs';                // P4: e-mail (search by direction, read, propose_email)

/** @typedef {{ id: string, topics?: Record<string, string[]>, tools?: (ctx: any) => any[], commands?: any[] }} StaffToolModule */

/** @type {StaffToolModule[]} */
const MODULES = [
  // P1 messages, P2 schedule, P3 phones, P4 mail, P5 attendance, P6 approvals, P7 admin: one line each, e.g.
  // messages,
  attendance,
  approvals,
  messages,
  phones,
  admin,
  mail,
];

/** @type {StaffToolModule[]} */
export const staffToolModules = [...MODULES];

/** the shape of a module; a mistake in a package fails at start-up (and in the tests), not in the middle of a rabbi's message */
function check(m, list) {
  if (!m || typeof m.id !== 'string' || !m.id) throw new Error('staff tool module without id');
  if (list.filter(x => x?.id === m.id).length > 1) throw new Error(`staff tool module "${m.id}" is registered twice`);
  if (m.tools != null && typeof m.tools !== 'function') throw new Error(`staff tool module "${m.id}": tools must be a function of the context`);
  for (const [topic, names] of Object.entries(m.topics ?? {})) if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) throw new Error(`staff tool module "${m.id}": topic "${topic}" must list tool names`);
  for (const c of m.commands ?? []) if (!c?.id || !(c.match instanceof RegExp || typeof c.match === 'function') || typeof c.run !== 'function') throw new Error(`staff tool module "${m.id}": bad command`);
}
for (const m of MODULES) check(m, MODULES);

/** Registers a module at run time (tests, or a plug-in loaded later). Returns a function that removes it again. */
export function registerStaffToolModule(m) {
  check(m, [...staffToolModules, m]);
  staffToolModules.push(m);
  return () => { const i = staffToolModules.indexOf(m); if (i >= 0) staffToolModules.splice(i, 1); };
}

/** topic → tool names: the base map (the assistant's tools) merged with every module's topics. Live: includes run-time registrations. */
export function staffToolMap(base = {}) {
  const out = Object.fromEntries(Object.entries(base).map(([k, list]) => [k, [...list]]));
  for (const m of staffToolModules) for (const [topic, names] of Object.entries(m.topics ?? {})) {
    out[topic] = [...new Set([...(out[topic] ?? []), ...names])];
  }
  return out;
}

/**
 * round 11 P4: every tool name a module declares. Such a name belongs to the module in the bot: the assistant's tool of the same name is never
 * offered there, also when the module does not offer its own to this person (else a module that narrows access, e.g. the e-mail readers list
 * or the scope, would let the assistant's wider tool show through).
 */
export function staffDeclaredTools() {
  return new Set(staffToolModules.flatMap(m => Object.values(m.topics ?? {}).flat()));
}

/** the modules' tools for one message. A module that fails to build its tools is skipped (logged), so one package never stops the bot. */
export function staffExtraTools(ctx) {
  const out = [];
  for (const m of staffToolModules) {
    const declared = new Set(Object.values(m.topics ?? {}).flat());
    let list = [];
    try { list = m.tools?.(ctx) ?? []; } catch (error) { console.error(`staff tools ${m.id}`, String(error.message).slice(0, 200)); continue; }
    for (const t of list) if (t?.name && declared.has(t.name) && typeof t.run === 'function') out.push(t);
  }
  return out;
}

/**
 * The first fixed command that matches and handles the text (null = none). Checked by src/bot.mjs before the model.
 * @returns {Promise<{ id: string, reply: string, outcome?: string, reason?: string } | null>}
 */
export async function runBotCommand(channel, text, ctx) {
  const clean = String(text ?? '').trim();
  for (const m of staffToolModules) for (const c of m.commands ?? []) {
    if ((c.channel ?? 'staff') !== channel) continue;
    const hit = c.match instanceof RegExp ? c.match.test(clean) : c.match(clean, ctx);
    if (!hit) continue;
    const r = await c.run({ ...ctx, text: clean });
    if (r && typeof r.reply === 'string') return { id: c.id, ...r };
  }
  return null;
}
