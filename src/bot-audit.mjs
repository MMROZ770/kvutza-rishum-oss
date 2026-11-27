// round 11, WP6 (students' inventory) / D34 (staff inventory): the bot's daily audit, its report to the managers, and the retention
// of the bot's stored texts. Everything here is a setting on the bot screen (/bot/admin: settings.bot2.audit and .retention);
// the defaults are the old Apps Script bot's (Code.gs): dailySystemAudit at 08:00 New York with one e-mail a day to the owner
// (plus one when the state changes or recovers, monitorNotice_ wording), and cleanup_ that dropped its per-sender state after 48 hours.
// - The audit runs from the bot's minute tick (src/bot.mjs), once a day at audit.time; with audit.recheckHours it checks again every
//   N hours and reports only a change. On Shabbat and Yom Tov nothing is sent: the day's report goes out after Shabbat ends.
// - Two servers never send the same report: the run is claimed in settings first (bot_audit_claim).
// - Retention runs once a day (any time, Shabbat included: it sends nothing): stored texts older than retention.days are removed.
import { getSetting, audit as auditLog, loadPrincipal } from './store.mjs';
import { can } from './permissions.mjs';
import { localDate, zonedTime, addDays } from './schedule.mjs';
import { recordFault } from './faults.mjs';
import { disabledFeatures } from './features.mjs';
import { inboxTimes } from './sms.mjs';
import { hebrewDate } from '../public/hebrew.mjs';
import { CHANNEL_LABEL, AUDIT_CHECKS, fillText } from '../public/bot-shared.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const HOUR = 3_600_000;
const money = n => `$${(Number(n) || 0).toFixed(2)}`;
const hmOf = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const whenText = ms => (ms ? `${hebrewDate(localDate(new Date(ms)), { style: 'short' })} ${hmOf(new Date(ms))}` : 'אף פעם');
const ANSWERED = ['answered', 'greeting', 'decided', 'command', 'proposal', 'request', 'held', 'draft'];
const SILENT = ['ignored', 'quiet', 'limited', 'reaction', 'language', 'blocked', 'outsider', 'closed'];
const STATE_KEY = 'bot_audit_state';

/**
 * Remove the bot's stored texts older than `days` (0 = keep everything). What stays: outcomes, reasons, costs and counts;
 * texts still needed (a reply waiting in the queue, a send whose result is unknown, a draft not yet handled, an open request).
 * @returns {Promise<{ log: number, outbox: number, drafts: number, requests: number }>}
 */
export async function purgeBotTexts(db, cipher, { days, parts = {}, now = new Date(), dryRun = false }) {
  const out = { log: 0, outbox: 0, drafts: 0, requests: 0 };
  if (!days) return out;
  const before = new Date(now.getTime() - days * 86_400_000);
  const empty = cipher.encrypt('');   // the queue's text column may not be empty: an encrypted empty text (the shortest token there is)
  const q = {
    log: ["bot_log WHERE at < $1 AND (in_enc IS NOT NULL OR out_enc IS NOT NULL) AND outcome <> 'held'", 'UPDATE bot_log SET in_enc = NULL, out_enc = NULL WHERE', [before]],
    outbox: ["bot_outbox WHERE created_at < $1 AND status IN ('sent', 'cancelled', 'failed', 'test') AND length(text_enc) > length($2)", 'UPDATE bot_outbox SET text_enc = $2 WHERE', [before, empty]],
    drafts: ["sms_incoming WHERE draft_enc IS NOT NULL AND COALESCE(draft_at, created_at) < $1 AND draft_state IN ('sent', 'dismissed', 'failed', 'none')", 'UPDATE sms_incoming SET draft_enc = NULL WHERE', [before]],
    requests: ["bot_requests WHERE body_enc IS NOT NULL AND created_at < $1 AND status <> 'open'", 'UPDATE bot_requests SET body_enc = NULL WHERE', [before]],
  };
  for (const [part, [where, update, args]] of Object.entries(q)) {
    if (parts[part] === false) continue;
    const cond = where.slice(where.indexOf(' WHERE ') + 7);
    out[part] = dryRun ? (await db.query(`SELECT count(*)::int AS n FROM ${where}`, args)).rows[0].n
      : (await db.query(`${update} ${cond} RETURNING 1`, args)).rows.length;
  }
  return out;
}

