// Scheduled sends (HANDOFF-web task 4.13, stage 1): the one queue of the system, for every channel and every place a message is sent.
// A scheduled message is the same request the screen sends today, with a time (sendAt). It is checked in full when it is scheduled
// (the route runs with ctx.dryRun: recipients, addresses, length, the WhatsApp window at that time) and kept in scheduled_sends;
// at its time it runs once through the same route, in the name of the one who scheduled it and with his permissions at that moment.
// So there is no second way to send: the signature, unreliable addresses, test students and the one-time key apply to it too.
//
// The user's decisions (25.11.2026, the plan תזמון_שליחה_תוכנית_להערות.docx):
// - everything is fixed when it is scheduled (or edited): the recipients, the phones and e-mails, and the personal fields. The one
//   exception: whoever asked to stop getting messages, or an address the system already knows is blocked, by the time it is sent,
//   gets nothing, and that is written on the scheduled message, per recipient.
// - a message scheduled by a person (screen, assistant, MCP, the bot) goes out at its time, also on Shabbat and Yom Tov.
// - a retry only after a certain failure (nothing went out): after 1, 5 and 15 minutes. "Uncertain" is never sent again by itself.
// - more than lateMinutes (30, in the settings) after its time (the server was down): not sent; its owner is told ("late").
// - up to maxDays (90, in the settings) ahead, and at least a minute ahead. New York time always.
// - attachments of a scheduled e-mail are kept encrypted until it is sent; the temporary copy is emptied 7 days after it was sent
//   or cancelled (the user approved this deletion; only that copy, never the row).
// - who: whoever may send in the channel schedules in it (no new permission, no switch). Each one sees what he scheduled; the
//   admin and the manager see everything, and may cancel or "send now" (not edit: it goes out in the name of the one who wrote it).
//
// Routes (the screens of stage 2, the assistant and MCP use exactly these):
//   POST /api/messages/send | /api/sms/reply | /api/wa/send | /api/mail/send | /api/evant/phone-send  with sendAt: schedule
//   GET  /api/scheduled-sends            the list (?scope=mine|all, channel, student, history=1, id)
//   GET  /api/scheduled-sends/item       one message in full (?id): the request as it was sent, to edit or duplicate
//   POST /api/scheduled-sends/update     edit (only the one who scheduled it; everything, until it is sent)
//   POST /api/scheduled-sends/cancel     cancel (its owner, the admin, the manager)
//   POST /api/scheduled-sends/send-now   send now (its owner, the admin, the manager), in the name of its owner
//   POST /api/scheduled-sends/duplicate  a copy as a new message of the one who asks, for a time he gives
//   GET|POST /api/scheduled-sends/settings   lateMinutes, maxDays (saving: settings.manage)
//   POST /api/scheduled-sends/tick       run what is due now (settings.manage; the server does it every 15 seconds)
import { createHash } from 'node:crypto';
import { audit, getSetting, loadPrincipal } from './store.mjs';
import { can } from './permissions.mjs';
import { recordFault } from './faults.mjs';
import { toE164, contactOf } from './integrations/evant.mjs';
import { nyStamp, nyWallTime, checkSendAt, whenLabel } from './staff-messaging.mjs';
import { restAt as realRestAt, nextAllowed as realNextAllowed } from './tracking-core.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status }, extra);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** an internal symbol (not an HTTP route): the bot's own scheduling route reaches the queue through routes[SEND_QUEUE] */
export const SEND_QUEUE = Symbol.for('rishum.sendQueue');
/** the assistant's mark of a card the user approved (src/ai.mjs AI_APPROVED): the same global symbol */
const AI_APPROVED = Symbol.for('rishum.ai.approvedCard');
/** the send routes that take sendAt, and their channel */
export const SCHEDULE_ROUTES = { 'POST /api/messages/send': 'bulk', 'POST /api/sms/reply': 'sms', 'POST /api/wa/send': 'whatsapp', 'POST /api/mail/send': 'email', 'POST /api/evant/phone-send': 'sms' };
/** the permission of each channel, checked again at the moment of sending */
const PERM = { bulk: 'messages.send', sms: 'messages.send', whatsapp: 'messages.send', email: 'mail.send' };
export const SCHEDULE_DEFAULTS = { lateMinutes: 30, maxDays: 90 };
export const RETRY_MINUTES = [1, 5, 15];
export const STATUS_LABEL = { scheduled: 'ממתינה', sending: 'בשליחה', sent: 'נשלחה', failed: 'נכשלה', uncertain: 'לא ודאי', late: 'לא נשלחה בזמן', cancelled: 'בוטלה' };
export const CHANNEL_LABEL = { sms: 'סמס', whatsapp: 'וואטסאפ', email: 'מייל', bulk: 'הודעה לרבים' };
export const SOURCE_LABEL = { screen: 'מסך', ai: 'עוזר ה־AI', mcp: 'חיבור MCP', bot: 'הבוט' };
const OPEN = new Set(['scheduled']);
const TICK_MS = 15_000;
const STUCK_MS = 2 * 60_000;            // taken by a server and not finished after this: that server stopped (a restart)
const FILES_MAX = 15_000_000;
const KEEP_FILES_DAYS = 7;
const HISTORY_DAYS = 30;
export const FROZEN_NOTE = 'הנמענים, הכתובות והשדות האישיים נלקחו ברגע התזמון';

/** sendAt from a request: "YYYY-MM-DDTHH:mm" is New York wall time (the rule); an instant with a zone is taken as it is */
export function parseSendAt(value) {
  const s = String(value ?? '').trim();
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s)) return nyWallTime(s);
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)$/.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return new Date(t);
  }
  throw fail(400, 'מועד לא תקין: צריך תאריך ושעה מדויקים לפי שעון ניו יורק (YYYY-MM-DDTHH:mm)');
}
/** the settings, cleaned */
export function cleanScheduleSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const int = (v, min, max, d) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };
  return { lateMinutes: int(r.lateMinutes, 1, 1440, SCHEDULE_DEFAULTS.lateMinutes), maxDays: int(r.maxDays, 1, 365, SCHEDULE_DEFAULTS.maxDays) };
}
/**
 * The send key of the n-th call of a scheduled message's route (send_seq: never reset, also not by an edit): fixed for that call,
 * and never the scheduling key itself, so it cannot meet a key the route already saw (an immediate send that failed with it, or an
 * earlier version of the message). The same call twice (a restart) has the same key: the route sends it once.
 */
