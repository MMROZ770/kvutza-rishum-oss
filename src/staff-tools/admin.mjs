// round 11, P7 of the staff channel: the fixed commands (help, "?", what is waiting, the last action's status, permissions) and
// managing the bot by SMS (status, switching a channel off / on / to the air, blocking and opening access), the greeting and the
// friendly phrases. Every word and text comes from the settings (settings.bot2.admin, edited on the bot screen /bot/admin); the
// defaults are the old Apps Script bot's (public/bot-shared.mjs ADMIN_COMMANDS / ADMIN_TEXTS).
// What code enforces: who may use a command (permissions), that every change goes through the 3-digit code (src/bot-requests.mjs),
// and the matching of the words. A command never calls the model and is not counted in the daily limit.
// No static import of ./index.mjs, ../ai.mjs or ../bot-staff.mjs here: src/bot-tools.mjs imports this file, and those import it back.
import { can, PERMISSIONS, ROLE_DEFAULTS } from '../permissions.mjs';
import { intlPhone, formatPhone } from '../phones.mjs';
import { displayNames } from '../store.mjs';
import { disabledFeatures } from '../features.mjs';
import { nameMatches } from '../names.mjs';
import { saveBotConfig, botConfig } from '../bot-config.mjs';
import { assistantAction, assistantQuestion } from '../bot-requests.mjs';
import { hebrewDate } from '../../public/hebrew.mjs';
import { PERMISSION_LABELS } from '../../public/ui-labels.mjs';
import { ADMIN_COMMANDS, STAFF_TOPICS, TOPIC_HELP, CHANNEL_LABEL, ACCESS_MODES, fillText } from '../../public/bot-shared.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const hmOf = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const isoOf = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const money = n => `$${(Number(n) || 0).toFixed(2)}`;
const ROLE_WORD = { admin: 'אדמין', manager: 'מנהל', mashgiach: 'משגיח / רב כיתה', rav_kita: 'משגיח / רב כיתה', registrar: 'רושם', readonly: 'קריאה בלבד' };
/** the permissions the answer about a staff member names (the old answer: SMS, records, mailbox, family e-mail) */
const KEY_PERMISSIONS = [['students.view_full', 'נתוני תלמידים'], ['approvals.create', 'אישורים'], ['attendance.fix_past', 'תיקוני רישום'], ['notes.add', 'הערות'],
  ['messages.send', 'הודעות'], ['mail.view', 'מייל ההנהלה'], ['mail.send', 'שליחת מייל'], ['events.manage', 'אסיפות ומבחנים'], ['users.manage', 'ניהול משתמשים'], ['settings.manage', 'הגדרות']];
/** a topic of the help list needs one of these (besides having a tool in it); topics of other packages: having a tool is enough */
const TOPIC_PERMISSIONS = { approvals: ['approvals.create'], fixes: ['attendance.fix_past'], notes: ['notes.add'], messages: ['messages.send', 'mail.send'], mail: ['mail.view'], admin: ['settings.manage'] };
/** changing records or sending: without any of these the help says "read only" */
const DATA_WRITES = ['approvals.create', 'attendance.fix_past', 'attendance.mark', 'notes.add', 'messages.send', 'mail.send', 'students.edit', 'events.manage', 'settings.manage'];
const CHANNEL_CHANGE = {
  studentsOff: ['students', { enabled: false }], studentsOn: ['students', { enabled: true }], studentsLive: ['students', { live: true }], studentsTest: ['students', { live: false }],
  staffOff: ['staff', { enabled: false }], staffLive: ['staff', { live: true }], staffTest: ['staff', { live: false }],
};
const ROUTE = { config: 'POST /api/bot/config', access: 'POST /api/bot/access', phone: 'POST /api/bot/phones' };

/** the model's rules for the admin topic (plain text). Not appended to STAFF_RULES: the main session puts it in the editable guide (staff.guide). */
export const ADMIN_GUIDE = `# ניהול הבוט בהודעות (למי שמנהל את ההגדרות)
- מצב הבוט: bot_overview; הדוח של הבדיקה היומית: bot_audit_report.
- כיבוי, הפעלה, עלייה לאוויר או מעבר לבדיקה של ערוץ: propose_bot_channel. חסימה או שחרור של מספר טלפון: propose_bot_phone. פתיחה, חסימה או הסרה של גישת תלמיד: propose_bot_access (אחרי find_students). כל שינוי רק בהצעה עם קוד; אל תכתוב שבוצע.
- מספר של איש צוות לא חוסמים כאן: איש צוות מכבים במסך הבוט.
# הרשאות של איש צוות (למי שמנהל משתמשים)
- "מה מותר לרב X" / "איזה הרשאות יש ל...": staff_permissions, ותשובה קצרה מהתוצאה בלבד, בלי לנחש.`;

