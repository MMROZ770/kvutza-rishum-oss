// חיבור לאיבנט (SMS). מבוסס על המחבר שנבנה עם קודקס (evant-mcp):
// ה־API הרשמי לשליחת הודעות ואנשי קשר, עם רשימה סגורה של פעולות מותרות.
// round 11 P0: every connector operation the staff bot's work packages need is added here ONCE (groups, sending to groups incl.
// scheduled, scheduled list, contacts get/create/update/delete, group members add/remove, contact groups), with the same method
// names in the in-memory client createMemoryEvant() (the demo and the tests). Nothing here is called by P0 itself.

const API_BASE = 'https://api.evant.app/external/v1/';

export class EvantError extends Error {
  constructor(message, { status, uncertain = false } = {}) { super(message); this.status = status; this.uncertain = uncertain; }
}

/** מספר אמריקאי/קנדי בפורמט +1XXXXXXXXXX, או null. */
export function toE164(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? `+1${ten}` : null;
}

// ===== shapes shared by the connector client and the memory client =====
/** a contact, normalised: { id, name, phone, email, deleted, blocked, optedOut, raw } (profile fields are untrusted data) */
export function contactOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id ?? raw.user_id);
  return { id: Number.isInteger(id) && id > 0 ? id : null, name: String(raw.name ?? [raw.first_name, raw.last_name].filter(Boolean).join(' ')).trim(), phone: raw.phone_number ?? raw.phone ?? null,
    email: raw.email ?? null, deleted: !!raw.deleted, blocked: !!(raw.blocked_by_admin || raw.blocked_by_user || raw.blocked), optedOut: !!(raw.opted_out ?? raw.optedOut ?? raw.unsubscribed), raw };
}
/** a group: { id, name, members, deleted, raw } */
export function groupOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const n = raw.members_count ?? raw.users_count ?? raw.count ?? null;
  return { id: Number(raw.id ?? raw.group_id), name: String(raw.name ?? raw.title ?? '').trim(), members: n == null ? null : Number(n), deleted: !!raw.deleted, raw };
}
/** a sent or scheduled message: { id, text, groups, scheduledTime, state, raw } */
export function messageOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const groups = (raw.groups ?? raw.group_ids ?? []).map(g => (typeof g === 'object' ? Number(g.id) : Number(g))).filter(Number.isInteger);
  return { id: raw.id ?? raw.message_log_id ?? null, text: String(raw.message ?? raw.text ?? raw.body ?? ''), groups, scheduledTime: raw.scheduled_time ?? raw.scheduledTime ?? raw.send_at ?? null,
    state: raw.state ?? (raw.scheduled_time || raw.scheduledTime ? 'scheduled' : 'sent'), raw };
}
const listOf = (data, ...keys) => { for (const k of ['data', ...keys, 'items']) if (Array.isArray(data?.[k])) return data[k]; return Array.isArray(data) ? data : []; };
const ids = list => [...new Set((Array.isArray(list) ? list : [list]).map(Number).filter(n => Number.isInteger(n) && n > 0))];
/** UTC "YYYY-MM-DDTHH:mm:ssZ" in the future, as the connector wants it (scheduled sends: groups only) */
function futureUtc(when, now = new Date()) {
  const d = when instanceof Date ? when : new Date(String(when ?? ''));
  if (Number.isNaN(d.getTime())) throw new EvantError('מועד תזמון לא תקין');
  if (d.getTime() <= now.getTime() + 60_000) throw new EvantError('מועד התזמון חייב להיות בעתיד');
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
/**
 * The signature options of a send (the connector appends "Tomchei Tmimim Lubavitch" by default). An exception needs the staff
 * member's explicit request as the reason; it never changes the saved default.
 * @param {{ signatureMode?: 'default'|'omit'|'custom', customSignature?: string, signatureReason?: string }} o
 */
function signatureArgs(o = {}) {
  const mode = ['omit', 'custom'].includes(o.signatureMode) ? o.signatureMode : 'default';
  if (mode === 'default') return {};
  const reason = String(o.signatureReason ?? '').trim().slice(0, 500);
  if (!reason) throw new EvantError('חריגה מהחתימה צריכה את הבקשה המפורשת כסיבה');
  if (mode === 'custom' && !String(o.customSignature ?? '').trim()) throw new EvantError('חסרה החתימה המבוקשת');
  return { signature_mode: mode, signature_override_reason: reason, ...(mode === 'custom' ? { custom_signature: String(o.customSignature).trim().slice(0, 200) } : {}) };
}
const message1600 = m => { if (typeof m !== 'string' || !m.trim() || m.length > 1600) throw new EvantError('הודעה לא תקינה'); return m; };
export const EVANT_SIGNATURE = 'Tomchei Tmimim Lubavitch';
export const SIGNATURE = EVANT_SIGNATURE;
// round 13: the signature is optional (the user's decision, 20.11.2026). The connector adds it by default, so unless a caller asks for a
// signature mode of its own, it is left out, and a sender who wants it writes the field {חתימה} in the text.
const OPTIONAL_SIGNATURE = { signature_mode: 'omit', signature_override_reason: 'הנהלת הישיבה הגדירה שהחתימה אופציונלית: היא נוספת רק כשהשולח כותב בהודעה את השדה {חתימה}.' };
const withSignatureField = m => (typeof m === 'string' ? m.replaceAll('{חתימה}', EVANT_SIGNATURE) : m);
const signatureFor = (o = {}) => (['omit', 'custom'].includes(o.signatureMode) ? signatureArgs(o) : OPTIONAL_SIGNATURE);

// the connector's tools this app may call (closed list). Writes are marked: an unclear result of a write is "uncertain", never retried.
const READ_TOOLS = new Set(['evant_inbox', 'evant_conversation', 'evant_list_contacts', 'evant_group_members', 'evant_list_groups', 'evant_list_messages', 'evant_get_contact', 'evant_contact_groups', 'evant_get_message']);

/** round 16: Evant's id of a message just sent (the connector's answer, or the API's), to follow its delivery; null when there is none */
export function sentMessageId(result) {
  let d = result?.structuredContent ?? result;
  if (!d?.id && Array.isArray(result?.content)) { try { d = JSON.parse(result.content.find(c => c.type === 'text')?.text ?? '{}'); } catch { d = {}; } }
  const id = d?.id ?? d?.message_id ?? d?.messageId ?? d?.message?.id ?? d?.data?.id ?? d?.item?.id ?? null;
  return Number.isInteger(Number(id)) && Number(id) > 0 ? String(Number(id)) : null;
}
/** round 16: delivered / failed / queued from a message's stats (one recipient: delivered or undelivered once Evant knows) */
export function deliveryOf(message) {
  const s = message?.stats ?? message?.item?.stats ?? {};
  const delivered = Number(s.delivered ?? 0), undelivered = Number(s.undelivered ?? 0);
  if (delivered > 0 && undelivered === 0) return 'delivered';
  if (undelivered > 0 && delivered === 0) return 'failed';
  if (delivered > 0) return 'delivered';
  return 'queued';
}
const WRITE_TOOLS = new Set(['evant_send_message', 'evant_create_contact', 'evant_update_contact', 'evant_delete_contact', 'evant_add_group_members', 'evant_remove_group_members']);

/**
 * שליחה דרך המחבר הקיים של איבנט (Cloudflare Worker שנבנה עם קודקס), עם מפתח הגישה של המחבר.
 * המחבר מוסיף כברירת מחדל את החתימה הקבועה של הישיבה; כאן היא מושמטת, ומי שרוצה אותה כותב בהודעה את השדה {חתימה}.
 */
export function createEvantViaConnector({ token, endpoint = 'https://evant-mcp.evant-mcp.workers.dev/mcp', fetchImpl = fetch }) {
  if (!token) throw new Error('EVANT_MCP_TOKEN is not configured');
  /** קריאה לכלי אחד של המחבר. רשימה סגורה של כלים מותרים. */
  async function callTool(name, args, { what = null } = {}) {
    if (!READ_TOOLS.has(name) && !WRITE_TOOLS.has(name)) throw new EvantError('Unsupported EVANT operation');
    const write = WRITE_TOOLS.has(name) && args?.preview_only !== true;
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
        headers: { 'X-API-Key': token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
    } catch {
      throw new EvantError('EVANT unreachable', { uncertain: write });
    }
    if (!res.ok) throw new EvantError(`EVANT connector HTTP ${res.status}`, { status: res.status, uncertain: write && res.status >= 500 });
    const raw = await res.text();
    const env = JSON.parse(res.headers.get('content-type')?.includes('text/event-stream') ? raw.split(/\r?\n/).find(l => l.startsWith('data:'))?.slice(5) : raw);
    if (env.error || env.result?.isError) {
      const detail = String((env.result?.content ?? []).find(c => c.type === 'text')?.text ?? env.error?.message ?? '').replace(/\s+/g, ' ').slice(0, 200);
      throw new EvantError(`${what ?? (write ? 'EVANT did not send the message' : 'EVANT did not return the data')}${detail ? `: ${detail}` : ''}`);
    }
    return env.result;
  }
  /** תוכן התשובה של כלי קריאה: אובייקט JSON */
  const dataOf = result => {
    if (result?.structuredContent) return result.structuredContent;
    const textBlock = (result?.content ?? []).find(c => c.type === 'text')?.text;
    try { return JSON.parse(textBlock); } catch { return {}; }
  };
  /** every page of a list tool (up to max pages of 100) */
  async function allPages(name, args, keys, max) {
    const out = [];
    for (let page = 1; page <= max; page++) {
      const data = dataOf(await callTool(name, { ...args, page, perPage: 100 }));
      const list = listOf(data, ...keys);
      out.push(...list);
      if (list.length < 100 || data.has_next === false) break;
    }
    return out;
  }
  const send = async (target, message, opts = {}) => callTool('evant_send_message', { ...target, message: message1600(withSignatureField(message)), ...signatureFor(opts) }, { what: 'EVANT did not send the message' });
  return {
    /** סמס למספר של איש קשר קיים. opts: signatureMode 'omit' | 'custom' עם signatureReason (הבקשה המפורשת) */
    sendSms: async (phone, message, opts = {}) => {
      const e164 = toE164(phone);
      if (!e164) throw new EvantError('מספר טלפון לא תקין');
      return send({ phone_number: e164 }, message, opts);
    },
    /** round 11 P0: סמס לאיש קשר לפי המזהה שלו באיבנט */
    sendToContact: async (userId, message, opts = {}) => {
      const [id] = ids(userId);
      if (!id) throw new EvantError('מזהה איש קשר לא תקין');
      return send({ user_id: id }, message, opts);
    },
    /** round 11 P0: סמס לקבוצות (מזהים ידועים). opts.scheduledTime (Date / ISO): שליחה מתוזמנת באיבנט, לקבוצות בלבד, בעתיד */
    sendToGroups: async (groupIds, message, opts = {}) => {
      const groups = ids(groupIds);
      if (!groups.length) throw new EvantError('לא נבחרו קבוצות');
      return send({ groups, ...(opts.scheduledTime ? { scheduled_time: futureUtc(opts.scheduledTime) } : {}) }, message, opts);
    },
    /** round 11 P0: הנוסח הסופי כפי שיישלח (עם החתימה), בלי לשלוח ובלי לפנות לאיבנט */
    previewMessage: async (message, opts = {}) => {
      const data = dataOf(await callTool('evant_send_message', { message: message1600(withSignatureField(message)), preview_only: true, ...signatureFor(opts) }));
      return { text: String(data.final_message ?? data.message ?? data.text ?? data.preview ?? ''), raw: data };
    },
    /** ההודעות הנכנסות האחרונות (בלי לסמן כנקראו) */
    inbox: async ({ limit = 50, search } = {}) => dataOf(await callTool('evant_inbox', { limit, ...(search ? { search } : {}) })),
    /** איש הקשר באיבנט לפי מספר טלפון (או null). כך אפשר להציג שיחה עם תלמיד גם כשהוא עוד לא כתב אלינו. */
    findContact: async phone => {
      const e164 = toE164(phone);
      if (!e164) return null;
      const data = dataOf(await callTool('evant_list_contacts', { q: e164.slice(2), perPage: 10 }));
      const list = data.data ?? data.users ?? data.contacts ?? data.items ?? [];
      return list.find(u => toE164(u.phone_number) === e164) ?? null;
    },
    /** round 11 P0: חיפוש אנשי קשר (שם, טלפון או מייל), עד limit */
    searchContacts: async (q, { limit = 30, deleted = false } = {}) => listOf(dataOf(await callTool('evant_list_contacts', { q: String(q ?? '').slice(0, 250), perPage: Math.max(1, Math.min(100, limit)), deleted })), 'users', 'contacts').map(contactOf).filter(Boolean),
    /** round 11 P0: איש קשר אחד לפי המזהה (או null) */
    getContact: async userId => { const [id] = ids(userId); if (!id) return null; const d = dataOf(await callTool('evant_get_contact', { user_id: id })); return contactOf(d.data ?? d.user ?? d.contact ?? d); },
    /** round 11 P0: איש קשר חדש (+1 בלבד). לחפש קודם (findContact), ולקרוא בחזרה את המזהה שחזר */
    createContact: async ({ name, phone, email, other } = {}) => {
      const e164 = toE164(phone);
      if (!e164 || !String(name ?? '').trim()) throw new EvantError('חסר שם או מספר אמריקאי תקין');
      const d = dataOf(await callTool('evant_create_contact', { name: String(name).trim(), phone_number: e164, ...(email ? { email } : {}), ...(other ? { other_information: other } : {}) }, { what: 'EVANT did not create the contact' }));
      return contactOf(d.data ?? d.user ?? d.contact ?? d);
    },
    /** round 11 P0: עדכון שדות של איש קשר קיים (רק מה שנמסר) */
    updateContact: async (userId, { name, phone, email, other } = {}) => {
      const [id] = ids(userId);
      if (!id) throw new EvantError('מזהה איש קשר לא תקין');
      const e164 = phone == null ? null : toE164(phone);
      if (phone != null && !e164) throw new EvantError('מספר טלפון לא תקין');
      const d = dataOf(await callTool('evant_update_contact', { user_id: id, ...(name ? { name: String(name).trim() } : {}), ...(e164 ? { phone_number: e164 } : {}), ...(email ? { email } : {}), ...(other ? { other_information: other } : {}) }, { what: 'EVANT did not update the contact' }));
      return contactOf(d.data ?? d.user ?? d.contact ?? d);
    },
    /** round 11 P0: מחיקה רכה של איש קשר (הנתונים נשמרים באיבנט) */
    deleteContact: async userId => { const [id] = ids(userId); if (!id) throw new EvantError('מזהה איש קשר לא תקין'); return dataOf(await callTool('evant_delete_contact', { user_id: id }, { what: 'EVANT did not delete the contact' })); },
    /** round 11 P0: הקבוצות של איש קשר, ומצב מחיקה / הסרה מרשימת התפוצה */
    contactGroups: async (userId, { includeDeleted = false } = {}) => {
      const [id] = ids(userId);
      if (!id) throw new EvantError('מזהה איש קשר לא תקין');
      const d = dataOf(await callTool('evant_contact_groups', { user_id: id, include_deleted: !!includeDeleted }));
      const c = contactOf(d.contact ?? d.user ?? d.data ?? d);
      return { contact: c, groups: listOf(d, 'groups').map(groupOf).filter(Boolean), deleted: !!(d.deleted ?? c?.deleted), optedOut: !!(d.opted_out ?? d.optedOut ?? c?.optedOut), raw: d };
    },
    /** round 11 P0: הוספת אנשי קשר לקבוצה (בחבילות של 100) */
    addGroupMembers: async (groupId, userIds) => {
      const [gid] = ids(groupId); const list = ids(userIds);
      if (!gid || !list.length) throw new EvantError('חסרה קבוצה או אנשי קשר');
      const out = [];
      for (let i = 0; i < list.length; i += 100) out.push(dataOf(await callTool('evant_add_group_members', { group_id: gid, user_ids: list.slice(i, i + 100) }, { what: 'EVANT did not add the group members' })));
      return out;
    },
    /** round 11 P0: הסרת אנשי קשר מקבוצה (רק מהקבוצה הזו) */
    removeGroupMembers: async (groupId, userIds) => {
      const [gid] = ids(groupId); const list = ids(userIds);
      if (!gid || !list.length) throw new EvantError('חסרה קבוצה או אנשי קשר');
      const out = [];
      for (let i = 0; i < list.length; i += 100) out.push(dataOf(await callTool('evant_remove_group_members', { group_id: gid, user_ids: list.slice(i, i + 100) }, { what: 'EVANT did not remove the group members' })));
      return out;
    },
    /** round 11 P0: כל הקבוצות של הארגון (עד 20 עמודים של 100) */
    groups: async ({ deleted = false } = {}) => (await allPages('evant_list_groups', { deleted }, ['groups'], 20)).map(groupOf).filter(g => g && Number.isInteger(g.id)),
    /** round 11 P0: עמוד של הודעות שנשלחו או מתוזמנות (מצב חי באיבנט, לא קבלות מקומיות) */
    listMessages: async ({ state = 'scheduled', page = 1, perPage = 20 } = {}) => listOf(dataOf(await callTool('evant_list_messages', { state: state === 'sent' ? 'sent' : 'scheduled', page, perPage: Math.max(1, Math.min(100, perPage)) })), 'messages').map(messageOf).filter(Boolean),
    /** round 11 P0: כל ההודעות המתוזמנות (עד 10 עמודים). אין כלי ביטול במחבר: ביטול רק במסך של איבנט. */
    scheduledMessages: async () => (await allPages('evant_list_messages', { state: 'scheduled' }, ['messages'], 10)).map(messageOf).filter(Boolean),
    /** שיחה עם איש קשר אחד: הודעות נכנסות ויוצאות */
    conversation: async (userId, limit = 60) => dataOf(await callTool('evant_conversation', { user_id: Number(userId), limit })),
    /** round 16: one sent message, with its delivery stats ({ delivered, undelivered }) */
    getMessage: async id => dataOf(await callTool('evant_get_message', { message_id: Number(id) })),
    /** round 11: כל המספרים של אנשי הקשר באיבנט (לא מחוקים ולא חסומים), לגישה לבוט לפי "מספר ייחודי וזהה לאיבנט". עד 50 עמודים של 100. */
    contactPhones: async () => {
      const out = [];
      for (let page = 1; page <= 50; page++) {
        const data = dataOf(await callTool('evant_list_contacts', { page, perPage: 100 }));
        const list = data.data ?? data.users ?? data.contacts ?? data.items ?? [];
        for (const u of list) if (u.phone_number && !u.deleted && !u.blocked_by_admin && !u.blocked_by_user) out.push(String(u.phone_number));
        if (list.length < 100 || data.has_next === false) break;
      }
      return out;
    },
    /** round 11: מספרי הטלפון של חברי קבוצה (קריאה בלבד), לפתיחת גישה לבוט לפי קבוצה באיבנט. עד 30 עמודים של 100. */
    groupMembers: async groupId => {
      const out = [];
      for (let page = 1; page <= 30; page++) {
        const data = dataOf(await callTool('evant_group_members', { group_id: Number(groupId), page, perPage: 100 }));
        const list = data.data ?? data.members ?? data.users ?? data.items ?? [];
        for (const u of list) { const p = u.phone_number ?? u.phone ?? u.user?.phone_number; if (p) out.push(String(p)); }
        if (list.length < 100) break;
      }
      return out;
    },
    /** round 11 P0: חברי קבוצה כאנשי קשר ({ id, name, phone, ... }), עד 30 עמודים */
    groupContacts: async groupId => (await allPages('evant_group_members', { group_id: Number(groupId) }, ['members', 'users'], 30)).map(u => contactOf(u.user ?? u)).filter(Boolean),
  };
}

/**
 * round 11 P0: an Evant client in memory, with the same methods and result shapes as createEvantViaConnector().
 * Used by the demo (src/bot-access.mjs demoEvantGroups) and by the tests. Nothing leaves the process: sends are recorded in `sent`.
 * @param {{ contacts?: { id?: number, name: string, phone: string, email?: string, deleted?: boolean, blocked?: boolean, optedOut?: boolean }[], groups?: { id: number, name: string, members?: number[] }[], now?: () => Date }} seed
 */
export function createMemoryEvant({ contacts = [], groups = [], now = () => new Date() } = {}) {
  const people = new Map();
  let nextId = 7000;
  for (const c of contacts) {
    const id = Number.isInteger(c.id) ? c.id : nextId++;
    nextId = Math.max(nextId, id + 1);
    people.set(id, { id, name: c.name, phone_number: toE164(c.phone) ?? c.phone, email: c.email ?? null, deleted: !!c.deleted, blocked_by_admin: !!c.blocked, opted_out: !!c.optedOut, other_information: {} });
  }
  const teams = new Map(groups.map(g => [Number(g.id), { id: Number(g.id), name: g.name, members: new Set((g.members ?? []).map(Number)) }]));
  const sent = [];
  const scheduled = [];
  let logId = 1;
  const live = c => c && !c.deleted;
  const byPhone = phone => { const e = toE164(phone); return [...people.values()].find(c => live(c) && c.phone_number === e) ?? null; };
  const view = c => contactOf({ ...c });
  const team = id => { const g = teams.get(Number(id)); if (!g) throw new EvantError('קבוצה לא ידועה באיבנט'); return g; };
  const signed = (message, o = {}) => { const a = signatureArgs(o); return a.signature_mode === 'omit' ? message : `${message}\n${a.custom_signature ?? EVANT_SIGNATURE}`; };
  const record = (target, message, o) => { const r = { id: logId++, ...target, message: message1600(message), text: signed(message, o), at: now() }; sent.push(r); return { simulated: true, message_log_id: r.id }; };
  return {
    demo: true, sent, scheduled,
    sendSms: async (phone, message, o = {}) => {
      const e164 = toE164(phone);
      if (!e164) throw new EvantError('מספר טלפון לא תקין');
      const c = byPhone(e164);
      if (!c || c.blocked_by_admin || c.opted_out) throw new EvantError('המספר אינו איש קשר זמין באיבנט');
      return record({ phone_number: e164, user_id: c.id }, message, o);
    },
    sendToContact: async (userId, message, o = {}) => {
      const c = people.get(Number(userId));
      if (!live(c) || c.blocked_by_admin || c.opted_out) throw new EvantError('איש הקשר אינו זמין לשליחה');
      return record({ user_id: c.id, phone_number: c.phone_number }, message, o);
    },
    sendToGroups: async (groupIds, message, o = {}) => {
      const list = ids(groupIds);
      if (!list.length) throw new EvantError('לא נבחרו קבוצות');
      list.forEach(team);
      if (o.scheduledTime) {
        const r = { id: logId++, groups: list, message: message1600(message), text: signed(message, o), scheduled_time: futureUtc(o.scheduledTime, now()), state: 'scheduled' };
        scheduled.push(r);
        return { simulated: true, scheduled: true, message_log_id: r.id };
      }
      return record({ groups: list }, message, o);
    },
    previewMessage: async (message, o = {}) => ({ text: signed(message1600(message), o), raw: {} }),
    inbox: async () => ({ items: [] }),
    conversation: async () => ({ items: [] }),
    findContact: async phone => { const c = byPhone(phone); return c ? { ...c } : null; },
    searchContacts: async (q, { limit = 30, deleted = false } = {}) => {
      const s = String(q ?? '').trim().toLowerCase(); const digits = s.replace(/\D/g, '');
      return [...people.values()].filter(c => (deleted || live(c)) && (!s || c.name.toLowerCase().includes(s) || (digits.length >= 4 && c.phone_number?.includes(digits)) || c.email?.toLowerCase() === s)).slice(0, limit).map(view);
    },
    getContact: async userId => { const c = people.get(Number(userId)); return c ? view(c) : null; },
    createContact: async ({ name, phone, email, other } = {}) => {
      const e164 = toE164(phone);
      if (!e164 || !String(name ?? '').trim()) throw new EvantError('חסר שם או מספר אמריקאי תקין');
      if (byPhone(e164)) throw new EvantError('כבר יש איש קשר עם המספר הזה');
      const c = { id: nextId++, name: String(name).trim(), phone_number: e164, email: email ?? null, deleted: false, blocked_by_admin: false, opted_out: false, other_information: other ?? {} };
      people.set(c.id, c);
      return view(c);
    },
    updateContact: async (userId, { name, phone, email, other } = {}) => {
      const c = people.get(Number(userId));
      if (!live(c)) throw new EvantError('איש הקשר לא נמצא');
      if (phone != null) { const e = toE164(phone); if (!e) throw new EvantError('מספר טלפון לא תקין'); const other2 = byPhone(e); if (other2 && other2.id !== c.id) throw new EvantError('כבר יש איש קשר עם המספר הזה'); c.phone_number = e; }
      if (name) c.name = String(name).trim();
      if (email) c.email = email;
      if (other) c.other_information = { ...c.other_information, ...other };
      return view(c);
    },
    deleteContact: async userId => { const c = people.get(Number(userId)); if (!c) throw new EvantError('איש הקשר לא נמצא'); c.deleted = true; return { id: c.id, deleted: true }; },
    contactGroups: async (userId, { includeDeleted = false } = {}) => {
      const c = people.get(Number(userId));
      if (!c || (c.deleted && !includeDeleted)) throw new EvantError('איש הקשר לא נמצא');
      return { contact: view(c), groups: [...teams.values()].filter(g => g.members.has(c.id)).map(g => groupOf({ id: g.id, name: g.name, members_count: g.members.size })), deleted: c.deleted, optedOut: c.opted_out, raw: {} };
    },
    addGroupMembers: async (groupId, userIds) => {
      const g = team(groupId); const list = ids(userIds);
      if (!list.length) throw new EvantError('חסרה קבוצה או אנשי קשר');
      const r = { group_id: g.id, added: [], already: [], skipped: [] };
      for (const id of list) { const c = people.get(id); if (!live(c) || c.opted_out) r.skipped.push(id); else if (g.members.has(id)) r.already.push(id); else { g.members.add(id); r.added.push(id); } }
      return [r];
    },
    removeGroupMembers: async (groupId, userIds) => {
      const g = team(groupId); const list = ids(userIds);
      if (!list.length) throw new EvantError('חסרה קבוצה או אנשי קשר');
      const r = { group_id: g.id, removed: [], missing: [] };
      for (const id of list) { if (g.members.delete(id)) r.removed.push(id); else r.missing.push(id); }
      return [r];
    },
    groups: async () => [...teams.values()].map(g => groupOf({ id: g.id, name: g.name, members_count: g.members.size })),
    listMessages: async ({ state = 'scheduled' } = {}) => (state === 'sent' ? sent.filter(m => m.groups).map(m => ({ ...m, state: 'sent' })) : scheduled).map(messageOf),
    scheduledMessages: async () => scheduled.map(messageOf),
    contactPhones: async () => [...people.values()].filter(c => live(c) && !c.blocked_by_admin).map(c => c.phone_number),
    groupMembers: async groupId => [...team(groupId).members].map(id => people.get(id)).filter(live).map(c => c.phone_number),
    groupContacts: async groupId => [...team(groupId).members].map(id => people.get(id)).filter(live).map(view),
  };
}

export function createEvant({ apiKey, fetchImpl = fetch }) {
  if (!apiKey) throw new Error('EVANT_API_KEY is not configured');
  async function request(method, path, { query = {}, body } = {}) {
    // רשימה סגורה: אין אפשרות לבחור כתובת או פעולה שרירותית.
    const single = /^user\/[1-9][0-9]*$/.test(path);
    const allowed = (method === 'GET' && (path === 'health' || path === 'users' || single))
      || (method === 'POST' && (path === 'user' || path === 'messages'))
      || (['PUT', 'DELETE'].includes(method) && single);
    if (!allowed) throw new EvantError('Unsupported EVANT operation');
    const url = new URL(path, API_BASE);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    let res;
    try {
      res = await fetchImpl(url, {
        method, redirect: 'manual', signal: AbortSignal.timeout(15_000),
        headers: { 'X-API-Key': apiKey, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      // הבקשה אולי יצאה: בכתיבה התוצאה לא ודאית, ואסור לשלוח שוב אוטומטית.
      throw new EvantError('EVANT unreachable', { uncertain: method !== 'GET' });
    }
    if (!res.ok) throw new EvantError(`EVANT returned HTTP ${res.status}`, { status: res.status, uncertain: method !== 'GET' && res.status >= 500 });
    return res.json();
  }

  return {
    health: () => request('GET', 'health'),
    findContactByPhone: async phone => {
      const e164 = toE164(phone);
      if (!e164) return null;
      const r = await request('GET', 'users', { query: { q: e164.slice(2), page: 1, perPage: 5 } });
      return (r.data ?? r.users ?? []).find(u => toE164(u.phone_number) === e164) ?? null;
    },
    /** שליחת SMS למספר. בלי חתימה אוטומטית (למשל לקודי כניסה). */
    sendSms: async (phone, message) => {
      const e164 = toE164(phone);
      if (!e164) throw new EvantError('מספר טלפון לא תקין');
      if (typeof message !== 'string' || !message.trim() || message.length > 1600) throw new EvantError('הודעה לא תקינה');
      message = withSignatureField(message);   // the optional signature field
      return request('POST', 'messages', { body: { phone_number: e164, message } });
    },
    sendToGroups: async (groups, message) => request('POST', 'messages', { body: { groups, message } }),
  };
}
