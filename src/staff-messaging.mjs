// round 11 P1/P2: messages from the staff (rabbis') channel of the bot: the routes that carry them out, and personal scheduling.
// The bot's tools (src/staff-tools/messages.mjs) only PROPOSE; after the staff member's 3-digit code src/bot-requests.mjs calls these
// routes in his name and with his permissions. Every send has a UUID key (one row per key in staff_sends / scheduled_sends), so a retry
// of the same confirmed request never sends twice, and an unclear result is never sent again automatically.
//   POST /api/evant/group-send      SMS to Evant groups of the admin-kept allowlist, now or scheduled in Evant (groups only, ≤ N days)
//   POST /api/evant/phone-send      SMS to one phone (self, a staff member, a typed number); a typed US number that is not an Evant
//                                   contact gets a contact first (as the old bot's preparePhoneSms_), never an opted-out / blocked one
//   POST /api/scheduled-sends       a personal message scheduled in rishum (Evant schedules only to groups): the stored route call
//                                   (POST /api/messages/send or POST /api/evant/phone-send) runs once at its time. Since task 4.13
//                                   (25.11.2026) it is the system's one queue (src/send-queue.mjs): checked in full when scheduled,
//                                   sent at its time also on Shabbat (the user's decision), listed and cancelled with the others.
//   GET  /api/evant/groups          Evant's groups, for the allowlist editor on the bot screen
// evantSection(me): Evant's live scheduled queue for the queue's list (GET /api/scheduled-sends, read-only, cancelled in Evant).
// Settings: cfg.staff.messaging (public/bot-shared.mjs, the bot screen). Wired in src/bot.mjs.
import { audit } from './store.mjs';
import { can } from './permissions.mjs';
import { intlPhone } from './phones.mjs';
import { toE164, contactOf } from './integrations/evant.mjs';
import { recordFault } from './faults.mjs';
import { hebrewDate, weekdayLetter } from '../public/hebrew.mjs';
import { messagingAllowed } from '../public/bot-shared.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
/** the system's queue of scheduled sends (src/send-queue.mjs SEND_QUEUE: the same global symbol, so no import cycle) */
const SEND_QUEUE = Symbol.for('rishum.sendQueue');
const need = (me, p) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, p)) throw fail(403, 'אין הרשאה'); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** the routes a personal schedule may call at its time */
export const SCHEDULABLE = new Set(['POST /api/messages/send', 'POST /api/evant/phone-send']);
/** Evant: at most 1600 characters with the signature; rishum's send routes: the body at most 1500 */
const BODY_MAX = 1500, EVANT_MAX = 1600;

// ===== time (America/New_York), as the old bot's NativeScheduling.gs =====
/** "YYYY-MM-DDTHH:mm" in New York */
export function nyStamp(at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(at)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/**
 * A New York wall time → the instant. DST-safe: a time that does not exist (the spring gap) or exists twice (the autumn hour)
 * is refused, as the old bot's scheduledSmsEpoch_ did.
 */
export function nyWallTime(stamp) {
  const s = String(stamp ?? '').trim();
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s)) throw fail(400, 'מועד לא תקין: צריך תאריך ושעה מדויקים לפי שעון ניו יורק (YYYY-MM-DDTHH:mm)');
  const wall = Date.parse(`${s}:00Z`);
  const matches = Number.isFinite(wall) ? [4, 5].map(h => wall + h * 3_600_000).filter(at => nyStamp(at) === s) : [];
  if (matches.length !== 1) throw fail(400, 'התאריך או השעה אינם תקינים, או שהשעה כפולה או חסרה ביום החלפת השעון. נא לבחור שעה ברורה אחרת.');
  return new Date(matches[0]);
}
/** a schedule must be at least a minute ahead (Evant's rule) and at most `days` ahead */
export function checkSendAt(at, { now, days }) {
  const t = at instanceof Date ? at.getTime() : NaN;
  if (!Number.isFinite(t)) throw fail(400, 'מועד לא תקין');
  if (t <= now.getTime() + 60_000) throw fail(400, 'המועד המבוקש כבר עבר או קרוב מדי (פחות מדקה). לא תוזמן דבר. לאיזה תאריך ושעה לתזמן?');
  if (t > now.getTime() + days * 86_400_000) throw fail(400, `אפשר לתזמן עד ${days} ימים קדימה.`);
}
/** "יום ו׳ י׳ כסלו בשעה 15:30 (שעון ניו יורק)" */
export function whenLabel(at) {
  const s = nyStamp(at);
  const day = s.slice(0, 10);
  return `יום ${weekdayLetter(day)} ${hebrewDate(day, { style: 'short' })} בשעה ${s.slice(11)} (שעון ניו יורק)`;
}