export function attemptKey(key, n) {
  const h = createHash('sha256').update(`scheduled-send:${key}:${n}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/**
 * What a failure of the route means: 'uncertain' (it may have gone out: never again by itself), 'final' (refused: a check, a
 * permission, an opt-out; trying again would not help), 'retry' (certain: the provider did not take it, nothing went out).
 * An error without a known point (no status) is uncertain, to be safe.
 */
export function classify(error) {
  if (error?.uncertain === true) return 'uncertain';
  const st = Number(error?.status);
  if (st >= 400 && st < 500) return 'final';
  if (st === 502 || st === 503) return 'retry';
  return 'uncertain';
}
const isoOf = v => (v ? new Date(v).toISOString() : null);
const brief = out => { try { const t = JSON.stringify(out ?? {}, (k, v) => (typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v)); return t.length > 8000 ? { summary: t.slice(0, 8000) } : JSON.parse(t); } catch { return {}; } };

/**
 * @param {{ db: any, cipher: any, routes: Record<string|symbol, Function>, now?: () => Date, calendar?: { restAt: Function, nextAllowed: Function } | null,
 *           notice?: (userId: string, n: any) => Promise<any>, evantSection?: (me: any) => Promise<any>, shutdown?: { stopping: boolean },
 *           holdFor?: (row: any) => Promise<string|null>, smsContact?: (phone: string) => Promise<any> }} deps
 * holdFor(row): a reason to hold a message at its time (the bot's switch "תזמון הודעות אישיות" is off for what the bot scheduled):
 * it waits, and goes when the hold ends, unless it is late by then. smsContact(phone): the Evant contact (opted out / blocked).
 */
export function sendQueue({ db, cipher, routes, now = () => new Date(), calendar = null, notice = null, evantSection = null, shutdown = { stopping: false }, holdFor = null, smsContact = null }) {
  const restAt = calendar?.restAt ?? realRestAt;
  const nextAllowed = calendar?.nextAllowed ?? realNextAllowed;
  const settings = async () => cleanScheduleSettings(await getSetting(db, 'scheduled_sends', {}));
  // everyone's scheduled messages (with their addresses): the admin and the manager only (docs/decisions.md), not every settings.manage
  const allOf = me => !!me && (me.role === 'admin' || me.role === 'manager');
  const keyFor = row => attemptKey(row.idempotency_key, row.send_seq);
  // a message taken and not started goes back as it was (the same call number: its key was never used)
  const release = (ids, extra = '') => db.query(`UPDATE scheduled_sends SET status = 'scheduled', attempts = GREATEST(attempts - 1, 0), send_seq = GREATEST(send_seq - 1, 0), claimed_at = NULL, started_at = NULL${extra}
    WHERE id = ANY($1::bigint[]) AND status = 'sending'`, [ids]);
  const mayList = me => !!me && (can(me, 'messages.send') || can(me, 'mail.send'));
  const needList = me => { if (!me) throw fail(401, 'לא מחובר'); if (!mayList(me)) throw fail(403, 'אין הרשאה'); };
  const inFlight = new Set();
  const ctxFor = (me, extra = {}) => ({ me, ip: 'schedule', url: new URL('http://local/'), req: { headers: {} }, res: null, ...extra });

  // ===== the shape of a row for the screens, the assistant and MCP =====
  const shabbatOf = at => (restAt(at) ? (() => { const after = nextAllowed(at); return { note: 'המועד בשבת קודש או ביום טוב. ההודעה תישלח בשבת, כפי שבחרת.', after: isoOf(after), afterNy: nyStamp(after), afterWhen: whenLabel(after) }; })() : null);
  function describe(r, me, names = null) {
    const mine = r.created_by === me.id;
    const open = OPEN.has(r.status);
    const frozenAt = r.frozen_at ?? r.created_at;
    return {
      id: Number(r.id), channel: r.channel, channelLabel: CHANNEL_LABEL[r.channel] ?? r.channel, source: r.source, sourceLabel: SOURCE_LABEL[r.source] ?? r.source,
      route: r.route, summary: r.summary, preview: r.preview ?? null, recipients: r.recipient_count ?? 0, studentIds: r.student_ids ?? [],
      sendAt: isoOf(r.send_at), sendAtNy: nyStamp(r.send_at), when: whenLabel(r.send_at), shabbat: open ? shabbatOf(new Date(r.send_at)) : null,
      status: r.status, statusLabel: STATUS_LABEL[r.status] ?? r.status, error: r.error ?? null, attempts: r.attempts ?? 0,
      nextAttemptAt: open && r.attempts ? isoOf(r.next_attempt_at) : null, sentAt: isoOf(r.sent_at), finishedAt: isoOf(r.finished_at), messageRef: r.message_ref ?? null,
      skipped: Array.isArray(r.result?.skipped) ? r.result.skipped : [], result: r.result ?? null,
      by: r.created_by, byName: names?.get(r.created_by) ?? r.display_name ?? r.created_by, mine,
      frozenAt: isoOf(frozenAt), frozenNote: `${FROZEN_NOTE}: ${whenLabel(frozenAt)}.`,
      editedAt: isoOf(r.edited_at), cancelledAt: isoOf(r.cancelled_at), createdAt: isoOf(r.created_at),
      canEdit: mine && open, canCancel: (mine || allOf(me)) && (open || r.status === 'late'), canSendNow: (mine || allOf(me)) && (open || r.status === 'late'),
      link: `/sms?tab=scheduled&id=${Number(r.id)}`,
      // the bot's list and tools read these (src/staff-tools/messages.mjs)
      held: false,
    };
  }
  /** a scheduled message is seen (and cancelled, sent now) by its owner, the admin and the manager */
  const visible = (r, me) => r && (r.created_by === me.id || allOf(me));
  async function rowById(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    return (await db.query('SELECT s.*, u.display_name FROM scheduled_sends s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = $1', [n])).rows[0] ?? null;
  }

  // ===== scheduling =====
  /** where a request came from: MCP, the assistant (a card the user approved, or carried out at once), the bot, or a screen */
  const sourceOf = ctx => (ctx?.ip === 'mcp' ? 'mcp' : ctx?.via === AI_APPROVED || ctx?.via === 'ai-auto' ? 'ai' : ctx?.ip === 'bot' ? 'bot' : 'screen');
  /** a short description of a scheduled request, from its check */
  function describeCheck(channel, check, body, summary) {
    const preview = String(check.preview ?? body.text ?? body.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || null;
    const n = Number(check.recipients ?? 1);
    const to = check.summary ?? (channel === 'bulk' ? `${n} נמענים` : String(check.to ?? (Array.isArray(body.to) ? body.to.join(', ') : body.phone ?? '')));
    return { preview, recipients: n, studentIds: [...new Set((check.studentIds ?? []).map(String))].slice(0, 2000),
      summary: String(summary || `${CHANNEL_LABEL[channel]} ${channel === 'bulk' ? 'ל־' : 'ל'}${to}`).slice(0, 500) };
  }
  /** the attachments of an e-mail, encrypted, as rows of this message; returns the references the stored request keeps */
  async function storeFiles(q, id, files) {
    const out = [];
    for (const f of files) {
      const row = (await q.query('INSERT INTO scheduled_send_files (scheduled_send_id, name, mime, size, content_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [id, f.name, f.mime, f.bytes.length, cipher.encryptBytes(f.bytes)])).rows[0];
      out.push({ fileId: Number(row.id), name: f.name, mime: f.mime, size: f.bytes.length });
    }
    return out;
  }
  /** the attachments of a scheduled e-mail back as the route takes them (dataUrl), at the moment of sending */
  async function loadFiles(row, refs = row.body?.attachments) {
    const list = Array.isArray(refs) ? refs : [];
    const out = [];
    for (const a of list) {
      if (a?.dataUrl) { out.push(a); continue; }
      const f = (await db.query('SELECT name, mime, content_enc FROM scheduled_send_files WHERE id = $1 AND scheduled_send_id = $2', [Number(a?.fileId), row.id])).rows[0];
      if (!f?.content_enc) throw fail(410, `הקובץ המצורף "${a?.name ?? ''}" כבר לא שמור (העותק הזמני נמחק). אפשר לשכפל את ההודעה ולצרף אותו שוב.`);
      out.push({ name: f.name, dataUrl: `data:${f.mime};base64,${cipher.decryptBytes(f.content_enc).toString('base64')}` });
    }
    return out;
  }

  /**
   * The full check of a request at a time, without sending: its route runs with ctx.dryRun = { at }. Returns the check and,
   * for an e-mail, its attachments (as bytes, to be stored).
   */
  async function check(me, route, body, at, ctx = null) {
    const handler = routes[route];
    if (!handler || !SCHEDULE_ROUTES[route]) throw fail(400, 'אי אפשר לתזמן את הפעולה הזו');
    const inner = { ...body };
    delete inner.sendAt;
    const out = await handler({ ...ctxFor(me), ...(ctx ? { ip: ctx.ip, via: ctx.via } : {}), body: inner, dryRun: { at } });
    if (!out?.dryRun) throw fail(500, 'בדיקת ההודעה לא הושלמה');
    const files = SCHEDULE_ROUTES[route] === 'email' && Array.isArray(out.attachments) ? out.attachments : [];
    if (files.reduce((n, f) => n + (f.bytes?.length ?? 0), 0) > FILES_MAX) throw fail(413, 'הקבצים המצורפים גדולים מדי (עד 15MB)');
    return { out, inner, files };
  }

  /** the answer to a request that was scheduled (or edited): what, when, and that the data was taken now */
  function scheduledAnswer(row, me, out = {}, extra = {}) {
    const d = describe(row, me);
    return { ok: true, scheduled: true, ...d, warnings: out.warnings ?? [], window: out.window ?? null,
      notice: `ההודעה תישלח ב${d.when}${d.recipients > 1 ? ` ל־${d.recipients} נמענים` : ''}. ${d.frozenNote} מי שיבקש הסרה עד המועד לא יקבל אותה. אפשר לערוך ולבטל עד רגע השליחה.`, ...extra };
  }

  /**
   * Schedule one request of a send route: the time is checked (a minute ahead at least, maxDays at most), the request is checked in
   * full through its route without sending, and it is kept. The scheduling key (idempotencyKey) is the send key: a double click
   * schedules once, and the message never goes out twice.
   */
  async function schedule(me, { route, body, sendAt, source = 'screen', summary = '', ctx = null, maxDays = null }) {
    if (!me) throw fail(401, 'לא מחובר');
    const channel = SCHEDULE_ROUTES[route];
    if (!channel) throw fail(400, 'אי אפשר לתזמן את הפעולה הזו');
    const key = String(body?.idempotencyKey ?? '');
    if (!UUID.test(key)) throw fail(400, 'חסר מזהה שליחה');
    const prior = (await db.query('SELECT * FROM scheduled_sends WHERE idempotency_key = $1', [key])).rows[0];
    if (prior) {
      if (prior.created_by !== me.id) throw fail(409, 'מזהה שליחה תפוס');
      return { ...scheduledAnswer({ ...prior, display_name: me.name }, me), repeated: true };
    }
    const s = await settings();
    const at = parseSendAt(sendAt);
    checkSendAt(at, { now: now(), days: Math.min(s.maxDays, maxDays ?? s.maxDays) });
    const { out, inner, files } = await check(me, route, body, at, ctx);
    const d = describeCheck(channel, out, inner, summary);
    const stored = { ...inner };
    delete stored.idempotencyKey;
    if (channel === 'email') delete stored.attachments;
    const t = now();
    const row = await db.tx(async q => {
      const r = (await q.query(`INSERT INTO scheduled_sends (created_by, route, body, summary, send_at, idempotency_key, channel, source, student_ids, recipient_count, preview, plan, frozen_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      [me.id, route, JSON.stringify(stored), d.summary, at, key, channel, source, d.studentIds, d.recipients, d.preview, out.plan ? JSON.stringify(out.plan) : null, t])).rows[0];
      if (!r) return null;
      if (files.length) {
        const refs = await storeFiles(q, r.id, files);
        r.body = { ...stored, attachments: refs };
        await q.query('UPDATE scheduled_sends SET body = $2 WHERE id = $1', [r.id, JSON.stringify(r.body)]);
      }
      return r;
    });
    if (!row) {
      const again = (await db.query('SELECT * FROM scheduled_sends WHERE idempotency_key = $1', [key])).rows[0];
      if (!again || again.created_by !== me.id) throw fail(409, 'מזהה שליחה תפוס');
      return { ...scheduledAnswer({ ...again, display_name: me.name }, me), repeated: true };
    }
    await audit(db, { userId: me.id, action: 'message.schedule', entity: 'scheduled_send', entityId: String(row.id),
      after: { route, channel, source, sendAt: at, recipients: d.recipients, summary: d.summary, attachments: files.length || undefined } });
    return scheduledAnswer({ ...row, display_name: me.name }, me, out);
  }

  /** wraps the send routes: a request with sendAt is scheduled instead of sent (a check without sending, or a run at its time, passes through) */
  function wrapSendRoutes() {
    for (const key of Object.keys(SCHEDULE_ROUTES)) {
      const inner = routes[key];
      if (!inner || inner.__scheduled) continue;
      const wrapped = async ctx => {
        const at = ctx?.body?.sendAt;
        if (at == null || at === '' || ctx.dryRun || ctx.schedule) return inner(ctx);
        return schedule(ctx.me, { route: key, body: ctx.body, sendAt: at, source: sourceOf(ctx), ctx });
      };
      wrapped.__scheduled = true;
      routes[key] = wrapped;
    }
  }

  // ===== running what is due =====
  async function finish(row, status, { error = null, result = null, code = null, ref = null } = {}) {
    const t = now();
    const res = result || code ? { ...(result ?? {}), ...(code ? { code } : {}) } : null;
    await db.query(`UPDATE scheduled_sends SET status = $2, error = $3, result = COALESCE($4::jsonb, result), message_ref = COALESCE($5, message_ref),
      finished_at = $6, sent_at = CASE WHEN $2 = 'sent' THEN $6 ELSE sent_at END, claimed_at = NULL WHERE id = $1`,
    [row.id, status, error ? String(error).slice(0, 500) : null, res ? JSON.stringify(res) : null, ref == null ? null : String(ref), t]);
    return { ...row, status, error, result: res ?? row.result, finished_at: t };
  }

  /** a bell notice to whoever scheduled it (and, when he lost his permission or is gone, to the admins), with a link to the message */
  async function notify(row, title, text, { admins = false } = {}) {
    if (!notice) return;
    const n = { title, body: `${row.summary}\n${text}`, context: { type: 'link', path: `/sms?tab=scheduled&id=${Number(row.id)}`, label: 'ההודעה המתוזמנת' } };
    const to = new Set([row.created_by]);
    if (admins) for (const u of (await db.query("SELECT id FROM users WHERE role = 'admin' AND is_active AND deleted_at IS NULL")).rows) to.add(u.id);
    for (const id of to) await notice(id, { ...n, createdBy: id }).catch(error => console.error('scheduled send notice', error.message));
  }
  const faultKind = ch => (ch === 'email' ? 'email' : ch === 'whatsapp' ? 'whatsapp' : 'sms');

  async function failedRun(row, error) {
    const kind = classify(error);
    const message = String(error?.message ?? error ?? 'שגיאה').slice(0, 400);
    if (kind === 'retry' && row.attempts <= RETRY_MINUTES.length) {
      const next = new Date(now().getTime() + RETRY_MINUTES[row.attempts - 1] * 60_000);
      await db.query("UPDATE scheduled_sends SET status = 'scheduled', next_attempt_at = $2, error = $3, claimed_at = NULL, started_at = NULL WHERE id = $1 AND status = 'sending'",
        [row.id, next, `ניסיון ${row.attempts} נכשל (שום דבר לא יצא): ${message}. ניסיון נוסף ב${whenLabel(next)}.`]);
      return { retry: true, next };
    }
    const status = kind === 'uncertain' ? 'uncertain' : 'failed';
    const code = error?.code && /^E_/.test(error.code) ? error.code : status === 'uncertain' ? 'E_SCHED_UNCERTAIN' : 'E_SCHED_FAILED';
    const skipped = code === 'E_OPTED_OUT' || code === 'E_UNRELIABLE' ? [{ to: row.body?.phone ?? (Array.isArray(row.body?.to) ? row.body.to.join(', ') : null), reason: message }] : undefined;
    const text = status === 'uncertain' ? `לא ברור אם ההודעה יצאה: ${message}. היא לא תישלח שוב לבד; כדאי לבדוק לפני ששולחים שוב.` : `ההודעה לא נשלחה: ${message}`;
    const done = await finish(row, status, { error: text, code, result: skipped ? { skipped } : null });
    await recordFault(db, { kind: faultKind(row.channel), severity: 'error', summary: `הודעה מתוזמנת ${status === 'uncertain' ? 'לא ודאית' : 'לא נשלחה'}: ${row.summary}`.slice(0, 200),
      details: { code, scheduledSendId: Number(row.id), route: row.route, attempts: row.attempts, error: message.slice(0, 200) }, userId: row.created_by });
    await notify(row, status === 'uncertain' ? 'הודעה מתוזמנת: לא ברור אם יצאה' : 'הודעה מתוזמנת לא נשלחה', text);
    return done;
  }

  /** a bulk message that went on in the background has finished: its result is kept, and a problem is told to its owner */
  async function afterBulk(row, stats) {
    const { skippedNow = [], ...done } = stats ?? {};
    // who was skipped at the moment of his SMS (asked Evant to stop) joins the ones skipped before sending, per recipient
    await db.query(`UPDATE scheduled_sends SET result = jsonb_set(COALESCE(result, '{}'::jsonb) || $2::jsonb, '{skipped}', COALESCE(result->'skipped', '[]'::jsonb) || $3::jsonb) WHERE id = $1`,
      [row.id, JSON.stringify({ done }), JSON.stringify(skippedNow)]).catch(() => {});
    if (done.failed || done.uncertain || skippedNow.length) await notify(row, 'הודעה מתוזמנת: חלק מהנמענים לא קיבלו', `נשלחו ${done.sent}, נכשלו ${done.failed}, לא ודאיים ${done.uncertain}${skippedNow.length ? `, דולגו ${skippedNow.length} (${skippedNow[0].reason})` : ''}. הפרטים בהודעה שנשלחה.`);
  }

  /**
   * One claimed message (status sending): late, the owner and his permission now, then its route with the same key (a retry: its
   * own fixed key). manual: "send now" (no lateness).
   */
  async function run(row, { manual = false } = {}) {
    const id = String(row.id);
    inFlight.add(id);
    try {
      const s = await settings();
      if (!manual) {
        // late from its time; a retry (the second attempt on) from the time of the retry
        const lateBy = now().getTime() - new Date(row.attempts > 1 && row.next_attempt_at ? row.next_attempt_at : row.send_at).getTime();
        if (lateBy > s.lateMinutes * 60_000) {
          const text = `לא נשלחה בזמן: השרת לא פעל במועד (איחור של ${Math.round(lateBy / 60_000)} דקות, יותר מ־${s.lateMinutes} שמותר בהגדרות). אפשר לשלוח עכשיו או לבטל.`;
          const done = await finish(row, 'late', { error: text, code: 'E_SCHED_LATE' });
          await recordFault(db, { kind: faultKind(row.channel), severity: 'warn', summary: `הודעה מתוזמנת לא נשלחה בזמן: ${row.summary}`.slice(0, 200), details: { code: 'E_SCHED_LATE', scheduledSendId: Number(row.id), lateMinutes: Math.round(lateBy / 60_000) }, userId: row.created_by });
          await notify(row, 'הודעה מתוזמנת לא נשלחה בזמן', text);
          return done;
        }
        // held (what the bot scheduled while the bot's switch is off): it waits, as before 4.13; when the hold ends it goes, unless late
        const hold = holdFor ? await holdFor(row).catch(() => null) : null;
        if (hold) {
          await db.query(`UPDATE scheduled_sends SET status = 'scheduled', attempts = GREATEST(attempts - 1, 0), send_seq = GREATEST(send_seq - 1, 0), claimed_at = NULL, started_at = NULL,
            next_attempt_at = $2, error = $3 WHERE id = $1 AND status = 'sending'`, [row.id, new Date(now().getTime() + 60_000), `ממתינה: ${hold}`]);
          return { ...row, status: 'scheduled', held: hold };
        }
      }
      const me = await loadPrincipal(db, row.created_by).catch(() => null);
      if (!me || !can(me, PERM[row.channel] ?? 'messages.send')) {
        const text = !me ? 'מי שתזמן אותה כבר אינו משתמש פעיל במערכת, ולכן היא לא נשלחה.' : 'למי שתזמן אותה כבר אין הרשאה לשלוח בערוץ הזה, ולכן היא לא נשלחה.';
        const done = await finish(row, 'failed', { error: text, code: 'E_SCHED_PERMISSION' });
        await recordFault(db, { kind: faultKind(row.channel), severity: 'warn', summary: `הודעה מתוזמנת לא נשלחה (הרשאה): ${row.summary}`.slice(0, 200), details: { code: 'E_SCHED_PERMISSION', scheduledSendId: Number(row.id) }, userId: row.created_by });
        await notify(row, 'הודעה מתוזמנת לא נשלחה', text, { admins: true });
        return done;
      }
      const handler = routes[row.route];
      if (!handler) return failedRun(row, fail(503, 'הפעולה אינה זמינה'));
      // a single SMS (the exception of the plan's question 2): who asked Evant to stop getting SMS by now, or is blocked there, gets
      // nothing; written as skipped, not tried at all (a failed lookup does not stop it: Evant refuses such a number anyway)
      const us = row.route === 'POST /api/sms/reply' && smsContact ? toE164(row.body?.phone) : null;
      if (us) {
        const c = await Promise.resolve(smsContact(us)).then(contactOf, () => null);
        if (c && (c.deleted || c.blocked || c.optedOut)) return failedRun(row, fail(409, 'הנמען ביקש להפסיק לקבל הודעות בסמס (או חסום באיבנט) עד המועד', { code: 'E_OPTED_OUT' }));
      }
      let body;
      try {
        body = { ...row.body, idempotencyKey: keyFor(row) };
        delete body.sendAt;
        if (row.channel === 'email' && Array.isArray(row.body?.attachments) && row.body.attachments.length) body.attachments = await loadFiles(row);
      } catch (error) { return failedRun(row, error); }
      await db.query('UPDATE scheduled_sends SET started_at = $2 WHERE id = $1', [row.id, now()]);
      let out;
      try {
        out = await handler(ctxFor(me, { body, schedule: { id: Number(row.id), plan: row.plan ?? null, at: row.send_at, onDone: stats => afterBulk(row, stats) } }));
      } catch (error) { return failedRun(row, error); }
      // "already done" for this call's own key: the route saw it before (a restart). Sent only if its record says so; never assumed
      if (out?.repeated) {
        const p = await (PROBES[row.route]?.(keyFor(row)) ?? Promise.resolve({ state: 'unknown' })).catch(() => ({ state: 'unknown' }));
        if (p.state !== 'sent') return failedRun(row, fail(500, 'הנתיב ענה שההודעה כבר טופלה, ואין רישום שהיא נשלחה', { uncertain: true }));
        return finish(row, 'sent', { ref: p.ref ?? out.id ?? null, result: { ...brief(out), confirmed: true } });
      }
      if (out?.allSkipped) {
        const text = `אף נמען לא קיבל את ההודעה: ${out.skipped?.[0]?.reason ?? 'כולם דולגו'}.`;
        const done = await finish(row, 'failed', { error: text, code: 'E_ALL_SKIPPED', result: brief(out), ref: out.id });
        await notify(row, 'הודעה מתוזמנת לא נשלחה', text);
        return done;
      }
      const done = await finish(row, 'sent', { result: brief(out), ref: out?.id ?? null });
      await audit(db, { userId: row.created_by, action: 'message.schedule_sent', entity: 'scheduled_send', entityId: id, after: { route: row.route, messageRef: out?.id ?? null, attempts: row.attempts, manual } });
      const skipped = Array.isArray(out?.skipped) ? out.skipped.length : 0;
      if (skipped || out?.failed || out?.uncertain) await notify(row, 'הודעה מתוזמנת: חלק מהנמענים לא קיבלו', [skipped ? `${skipped} דולגו (${out.skipped[0].reason})` : null, out.failed ? `${out.failed} נכשלו` : null, out.uncertain ? `${out.uncertain} לא ודאיים` : null].filter(Boolean).join(', '));
      return done;
    } finally { inFlight.delete(id); }
  }

  /** what to do with a message a server took and did not finish (it stopped): by the route's own record of the key */
  const PROBES = {
    'POST /api/messages/send': async k => { const m = (await db.query('SELECT id FROM messages WHERE idempotency_key = $1', [k])).rows[0]; return m ? { state: 'sent', ref: m.id } : { state: 'none' }; },
    'POST /api/sms/reply': async k => {
      const m = (await db.query('SELECT id FROM messages WHERE idempotency_key = $1', [k])).rows[0];
      if (!m) return { state: 'none' };
      const r = (await db.query('SELECT status FROM message_recipients WHERE message_id = $1 LIMIT 1', [m.id])).rows[0];
      return r?.status === 'sent' ? { state: 'sent', ref: m.id } : { state: 'unknown', ref: m.id };
    },
    'POST /api/wa/send': async k => { const m = (await db.query('SELECT id, status FROM wa_messages WHERE client_key = $1', [k])).rows[0]; return !m ? { state: 'none' } : ['sent', 'delivered', 'read'].includes(m.status) ? { state: 'sent', ref: m.id } : { state: 'unknown', ref: m.id }; },
    'POST /api/mail/send': async k => { const m = (await db.query('SELECT status, gmail_id FROM mail_outbox WHERE key = $1', [k])).rows[0]; return !m ? { state: 'none' } : m.status === 'sent' ? { state: 'sent', ref: m.gmail_id } : { state: 'unknown' }; },
    'POST /api/evant/phone-send': async k => { const m = (await db.query('SELECT id, status FROM staff_sends WHERE idempotency_key = $1', [k])).rows[0]; return !m ? { state: 'none' } : m.status === 'sent' ? { state: 'sent', ref: m.id } : { state: 'unknown', ref: m.id }; },
  };
  /**
   * After a restart: a message that was taken and not finished goes back to the queue when it is certain it did not start (its
   * route was not called, or the route has no record of its key); it is "sent" when the route recorded it as sent; otherwise
   * "uncertain", and never sent again by itself. A bulk message goes on from the next recipient (src/messages.mjs).
   */
  async function recoverStuck() {
    const rows = (await db.query("SELECT * FROM scheduled_sends WHERE status = 'sending' AND claimed_at < $1 ORDER BY id LIMIT 50", [new Date(now().getTime() - STUCK_MS)])).rows;
    let n = 0;
    for (const row of rows) {
      if (inFlight.has(String(row.id))) continue;
      // back as it was: the same call number (its key was never used by the route)
      const back = async () => db.query(`UPDATE scheduled_sends SET status = 'scheduled', attempts = GREATEST(attempts - 1, 0), send_seq = GREATEST(send_seq - 1, 0), claimed_at = NULL, started_at = NULL
        WHERE id = $1 AND status = 'sending' AND claimed_at = $2`, [row.id, row.claimed_at]);
      if (!row.started_at) { await back(); n++; continue; }
      const p = await (PROBES[row.route]?.(keyFor(row)) ?? Promise.resolve({ state: 'unknown' })).catch(() => ({ state: 'unknown' }));
      if (p.state === 'none') await back();
      else if (p.state === 'sent') await finish(row, 'sent', { ref: p.ref ?? null, result: { recovered: true } });
      else {
        const text = 'השרת הופעל מחדש בדיוק בזמן השליחה, ולא ברור אם ההודעה יצאה. היא לא תישלח שוב לבד; כדאי לבדוק לפני ששולחים שוב.';
        await finish(row, 'uncertain', { error: text, code: 'E_SCHED_UNCERTAIN', ref: p.ref ?? null });
        await recordFault(db, { kind: faultKind(row.channel), severity: 'error', summary: `הודעה מתוזמנת לא ודאית (הפעלה מחדש): ${row.summary}`.slice(0, 200), details: { code: 'E_SCHED_UNCERTAIN', scheduledSendId: Number(row.id) }, userId: row.created_by });
        await notify(row, 'הודעה מתוזמנת: לא ברור אם יצאה', text);
      }
      n++;
    }
    return n;
  }

  let lastPurge = 0;
  /** the temporary copies of attachments: emptied 7 days after the message was sent, cancelled or ended otherwise (the row stays) */
  async function purgeFiles(force = false) {
    if (!force && now().getTime() - lastPurge < 10 * 60_000) return 0;
    lastPurge = now().getTime();
    const r = await db.query(`UPDATE scheduled_send_files f SET content_enc = NULL, purged_at = $1 FROM scheduled_sends s
      WHERE f.scheduled_send_id = s.id AND f.content_enc IS NOT NULL AND s.status IN ('sent','failed','uncertain','late','cancelled')
        AND COALESCE(s.finished_at, s.cancelled_at, s.sent_at) < $2 RETURNING f.id`, [now(), new Date(now().getTime() - KEEP_FILES_DAYS * 86_400_000)]);
    return r.rows.length;
  }

  let ticking = false;
  /** what is due: each message is taken once (scheduled → sending in one statement, SKIP LOCKED), then run in order */
  async function tick() {
    if (ticking || shutdown.stopping) return 0;
    ticking = true;
    let sent = 0;
    try {
      await recoverStuck();
      await purgeFiles();
      const t = now();
      const due = (await db.query(`UPDATE scheduled_sends SET status = 'sending', claimed_at = $1, started_at = NULL, attempts = attempts + 1, send_seq = send_seq + 1 WHERE id IN
        (SELECT id FROM scheduled_sends WHERE status = 'scheduled' AND COALESCE(next_attempt_at, send_at) <= $1 ORDER BY COALESCE(next_attempt_at, send_at), id LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING *`, [t])).rows
        .sort((a, b) => new Date(a.next_attempt_at ?? a.send_at) - new Date(b.next_attempt_at ?? b.send_at) || Number(a.id) - Number(b.id));
      for (let i = 0; i < due.length; i++) {
        if (shutdown.stopping) {
          // the server is stopping: what was taken and not started goes back, for the next server
          await release(due.slice(i).map(r => r.id));
          break;
        }
        const done = await run(due[i]).catch(async error => { console.error('scheduled send', error.message); return failedRun(due[i], error).catch(() => null); });
        if (done?.status === 'sent') sent++;
      }
    } finally { ticking = false; }
    return sent;
  }
  let timer = null;
  const start = () => { if (!timer) { timer = setInterval(() => tick().catch(error => console.error('scheduled sends', error.message)), TICK_MS); timer.unref?.(); } };

  // ===== the routes =====
  const routesOut = {
    'GET /api/scheduled-sends': async ({ me, url }) => {
      needList(me);
      const p = url?.searchParams ?? new URLSearchParams();
      const all = allOf(me) && p.get('scope') !== 'mine';         // the admin and the manager: everyone's, unless "mine"
      const history = p.get('history') === '1';
      const channel = ['sms', 'whatsapp', 'email', 'bulk'].includes(p.get('channel')) ? p.get('channel') : null;
      const source = ['screen', 'ai', 'mcp', 'bot'].includes(p.get('source')) ? p.get('source') : null;
      const student = p.get('student') ? String(p.get('student')).slice(0, 60) : null;
      const one = p.get('id') ? Number(p.get('id')) : null;
      const rows = (await db.query(`SELECT s.id, s.created_by, s.route, s.summary, s.send_at, s.status, s.error, s.idempotency_key, s.cancelled_by, s.cancelled_at, s.sent_at, s.created_at,
          s.channel, s.source, s.student_ids, s.recipient_count, s.preview, s.attempts, s.next_attempt_at, s.finished_at, s.message_ref, s.frozen_at, s.edited_by, s.edited_at,
          s.result, u.display_name
        FROM scheduled_sends s LEFT JOIN users u ON u.id = s.created_by
        WHERE ($1 OR s.created_by = $2) AND ($3::text IS NULL OR s.channel = $3) AND ($4::text IS NULL OR s.student_ids @> ARRAY[$4::text])
          AND ($5::bigint IS NULL OR s.id = $5) AND ($8::text IS NULL OR s.source = $8)
          AND (s.status IN ('scheduled','sending') OR ($6 AND COALESCE(s.finished_at, s.created_at) > $7) OR $5::bigint IS NOT NULL)
        ORDER BY (s.status IN ('scheduled','sending')) DESC, CASE WHEN s.status IN ('scheduled','sending') THEN s.send_at END ASC, s.send_at DESC, s.id LIMIT 300`,
      [all, me.id, channel, student, Number.isInteger(one) ? one : null, history, new Date(now().getTime() - HISTORY_DAYS * 86_400_000), source])).rows;
      const items = rows.map(r => describe(r, me));
      const extra = evantSection && can(me, 'messages.send') ? await evantSection(me).catch(() => null) : null;
      const s = await settings();
      return { items, personal: items, all, canSeeAll: allOf(me), settings: s, timeZone: 'America/New_York', now: isoOf(now()),
        evant: extra?.evant ?? [], evantError: extra?.evantError ?? null, evantConnected: !!extra?.evantConnected, receipts: extra?.receipts ?? [], link: extra?.link ?? null };
    },

    'GET /api/scheduled-sends/item': async ({ me, url }) => {
      needList(me);
      const row = await rowById(url?.searchParams?.get('id'));
      if (!visible(row, me)) throw fail(404, 'ההודעה המתוזמנת לא נמצאה');
      const files = (await db.query('SELECT id, name, mime, size, purged_at FROM scheduled_send_files WHERE scheduled_send_id = $1 ORDER BY id', [row.id])).rows
        .map(f => ({ fileId: Number(f.id), name: f.name, mime: f.mime, size: f.size, kept: !f.purged_at }));
      const plan = row.plan && typeof row.plan === 'object' ? row.plan : null;
      return { item: describe(row, me), request: { route: row.route, body: row.body }, files,
        recipients: plan ? plan.recipients.slice(0, 2000).map(r => ({ studentId: r.studentId, name: plan.names?.[r.studentId] ?? null, channel: r.channel, audience: r.audience, address: r.address })) : null };
    },

    /** edit: only the one who scheduled it, and only while it waits. Everything may change (time, text, recipients...); it is checked again in full. */
    'POST /api/scheduled-sends/update': async ({ me, body }) => {
      needList(me);
      const row = await rowById(body?.id);
      if (!visible(row, me)) throw fail(404, 'ההודעה המתוזמנת לא נמצאה');
      if (row.created_by !== me.id) throw fail(403, 'רק מי שתזמן את ההודעה יכול לערוך אותה (היא נשלחת בשמו). אפשר לשכפל אותה כהודעה שלך ולבטל את המקורית.');
      if (!OPEN.has(row.status)) throw fail(409, row.status === 'sending' ? 'ההודעה כבר בשליחה, ולא שונה דבר.' : `ההודעה ${STATUS_LABEL[row.status] ?? row.status}, ואין מה לערוך.`);
      const s = await settings();
      const at = body.sendAt != null && body.sendAt !== '' ? parseSendAt(body.sendAt) : new Date(row.send_at);
      checkSendAt(at, { now: now(), days: s.maxDays });
      const channel = row.channel;
      const given = body.body && typeof body.body === 'object' && !Array.isArray(body.body);
      const next = given ? { ...body.body } : { ...row.body };
      // an e-mail's attachments: kept ones by fileId (of this message), new ones as dataUrl; no attachments field = as they were.
      // Only the time changed: the same stored copies stay.
      const sameFiles = channel === 'email' && (!given || !('attachments' in next));
      if (channel === 'email') next.attachments = await loadFiles(row, sameFiles ? row.body?.attachments : next.attachments);
      const { out, inner, files: checked } = await check(me, row.route, { ...next, idempotencyKey: row.idempotency_key }, at);
      const files = sameFiles ? [] : checked;
      const d = describeCheck(channel, out, inner, body.summary ?? (row.source === 'bot' ? row.summary : ''));
      const stored = { ...inner };
      delete stored.idempotencyKey;
      if (channel === 'email') { delete stored.attachments; if (sameFiles && Array.isArray(row.body?.attachments) && row.body.attachments.length) stored.attachments = row.body.attachments; }
      const t = now();
      const updated = await db.tx(async q => {
        const r = (await q.query(`UPDATE scheduled_sends SET body = $2, summary = $3, send_at = $4, next_attempt_at = NULL, attempts = 0, error = NULL, student_ids = $5, recipient_count = $6,
          preview = $7, plan = $8, frozen_at = $9, edited_by = $10, edited_at = $9 WHERE id = $1 AND status = 'scheduled' AND created_by = $10 RETURNING *`,
        [row.id, JSON.stringify(stored), d.summary, at, d.studentIds, d.recipients, d.preview, out.plan ? JSON.stringify(out.plan) : null, t, me.id])).rows[0];
        if (!r) return null;
        if (files.length) {
          // the e-mail's attachments, stored again as they are now (the ones kept and the new ones); the earlier copies are no longer
          // referenced, and are emptied with the others 7 days after the message ends
          r.body = { ...stored, attachments: await storeFiles(q, r.id, files) };
          await q.query('UPDATE scheduled_sends SET body = $2 WHERE id = $1', [r.id, JSON.stringify(r.body)]);
        }
        return r;
      });
      if (!updated) throw fail(409, 'ההודעה כבר בשליחה או שהשתנתה, ולא שונה דבר.');
      await audit(db, { userId: me.id, action: 'message.schedule_edit', entity: 'scheduled_send', entityId: String(row.id), before: { sendAt: row.send_at, summary: row.summary }, after: { sendAt: at, summary: d.summary, recipients: d.recipients } });
      return scheduledAnswer({ ...updated, display_name: row.display_name }, me, out, { edited: true });
    },

    'POST /api/scheduled-sends/cancel': async ({ me, body }) => {
      needList(me);
      const row = await rowById(body?.id);
      if (!visible(row, me)) throw fail(404, 'ההודעה המתוזמנת לא נמצאה');
      const done = (await db.query("UPDATE scheduled_sends SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, finished_at = $3 WHERE id = $1 AND status IN ('scheduled','late') RETURNING id", [row.id, me.id, now()])).rows[0];
      if (!done) {
        if (row.status === 'cancelled') return { ok: true, repeated: true, id: Number(row.id), summary: row.summary };
        throw fail(409, row.status === 'sending' ? 'ההודעה נשלחת ממש עכשיו, ואי אפשר לבטל אותה.' : row.status === 'sent' ? 'ההודעה כבר נשלחה.' : `ההודעה ${STATUS_LABEL[row.status] ?? row.status}, ואין מה לבטל.`);
      }
      await audit(db, { userId: me.id, action: 'message.schedule_cancel', entity: 'scheduled_send', entityId: String(row.id), after: { summary: row.summary, sendAt: row.send_at, by: row.created_by } });
      return { ok: true, id: Number(row.id), summary: row.summary };
    },

    /** send now: in the name of the one who scheduled it, with his permissions; also a message that was not sent in time */
    'POST /api/scheduled-sends/send-now': async ({ me, body }) => {
      needList(me);
      const row = await rowById(body?.id);
      if (!visible(row, me)) throw fail(404, 'ההודעה המתוזמנת לא נמצאה');
      const t = now();
      const taken = (await db.query(`UPDATE scheduled_sends SET status = 'sending', claimed_at = $2, started_at = NULL, attempts = attempts + 1, send_seq = send_seq + 1, next_attempt_at = NULL
        WHERE id = $1 AND status IN ('scheduled','late') RETURNING *`, [row.id, t])).rows[0];
      if (!taken) throw fail(409, row.status === 'sending' ? 'ההודעה כבר נשלחת עכשיו.' : row.status === 'sent' ? 'ההודעה כבר נשלחה.' : `ההודעה ${STATUS_LABEL[row.status] ?? row.status}, ואי אפשר לשלוח אותה.`);
      await audit(db, { userId: me.id, action: 'message.schedule_send_now', entity: 'scheduled_send', entityId: String(row.id), after: { summary: row.summary, sendAt: row.send_at, by: row.created_by } });
      const done = await run(taken, { manual: true });
      const fresh = await rowById(row.id);
      return { ok: done?.status === 'sent' || fresh?.status === 'sent', item: describe(fresh ?? done, me) };
    },

    /** a copy as a new message of the one who asks (checked with his permissions), for the time he gives (or the same, if it is still ahead) */
    'POST /api/scheduled-sends/duplicate': async ctx => {
      const { me, body } = ctx;
      needList(me);
      const row = await rowById(body?.id);
      if (!visible(row, me)) throw fail(404, 'ההודעה המתוזמנת לא נמצאה');
      const at = body.sendAt != null && body.sendAt !== '' ? body.sendAt : new Date(row.send_at).getTime() > now().getTime() + 60_000 ? new Date(row.send_at).toISOString() : null;
      if (!at) throw fail(400, 'המועד של ההודעה המקורית כבר עבר. לאיזה תאריך ושעה לתזמן את העותק?');
      const copy = { ...row.body, idempotencyKey: body.idempotencyKey };
      if (row.channel === 'email' && Array.isArray(row.body?.attachments)) copy.attachments = await loadFiles(row);
      return schedule(me, { route: row.route, body: copy, sendAt: at, source: sourceOf(ctx), summary: row.source === 'bot' ? row.summary : '', ctx });
    },

    'GET /api/scheduled-sends/settings': async ({ me }) => { needList(me); return { ...(await settings()), defaults: SCHEDULE_DEFAULTS }; },
    'POST /api/scheduled-sends/settings': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      const before = await settings();
      const next = cleanScheduleSettings({ ...before, ...(body ?? {}) });
      for (const k of ['lateMinutes', 'maxDays']) if (body?.[k] != null && Number(body[k]) !== next[k]) throw fail(400, k === 'lateMinutes' ? 'האיחור המותר: 1 עד 1440 דקות' : 'כמה ימים קדימה: 1 עד 365');
      await db.query("INSERT INTO settings (key, value) VALUES ('scheduled_sends', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(next)]);
      await audit(db, { userId: me.id, action: 'settings.scheduled_sends', entity: 'settings', entityId: 'scheduled_sends', before, after: next });
      return { ok: true, ...next };
    },

    'POST /api/scheduled-sends/tick': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      return { ok: true, sent: await tick() };
    },
  };

  return { routes: routesOut, schedule, wrapSendRoutes, tick, start, recoverStuck, purgeFiles, settings, describe };
}
