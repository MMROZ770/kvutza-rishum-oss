// round 11, P4: e-mail from the staff (rabbis') channel of the bot.
// - search_mail: by text or by student, by direction (sent / received / both), in pages (replaces the assistant's tool in the bot only);
// - read_mail_thread: a thread in pages of characters, with who each sender is;
// - propose_email: to the families of up to N students (father / mother / both / the student), a reply inside a thread, or addresses the
//   staff member typed; ONE code for the whole send = one call of POST /api/mail/send-batch, where every e-mail has its own stable key.
// Defaults are the old Apps Script bot's (Code.gs: prepareEmail_, familyRecipients_, mailFamilySearch_, mailSearch_, mail_read), and every
// value is a setting on the bot screen (cfg.staff.mail, public/bot-shared.mjs). The model's rules are MAIL_GUIDE (= EMAIL_GUIDE, editable text), not here.
// Enforced here in code: permissions (mail.view / mail.send and the readers / senders lists), the scope rule, the kinds that are on, the
// limits, the exact dictated wording, typed addresses that are really his, and the per-family fields.
import { can } from '../permissions.mjs';
import { seesAll } from '../user-domain.mjs';
import { audit } from '../store.mjs';
import { emailIndex, studentAddresses } from '../mail.mjs';
import { validEmail } from '../phones.mjs';
import { NOTICE_SENDERS } from '../integrations/mail-service.mjs';
import { hebrewDate } from '../../public/hebrew.mjs';
import { STAFF_MAIL_DEFAULT, MAIL_FIELD_VALUES, MAIL_FAMILY, EMAIL_GUIDE } from '../../public/bot-shared.mjs';

/** the model's e-mail rules (plain Hebrew), for the default text of the staff channel's editable guide (staff.guide). The text lives in
 * public/bot-shared.mjs so the bot screen can show it too; it is never appended to STAFF_RULES. */
export const MAIL_GUIDE = EMAIL_GUIDE;