// ===== the dictated wording (the old bot's extractExplicitDraft_ and its "verbatim must be in the request" rule) =====
const stripQuotes = s => { const t = String(s ?? '').trim(); return /^(?:"[\s\S]*"|“[\s\S]*”|״[\s\S]*״|„[\s\S]*“)$/.test(t) ? t.slice(1, -1).trim() : t; };
/** wording the staff member marked explicitly: "הנוסח הבא: ...", a "תזמן ..." first line with the text below, "שלח ...: text" */
export function explicitDraft(text) {
  const t = String(text ?? '').replace(/\r\n?/g, '\n');
  const m = /(?:הנוסח הבא(?: בדיוק)?|הנוסח המדויק|בדיוק כך|את ההודעה הבאה)\s*[:：]\s*([\s\S]+)$/.exec(t);
  if (m) return stripQuotes(m[1]);
  if (/^(?:לתזמן|תזמן|תתזמן|נא לתזמן)\s/.test(t)) {
    const lines = t.split('\n');
    if (lines.length > 1) {
      let i = 1;
      while (i < lines.length && (!lines[i].trim() || /^(?:לשעה|בשעה|בתאריך)\s/.test(lines[i].trim()))) i++;
      if (i < lines.length) return stripQuotes(lines.slice(i).join('\n'));
    }
  }
  if (/^(?:לתזמן|תזמן|תתזמן|נא לתזמן|שלח|שלחי|תשלח|תשלחי|נא לשלוח|לשלוח|הודעה)\s/.test(t)) {
    for (const match of t.slice(0, 220).matchAll(/[:：]/g)) {
      const i = match.index;
      if (/\d$/.test(t.slice(0, i)) && /^\d{2}(?!\d)/.test(t.slice(i + 1))) continue;     // 15:30 is a time, not a colon before the text
      if (!t.slice(0, i).includes('\n')) { const body = stripQuotes(t.slice(i + 1)); if (body) return body; }
    }
  }
  return null;
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * The exact span of `wanted` in one of the sources (what the staff member wrote), or null. Spaces and line breaks may differ
 * (the model often collapses them); the span returned is always the staff member's own text, with his line breaks.
 */
export function verbatimSpan(wanted, sources) {
  const w = stripQuotes(String(wanted ?? '').replace(/\r\n?/g, '\n'));
  if (!w) return null;
  for (const src of sources) { const s = String(src ?? '').replace(/\r\n?/g, '\n'); if (s.includes(w)) return w; }
  const tokens = w.split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 400) return null;
  const re = new RegExp(tokens.map(escapeRe).join('\\s+'));
  for (const src of sources) { const hit = re.exec(String(src ?? '').replace(/\r\n?/g, '\n')); if (hit) return hit[0]; }
  return null;
}

// ===== the signature (the old bot's smsWithSignature_: shown, never doubled, left out on an explicit "בלי חתימה") =====
export const NO_SIGNATURE = /(?:בלי|ללא)\s+(?:ה)?(?:חותמת|חתימה)/;
/**
 * The signature of one send. `routing` = the staff member's request without the message body; `body` = the message.
 * @returns {{ mode: 'default'|'omit'|'custom', reason: string, custom: string|null, text: string|null }}
 */
/**
 * the signature of one send. The user's decision (20.11.2026): the signature is OPTIONAL, like a field: it is added where the staff
 * member wrote {חתימה} in the text ('field'), on every message only when the setting "signature on every message" is on ('custom'),
 * and otherwise left out ('omit'). "בלי חתימה" in his own words always leaves it out (when allowed).
 */