// ===== words and texts =====
/** the text as the commands compare it: no direction marks, single spaces, no punctuation at the end, lower case */
const norm = s => String(s ?? '').replace(/[‎‏‪-‮]/g, '').replace(/\s+/g, ' ').trim().replace(/[\s?？!.,;:]+$/u, '').trim().toLowerCase();
/** { rest } when the text is one of the words (with arg: starts with one of them; the rest is the argument), else null */
export function matchWords(text, words, arg = false) {
  const raw = String(text ?? '').trim();
  if (/^[?？]+$/.test(raw)) return (words ?? []).some(w => /^[?？]+$/.test(String(w).trim())) ? { word: '?', rest: '' } : null;
  const t = norm(raw);
  if (!t) return null;
  for (const w of [...(words ?? [])].sort((a, b) => String(b).length - String(a).length)) {
    const nw = norm(w);
    if (!nw) continue;
    if (t === nw) return { word: w, rest: '' };
    if (!arg || !t.startsWith(nw)) continue;
    const rest = t.slice(nw.length);
    if (/^\s/.test(rest) || /ל$/.test(nw)) return { word: w, rest: rest.trim() };
  }
  return null;
}
/** a text from the settings, filled; "-" = leave the line out */
const txt = (cfg, key, vars) => { const v = cfg.admin.texts[key]; return !v || v.trim() === '-' ? '' : fillText(v, vars); };
const wordOf = (cfg, id) => cfg.admin.commands[id]?.words?.[0] ?? ADMIN_COMMANDS.find(c => c.id === id)?.words[0] ?? '';
const def = id => ADMIN_COMMANDS.find(c => c.id === id);
/** may this person use the command (permissions only) */
export function mayUse(c, me) {
  if (!me) return false;
  if (c.who === 'settings') return can(me, 'settings.manage');
  if (c.who === 'users') return can(me, 'users.manage') || can(me, 'users.create');
  return true;
}
/** switched on (its own switch, and the admin topic for the managers' commands) */
const isOn = (c, cfg) => cfg.admin.commands[c.id]?.enabled !== false && (c.who === 'all' || cfg.staff.topics.admin !== false);
const stateWord = (cfg, ch) => (!ch.enabled ? txt(cfg, 'chOff') : ch.live ? txt(cfg, 'chLive') : txt(cfg, 'chTest'));

// ===== greeting and friendly phrases (src/bot.mjs uses these) =====
/** "בוקר טוב הרב פרידמן,\n" (style rav: a rabbi by his name or role) or "שלום <the name in the card>,\n" */
export function greetingFor(cfg, me, at = new Date()) {
  const a = cfg.admin;
  const t = hmOf(at);
  const word = t >= a.greetMorning.from && t < a.greetMorning.to ? txt(cfg, 'greetMorning') : txt(cfg, 'greetOther');
  return word ? `${word} ${nameForGreeting(a.greetStyle, me)},\n` : '';
}
export function nameForGreeting(style, me) {
  const name = String(me?.name ?? '').trim();
  if (style !== 'rav' || !name) return name;
  const title = /^(הרב|הר[׳']|ר[׳']|רבי)\s+/;
  const rabbi = title.test(name) || ['mashgiach', 'rav_kita'].includes(me.role);
  const bare = name.replace(title, '').trim();
  return rabbi && bare ? `הרב ${bare.split(/\s+/).at(-1)}` : name;
}
/** the next phrase of the list for this phone (turns like the old bot's, counted from the bot's log), or '' when switched off */
export async function phraseFor(db, cfg, phone, kind) {
  const p = cfg.admin.phrases;
  const list = kind === 'complete' ? p.complete : p.preview;
  if (!p.enabled || !list.length || !phone) return '';
  const n = (await db.query("SELECT count(*)::int AS n FROM bot_log WHERE phone = $1 AND channel = 'staff' AND via <> 'sim' AND outcome = $2", [phone, kind === 'complete' ? 'decided' : 'proposal'])).rows[0]?.n ?? 0;
  return list[n % list.length];
}

// ===== the help list: the enabled topics in which this person has tools, and the commands he may use =====
async function offeredTopics(ctx) {
  const { cfg, me } = ctx;
  let names = null;
  try {
    const [{ assistantToolset }, { staffToolMap }, { staffExtraTools }] = await Promise.all([import('../ai.mjs'), import('../bot-staff.mjs'), import('./index.mjs')]);
    const fake = { db: ctx.db, cipher: ctx.cipher, mail: cfg.staff.topics.mail ? {} : null, me, touched: new Set(), ai: null, spend: () => {}, propose: async () => ({}), channels: { whatsapp: false },
      routes: ctx.routes ?? {}, now: ctx.now, evant: ctx.evant, cfg, channel: 'sms', phone: ctx.phone, previewOnly: true, training: false, scope: async () => [], nameOf: async () => null, can };
    const offered = new Set([...assistantToolset(fake), ...staffExtraTools(fake)].map(t => t.name));
    const map = staffToolMap();
    names = Object.fromEntries(Object.entries(map).map(([k, list]) => [k, list.filter(n => offered.has(n))]));
  } catch (error) { console.error('bot help', String(error.message).slice(0, 160)); }
  return STAFF_TOPICS.filter(([k]) => cfg.staff.topics[k])
    .filter(([k]) => !TOPIC_PERMISSIONS[k] || TOPIC_PERMISSIONS[k].some(p => can(me, p)))
    .filter(([k]) => !names || (names[k] ?? []).length > 0)
    .map(([k, label, hint]) => ({ key: k, label, hint, writes: !names ? !!TOPIC_PERMISSIONS[k] : (names[k] ?? []).some(n => /^propose_/.test(n)) }));
}
export async function helpText(ctx) {
  const { cfg, me } = ctx;
  const topics = await offeredTopics(ctx);
  const lines = [txt(cfg, 'helpIntro')];
  for (const t of topics) {
    const own = cfg.admin.topicHelp[t.key] ?? TOPIC_HELP[t.key];
    lines.push(`- ${t.label}: ${own ? fillText(own, { פקודה: wordOf(cfg, 'adminHelp') }) : t.hint}`);
  }
  if (!topics.length) lines.push(txt(cfg, 'helpNothing'));
  // the old bot's read-only sender: no changes to records and no messages (his own reminders still go by code)
  if (topics.length && !DATA_WRITES.some(p => can(me, p))) lines.push(txt(cfg, 'helpReadOnly'));
  if (topics.some(t => t.writes)) { lines.push(txt(cfg, 'helpCodes')); if (cfg.staff.yesConfirms) lines.push(txt(cfg, 'helpYes')); }
  const cmds = ADMIN_COMMANDS.filter(c => c.who !== 'settings' && c.id !== 'help' && isOn(c, cfg) && mayUse(c, me) && cfg.admin.commands[c.id].words.length)
    .map(c => `"${c.id === 'nudge' ? '?' : wordOf(cfg, c.id)}"${c.arg ? ' ושם' : ''}`);
  if (cmds.length) lines.push(`${txt(cfg, 'helpCommands')} ${cmds.join(' · ')}`.trim());
  return lines.filter(Boolean).join('\n');
}
function adminHelpText(cfg) {
  const list = ADMIN_COMMANDS.filter(c => c.who === 'settings' && c.id !== 'adminHelp' && isOn(c, cfg) && cfg.admin.commands[c.id].words.length)
    .map(c => `${wordOf(cfg, c.id)}${c.arg ? ' <שם או מספר>' : ''}`);
  return [txt(cfg, 'adminIntro'), list.length ? `${list.join('; ')}.` : '', txt(cfg, 'adminOutro')].filter(Boolean).join(' ');
}