const ROUTE = 'POST /api/mail/send-batch';
const WHO = { father: 'אבא', mother: 'אמא', student: 'הבחור' };
const EMAIL_RE = /[^\s<>"',;:()]+@[^\s<>"',;:()]+\.[a-z]{2,}/gi;
const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = s => String(s ?? '').replace(/[״“”]/g, '"').replace(/[׳‘’]/g, "'").replace(/\s+/g, ' ').trim();
const unquote = s => { const t = String(s ?? '').trim(); return /^(?:"[\s\S]*"|“[\s\S]*”|״[\s\S]*״)$/.test(t) ? t.slice(1, -1).trim() : t; };
const dateOf = at => (at ? hebrewDate(String(at).slice(0, 10), { style: 'short' }) : '');

/** the e-mail settings of the staff channel (cleaned in public/bot-shared.mjs) */
export const mailSettings = ctx => ctx.cfg?.staff?.mail ?? STAFF_MAIL_DEFAULT;
const listed = (w, me) => w?.mode !== 'list' || (w.users ?? []).includes(me.id);
/** what this staff member may do with e-mail in the bot, and whether he is limited to his own families (the old 'shiur' mailbox) */
export function mailAccess(ctx) {
  const m = mailSettings(ctx);
  const me = ctx.me;
  const read = !!ctx.mail && can(me, 'mail.view') && listed(m.readers, me);
  const send = !!ctx.mail && typeof ctx.propose === 'function' && m.send && can(me, 'mail.send') && listed(m.senders, me);
  return { read, send, limited: m.scope !== 'all' && !seesAll(me) };
}

/**
 * The wording the staff member dictated in this message, or null (the old bot's extractExplicitDraft_): after "הנוסח הבא:" and the like,
 * or after the first colon of a message that starts with a send verb ("שלח מייל להורים של כהן: ..."), never the colon of a time (10:30).
 */
export function dictatedText(text) {
  const t = String(text ?? '');
  const m = /(?:הנוסח הבא(?: בדיוק)?|בנוסח הבא|הנוסח המדויק|בדיוק כך|את ההודעה הבאה|את המייל הבא)\s*[:：]\s*([\s\S]+)$/.exec(t);
  if (m) return unquote(m[1]) || null;
  if (/^(?:שלח|שלחי|תשלח|תשלחי|נא לשלוח|לשלוח|הודעה|מייל|כתוב|תכתוב|לכתוב)\s/.test(t)) {
    for (const match of t.slice(0, 220).matchAll(/[:：]/g)) {
      const i = match.index;
      if (/\d$/.test(t.slice(0, i)) && /^\d{2}(?!\d)/.test(t.slice(i + 1))) continue;
      if (!t.slice(0, i).includes('\n')) return unquote(t.slice(i + 1)) || null;
    }
  }
  return null;
}

/**
 * Is `body` his own wording: a part of one of the sources (whole = the whole source), where each field ({בחור}) stands for any short text
 * (the fields are filled per family by code, so the model may put one in place of a name). Spaces and quote marks are not compared.
 */
export function keptWording(body, sources, tokens = [], { whole = false } = {}) {
  const known = tokens.map(t => `{${t}}`);
  const parts = [];
  let rest = norm(unquote(body));
  if (!rest) return false;
  for (;;) {
    let at = -1, len = 0;
    for (const k of known) { const i = rest.indexOf(k); if (i >= 0 && (at < 0 || i < at)) { at = i; len = k.length; } }
    if (at < 0) { parts.push(rest); break; }
    parts.push(rest.slice(0, at)); rest = rest.slice(at + len);
  }
  const re = new RegExp(`${whole ? '^' : ''}${parts.map(p => escapeRe(p.trim())).join('[\\s\\S]{0,80}?')}${whole ? '$' : ''}`);
  return sources.some(s => re.test(norm(unquote(s))));
}

/** opaque page token over several accounts: { account: token } */
const packToken = map => (Object.keys(map).length ? Buffer.from(JSON.stringify(map)).toString('base64url') : null);
function unpackToken(v) {
  if (!v) return null;
  try { const o = JSON.parse(Buffer.from(String(v), 'base64url').toString('utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}
/** the accounts the bot uses: connected, and (when the setting lists some) only those */
async function accountsOf(ctx) {
  const m = mailSettings(ctx);
  const all = (await ctx.mail.accounts()).filter(a => a.connected !== false);
  return m.accounts.length ? all.filter(a => m.accounts.includes(a.key)) : all;
}
const addressesOf = list => (list ?? []).map(a => String(a?.email ?? a ?? '').trim().toLowerCase()).filter(Boolean);
const touchesFamily = (addresses, index) => addresses.some(a => index.has(a));
const tags = (addresses, index) => [...new Map(addresses.flatMap(a => index.get(a) ?? []).map(x => [x.id, x])).values()].map(x => ({ student_id: x.id, name: x.name, who: x.who }));

export default {
  id: 'mail',
  topics: { mail: ['search_mail', 'read_mail_thread', 'propose_email'] },
  tools: ctx => {
    const access = mailAccess(ctx);
    const m = mailSettings(ctx);
    const tools = [];
    if (access.read) tools.push(searchTool(ctx, m, access), readTool(ctx, m, access));
    const kinds = sendKinds(m, access);
    if (access.send && kinds.length) tools.push(proposeTool(ctx, m, access, kinds));
    return tools;
  },
};
/** the kinds of e-mail this staff member may send: on in the settings; a reply needs reading; a typed address needs reading unless set to "senders" */
export const sendKinds = (m, access) => Object.entries(m.kinds).filter(([k, on]) => on && (k !== 'reply' || access.read) && (k !== 'address' || m.addressWho === 'senders' || access.read)).map(([k]) => k);

// ===== search =====
function searchTool(ctx, m, access) {
  return {
    name: 'search_mail',
    description: `חיפוש בתיבות המייל של ההנהלה${access.limited ? ' (רק התכתבות עם משפחות התלמידים של איש הצוות)' : ''}. query: תחביר החיפוש של Gmail. student_id: כל ההתכתבות עם התלמיד והוריו לפי הכתובות שבמערכת. direction: sent (מה שנשלח מאיתנו), received (מה שהגיע אלינו), both (ברירת מחדל). ${m.pageSize} שרשורים לעמוד; next_page_token לעמוד הבא. מחזיר נושא, שולח, תאריך, תקציר, ואילו תלמידים קשורים.`,
    input_schema: { type: 'object', properties: { query: { type: 'string' }, student_id: { type: 'string' }, direction: { type: 'string', enum: ['sent', 'received', 'both'] },
      account: { type: 'string', description: 'ברירת מחדל: כל התיבות' }, unread_only: { type: 'boolean' }, page_token: { type: 'string', description: 'next_page_token מהעמוד הקודם' } } },
    run: async input => {
      const accounts = await accountsOf(ctx);
      const pick = input.account ? accounts.filter(a => a.key === input.account) : accounts;
      if (!pick.length) throw new Error(input.account ? `התיבה ${input.account} אינה זמינה בבוט` : 'אין תיבת מייל מחוברת');
      const direction = ['sent', 'received'].includes(input.direction) ? input.direction : 'both';
      let q = clip(input.query, 300);
      let student = null, addrs = [];
      if (input.student_id) {
        student = (await ctx.scope()).find(s => s.id === String(input.student_id));
        if (!student) throw new Error('התלמיד לא נמצא בהרשאות של איש הצוות');
        addrs = studentAddresses(student);
        ctx.touched?.add(student.id);
        if (!addrs.length) return { threads: [], no_addresses: true, note: 'לתלמיד ולהוריו אין כתובות מייל במערכת. לא בוצע חיפוש כללי במקום זה.' };
        const g = addrs.map(a => `"${a}"`).join(' OR ');
        q = `${direction === 'sent' ? `in:sent {to:(${g}) cc:(${g}) bcc:(${g})}` : direction === 'received' ? `from:(${g})` : `{from:(${g}) to:(${g}) cc:(${g})}`} ${q}`.trim();
      } else if (direction === 'received' && q) q = `-in:sent ${q}`;
      const label = input.unread_only ? 'UNREAD' : !student && direction === 'sent' ? 'SENT' : student || q ? 'ALL' : 'INBOX';
      const tokens = unpackToken(input.page_token);
      const { index } = await emailIndex(ctx.db, ctx.me);
      const found = [];
      const next = {};
      for (const a of pick) {
        if (tokens && !tokens[a.key]) continue;            // a next page: only the accounts that had more
        let token = tokens?.[a.key] ?? null;
        const got = [];
        // limited to his families: a page is filtered, and up to three pages are read to fill it (as the old bridge's allow list)
        for (let pages = 0; pages < (access.limited ? 3 : 1); pages++) {
          const r = await ctx.mail.listThreads(a.key, { q, label, pageToken: token || undefined, max: m.pageSize });
          got.push(...(access.limited ? r.threads.filter(t => touchesFamily(addressesOf(t.participants), index)) : r.threads));
          token = r.nextPageToken ?? null;
          if (!token || got.length >= m.pageSize) break;
        }
        if (token) next[a.key] = token;
        for (const t of got) found.push({ account: a.key, thread_id: t.id, subject: t.subject, from: t.lastFrom?.name || t.lastFrom?.email || '', at: t.at,
          date: dateOf(t.at), messages: t.count, unread: !!t.unread, snippet: clip(t.snippet, 200), students: tags(addressesOf(t.participants), index) });
      }
      found.sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? '')));
      for (const t of found) for (const s of t.students) ctx.touched?.add(s.student_id);
      const threads = found.map(({ at: _at, ...t }) => t);
      return {
        threads, next_page_token: packToken(next), direction,
        ...(student ? { student_id: student.id, family_addresses: addrs.length, found: threads.length > 0, latest: threads[0] ? { date: threads[0].date, subject: threads[0].subject } : null } : {}),
        ...(access.limited ? { scope: 'רק התכתבות עם משפחות התלמידים שלו' } : {}),
      };
    },
  };
}

// ===== read =====
function readTool(ctx, m, access) {
  return {
    name: 'read_mail_thread',
    description: `קריאת שרשור מייל לפי account ו־thread_id מתוך search_mail, עד ${m.readChars} תווים בכל קריאה. כשחוזר next_offset, ההמשך: אותו שרשור עם offset ו־char_offset שחזרו. לכל הודעה: message_id, שולח (ואם הוא תלמיד או הורה), תאריך ותוכן.`,
    input_schema: { type: 'object', properties: { account: { type: 'string' }, thread_id: { type: 'string' }, offset: { type: 'integer', description: 'מספר ההודעה בשרשור (0 = הראשונה)' }, char_offset: { type: 'integer' } }, required: ['account', 'thread_id'] },
    run: async input => {
      const account = String(input.account);
      if (!(await accountsOf(ctx)).some(a => a.key === account)) throw new Error(`התיבה ${account} אינה זמינה בבוט`);
      const t = await ctx.mail.getThread(account, String(input.thread_id));
      const { index } = await emailIndex(ctx.db, ctx.me);
      if (access.limited && !touchesFamily(t.messages.flatMap(x => addressesOf([x.from, ...(x.to ?? []), ...(x.cc ?? [])])), index)) throw new Error('השרשור אינו של משפחה מהתלמידים של איש הצוות.');
      if (!ctx.previewOnly) await audit(ctx.db, { userId: ctx.me.id, action: 'mail.read', entity: 'mail_thread', entityId: t.id, after: { account, via: 'bot' } });
      const out = [];
      const whole = v => (Number.isInteger(Number(v)) ? Math.max(0, Number(v)) : 0);
      let mi = whole(input.offset);
      let ci = whole(input.char_offset);
      let budget = m.readChars;
      while (mi < t.messages.length && budget > 0) {
        const x = t.messages[mi];
        const text = String(x.text ?? '');
        const part = text.slice(ci, ci + budget);
        const from = String(x.from?.email ?? '').toLowerCase();
        const sender = index.get(from)?.map(s => ({ student_id: s.id, name: s.name, who: s.who }));
        for (const s of sender ?? []) ctx.touched?.add(s.student_id);
        out.push({ index: mi, message_id: x.id, from: x.from?.name ? `${x.from.name} <${x.from.email}>` : x.from?.email, to: addressesOf(x.to).join(', '), date: dateOf(x.at), sent_by_us: !!x.sent,
          ...(sender?.length ? { sender } : {}), attachments: (x.attachments ?? []).map(a => a.name), text: part, ...(ci ? { from_char: ci } : {}), ...(ci + part.length < text.length ? { more_chars: text.length - ci - part.length } : {}) });
        budget -= part.length;
        if (ci + part.length < text.length) { ci += part.length; break; }
        mi++; ci = 0;
      }
      const more = mi < t.messages.length;
      return { account, thread_id: t.id, subject: t.messages[0]?.subject, messages_total: t.messages.length, messages: out, ...(more ? { next_offset: mi, next_char_offset: ci } : {}) };
    },
  };
}

// ===== propose =====
function proposeTool(ctx, m, access, kinds) {
  const fieldList = m.fields.map(f => `{${f.token}} = ${MAIL_FIELD_VALUES.find(v => v[0] === f.value)?.[1] ?? f.value}`).join(', ');
  return {
    name: 'propose_email',
    description: `הצעת מייל מתיבת ההנהלה. לא נשלח דבר עד שאיש הצוות משיב בקוד. recipient_kind: ${[
      kinds.includes('family') ? `family (student_ids, עד ${m.maxStudents}; family: father / mother / both / student; מייל נפרד לכל משפחה${access.limited ? '; רק תלמידים שלו' : ''})` : '',
      kinds.includes('reply') ? 'reply (account ו־thread_id מ־search_mail; message_id אם עונים להודעה מסוימת; הנושא וכתובת התשובה נקבעים לפי השרשור)' : '',
      kinds.includes('address') ? `address (addresses: עד ${m.maxAddresses} כתובות שאיש הצוות כתב בעצמו, מייל אחד לכולן)` : ''].filter(Boolean).join('; ')}. body: עד ${m.maxBody} תווים. body_mode: verbatim (הנוסח של איש הצוות, מילה במילה) או compose (נוסח שהצעת).${kinds.includes('family') && fieldList ? ` שדות משתנים, רק במייל למשפחות, ממולאים לכל משפחה: ${fieldList}.` : ''}`,
    input_schema: { type: 'object', properties: {
      recipient_kind: { type: 'string', enum: kinds }, student_ids: { type: 'array', items: { type: 'string' } }, family: { type: 'string', enum: MAIL_FAMILY.map(f => f[0]) },
      account: { type: 'string' }, thread_id: { type: 'string' }, message_id: { type: 'string' }, addresses: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' }, body: { type: 'string' }, body_mode: { type: 'string', enum: ['verbatim', 'compose'] } }, required: ['recipient_kind', 'body'] },
    run: async input => propose(ctx, m, access, kinds, input),
  };
}

/** the texts the staff member wrote (this message, the conversation) and his own e-mail proposals of the last hours (a correction re-proposes them) */
async function hisWords(ctx) {
  const words = [ctx.text ?? '', ...(ctx.history ?? []).filter(h => h.role === 'user' && typeof h.content === 'string').map(h => h.content)];
  const rows = (await ctx.db.query(`SELECT action FROM bot_requests WHERE origin = 'staff' AND requested_by = $1 AND action->>'type' = 'assistant' AND action->>'route' = $2
    AND created_at > now() - interval '3 hours' ORDER BY id DESC LIMIT 3`, [ctx.me.id, ROUTE]).catch(() => ({ rows: [] }))).rows;
  return { words, templates: rows.map(r => r.action?.card?.template).filter(Boolean), addresses: rows.flatMap(r => (r.action?.body?.items ?? []).flatMap(i => i.to ?? [])) };
}

async function propose(ctx, m, access, kinds, input) {
  const kind = String(input.recipient_kind ?? '');
  if (!kinds.includes(kind)) throw new Error(m.kinds[kind] === false ? 'סוג המייל הזה כבוי בהגדרות הבוט' : 'recipient_kind לא מוכר או לא מותר לאיש הצוות');
  const accounts = await accountsOf(ctx);
  const { index } = await emailIndex(ctx.db, ctx.me);
  const own = await hisWords(ctx);
  const tokens = m.fields.map(f => f.token);
  let rows = [], skipped = [], account = m.account, subject = '', reply = null;

  if (kind === 'family') {
    const ids = [...new Set((Array.isArray(input.student_ids) ? input.student_ids : []).map(String))];
    if (!ids.length) throw new Error('חסרים student_ids');
    if (ids.length > m.maxStudents) throw new Error(`אפשר לשלוח מייל לעד ${m.maxStudents} תלמידים בבקשה אחת`);
    const scope = await ctx.scope();
    const byId = new Map(scope.map(s => [s.id, s]));
    if (ids.some(id => !byId.has(id))) throw new Error('חלק מהתלמידים אינם בהרשאות של איש הצוות. יש לאתר קודם את התלמידים המדויקים.');
    const family = MAIL_FAMILY.some(f => f[0] === input.family) ? input.family : m.defaultFamily;
    ({ rows, skipped } = familyRows(ids.map(id => byId.get(id)), family));
    if (!rows.length) throw new Error(`לא רשומה במערכת כתובת מייל מתאימה: ${skipped.map(s => `${s.student} (${s.reason})`).join(', ')}`);
    for (const r of rows) ctx.touched?.add(r.studentId);
  } else if (kind === 'reply') {
    account = String(input.account ?? '');
    if (!accounts.some(a => a.key === account)) throw new Error(`התיבה ${account || '(חסרה)'} אינה זמינה בבוט`);
    if (!input.thread_id) throw new Error('חסר thread_id מ־search_mail');
    const t = await ctx.mail.getThread(account, String(input.thread_id));
    const mine = String(accounts.find(a => a.key === account)?.address ?? '').toLowerCase();
    const target = input.message_id ? t.messages.find(x => x.id === String(input.message_id)) : [...t.messages].reverse().find(x => !x.sent && String(x.from?.email ?? '').toLowerCase() !== mine);
    if (!target) throw new Error(input.message_id ? 'ההודעה לא נמצאה בשרשור' : 'אין בשרשור הודעה שהגיעה מבחוץ');
    const to = String(target.from?.email ?? '').trim().toLowerCase();
    if (!validEmail(to) || to === mine || NOTICE_SENDERS.test(to) || /no-?reply/i.test(to)) throw new Error('אין כתובת תשובה יחידה ומאומתת למייל הזה.');
    if (access.limited && !index.has(to)) throw new Error('כתובת התשובה אינה של משפחה מהתלמידים של איש הצוות.');
    const last = t.messages.at(-1) ?? target;
    const base = target.subject || t.messages[0]?.subject || '';
    subject = /^re:/i.test(base) ? base : `Re: ${base}`;
    reply = { threadId: t.id, inReplyTo: target.messageId ?? last.messageId ?? undefined, references: [target.references, target.messageId].filter(Boolean).join(' ') || undefined };
    const s = index.get(to)?.[0];
    rows = [{ to: [to], label: target.from?.name ? `${target.from.name} <${to}>` : to, studentId: s?.id ?? null, student: s?.name ?? '' }];
  } else {
    const typed = [...new Set((Array.isArray(input.addresses) ? input.addresses.join(' ') : String(input.addresses ?? '')).match(EMAIL_RE)?.map(a => a.toLowerCase()) ?? [])];
    if (!typed.length) throw new Error('חסרות כתובות מייל');
    if (typed.length > m.maxAddresses) throw new Error(`עד ${m.maxAddresses} כתובות בבקשה אחת`);
    // only an address the staff member typed himself (in this message, the conversation, or his own proposal being corrected), never one from an e-mail
    const said = norm([...own.words, ...own.addresses].join(' ')).toLowerCase();
    const notHis = typed.filter(a => !said.includes(a));
    if (notHis.length) throw new Error(`יש לכתוב בהודעה את הכתובות המלאות (עד ${m.maxAddresses}): ${notHis.join(', ')} לא נכתבה על ידי איש הצוות`);
    if (typed.some(a => !validEmail(a))) throw new Error('כתובת מייל לא תקינה');
    if (access.limited) { const out = typed.filter(a => !index.has(a)); if (out.length) throw new Error(`אפשר לשלוח רק לכתובות של משפחות התלמידים שלו, כפי שרשומות במערכת: ${out.join(', ')}`); }
    const s = typed.map(a => index.get(a)?.[0]).find(Boolean);
    rows = [{ to: typed, label: typed.join(', '), studentId: s && typed.every(a => (index.get(a) ?? []).some(x => x.id === s.id)) ? s.id : null, student: '' }];
  }
  if (kind !== 'reply' && !accounts.some(a => a.key === account)) throw new Error(`התיבה ${account} שממנה הבוט שולח אינה מחוברת`);

  // the wording: dictated in this message (explicit) wins; "verbatim" must be his own words; otherwise the model's proposal
  let body = clip(input.body, 20_000);
  const explicit = dictatedText(ctx.text);
  let mode = input.body_mode === 'verbatim' ? 'verbatim' : 'compose';
  if (explicit) {
    // the model may put fields in place of names in the dictated text, but nothing else
    if (!(body && tokens.some(t => body.includes(`{${t}}`)) && keptWording(body, [explicit], tokens, { whole: true }))) body = explicit;
    mode = 'verbatim';
  } else if (mode === 'verbatim' && !keptWording(body, [...own.words, ...own.templates], tokens)) {
    throw new Error('הנוסח אינו הנוסח המדויק שאיש הצוות כתב. אפשר לבקש ממנו לשלוח שוב את הנוסח המדויק של המייל.');
  }
  body = unquote(body);
  if (!body) throw new Error('מה תוכן המייל?');
  if (body.length > m.maxBody) throw new Error(`המייל ארוך מ־${m.maxBody} תווים`);
  const template = body;
  if (m.signature && !norm(body).includes(norm(m.signature))) body = `${body}\n\n${m.signature}`;
  if (kind !== 'reply') subject = clip(input.subject, 120).replace(/[\r\n]+/g, ' ') || m.subject;

  // fields: only the configured ones, and only to families (they are filled per family)
  const used = [...new Set(`${body} ${subject}`.match(/\{[^{}\n]{1,20}\}/g) ?? [])];
  const unknown = used.filter(f => !tokens.includes(f.slice(1, -1)));
  if (unknown.length) throw new Error(tokens.length ? `שדות משתנים אפשריים: ${tokens.map(t => `{${t}}`).join(', ')}` : 'אין שדות משתנים בהגדרות הבוט');
  if (used.length && kind !== 'family') throw new Error('שדות משתנים אפשריים רק במייל למשפחות');
  const fill = (text, row) => m.fields.reduce((s, f) => s.split(`{${f.token}}`).join(row.values?.[f.value] ?? ''), text);

  const items = rows.map(r => ({ to: r.to, subject: fill(subject, r), text: fill(body, r), studentId: r.studentId ?? null, label: r.student || r.label, ...(reply ?? {}) }));
  // the code question (the old bot's preview): from, to, subject, the full text (fields as {…} when it goes to several families)
  const t = m.texts;
  const address = accounts.find(a => a.key === account)?.address ?? account;
  const count = items.reduce((n, i) => n + i.to.length, 0);
  const one = rows.length === 1;
  const list = count <= 8 ? rows.map(r => `${r.student} – ${r.to.join(', ')}`) : [...rows.slice(0, 3).map(r => r.student), `ועוד ${rows.length - 3}`];
  const footer = [!one ? `אל: ${list.join('; ')}`.slice(0, 500) : '', skipped.length ? `${t.skipped}: ${skipped.map(s => `${s.student} (${s.reason})`).join(', ')}`.slice(0, 400) : ''].filter(Boolean).join('\n');
  const usedFields = m.fields.filter(f => used.includes(`{${f.token}}`));
  const card = {
    title: t.title,
    to: one ? `${rows[0].student && kind === 'family' ? `${rows[0].student}: ` : ''}${rows[0].label}` : `${rows.length} משפחות, ${count} כתובות`,
    fields: [['מהתיבה', address], ['נושא:', one ? items[0].subject : subject]],
    text: one ? items[0].text : body,
    textLabel: `${mode === 'verbatim' ? t.verbatim : t.compose}${!one && usedFields.length ? ` (${t.filled}: ${usedFields.map(f => `{${f.token}} = ${MAIL_FIELD_VALUES.find(v => v[0] === f.value)?.[1]}`).join(', ')})` : ''}`,
    ...(footer ? { footer } : {}),
    icon: 'mail', template, mode, recipientKind: kind,
  };
  return ctx.propose('message', { route: ROUTE, body: { account, onlyFamilies: access.limited, items } }, card);
}

/** one row per student with the addresses of the wanted family members (the old bot's familyRecipients_) */
export function familyRows(students, family) {
  const wanted = family === 'both' ? ['father', 'mother'] : [family];
  const rows = [], skipped = [];
  for (const s of students) {
    const name = `${s.first_name} ${s.last_name}`.trim();
    const mail = v => { const e = String(v ?? '').trim().toLowerCase(); return validEmail(e) ? e : ''; };
    const found = { father: { name: s.f_father || s.father_name || '', email: mail(s.father_email) }, mother: { name: s.f_mother || '', email: mail(s.mother_email) }, student: { name, email: mail(s.email) } };
    const ok = wanted.filter(k => found[k].email);
    const missing = wanted.filter(k => !found[k].email).map(k => WHO[k]);
    if (!ok.length) {
      const has = Object.keys(found).filter(k => found[k].email).map(k => WHO[k]);
      skipped.push({ studentId: s.id, student: name, reason: `אין מייל של ${missing.join(' ושל ')}${has.length ? `; רשום מייל של ${has.join(', ')}` : ''}` });
      continue;
    }
    const byAddress = new Map();
    for (const k of ok) byAddress.set(found[k].email, [...(byAddress.get(found[k].email) ?? []), k]);
    const parents = ok.filter(k => k !== 'student').map(k => found[k].name).filter(Boolean).join(' ו');
    rows.push({ studentId: s.id, student: name, to: [...byAddress.keys()],
      label: `${[...byAddress].map(([a, ks]) => `${ks.map(k => `${WHO[k]}${found[k].name && k !== 'student' ? ` (${found[k].name})` : ''}`).join(' + ')} <${a}>`).join(' + ')}${missing.length ? ` (אין מייל של ${missing.join(', ')})` : ''}`,
      values: { student: name, first: s.first_name ?? '', last: s.last_name ?? '', parents, father: found.father.name, mother: found.mother.name } });
  }
  return { rows, skipped };
}