export function signatureFor(sig, { routing = '', body = '', wantOmit = false } = {}) {
  const text = sig?.text || DEFAULT_SIGNATURE;
  if (String(body).includes(SIGNATURE_FIELD)) return { mode: 'field', reason: '', custom: null, text };
  if (NO_SIGNATURE.test(routing) || wantOmit) {
    if (sig?.allowOmit === false) throw fail(400, 'הודעה בלי חתימה אינה מותרת בהגדרות הבוט');
    if (!NO_SIGNATURE.test(routing)) throw fail(400, 'בלי חתימה רק כשאיש הצוות כתב זאת במפורש בהודעה שלו');
    return { mode: 'omit', reason: `בקשה מפורשת של איש הצוות: "${NO_SIGNATURE.exec(routing)[0]}"`, custom: null, text: null };
  }
  if (!sig?.always) return { mode: 'omit', reason: 'החתימה אופציונלית: נוספת רק כשכותבים {חתימה} בנוסח', custom: null, text: null, optional: true };
  if (String(body).toLowerCase().includes(text.toLowerCase())) return { mode: 'omit', reason: 'הנוסח כבר כולל את החתימה', custom: null, text: null };
  return { mode: 'custom', reason: 'הגדרות הבוט: חתימה בכל הודעה', custom: text, text };
}
export const SIGNATURE_FIELD = '{חתימה}';
/** the text that is sent: {חתימה} becomes the signature in place (mode 'field'); otherwise as written */
export const applySignature = (body, s) => (s?.mode === 'field' ? String(body).replaceAll(SIGNATURE_FIELD, s.text) : String(body));
const DEFAULT_SIGNATURE = 'Tomchei Tmimim Lubavitch';    // the connector's own (src/integrations/evant.mjs EVANT_SIGNATURE)
/** the route body fields of a signature */
export const signatureBody = s => (s.mode === 'field' ? { signature: 'omit', signatureReason: 'החתימה כבר בנוסח, במקום השדה {חתימה}' }
  : { signature: s.mode, signatureReason: s.reason, ...(s.custom ? { customSignature: s.custom } : {}) });
/** the connector's options from a route body (validated) */
function signatureOpts(body) {
  const mode = ['omit', 'custom'].includes(body?.signature) ? body.signature : 'default';
  if (mode === 'default') return {};
  const reason = str(body.signatureReason, 500);
  if (!reason) throw fail(400, 'חריגה מהחתימה צריכה סיבה (הבקשה המפורשת)');
  if (mode === 'custom') { const custom = str(body.customSignature, 200); if (!custom) throw fail(400, 'חסרה החתימה המבוקשת'); return { signatureMode: 'custom', customSignature: custom, signatureReason: reason }; }
  return { signatureMode: 'omit', signatureReason: reason };
}
const signedLength = (text, opts) => text.length + (opts.signatureMode === 'omit' ? 0 : 1 + (opts.customSignature ?? DEFAULT_SIGNATURE).length);