// ===== what is waiting, and the last action =====
const openOf = async (db, userId, at) => (await db.query(`SELECT * FROM bot_requests WHERE status = 'open' AND expires_at > $1 AND origin = 'staff' AND requested_by = $2 AND $2 = ANY(recipients)
  AND action->>'type' = 'assistant' ORDER BY id DESC LIMIT 5`, [at, userId])).rows;
async function pendingReply(ctx, nudge) {
  const { db, cfg, me } = ctx;
  const at = ctx.now();
  const open = await openOf(db, me.id, at);
  // round 22: no students' requests wait for a staff member's code any more (they were removed), so only his own proposals
  if (open.length) {
    const row = open[0];
    const more = open.length > 1 ? txt(cfg, 'morePending', { קודים: open.slice(1).map(r => r.code).join(', ') }) : '';
    // shown again: a bare "כן" may confirm it right after (src/bot.mjs bareYes needs the bot's last word to be the proposal)
    return { reply: [assistantQuestion(row.action, row.code), more].filter(Boolean).join('\n'), outcome: 'proposal', proposals: [{ id: Number(row.id), code: row.code, preview: false }] };
  }
  const base = nudge ? ((ctx.history ?? []).length ? txt(cfg, 'nudgeHistory') : txt(cfg, 'nudgeEmpty')) : txt(cfg, 'noPending');
  return { reply: base };
}
async function lastReply(ctx) {
  const { db, cfg, me } = ctx;
  const row = (await db.query("SELECT * FROM bot_requests WHERE origin = 'staff' AND requested_by = $1 ORDER BY id DESC LIMIT 1", [me.id])).rows[0];
  if (!row) return { reply: txt(cfg, 'noLast') };
  const at = ctx.now();
  const when = d => (d ? `${hebrewDate(isoOf(new Date(d)), { style: 'short' })} ${hmOf(new Date(d))}` : '');
  let state;
  if (row.status === 'open' && new Date(row.expires_at) > at) state = [row.result ? txt(cfg, 'stateFailed', { סיבה: row.result }) : '', txt(cfg, 'stateOpen', { קוד: row.code, עד: hmOf(new Date(row.expires_at)) })].filter(Boolean).join(' ');
  else if (row.status === 'open' || row.status === 'expired') state = txt(cfg, 'stateExpired');
  else if (row.status === 'done') state = txt(cfg, 'stateDone', { מתי: when(row.decided_at) });
  else if (row.status === 'failed') state = txt(cfg, 'stateFailed', { סיבה: row.result ?? '' });
  else if (row.result === 'superseded') state = txt(cfg, 'stateSuperseded');
  else if (row.result === 'training') state = txt(cfg, 'stateTraining');
  else state = txt(cfg, 'stateDismissed');
  return { reply: txt(cfg, 'lastAction', { קוד: row.code, פעולה: String(row.summary ?? '').slice(0, 300), מצב: state }) };
}