/**
 * @param {{ db: any, cipher: any, ai: any, transports?: any, now?: () => Date, config: () => Promise<any>, evant?: any, waSend?: Function|null,
 *   whatsapp?: () => any, calendar: { restAt: Function, nextAllowed: Function } }} deps
 */
export function botAudit({ db, cipher, ai, transports = {}, now = () => new Date(), config, evant = null, waSend = null, whatsapp = () => null, calendar }) {
  const { restAt } = calendar;

  /** one run of the checks. canary: false = never call the model (a run from a tool or the screen). Nothing is sent here. */
  async function runChecks(cfg, { canary = true } = {}) {
    const a = cfg.audit;
    const L = a.limits;
    const T = (key, vars) => fillText(a.texts[key] === '-' ? '' : a.texts[key], vars);
    const t = now();
    const day = 86_400_000;
    const problems = [], info = [], summary = [];
    const on = id => a.checks[id] !== false;
    const add = (id, key, vars = {}) => problems.push({ id, key, text: T(key, vars) });
    const check = async (id, fn) => {
      if (!on(id)) return;
      try { await fn(); } catch (error) { add(id, 'checkFailed', { בדיקה: AUDIT_CHECKS.find(c => c[0] === id)?.[1] ?? id }); console.error('bot audit', id, String(error.message).slice(0, 160)); }
    };
    const word = ch => fillText(cfg.admin.texts[!ch.enabled ? 'chOff' : ch.live ? 'chLive' : 'chTest']);

    await check('channels', async () => { for (const c of ['students', 'staff']) info.push(T('channelLine', { ערוץ: CHANNEL_LABEL[c], מצב: word(cfg[c]) })); });
    await check('ai', async () => { if (!ai?.configured) add('ai', 'ai'); });
    await check('canary', async () => {
      if (!canary || !ai?.configured || ai.demo) return;
      // the old bot: a tiny model call only after a day without a successful answer (26 hours), or after a recorded model error
      const r = (await db.query(`SELECT max(at) FILTER (WHERE model IS NOT NULL AND outcome <> 'error') AS ok, max(at) FILTER (WHERE outcome = 'error' AND COALESCE(reason, '') <> 'send-failed') AS bad
        FROM bot_log WHERE via <> 'sim' AND at > $1`, [new Date(t.getTime() - 30 * day)])).rows[0];
      const app = (await db.query("SELECT max(created_at) AS at FROM ai_messages WHERE role = 'assistant' AND created_at > $1", [new Date(t.getTime() - 30 * day)]).catch(() => ({ rows: [{}] }))).rows[0]?.at;
      const ok = Math.max(r.ok ? new Date(r.ok).getTime() : 0, app ? new Date(app).getTime() : 0);
      const bad = r.bad ? new Date(r.bad).getTime() : 0;
      if (t.getTime() - ok < L.canaryHours * HOUR && bad <= ok) return;
      try {
        const msg = await ai.run({ model: 'claude-haiku-5-5', effort: 'low', system: 'Reply with the single word OK.', messages: [{ role: 'user', content: 'OK?' }] });
        if (!(msg?.content ?? []).some(b => b.type === 'text' && String(b.text).trim())) throw new Error('empty');
      } catch { add('canary', 'canary'); }
    });
    await check('evant', async () => {
      if (!evant) return;
      try {
        if (evant.health) await evant.health();
        else if (evant.inbox) await evant.inbox({ limit: 1 });
        else if (evant.groups) await evant.groups();
      } catch { add('evant', 'evant'); }
    });
    const ours = (await db.query('SELECT max(received_at) AS at FROM sms_incoming')).rows[0]?.at;
    const oursMs = ours ? new Date(ours).getTime() : 0;
    await check('webhook', async () => {
      if (!evant?.inbox) return;
      let data;
      try { data = await evant.inbox({ limit: 10 }); } catch { return; }   // Evant not answering is the "evant" check's problem
      let newest = 0;
      for (const item of data?.items ?? []) { const { lastIn } = inboxTimes(item); const ms = lastIn ? Date.parse(lastIn) : 0; if (ms > newest) newest = ms; }
      const lag = L.lagMinutes * 60_000;
      if (newest && newest - oursMs > lag && t.getTime() - newest > lag) add('webhook', 'webhook', { באיבנט: whenText(newest), אצלנו: whenText(oursMs) });
    });
    await check('silence', async () => { if (t.getTime() - oursMs > L.quietHours * HOUR) add('silence', 'silence', { שעות: L.quietHours }); });
    await check('errors', async () => {
      const n = (await db.query("SELECT count(*)::int AS n FROM faults WHERE kind = 'bot' AND at > $1", [new Date(t.getTime() - day)])).rows[0].n;
      if (n >= L.faults) add('errors', 'errors', { מספר: n });
    });
    await check('outbox', async () => {
      const r = (await db.query(`SELECT count(*) FILTER (WHERE status = 'failed' AND created_at > $1)::int AS failed, count(*) FILTER (WHERE status = 'sending' AND send_after < $2)::int AS stuck,
        count(*) FILTER (WHERE status = 'waiting' AND send_after < $3)::int AS late FROM bot_outbox WHERE status IN ('failed', 'sending', 'waiting')`,
      [new Date(t.getTime() - day), new Date(t.getTime() - L.stuckMinutes * 60_000), new Date(t.getTime() - L.lateHours * HOUR)])).rows[0];
      if (r.failed) add('outbox', 'outboxFailed', { מספר: r.failed });
      if (r.stuck) add('outbox', 'outboxStuck', { מספר: r.stuck });
      if (r.late) add('outbox', 'outboxLate', { מספר: r.late, שעות: L.lateHours });
    });
    await check('uncertain', async () => {
      const n = (await db.query("SELECT count(*)::int AS n FROM message_recipients r JOIN messages m ON m.id = r.message_id WHERE r.status = 'uncertain' AND m.created_at > $1", [new Date(t.getTime() - 7 * day)])).rows[0].n;
      if (n) add('uncertain', 'uncertain', { מספר: n });
    });
    // round 22: no students' requests any more (nothing waits for a mashgiach's code); what is left: proposals that failed midway
    await check('requests', async () => {
      const r = (await db.query("SELECT count(*)::int AS failed FROM bot_requests WHERE status = 'failed' AND decided_at > $1", [new Date(t.getTime() - day)])).rows[0];
      if (r.failed) add('requests', 'requestsFailed', { מספר: r.failed });
    });
    await check('cost', async () => {
      const c = Number((await db.query("SELECT COALESCE(sum(cost), 0)::float AS c FROM bot_log WHERE via <> 'sim' AND at > $1", [new Date(t.getTime() - day)])).rows[0].c);
      if (c > L.costDay) add('cost', 'cost', { עלות: money(c), סף: money(L.costDay) });
    });
    if (a.summary) {
      const today = localDate(t);
      const rows = (await db.query(`SELECT channel, outcome, count(*)::int AS n, COALESCE(sum(cost), 0)::float AS cost FROM bot_log WHERE via <> 'sim' AND at >= $1 AND at < $2 GROUP BY channel, outcome`,
        [zonedTime(addDays(today, -1), '00:00'), zonedTime(today, '00:00')])).rows;
      for (const c of ['students', 'staff']) {
        const list = rows.filter(r => r.channel === c);
        const n = outs => list.filter(r => outs.includes(r.outcome)).reduce((s, r) => s + r.n, 0);
        summary.push(T('summaryLine', { ערוץ: CHANNEL_LABEL[c], נענו: n(ANSWERED), בלי_תשובה: n(SILENT), תקלות: n(['error']), עלות: money(list.reduce((s, r) => s + r.cost, 0)) }));
      }
      const month = (await db.query("SELECT COALESCE(sum(cost), 0)::float AS c FROM bot_log WHERE via <> 'sim' AND at >= $1", [zonedTime(`${today.slice(0, 7)}-01`, '00:00')])).rows[0].c;
      summary.push(T('monthCost', { עלות: money(month) }));
    }
    // one problem kind once (the signature decides whether a recheck reports a change)
    const signature = [...new Set(problems.map(p => p.key))].sort().join(',');
    return { at: t.toISOString(), problems: problems.map(({ id, key, text }) => ({ id, key, text })), info: info.filter(Boolean), summary: summary.filter(Boolean), signature };
  }

  /** the report (old monitorNotice_): subject by the state, the problems or "no action needed", the information and yesterday's summary */
  function compose(cfg, result, { recovered = false } = {}) {
    const a = cfg.audit;
    const T = (key, vars) => fillText(a.texts[key] === '-' ? '' : a.texts[key], vars);
    const bad = result.problems.length > 0;
    const subject = T(bad ? 'subjectBad' : 'subjectOk', { תאריך: hebrewDate(localDate(new Date(result.at))) });
    const parts = [bad ? [T('headBad'), ...result.problems.map(p => `• ${p.text}`)].filter(Boolean).join('\n') : T('bodyOk')];
    if (!bad && recovered) parts.push(T('recovered'));
    if (result.info.length) parts.push([T('infoHead'), ...result.info].filter(Boolean).join('\n'));
    if (result.summary.length) parts.push([T('summaryHead'), ...result.summary].filter(Boolean).join('\n'));
    parts.push(T('footer'));
    return { subject, body: parts.filter(Boolean).join('\n\n') };
  }

  /** the managers who get the report: the chosen ones, or (none chosen) every active user who manages the settings (the old bot: the owner) */
  async function recipients(cfg) {
    const rows = (await db.query('SELECT id FROM users WHERE is_active AND deleted_at IS NULL ORDER BY display_name')).rows;
    const out = [];
    for (const r of rows) {
      if (cfg.audit.userIds.length && !cfg.audit.userIds.includes(r.id)) continue;
      const p = await loadPrincipal(db, r.id).catch(() => null);
      if (p && can(p, 'settings.manage')) out.push(p);
    }
    return out;
  }
  async function send(cfg, report, users) {
    const done = [];
    const text = `${report.subject}\n${report.body}`.slice(0, 1500);
    for (const u of users) for (const ch of cfg.audit.channels) {
      try {
        if (ch === 'email' && u.email && transports.email) await transports.email(u.email, report.subject, report.body);
        else if (ch === 'sms' && u.phone && transports.sms) await transports.sms(u.phone, text);
        else if (ch === 'whatsapp' && u.phone && waSend && whatsapp?.()) await waSend(u.phone, text);
        else continue;
        done.push({ user: u.name, channel: ch });
      } catch (error) {
        recordFault(db, { kind: 'bot', severity: 'warn', summary: 'דוח הבדיקה היומית של הבוט לא נשלח.', details: { channel: ch, error: String(error.message).slice(0, 200) }, userId: u.id }).catch(() => {});
      }
    }
    return done;
  }

  const state = async () => (await getSetting(db, STATE_KEY, null)) ?? {};
  const saveState = s => db.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [STATE_KEY, JSON.stringify(s)]);
  /** the first server to claim this slot runs it; any other gets false */
  async function claim(key, slot) {
    const r = await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      WHERE settings.value->>'slot' IS DISTINCT FROM EXCLUDED.value->>'slot' RETURNING key`, [key, JSON.stringify({ slot })]);
    return r.rows.length > 0;
  }

  /** retention: once a day */
  async function retentionTick(cfg) {
    const r = cfg.retention;
    if (!r.days) return null;
    if (!await claim('bot_retention_claim', localDate(now()))) return null;
    const n = await purgeBotTexts(db, cipher, { days: r.days, parts: r.parts, now: now() });
    const total = Object.values(n).reduce((s, x) => s + x, 0);
    if (total) await auditLog(db, { userId: null, action: 'bot.retention', entity: 'settings', entityId: 'bot2', after: { days: r.days, ...n } }).catch(() => {});
    return n;
  }

  /**
   * The minute tick. Due once a day at audit.time (New York): the checks run, the report goes out (mode daily: every day; mode problems:
   * only with a problem, or when one that was reported is solved), and every problem is recorded in the faults list. With recheckHours,
   * every N hours after that the checks run again and a report goes out only when the problems changed.
   * @returns {Promise<{ ran: boolean, sent?: number, retention?: any }>}
   */
  async function tick() {
    const cfg = await config();
    const retention = await retentionTick(cfg).catch(error => { console.error('bot retention', error.message); return null; });
    const a = cfg.audit;
    const t = now();
    if (!a.enabled || restAt(t)) return { ran: false, retention };
    if ((await disabledFeatures(db)).includes('bot_audit')) return { ran: false, retention };
    const day = localDate(t);
    if (t < zonedTime(day, a.time)) return { ran: false, retention };
    const s = await state();
    const daily = s.reportDay !== day;
    const last = s.lastRunAt ? new Date(s.lastRunAt).getTime() : 0;
    const recheck = !daily && a.recheckHours > 0 && t.getTime() - last >= a.recheckHours * HOUR;
    if (!daily && !recheck) return { ran: false, retention };
    if (!await claim('bot_audit_claim', daily ? `d:${day}` : `r:${day}:${Math.floor((t.getTime() - zonedTime(day, a.time).getTime()) / (a.recheckHours * HOUR))}`)) return { ran: false, retention };
    const result = await runChecks(cfg, { canary: daily });
    const before = s.signature ?? '';
    const changed = result.signature !== before;
    const recovered = !result.signature && !!before;
    const wanted = daily ? (a.mode === 'daily' || !!result.signature || recovered) : changed;
    let sent = [];
    const report = compose(cfg, result, { recovered });
    if (wanted) sent = await send(cfg, report, await recipients(cfg));
    if (daily && a.faults) for (const p of result.problems) await recordFault(db, { kind: 'bot-audit', severity: 'warn', summary: p.text });
    await saveState({ reportDay: daily ? day : s.reportDay, lastRunAt: t.toISOString(), signature: result.signature,
      last: { ...result, ...report, sent: wanted ? { at: t.toISOString(), to: sent } : null }, lastSent: wanted ? { at: t.toISOString(), to: sent, subject: report.subject } : s.lastSent ?? null });
    return { ran: true, sent: sent.length, retention };
  }

  const routes = {
    /** the screen's data: the managers who may get the report, which senders exist, the last run, and the two feature switches */
    'GET /api/bot/audit': async ({ me }) => {
      need(me, 'settings.manage');
      const cfg = await config();
      const users = (await db.query('SELECT id FROM users WHERE is_active AND deleted_at IS NULL ORDER BY display_name')).rows;
      const admins = [];
      for (const r of users) { const p = await loadPrincipal(db, r.id).catch(() => null); if (p && can(p, 'settings.manage')) admins.push({ id: p.id, name: p.name, email: !!p.email, phone: !!p.phone }); }
      const off = await disabledFeatures(db);
      const s = await state();
      const t = now();
      const day = localDate(t);
      const due = zonedTime(day, cfg.audit.time);
      return { admins, recipients: (await recipients(cfg)).map(u => u.name), senders: { email: !!transports.email, sms: !!transports.sms, whatsapp: !!(waSend && whatsapp?.()) },
        features: { bot_commands: !off.includes('bot_commands'), bot_audit: !off.includes('bot_audit') }, last: s.last ?? null, lastSent: s.lastSent ?? null,
        next: cfg.audit.enabled ? (s.reportDay === day || t >= due ? zonedTime(addDays(day, 1), cfg.audit.time) : due).toISOString() : null };
    },
    /** the checks now. send: true = the report goes to the recipients now (whatever the mode); otherwise only shown. canary: false = no model call. */
    'POST /api/bot/audit/run': async ({ me, body }) => {
      need(me, 'settings.manage');
      const cfg = await config();
      const result = await runChecks(cfg, { canary: body?.canary !== false });
      const report = compose(cfg, result);
      let sent = null;
      if (body?.send === true) {
        sent = await send(cfg, report, await recipients(cfg));
        const s = await state();
        await saveState({ ...s, lastSent: { at: now().toISOString(), to: sent, subject: report.subject, manual: true } });
        await auditLog(db, { userId: me.id, action: 'bot.audit.send', entity: 'settings', entityId: 'bot2', after: { problems: result.problems.length, sent: sent.length } });
      }
      return { ...result, ...report, sent };
    },
    /** retention now: dryRun = only how many texts would go */
    'POST /api/bot/retention': async ({ me, body }) => {
      need(me, 'settings.manage');
      const cfg = await config();
      const r = cfg.retention;
      if (!r.days) return { days: 0, counts: { log: 0, outbox: 0, drafts: 0, requests: 0 }, dryRun: body?.dryRun !== false };
      const dryRun = body?.dryRun !== false;
      const counts = await purgeBotTexts(db, cipher, { days: r.days, parts: r.parts, now: now(), dryRun });
      if (!dryRun) await auditLog(db, { userId: me.id, action: 'bot.retention', entity: 'settings', entityId: 'bot2', after: { days: r.days, ...counts, manual: true } });
      return { days: r.days, counts, dryRun };
    },
  };

  return { tick, runChecks, compose, recipients, routes };
}