// ===== the allowlist of Evant groups =====
/** a name for matching: no quotes or geresh, no punctuation, single spaces, "קרית" = "קריית" */
export const normName = s => String(s ?? '').replace(/[״"׳'`]/g, '').replace(/[-–־_,.:;()]/g, ' ').replace(/קריית/g, 'קרית').replace(/\s+/g, ' ').trim().toLowerCase();
/** the allowed groups of this user (an entry with a `users` list is only for them) */
export const groupsFor = (m, userId) => (m?.groupList ?? []).filter(g => !g.users?.length || g.users.includes(userId));
/** names, aliases or ids → allowlist entries; what is not on the list comes back in `unknown` */
export function resolveGroups(list, wanted) {
  const out = [], unknown = [];
  for (const w of (Array.isArray(wanted) ? wanted : [wanted]).filter(x => x != null && String(x).trim())) {
    const key = normName(w);
    const n = Number(String(w).trim());
    const hit = list.find(g => (Number.isInteger(n) && g.id === n) || normName(g.name) === key || g.aliases.some(a => normName(a) === key))
      ?? list.find(g => key.length >= 3 && (normName(g.name) === normName(key.replace(/^(?:ל|ה|לה)?קבוצת\s+/, '')) || g.aliases.some(a => normName(a) === normName(key.replace(/^(?:ל|ה|לה)/, ''))))) ;
    if (hit) { if (!out.includes(hit)) out.push(hit); } else unknown.push(String(w).trim());
  }
  return { groups: out, unknown };
}
/**
 * The old bot's lesson routing (kutiSmsGroupIds_): an announcement of a lesson ("שיעור <word>") to a group that has a joint lesson
 * group goes to that group instead, unless the narrower audience is explicit ("רק", "בלבד", the group's own name in the request).
 * @returns {{ groups: any[], routed: [from, to][] }}
 */
export function lessonRoute(entries, all, { text = '', body = '', word = '' } = {}) {
  const w = normName(word);
  if (!w || !entries.length) return { groups: entries, routed: [] };
  const request = String(text ?? '');
  const lesson = new RegExp(`(?:שיעור(?:ים|י)?\\s+(?:(?:עם|של|אצל|רב|הרב|ר)\\s+){0,2}${escapeRe(w)}(?:[^א-ת]|$)|${escapeRe(w)}\\s+(?:מעביר|יעביר|מוסר|ימסור|מלמד|ילמד)\\s+(?:את\\s+)?(?:ה)?שיעור)`);
  if (!lesson.test(normName(request))) return { groups: entries, routed: [] };
  const start = body ? request.lastIndexOf(body) : -1;
  const routing = start >= 0 ? request.slice(0, start) : request;
  if (new RegExp(`(?:^|[^א-ת])רק\\s|בלבד|לא\\s+ל(?:קבוצת\\s+)?(?:שיעור\\s+)?${escapeRe(w)}|בלי\\s+להרחיב|(?:^|[^a-z])only(?:[^a-z]|$)`, 'i').test(normName(routing))) return { groups: entries, routed: [] };
  const label = normName(routing);
  const routed = [];
  const groups = [];
  for (const e of entries) {
    const target = !label.includes(normName(e.name)) && e.lesson ? all.find(g => g.id === e.lesson) : null;
    if (target) routed.push([e, target]);
    const g = target ?? e;
    if (!groups.includes(g)) groups.push(g);
  }
  return { groups, routed };
}

/** a time from Evant: ISO with or without a zone (without = UTC, as the old bot read it) → Date or null */
const utcOf = raw => { if (!raw) return null; const s = String(raw).trim(); const t = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s.replace(' ', 'T')}Z`); return Number.isFinite(t) ? new Date(t) : null; };
/** Evant's answer to a send → { id, scheduledTime } (the connector returns an MCP result; the memory client a plain object) */
function receiptOf(r) {
  let d = r?.structuredContent ?? r ?? {};
  if (d.message_log_id == null && d.data?.message_log_id == null && Array.isArray(r?.content)) {
    try { d = JSON.parse(r.content.find(c => c.type === 'text')?.text ?? '{}'); } catch { d = {}; }
  }
  const x = d.data && typeof d.data === 'object' ? d.data : d;
  return { id: x.message_log_id ?? d.message_log_id ?? null, scheduledTime: x.scheduled_time ?? null };
}

/**
 * @param {{ db: any, evant?: any, transports?: any, now?: () => Date, config: () => Promise<any>, routes: Record<string|symbol, Function> }} deps
 * (Shabbat no longer holds a scheduled message: the user's decision, 25.11.2026; the queue is src/send-queue.mjs.)
 */
export function staffMessaging({ db, evant = null, transports = {}, now = () => new Date(), config, routes }) {
  const settings = async () => (await config()).staff.messaging;
  const cleanText = v => {
    const t = String(v ?? '').replace(/\r\n?/g, '\n').trim();
    if (!t) throw fail(400, 'ההודעה ריקה');
    if (t.length > BODY_MAX) throw fail(400, `ההודעה ארוכה מדי (עד ${BODY_MAX} תווים)`);
    return t;
  };
  const keyOf = body => { const k = String(body?.idempotencyKey ?? ''); if (!UUID.test(k)) throw fail(400, 'חסר מזהה שליחה'); return k; };

  /** one row per key: a new row, a failed one tried again, or the earlier result (never sent twice) */
  async function claim(row) {
    const ins = (await db.query(`INSERT INTO staff_sends (kind, created_by, groups, group_names, phone, body, signature, send_at, idempotency_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
    [row.kind, row.createdBy, row.groups ?? null, row.groupNames ?? null, row.phone ?? null, row.body, row.signature, row.sendAt ?? null, row.key])).rows[0];
    if (ins) return { row: ins };
    const again = (await db.query("UPDATE staff_sends SET status = 'sending', error = NULL WHERE idempotency_key = $1 AND status = 'failed' AND created_by = $2 RETURNING *", [row.key, row.createdBy])).rows[0];
    if (again) return { row: again };
    const old = (await db.query('SELECT * FROM staff_sends WHERE idempotency_key = $1', [row.key])).rows[0];
    if (!old || old.created_by !== row.createdBy) throw fail(409, 'מזהה שליחה תפוס');
    if (old.status === 'sent' || old.status === 'scheduled') return { repeated: { ok: true, repeated: true, id: Number(old.id), evantId: old.evant_id, scheduled: old.status === 'scheduled', sendAt: old.send_at } };
    throw fail(409, 'כבר נעשה ניסיון לשלוח את ההודעה הזו, ולא ברור אם יצאה. נא לבדוק באיבנט לפני בקשה חדשה; לא אשלח שוב לבד.');
  }
  /** the send failed: certain (nothing went out, may be tried again) or uncertain (maybe went out: never again automatically) */
  async function failed(row, error, me, what) {
    const uncertain = error?.uncertain === true;
    await db.query('UPDATE staff_sends SET status = $2, error = $3 WHERE id = $1', [row.id, uncertain ? 'uncertain' : 'failed', String(error?.message ?? error).slice(0, 300)]);
    if (!error?.status || error.status >= 500 || uncertain) {
      await recordFault(db, { kind: 'sms', severity: 'error', summary: uncertain ? `${what}: לא ברור אם ההודעה יצאה.` : `${what} נכשלה.`, details: { id: Number(row.id), error: String(error?.message ?? error).slice(0, 200) }, userId: me.id });
    }
    if (error?.status && error.status < 500 && !uncertain) return error;
    return Object.assign(fail(502, uncertain ? 'החיבור לאיבנט נותק באמצע. לא ברור אם ההודעה יצאה: נא לבדוק באיבנט לפני ניסיון נוסף.' : `איבנט לא קיבל את ההודעה: ${String(error?.message ?? '').slice(0, 160)}`), { uncertain });
  }
  /** a typed US number in Evant: a blocked / opted-out contact is refused; a missing one only when a contact may be created first */
  async function checkContact(us, body, m) {
    const contact = contactOf(await evant.findContact(us));
    if (contact && (contact.deleted || contact.blocked || contact.optedOut)) throw Object.assign(fail(409, 'איש הקשר באיבנט חסום או הסיר את עצמו משליחה. לא נשלחה הודעה, ולא נוצר איש קשר עוקף.'), { code: 'E_OPTED_OUT' });
    if (!contact && (!body.createContact || !m.createContact)) throw fail(409, 'המספר אינו איש קשר באיבנט. לא נשלחה הודעה.');
    return contact;
  }

  const routesOut = {
    'POST /api/evant/group-send': async ({ me, body }) => {
      need(me, 'messages.send');
      const m = await settings();
      if (!messagingAllowed(m, 'groups', me.id)) throw fail(403, 'שליחה לקבוצות באיבנט אינה פתוחה לך בהגדרות הבוט');
      if (!evant?.sendToGroups) throw fail(503, 'איבנט לא מחובר');
      const allowed = groupsFor(m, me.id);
      const ids = [...new Set((Array.isArray(body?.groups) ? body.groups : []).map(Number))];
      if (!ids.length || ids.some(id => !Number.isInteger(id))) throw fail(400, 'לא נבחרו קבוצות');
      const entries = ids.map(id => allowed.find(g => g.id === id));
      if (entries.some(g => !g)) throw fail(403, 'אחת הקבוצות אינה ברשימת הקבוצות המורשות');
      const text = cleanText(body.text);
      const opts = signatureOpts(body);
      if (signedLength(text, opts) > EVANT_MAX) throw fail(400, `ההודעה עם החתימה ארוכה מ־${EVANT_MAX} תווים`);
      const key = keyOf(body);
      let sendAt = null;
      if (body.sendAt) {
        if (!messagingAllowed(m, 'scheduleGroups', me.id)) throw fail(403, 'תזמון לקבוצות אינו פתוח לך בהגדרות הבוט');
        sendAt = new Date(String(body.sendAt));
        checkSendAt(sendAt, { now: now(), days: m.scheduleDays });
      }
      const c = await claim({ kind: 'group', createdBy: me.id, groups: ids, groupNames: entries.map(g => g.name), body: text, signature: opts.signatureMode ?? 'default', sendAt, key });
      if (c.repeated) return c.repeated;
      try {
        const r = await evant.sendToGroups(ids, text, { ...opts, ...(sendAt ? { scheduledTime: sendAt } : {}) });
        const receipt = receiptOf(r);
        await db.query('UPDATE staff_sends SET status = $2, evant_id = $3 WHERE id = $1', [c.row.id, sendAt ? 'scheduled' : 'sent', receipt.id == null ? null : String(receipt.id)]);
        await audit(db, { userId: me.id, action: sendAt ? 'evant.group_schedule' : 'evant.group_send', entity: 'message', entityId: String(c.row.id), after: { groups: ids, sendAt, evantId: receipt.id, signature: opts.signatureMode ?? 'default' } });
        return { ok: true, id: Number(c.row.id), evantId: receipt.id, scheduled: !!sendAt, sendAt };
      } catch (error) { throw await failed(c.row, error, me, sendAt ? 'תזמון סמס לקבוצות באיבנט' : 'סמס לקבוצות באיבנט'); }
    },

    // dryRun (scheduling, src/send-queue.mjs): every check without sending, also the Evant contact (blocked: refused; missing: only
    // when a contact may be created first, then it is created at the time of sending)
    'POST /api/evant/phone-send': async ({ me, body, dryRun }) => {
      need(me, 'messages.send');
      const m = await settings();
      if (!messagingAllowed(m, 'direct', me.id)) throw fail(403, 'שליחה למספר בודד מהבוט אינה פתוחה לך בהגדרות הבוט');
      const us = toE164(body?.phone);
      const intl = intlPhone(body?.phone);
      const israeli = !us && intl?.startsWith('+972') ? intl : null;
      if (!us && !(israeli && transports?.smsIsrael)) throw fail(400, transports?.smsIsrael ? 'אפשר לשלוח רק למספר אמריקאי, קנדי או ישראלי תקין' : 'אפשר לשלוח רק למספר אמריקאי או קנדי תקין');
      if (us && !evant?.sendSms) throw fail(503, 'איבנט לא מחובר');
      const text = cleanText(body.text);
      const opts = us ? signatureOpts(body) : {};
      if (us && signedLength(text, opts) > EVANT_MAX) throw fail(400, `ההודעה עם החתימה ארוכה מ־${EVANT_MAX} תווים`);
      const key = keyOf(body);
      if (dryRun) {
        if (us) await checkContact(us, body, m);
        return { ok: true, dryRun: true, channel: 'sms', to: us ?? israeli, studentIds: [], recipients: 1, preview: text.slice(0, 160), summary: `סמס ל${str(body.contactName, 120) || (us ?? israeli)}` };
      }
      const c = await claim({ kind: 'phone', createdBy: me.id, phone: us ?? israeli, body: text, signature: opts.signatureMode ?? 'default', key });
      if (c.repeated) return c.repeated;
      // only the contact check and Evant's call are inside: what runs after a sent message never turns it into "failed"
      let created = false, r;
      try {
        if (us) {
          let contact = await checkContact(us, body, m);
          if (!contact) {
            await evant.createContact({ name: str(body.contactName, 120) || us, phone: us });
            contact = contactOf(await evant.findContact(us));
            if (!contact || contact.deleted || contact.blocked) throw fail(502, 'יצירת איש הקשר באיבנט לא אומתה. לא נשלחה הודעה.');
            created = true;
          }
          r = await evant.sendSms(us, text, opts);
        } else r = await transports.sms(israeli, text);
      } catch (error) { throw await failed(c.row, error, me, 'סמס למספר בודד'); }
      const receipt = receiptOf(r);
      await db.query('UPDATE staff_sends SET status = $2, evant_id = $3, contact_created = $4 WHERE id = $1', [c.row.id, 'sent', receipt.id == null ? null : String(receipt.id), created]);
      await audit(db, { userId: me.id, action: 'evant.phone_send', entity: 'message', entityId: String(c.row.id), after: { phone: us ?? israeli, contactCreated: created, signature: opts.signatureMode ?? 'default' } });
      return { ok: true, id: Number(c.row.id), contactCreated: created };
    },

    /**
     * A personal message the bot schedules (its staff member confirmed it with his code): into the system's one queue
     * (src/send-queue.mjs), checked in full now through its route, and sent at its time through it (also on Shabbat: the
     * user's decision, 25.11.2026). The bot's own limits stay: the "schedulePersonal" capability and its days ahead.
     */
    'POST /api/scheduled-sends': async ctx => {
      const { me, body } = ctx;
      need(me, 'messages.send');
      const m = await settings();
      if (!messagingAllowed(m, 'schedulePersonal', me.id)) throw fail(403, 'תזמון הודעות אישיות אינו פתוח לך בהגדרות הבוט');
      const route = String(body?.route ?? '');
      if (!SCHEDULABLE.has(route)) throw fail(400, 'אי אפשר לתזמן את הפעולה הזו');
      const inner = body.body && typeof body.body === 'object' && !Array.isArray(body.body) ? { ...body.body } : null;
      if (!inner) throw fail(400, 'חסר תוכן ההודעה');
      cleanText(route === 'POST /api/messages/send' ? inner.body : inner.text);
      const key = keyOf(body);
      const queue = routes[SEND_QUEUE];
      if (!queue) throw fail(503, 'תור ההודעות המתוזמנות אינו זמין כרגע');
      return queue.schedule(me, { route, body: { ...inner, idempotencyKey: key }, sendAt: String(body.sendAt ?? ''), source: 'bot', summary: str(body.summary, 500) || 'הודעה מתוזמנת', ctx, maxDays: m.scheduleDays });
    },

    /** Evant's groups (live), for the allowlist on the bot screen */
    'GET /api/evant/groups': async ({ me }) => {
      need(me, 'settings.manage');
      if (!evant?.groups) return { connected: false, groups: [] };
      try { return { connected: true, demo: !!evant.demo, groups: (await evant.groups()).map(g => ({ id: g.id, name: g.name, members: g.members })).sort((a, b) => a.name.localeCompare(b.name, 'he')) }; }
      catch (error) { throw fail(502, `לא הצלחנו לקרוא את הקבוצות מאיבנט: ${String(error.message).slice(0, 120)}`); }
    },
  };

  /**
   * Evant's live queue of scheduled messages to the allowed groups (everyone's for whoever sees all scheduled messages), his own
   * receipts of Evant schedules, and the Evant page where they are cancelled: read-only, for the list of the system's queue.
   */
  async function evantSection(me) {
    const m = await settings();
    const all = me.role === 'admin' || me.role === 'manager';
    let live = [], liveError = null;
    if (evant?.scheduledMessages) {
      try {
        const names = new Map(m.groupList.map(g => [g.id, g.name]));
        live = (await evant.scheduledMessages()).filter(x => all || x.groups.some(id => names.has(id)))
          .map(x => ({ id: x.id, text: String(x.text ?? '').slice(0, 300), groups: x.groups.map(id => names.get(id) ?? `#${id}`), sendAt: x.scheduledTime, when: utcOf(x.scheduledTime) ? whenLabel(utcOf(x.scheduledTime)) : null }));
      } catch (error) { liveError = String(error.message).slice(0, 160); }
    }
    const receipts = (await db.query("SELECT id, group_names, send_at, evant_id, created_at FROM staff_sends WHERE created_by = $1 AND kind = 'group' AND status = 'scheduled' AND send_at > now() ORDER BY send_at LIMIT 20", [me.id])).rows
      .map(r => ({ id: Number(r.id), groups: r.group_names ?? [], sendAt: r.send_at, when: whenLabel(r.send_at), evantId: r.evant_id }));
    return { evant: live, evantError: liveError, evantConnected: !!evant?.scheduledMessages, receipts, link: m.evantLink };
  }

  return { routes: routesOut, settings, evantSection };
}