// ===== permissions of a staff member =====
const titleLess = s => String(s ?? '').replace(/^(את\s+)?(ה?רב|הר[׳']|ר[׳'])\s+/, '').trim();
/** the user objects he may see (GET /api/users: all for a users manager, his own users for whoever only adds users) */
async function visibleUsers(routes, me) {
  const r = await routes['GET /api/users']({ me, url: new URL('http://local/'), body: {} });
  return { users: r.users ?? [], scopeNames: r.scopeNames ?? {} };
}
/** the code-built answer (the old assistantAccessAnswer_): role, students, what he may and may not, changes from the role, the bot */
export function permissionsAnswer(cfg, u, scopeNames = {}) {
  const role = u.role === 'rav_kita' ? 'mashgiach' : u.role;
  const p = { role, overrides: new Map(Object.entries(u.overrides ?? {})) };
  const scope = u.scopeAll ? 'כל התלמידים' : (() => {
    const g = (u.scopes ?? []).filter(s => s.kind === 'group').map(s => scopeNames[s.id] ?? s.id);
    const c = (u.scopes ?? []).filter(s => s.kind === 'class').map(s => scopeNames[s.id] ?? s.id);
    return [g.length ? `קבוצות ${g.join(', ')}` : '', c.length ? `כיתות ${c.join(', ')}` : ''].filter(Boolean).join('; ') || 'אין';
  })();
  const yes = KEY_PERMISSIONS.filter(([k]) => can(p, k)).map(([, w]) => w);
  const no = KEY_PERMISSIONS.filter(([k]) => !can(p, k)).map(([, w]) => w);
  const changes = Object.entries(u.overrides ?? {}).filter(([k, v]) => PERMISSIONS.includes(k) && v !== (ROLE_DEFAULTS[role]?.has(k) ?? false))
    .map(([k, v]) => `${v ? 'נוסף' : 'נשלל'}: ${PERMISSION_LABELS[k] ?? k}`);
  const staff = can(p, 'ai.use') || can(p, 'approvals.create');
  const bot = !staff ? 'לא בערוץ הרבנים (בלי עוזר AI ובלי אישורים)' : !(u.phones ?? []).length ? 'אין טלפון בכרטיס המשתמש' : cfg.staff.users[u.id]?.enabled === false ? txt(cfg, 'chOff') : 'פעיל';
  return txt(cfg, 'permAnswer', { שם: u.display_name ?? u.name ?? '', תפקיד: ROLE_WORD[u.role] ?? u.role, היקף: scope, יכול: yes.join(', ') || '—', בלי: no.join(', ') || '—',
    שינויים: changes.length ? `\n${txt(cfg, 'permChanged', { שינויים: changes.join('; ') })}` : '', בבוט: bot });
}
async function permissionsReply(ctx, query) {
  const { cfg, me } = ctx;
  const q = titleLess(query);
  if (!q) return { reply: txt(cfg, 'permNone', { שם: query }) };
  const { users, scopeNames } = await visibleUsers(ctx.routes, me);
  let hits = users.filter(u => nameMatches(u.display_name ?? '', q) || nameMatches(titleLess(u.display_name), q));
  const exact = hits.filter(u => titleLess(u.display_name) === q || u.display_name === q);
  if (exact.length === 1) hits = exact;
  if (!hits.length) return { reply: txt(cfg, 'permNone', { שם: q }) };
  if (hits.length > 1) return { reply: txt(cfg, 'permMany', { שמות: hits.slice(0, 6).map(u => u.display_name).join(', ') }) };
  return { reply: permissionsAnswer(cfg, hits[0], scopeNames) };
}
function myPermissionsReply(ctx) {
  const { cfg, me } = ctx;
  const u = { id: me.id, display_name: me.name, role: me.role, overrides: Object.fromEntries(me.overrides ?? new Map()), scopeAll: me.scopeAll ?? !['rav_kita', 'registrar'].includes(me.role),
    scopes: [...(me.scopes?.groups ?? [])].map(id => ({ kind: 'group', id })).concat([...(me.scopes?.classes ?? [])].map(id => ({ kind: 'class', id }))), phones: [me.phone].filter(Boolean) };
  return ctx.db.query('SELECT id, name FROM registration_groups UNION ALL SELECT id, name FROM classes').then(r => ({ reply: permissionsAnswer(cfg, u, Object.fromEntries(r.rows.map(x => [x.id, x.name]))) }));
}

// ===== managing the bot =====
const call = (ctx, key, { query = {}, body = {} } = {}) => {
  const url = new URL('http://local/');
  for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
  return ctx.routes[key]({ me: ctx.me, url, body });
};
async function botStatusReply(ctx) {
  const { cfg, db } = ctx;
  const o = await call(ctx, 'GET /api/bot/overview');
  const faults = (await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'bot' AND at > $1", [new Date(ctx.now().getTime() - 86_400_000)])).rows[0].n;
  const sum = (s, list) => list.reduce((n, k) => n + (s.outcomes[k]?.today ?? 0), 0);
  const lines = ['students', 'staff'].map(ch => txt(cfg, 'botChannel', { ערוץ: CHANNEL_LABEL[ch], מצב: stateWord(cfg, cfg[ch]), נענו: sum(o[ch], ['answered', 'greeting', 'decided', 'command', 'proposal', 'request']),
    בלי_תשובה: sum(o[ch], ['ignored', 'quiet', 'limited', 'reaction', 'language', 'blocked', 'outsider', 'closed']), תקלות: sum(o[ch], ['error']), עלות: money(o[ch].costToday) }));
  lines.push(txt(cfg, 'botFoot', { בקשות: o.openRequests, בתור: Object.values(o.waiting ?? {}).reduce((n, x) => n + x, 0), תקלות_יממה: faults, עלות_חודש: money(o.costMonth) }));
  return { reply: lines.filter(Boolean).join('\n') };
}
async function accessList(ctx) { return call(ctx, 'GET /api/bot/access'); }
async function studentsStatusReply(ctx) {
  const { cfg } = ctx;
  const a = await accessList(ctx);
  return { reply: txt(cfg, 'studentsStatus', { מצב: stateWord(cfg, cfg.students), גישה: ACCESS_MODES.find(m => m[0] === a.mode)?.[1] ?? a.mode, עם_גישה: a.counts.allowed, חסומים: a.counts.blocked,
    מספרים: cfg.blockedPhones.length, פקודה: wordOf(cfg, 'adminHelp') }) };
}
async function blockedReply(ctx) {
  const { cfg } = ctx;
  const a = await accessList(ctx);
  const items = [...a.students.filter(s => s.state === 'blocked').map(s => s.name), ...cfg.blockedPhones.map(p => formatPhone(p))];
  if (!items.length) return { reply: txt(cfg, 'blockedNone') };
  const shown = items.slice(0, 30);
  return { reply: [txt(cfg, 'blockedHead'), ...shown.map(x => `- ${x}`), items.length > shown.length ? `ועוד ${items.length - shown.length}` : '', txt(cfg, 'blockedFoot', { פקודה: wordOf(cfg, 'unblock') })].filter(Boolean).join('\n') };
}

/** a proposal from a command: a real one with a code, or in the simulator only shown (###) and never saved */
async function proposeFrom(ctx, kind, exec, card) {
  const intro = ctx.sim ? '' : await phraseFor(ctx.db, ctx.cfg, ctx.phone, 'preview').catch(() => '');
  if (ctx.sim) {
    const action = { ...assistantAction(kind, exec, card), ...(ctx.cfg.staff.training ? { training: true } : {}) };
    return { reply: assistantQuestion(action, '###'), outcome: 'proposal', proposals: [{ id: null, code: '###', preview: true }] };
  }
  const row = await ctx.requests.createAssistant({ channel: ctx.via, phone: ctx.phone, userId: ctx.me.id, kind, exec, card, supersede: true });
  return { reply: [intro, row.question].filter(Boolean).join('\n'), outcome: 'proposal', proposals: [{ id: Number(row.id), code: row.code, preview: false }] };
}
async function channelReply(ctx, id) {
  const { cfg } = ctx;
  const [ch, change] = CHANNEL_CHANGE[id];
  const cur = cfg[ch];
  const key = Object.keys(change)[0];
  if (cur[key] === change[key]) return { reply: txt(cfg, 'same', { ערוץ: CHANNEL_LABEL[ch], מצב: stateWord(cfg, cur) }) };
  const after = { ...cur, ...change };
  return proposeFrom(ctx, 'bot_config', { route: ROUTE.config, body: { patch: { [ch]: change }, confirmLive: change.live === true } },
    { title: def(id).label, to: CHANNEL_LABEL[ch], fields: [['עכשיו:', stateWord(cfg, cur)], ['אחרי:', stateWord(cfg, after)], ...(id === 'staffOff' ? [['שים לב:', 'הפעלה מחדש רק במסך הבוט']] : [])] });
}

/** a student or a phone from the command's argument */
async function targetOf(ctx, rest) {
  const raw = String(rest ?? '').replace(/^(את|לתלמיד|תלמיד|ל)\s+/, '').trim();
  if (!raw) return { error: 'bad' };
  const { studentsInScope } = await import('../staff.mjs');
  const all = await studentsInScope(ctx.db, ctx.me);
  const names = displayNames(all);
  const digits = raw.replace(/\D/g, '');
  if (/^[+\d\s().-]+$/.test(raw) && digits.length >= 7) {
    const phone = intlPhone(raw);
    if (!phone) return { error: 'bad' };
    const students = all.filter(s => s.status !== 'left' && (intlPhone(s.phone) === phone || intlPhone(s.phone_alt) === phone));
    const staff = (await ctx.db.query('SELECT id, display_name, phone, extra_phones FROM users WHERE is_active AND deleted_at IS NULL')).rows.find(u => intlPhone(u.phone) === phone || (u.extra_phones ?? []).some(x => intlPhone(x) === phone));
    return { phone, label: formatPhone(phone), students: students.map(s => ({ ...s, name: names.get(s.id) })), staff };
  }
  const hits = all.filter(s => s.status !== 'left' && nameMatches(names.get(s.id) ?? '', raw)).map(s => ({ ...s, name: names.get(s.id) }));
  const exact = hits.filter(s => s.name === raw);
  return { query: raw, students: exact.length === 1 ? exact : hits };
}
const oneStudent = (cfg, t) => (!t.students.length ? { reply: txt(cfg, 'notFound', { שם: t.query ?? t.label }) } : t.students.length > 1 ? { reply: txt(cfg, 'many', { שמות: t.students.slice(0, 6).map(s => s.name).join(', ') }) } : null);
const accessState = async (db, id) => (await db.query('SELECT state FROM bot_access WHERE student_id = $1', [id])).rows[0]?.state ?? null;
/** unblocking returns to the state before the block (the access log keeps it): open again, or back to the access method's default */
async function stateBeforeBlock(db, id) {
  const d = (await db.query("SELECT detail FROM bot_access_log WHERE student_id = $1 AND action = 'block' ORDER BY id DESC LIMIT 1", [id])).rows[0]?.detail;
  return d?.before === 'open' ? 'open' : 'remove';
}
const accessStep = (ids, state, me, card) => ({ route: ROUTE.access, body: { ids, state, note: `בהודעה מ${me.name}` }, kind: 'bot_access', card });
const phoneStep = (phone, blocked, card) => ({ route: ROUTE.phone, body: { phone, blocked }, kind: 'bot_phone', card });
async function blockReply(ctx, rest) {
  const { cfg } = ctx;
  const t = await targetOf(ctx, rest);
  if (t.error) return { reply: txt(cfg, 'badTarget', { פקודה: wordOf(cfg, 'block') }) };
  if (t.phone) {
    if (t.staff) return { reply: txt(cfg, 'staffPhone', { שם: t.staff.display_name }) };
    if (cfg.blockedPhones.includes(t.phone)) return { reply: txt(cfg, 'alreadyBlocked', { מי: t.label }) };
    const who = t.students.length === 1 ? ` (${t.students[0].name})` : '';
    return proposeFrom(ctx, 'bot_phone', phoneStep(t.phone, true), { title: 'חסימת מספר בבוט', to: `${t.label}${who}`, fields: [['אחרי:', 'הבוט לא עונה למספר הזה']] });
  }
  const bad = oneStudent(cfg, t);
  if (bad) return bad;
  const s = t.students[0];
  if (await accessState(ctx.db, s.id) === 'blocked') return { reply: txt(cfg, 'alreadyBlocked', { מי: s.name }) };
  return proposeFrom(ctx, 'bot_access', accessStep([s.id], 'blocked', ctx.me), { title: 'חסימה בבוט', to: s.name, fields: [['אחרי:', 'הבוט לא עונה לו']] });
}
async function unblockReply(ctx, rest) {
  const { cfg, db, me } = ctx;
  const t = await targetOf(ctx, rest);
  if (t.error) return { reply: txt(cfg, 'badTarget', { פקודה: wordOf(cfg, 'unblock') }) };
  const steps = [];
  let who;
  if (t.phone) {
    who = t.label;
    if (cfg.blockedPhones.includes(t.phone)) steps.push(phoneStep(t.phone, false, { title: 'שחרור מספר בבוט', to: t.label }));
    const s = t.students.length === 1 ? t.students[0] : null;
    if (s && await accessState(db, s.id) === 'blocked') {
      const back = await stateBeforeBlock(db, s.id);
      steps.push(accessStep([s.id], back, me, { title: 'שחרור חסימה בבוט', to: s.name, fields: [['אחרי:', back === 'open' ? 'גישה פתוחה' : 'לפי שיטת הגישה']] }));
    }
  } else {
    const bad = oneStudent(cfg, t);
    if (bad) return bad;
    const s = t.students[0];
    who = s.name;
    if (await accessState(db, s.id) === 'blocked') {
      const back = await stateBeforeBlock(db, s.id);
      steps.push(accessStep([s.id], back, me, { title: 'שחרור חסימה בבוט', to: s.name, fields: [['אחרי:', back === 'open' ? 'גישה פתוחה' : 'לפי שיטת הגישה']] }));
    }
    for (const p of [intlPhone(s.phone), intlPhone(s.phone_alt)].filter(Boolean)) if (cfg.blockedPhones.includes(p)) steps.push(phoneStep(p, false, { title: 'שחרור מספר בבוט', to: `${formatPhone(p)} (${s.name})` }));
  }
  if (!steps.length) return { reply: txt(cfg, 'notBlocked', { מי: who }) };
  return proposeFrom(ctx, steps.length > 1 ? 'bundle' : steps[0].kind, steps.length > 1 ? steps : steps[0], steps.length > 1 ? { title: `שחרור חסימה: ${who}` } : steps[0].card);
}
async function openReply(ctx, rest) {
  const { cfg } = ctx;
  const t = await targetOf(ctx, rest);
  if (t.error) return { reply: txt(cfg, 'badTarget', { פקודה: wordOf(cfg, 'open') }) };
  const bad = oneStudent(cfg, t);
  if (bad) return bad;
  const s = t.students[0];
  const state = await accessState(ctx.db, s.id);
  if (state !== 'blocked') {
    const row = (await accessList(ctx)).students.find(x => x.id === s.id);
    if (row?.allowed) return { reply: txt(cfg, 'hasAccess', { מי: s.name }) };
  }
  return proposeFrom(ctx, 'bot_access', accessStep([s.id], 'open', ctx.me), { title: 'פתיחת גישה לבוט', to: s.name, fields: state === 'blocked' ? [['שים לב:', 'החסימה תוסר']] : [] });
}

// ===== the commands =====
const RUN = {
  help: async ctx => ({ reply: await helpText(ctx) }),
  nudge: ctx => pendingReply(ctx, true),
  pending: ctx => pendingReply(ctx, false),
  last: ctx => lastReply(ctx),
  myPermissions: ctx => myPermissionsReply(ctx),
  permissions: (ctx, rest) => permissionsReply(ctx, rest),
  botStatus: ctx => botStatusReply(ctx),
  studentsStatus: ctx => studentsStatusReply(ctx),
  blocked: ctx => blockedReply(ctx),
  adminHelp: async ctx => ({ reply: adminHelpText(ctx.cfg) }),
  block: (ctx, rest) => blockReply(ctx, rest),
  unblock: (ctx, rest) => unblockReply(ctx, rest),
  open: (ctx, rest) => openReply(ctx, rest),
  ...Object.fromEntries(Object.keys(CHANNEL_CHANGE).map(id => [id, ctx => channelReply(ctx, id)])),
};
const commands = ADMIN_COMMANDS.map(c => ({
  id: `admin.${c.id}`,
  channel: 'staff',
  // the words come from the settings; the switch of the command and of the admin topic are checked here too
  match: (text, ctx) => !!ctx?.cfg?.admin && isOn(c, ctx.cfg) && !!matchWords(text, ctx.cfg.admin.commands[c.id]?.words, !!c.arg),
  run: async ctx => {
    if (!ctx.me || (await disabledFeatures(ctx.db)).includes('bot_commands')) return null;
    // the old bot answered nothing at all to a manager's command from someone else (unavailableCapability_): silent, nothing changes
    if (!mayUse(c, ctx.me)) return { reply: '', outcome: 'ignored', reason: 'not-permitted' };
    const hit = matchWords(ctx.text, ctx.cfg.admin.commands[c.id].words, !!c.arg);
    if (!hit) return null;
    return RUN[c.id](ctx, hit.rest);
  },
}));

// ===== tools: the same management for the model (staff channel topic "admin") and for the in-app assistant =====
/**
 * @param {{ me: any, propose?: Function|null, routes?: Record<string, Function>|null, cfg?: any }} ctx
 */
export function adminAiTools(ctx) {
  const { me, propose, routes } = ctx;
  if (!routes || !me) return [];
  const tools = [];
  const usersManager = can(me, 'users.manage') || can(me, 'users.create');
  if (usersManager && routes['GET /api/users']) tools.push({
    name: 'staff_permissions', label: input => `בודק את ההרשאות של ${String(input.name ?? '').slice(0, 30)}`,
    description: 'מה מותר לאיש צוות במערכת ובבוט: התפקיד, אילו תלמידים, מה מותר ומה לא, מה שונה מברירת המחדל של התפקיד, והאם הוא פעיל בבוט. רק על משתמשים שהשואל מנהל.',
    input_schema: { type: 'object', properties: { name: { type: 'string', description: 'השם או חלק ממנו (בלי "הרב")' } }, required: ['name'] },
    run: async input => {
      const cfg = ctx.cfg ?? await routes['GET /api/bot/config']?.({ me, url: new URL('http://local/'), body: {} }).then(r => r.config).catch(() => null);
      const q = titleLess(input.name);
      const { users, scopeNames } = await visibleUsers(routes, me);
      const hits = users.filter(u => nameMatches(u.display_name ?? '', q) || nameMatches(titleLess(u.display_name), q)).slice(0, 6);
      if (!hits.length) return { found: 0, note: 'לא נמצא משתמש כזה מבין המשתמשים שהשואל מנהל' };
      return { found: hits.length, users: hits.map(u => ({ id: u.id, name: u.display_name, answer: cfg ? permissionsAnswer(cfg, u, scopeNames) : null, role: ROLE_WORD[u.role] ?? u.role,
        permissions: PERMISSIONS.filter(k => can({ role: u.role === 'rav_kita' ? 'mashgiach' : u.role, overrides: new Map(Object.entries(u.overrides ?? {})) }, k)).map(k => PERMISSION_LABELS[k] ?? k) })) };
    },
  });
  if (!can(me, 'settings.manage')) return tools;
  if (routes['POST /api/bot/audit/run']) tools.push({
    name: 'bot_audit_report', label: () => 'בודק את דוח הבדיקה היומית של הבוט',
    description: 'הבדיקה היומית של הבוט (חיבורים, תקלות, תור השליחה, בקשות, עלות) והדוח האחרון שנשלח למנהלים. fresh: true = לבדוק עכשיו (בלי לשלוח דוח).',
    input_schema: { type: 'object', properties: { fresh: { type: 'boolean' } } },
    run: async input => (input.fresh ? routes['POST /api/bot/audit/run']({ me, body: { send: false, canary: false } }) : routes['GET /api/bot/audit']({ me, url: new URL('http://local/'), body: {} })),
  });
  // only where the bot's routes exist (the same routes the code reply carries out)
  if (!propose || !routes['GET /api/bot/config'] || !routes[ROUTE.config] || !routes[ROUTE.phone]) return tools;
  tools.push({
    name: 'propose_bot_channel', label: input => `מכין ${({ off: 'כיבוי', on: 'הפעלה', live: 'עלייה לאוויר', test: 'מעבר לבדיקה' })[input.change] ?? 'שינוי'} של ${CHANNEL_LABEL[input.channel] ?? 'ערוץ'} לאישורך`,
    description: 'הצעה לכבות, להפעיל, להעלות לאוויר (הבוט שולח בעצמו לכולם) או להחזיר לבדיקה (טיוטות, ושליחה רק למספרי הבדיקה) ערוץ של הבוט: students (תלמידים) או staff (רבנים וצוות). לא נעשה דבר עד האישור.',
    input_schema: { type: 'object', properties: { channel: { type: 'string', enum: ['students', 'staff'] }, change: { type: 'string', enum: ['off', 'on', 'live', 'test'] } }, required: ['channel', 'change'] },
    run: async input => {
      if (!CHANNEL_LABEL[input.channel]) throw new Error('ערוץ לא מוכר');
      const change = { off: { enabled: false }, on: { enabled: true }, live: { live: true }, test: { live: false } }[input.change];
      if (!change) throw new Error('שינוי לא מוכר');
      const cfg = ctx.cfg ?? (await routes['GET /api/bot/config']({ me, url: new URL('http://local/'), body: {} })).config;
      const cur = cfg[input.channel];
      const key = Object.keys(change)[0];
      if (cur[key] === change[key]) return { unchanged: true, note: `${CHANNEL_LABEL[input.channel]} כבר ${stateWord(cfg, cur)}` };
      return propose('bot_config', { route: ROUTE.config, body: { patch: { [input.channel]: change }, confirmLive: change.live === true } },
        { title: { off: 'כיבוי', on: 'הפעלה', live: 'עלייה לאוויר', test: 'מעבר לבדיקה' }[input.change], icon: 'message', to: CHANNEL_LABEL[input.channel], fields: [['עכשיו:', stateWord(cfg, cur)], ['אחרי:', stateWord(cfg, { ...cur, ...change })]], confirm: 'מאשר' });
    },
  }, {
    name: 'propose_bot_phone', label: input => `מכין ${input.blocked === false ? 'שחרור' : 'חסימה'} של מספר בבוט לאישורך`,
    description: 'הצעה לחסום מספר טלפון בבוט (הבוט לא עונה לו בכלל, בשני הערוצים) או לשחרר אותו. מספר של איש צוות לא חוסמים כאן. לא נעשה דבר עד האישור.',
    input_schema: { type: 'object', properties: { phone: { type: 'string' }, blocked: { type: 'boolean', description: 'true = חסימה, false = שחרור' } }, required: ['phone', 'blocked'] },
    run: async input => {
      const phone = intlPhone(input.phone);
      if (!phone) throw new Error('מספר טלפון לא תקין');
      const r = await routes['GET /api/bot/config']({ me, url: new URL('http://local/'), body: {} });
      const staff = (r.staffUsers ?? []).find(u => intlPhone(u.phone) === phone);
      if (staff && input.blocked !== false) throw new Error(`המספר שייך לאיש צוות (${staff.name}); איש צוות מכבים במסך הבוט`);
      const blocked = input.blocked !== false;
      if (r.config.blockedPhones.includes(phone) === blocked) return { unchanged: true, note: blocked ? 'המספר כבר חסום' : 'המספר אינו חסום' };
      return propose('bot_phone', { route: ROUTE.phone, body: { phone, blocked } }, { title: blocked ? 'חסימת מספר בבוט' : 'שחרור מספר בבוט', icon: 'message', to: formatPhone(phone), confirm: 'מאשר' });
    },
  });
  return tools;
}

/** the same for the MCP connection (Claude, ChatGPT): through the bot's routes, with the same permission checks */
export function adminMcpTools() {
  const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  return [
    { name: 'bot_audit', title: 'הבדיקה היומית של הבוט', description: 'הדוח האחרון של הבדיקה היומית של הבוט (חיבורים, קליטת הודעות מאיבנט, תקלות, תור השליחה, בקשות, עלות), מתי נשלח ולמי. fresh: true = לבדוק עכשיו, בלי לשלוח דוח ובלי לקרוא למודל.',
      perm: 'settings.manage', input: obj({ fresh: { type: 'boolean' } }),
      run: (a, api) => (a.fresh ? api.call('POST /api/bot/audit/run', { body: { send: false, canary: false } }) : api.call('GET /api/bot/audit')) },
    { name: 'bot_audit_send', title: 'שליחת דוח הבדיקה של הבוט עכשיו', description: 'בודק עכשיו ושולח את הדוח למקבלים שבהגדרות (במייל, בסמס או בוואטסאפ, לפי ההגדרות).',
      perm: 'settings.manage', write: true, openWorld: true, input: obj({}), run: (_a, api) => api.call('POST /api/bot/audit/run', { body: { send: true } }) },
    { name: 'bot_retention', title: 'מחיקת טקסטים ישנים של הבוט', description: 'לפי תקופת השמירה שבהגדרות (retention.days): מוחק את נוסח ההודעות והתשובות הישנות ביומן הבוט, בתור, בטיוטות ובבקשות שנסגרו. dryRun: true (ברירת מחדל) = רק כמה יימחקו.',
      perm: 'settings.manage', write: true, destructive: true, idempotent: true, input: obj({ dryRun: { type: 'boolean' } }), run: (a, api) => api.call('POST /api/bot/retention', { body: { dryRun: a.dryRun !== false } }) },
    { name: 'bot_phone_set', title: 'חסימה או שחרור של מספר בבוט', description: 'blocked: true = הבוט לא עונה למספר הזה בכלל (בשני הערוצים); false = שחרור. שאר רשימת החסומים לא משתנה.',
      perm: 'settings.manage', write: true, idempotent: true, input: obj({ phone: { type: 'string' }, blocked: { type: 'boolean' } }, ['phone', 'blocked']), run: (a, api) => api.call('POST /api/bot/phones', { body: a }) },
  ];
}

// ===== routes =====
export function adminRoutes({ db }) {
  return {
    /** block or unblock one phone in the bot (both channels). Atomic for one number: the rest of the list stays as it is now. */
    'POST /api/bot/phones': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      const phone = intlPhone(body.phone);
      if (!phone) throw fail(400, 'מספר טלפון לא תקין');
      const blocked = body.blocked !== false;
      const cfg = await botConfig(db);
      const has = cfg.blockedPhones.includes(phone);
      if (has === blocked) return { ok: true, changed: false, blocked };
      const next = blocked ? [...cfg.blockedPhones, phone] : cfg.blockedPhones.filter(p => p !== phone);
      await saveBotConfig(db, me, { blockedPhones: next });
      return { ok: true, changed: true, blocked };
    },
  };
}

/** @type {import('./index.mjs').StaffToolModule} */
export default {
  id: 'admin',
  topics: { admin: ['bot_overview', 'propose_bot_access', 'propose_bot_channel', 'propose_bot_phone', 'staff_permissions', 'bot_audit_report'] },
  tools: ctx => adminAiTools(ctx),
  commands,
};
