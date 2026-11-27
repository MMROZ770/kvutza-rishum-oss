// שירות המייל: תיבות ההנהלה ב־Gmail (קריאה ושליחה), או תיבת הדגמה עם נתונים מומצאים.
// תוכן המיילים הוא מידע שהגיע מבחוץ: הוא מוצג תמיד כטקסט בלבד (בלי HTML), וקישורים לא נפתחים אוטומטית.
import { createGmail, loadToken, ACCOUNTS, canModify } from './google.mjs';
import { smsNoticePhone } from '../phones.mjs';
import { decodeEntities, decodePart, bodyText } from '../mail-text.mjs';
import { sanitizeMailHtml, wrapMailHtml, unwrapMailHtml, plainTextHtml } from '../../public/mail-html.mjs';

/** כתובות ששולחות התראה על הודעת סמס נכנסת (הטלפון של השולח מופיע בגוף ההודעה). גם מתת־דומיין (mail.evant.app). */
export const NOTICE_SENDERS = /[@.]evant\.app$/i;
/** חיפוש Gmail של אותן התראות */
export const NOTICE_QUERY = 'from:evant.app';

const HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'References', 'In-Reply-To'];
const b64 = data => Buffer.from(String(data ?? '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/**
 * "שם <a@b.c>, d@e.f" -> [{ name, email }].
 * round 22: read by hand in linear time, with the results of the old regexes. A header comes from whoever sent the mail, and the old
 * split (a comma with an even number of quotes after it, by lookahead) and the name/address regexes were quadratic on long headers.
 */
export function parseAddresses(value) {
  const s = String(value ?? '');
  // split at every comma that has an even number of '"' after it (as /,(?=(?:[^"]*"[^"]*")*[^"]*$)/ did)
  let quotesAfter = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 34) quotesAfter++;
  const parts = [];
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34) quotesAfter--;
    else if (c === 44 && quotesAfter % 2 === 0) { parts.push(s.slice(from, i)); from = i + 1; }
  }
  parts.push(s.slice(from));
  const out = [];
  for (const part of parts) {
    const hit = namedAddress(part) ?? bareAddress(part);
    if (hit) out.push({ name: hit.name.trim(), email: hit.email.toLowerCase() });
  }
  return out;
}
/** an address: no < > or white space, and an '@' with something on both sides (as [^<>\s]+@[^<>\s]+) */
const addressOk = (a, extra = null) => a.length >= 3 && !/[<>\s]/.test(a) && (!extra || !extra.test(a)) && a.slice(1, -1).includes('@');
/** 'Name <a@b.c>' or '"Name" <a@b.c>' (as /^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/) */
function namedAddress(part) {
  const t = part.trimEnd();
  if (!t.endsWith('>')) return null;
  const lt = t.lastIndexOf('<');
  if (lt < 0) return null;
  const email = t.slice(lt + 1, -1);
  if (!addressOk(email)) return null;
  let name = t.slice(0, lt).trim();
  if (name.includes('<')) return null;
  if (name.startsWith('"')) name = name.slice(1);
  if (name.endsWith('"')) name = name.slice(0, -1);
  if (name.includes('"')) return null;
  return { name, email };
}
/** 'a@b.c' alone (as /^\s*()([^<>\s,]+@[^<>\s,]+)\s*$/) */
function bareAddress(part) {
  const t = part.trim();
  return addressOk(t, /,/) ? { name: '', email: t } : null;
}

// Gmail returns the snippet HTML-escaped (&quot; &#39; ...); some senders (Evant) put entities in the Subject header too
export { decodeEntities };
const subjectText = s => (/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(s) ? decodeEntities(s) : s).replace(/[​‌﻿]/g, '').trim();

/** מפרק הודעת Gmail לטקסט ולרשימת קבצים מצורפים. הטקסט נקי: בלי HTML, בלי קידוד ובלי שאריות של מערכות דיוור (src/mail-text.mjs). */
export function parseMessage(m) {
  const headers = Object.fromEntries((m.payload?.headers ?? []).map(h => [h.name.toLowerCase(), h.value]));
  let plain = null, html = null;
  const attachments = [];
  (function walk(part) {
    if (!part) return;
    const type = String(part.mimeType ?? '').toLowerCase();
    if (part.filename && part.body?.attachmentId) attachments.push({ id: part.body.attachmentId, name: part.filename, mime: part.mimeType, size: part.body.size ?? 0 });
    else if (type === 'text/plain' && part.body?.data && plain == null) plain = decodePart(part);
    else if (type === 'text/html' && part.body?.data && html == null) html = decodePart(part);
    for (const p of part.parts ?? []) walk(p);
  })(m.payload);
  return {
    id: m.id, threadId: m.threadId, at: new Date(Number(m.internalDate)).toISOString(), snippet: decodeEntities(m.snippet ?? '').replace(/[​‌͏﻿]/g, '').replace(/\s{2,}/g, ' ').trim(),
    from: parseAddresses(headers.from)[0] ?? { name: '', email: '' }, to: parseAddresses(headers.to), cc: parseAddresses(headers.cc),
    subject: headers.subject ? subjectText(headers.subject) || '(ללא נושא)' : '(ללא נושא)', messageId: headers['message-id'] ?? null, references: headers.references ?? null,
    unread: (m.labelIds ?? []).includes('UNREAD'), sent: (m.labelIds ?? []).includes('SENT'), starred: (m.labelIds ?? []).includes('STARRED'),
    text: bodyText(plain, html), attachments,
    // a draft keeps its formatting when it is opened again for editing (cleaned by the closed list; the screen still shows text only)
    // (our own right-to-left wrapping comes off first, so a draft saved again and again does not gain a <div> each time)
    ...((m.labelIds ?? []).includes('DRAFT') && html ? { html: sanitizeMailHtml(unwrapMailHtml(html)) } : {}),
    ...(headers['x-failed-recipients'] ? { failedRecipients: headers['x-failed-recipients'] } : {}),   // a bounce notice: who did not get the mail
  };
}

const encWord = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const wrap76 = b => b.replace(/(.{76})/g, '$1\r\n');
/**
 * A header value (the subject) as RFC 2047 encoded words of at most 75 characters each, folded onto lines, so a long Hebrew
 * subject stays within the 998-character line limit of a mail header. Each word holds whole characters.
 */
export function encHeader(s) {
  if (/^[\x20-\x7e]*$/.test(s) && s.length <= 900) return s;
  const words = [];
  let chunk = '', bytes = 0;
  for (const ch of s) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (chunk && bytes + n > 45) { words.push(chunk); chunk = ''; bytes = 0; }
    chunk += ch;
    bytes += n;
  }
  if (chunk) words.push(chunk);
  return words.map(w => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}
const textPart = (type, s) => [`Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', wrap76(Buffer.from(s, 'utf8').toString('base64'))];
const boundaryOf = kind => `rishum_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;

/**
 * Builds a MIME message: always multipart/alternative, the text part and an HTML part right to left in every wrapper.
 * html (already cleaned by public/mail-html.mjs): the formatted body, wrapped once. Without it (plain text: the AI, the staff bot):
 * the HTML part is the same text, escaped, and the text part stays exactly as written. Attachments go around it in multipart/mixed.
 */
export function buildMime({ to, cc, subject, text, html = null, inReplyTo, references, attachments = [] }) {
  const head = [`To: ${to.join(', ')}`, ...(cc?.length ? [`Cc: ${cc.join(', ')}`] : []), `Subject: ${encHeader(subject)}`, 'MIME-Version: 1.0',
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${[references, inReplyTo].filter(Boolean).join(' ')}`] : [])];
  const alt = boundaryOf('alt');
  const body = [`Content-Type: multipart/alternative; boundary="${alt}"`, '', `--${alt}`, ...textPart('text/plain', text),
    `--${alt}`, ...textPart('text/html', html ? wrapMailHtml(html) : plainTextHtml(text)), `--${alt}--`];
  if (!attachments.length) return Buffer.from([...head, ...body].join('\r\n'), 'utf8').toString('base64url');
  const boundary = boundaryOf('mix');
  const parts = [`--${boundary}`, ...body];
  for (const a of attachments) {
    parts.push(`--${boundary}`, `Content-Type: ${a.mime}; name="${encWord(a.name)}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${encWord(a.name)}"`, '', wrap76(a.bytes.toString('base64')));
  }
  parts.push(`--${boundary}--`);
  return Buffer.from([...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', ...parts].join('\r\n'), 'utf8').toString('base64url');
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/** מטמון קטן עם הגבלת גודל (הישן ביותר יוצא ראשון) */
function lru(max) {
  const map = new Map();
  return {
    get(key) { const v = map.get(key); if (v !== undefined) { map.delete(key); map.set(key, v); } return v; },
    set(key, value) { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); },
    delete(key) { map.delete(key); },
  };
}

/** תיבות Gmail אמיתיות */
export function createMailService() {
  const clients = new Map();
  // פרטי שרשור לא משתנים כל עוד ה־historyId שלו לא השתנה, ולכן ברשימה חוזרת נדרשת רק קריאה אחת ל־Gmail במקום 26
  const summaries = lru(3000);
  const fullThreads = lru(150);
  const tokens = new Map();
  const tokenOf = async account => { if (!tokens.has(account)) tokens.set(account, await loadToken(account)); return tokens.get(account); };
  async function client(account) {
    if (!ACCOUNTS[account]) throw Object.assign(new Error('חשבון לא מוכר'), { status: 400 });
    if (!clients.has(account)) {
      const token = await loadToken(account);
      if (!token) throw Object.assign(new Error(`החשבון ${ACCOUNTS[account]} עדיין לא חובר`), { status: 503 });
      clients.set(account, createGmail(token));
    }
    return clients.get(account);
  }
  const wrapErr = async fn => {
    try { return await fn(); } catch (error) {
      if (error.status) throw error;
      const s = error.gmailStatus;
      throw Object.assign(new Error(s === 401 || s === 403 ? 'החיבור לחשבון המייל פג. צריך לחבר אותו מחדש.' : s === 429 ? 'Gmail עמוס כרגע. נסה שוב בעוד רגע.' : 'לא הצלחנו להתחבר ל־Gmail כרגע. נסה שוב.'), { status: 502, uncertain: !s });
    }
  };
  return {
    accounts: async () => Promise.all(Object.entries(ACCOUNTS).map(async ([key, address]) => { const t = await tokenOf(key); return { key, address, connected: !!t, canMarkRead: canModify(t) }; })),
    listThreads: (account, { q = '', label = 'INBOX', pageToken, max = 25 } = {}) => wrapErr(async () => {
      const g = await client(account);
      const params = new URLSearchParams({ maxResults: String(max), ...(q ? { q } : {}), ...(pageToken ? { pageToken } : {}) });
      if (label && label !== 'ALL') params.append('labelIds', label);
      if (label === 'TRASH' || label === 'SPAM') params.set('includeSpamTrash', 'true');
      const list = await g.call('GET', `threads?${params}`);
      const threads = await pool(list.threads ?? [], 10, async t => {
        const key = `${account}:${t.id}:${t.historyId ?? ''}`;
        const hit = t.historyId ? summaries.get(key) : undefined;
        if (hit) return hit;
        let full = await g.call('GET', `threads/${encodeURIComponent(t.id)}?format=metadata&${HEADERS.map(h => `metadataHeaders=${h}`).join('&')}`);
        let msgs = (full.messages ?? []).map(parseMessage);
        // התראה על סמס נכנס: קוראים גם את הגוף (פעם אחת; נשמר במטמון), כדי לזהות את התלמיד לפי מספר הטלפון
        let noticePhones;
        if (msgs.some(m => NOTICE_SENDERS.test(m.from.email))) {
          full = await g.call('GET', `threads/${encodeURIComponent(t.id)}?format=full`);
          msgs = (full.messages ?? []).map(parseMessage);
          noticePhones = [...new Set(msgs.map(m => smsNoticePhone(m.text)).filter(Boolean))];
          fullThreads.set(`${account}:${t.id}`, { at: Date.now(), value: { id: full.id, messages: msgs } });
        }
        const last = msgs[msgs.length - 1];
        const summary = last && { id: t.id, subject: msgs[0].subject, snippet: last.snippet, at: last.at, lastInAt: [...msgs].reverse().find(m => !m.sent)?.at ?? null, count: msgs.length, unread: msgs.some(m => m.unread), starred: msgs.some(m => m.starred),
          participants: [...new Map(msgs.flatMap(m => [m.from, ...m.to]).filter(a => a.email).map(a => [a.email, a])).values()], lastFrom: last.from, hasAttachment: false, ...(noticePhones?.length ? { noticePhones } : {}) };
        if (summary && t.historyId) summaries.set(key, summary);
        return summary;
      });
      return { threads: threads.filter(Boolean), nextPageToken: list.nextPageToken ?? null };
    }),
    getThread: (account, id, { fresh = false } = {}) => wrapErr(async () => {
      const key = `${account}:${id}`;
      const hit = fresh ? null : fullThreads.get(key);
      if (hit && Date.now() - hit.at < 45_000) return hit.value;      // פתיחה חוזרת או הורדה מוקדמת (ריחוף מעל ההודעה) לא פונות שוב ל־Gmail
      const g = await client(account);
      const full = await g.call('GET', `threads/${encodeURIComponent(id)}?format=full`);
      const value = { id: full.id, messages: (full.messages ?? []).map(parseMessage) };
      fullThreads.set(key, { at: Date.now(), value });
      return value;
    }),
    /** סימון שרשור כנקרא (או כלא נקרא) ב־Gmail עצמו. דורש חיבור עם הרשאת שינוי תוויות. מחזיר false אם אין הרשאה כזו. */
    markRead: async (account, id, unread = false) => {
      if (!canModify(await tokenOf(account))) return false;
      return wrapErr(async () => {
        const g = await client(account);
        await g.call('POST', `threads/${encodeURIComponent(id)}/modify`, unread ? { addLabelIds: ['UNREAD'] } : { removeLabelIds: ['UNREAD'] });
        fullThreads.delete(`${account}:${id}`);
        return true;
      });
    },
    /** סימון שרשור כחשוב (כוכב ב־Gmail), או הסרת הסימון */
    star: async (account, id, on = true) => {
      if (!canModify(await tokenOf(account))) throw Object.assign(new Error('כדי לסמן הודעות כחשובות צריך לחבר מחדש את תיבת המייל (ניהול ← חיבורים).'), { status: 409 });
      return wrapErr(async () => {
        const g = await client(account);
        await g.call('POST', `threads/${encodeURIComponent(id)}/modify`, on ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] });
        fullThreads.delete(`${account}:${id}`);
        return true;
      });
    },
    /** העברת שרשור: archive (מחוץ לדואר הנכנס), inbox (חזרה אליו), trash (אשפה; Gmail מוחק סופית אחרי 30 יום), restore, spam, notspam */
    move: async (account, id, action) => {
      if (!canModify(await tokenOf(account))) throw Object.assign(new Error('כדי להעביר או למחוק הודעות צריך לחבר מחדש את תיבת המייל (ניהול ← חיבורים).'), { status: 409 });
      const change = { archive: { removeLabelIds: ['INBOX'] }, inbox: { addLabelIds: ['INBOX'] }, spam: { addLabelIds: ['SPAM'], removeLabelIds: ['INBOX'] }, notspam: { removeLabelIds: ['SPAM'], addLabelIds: ['INBOX'] } }[action];
      return wrapErr(async () => {
        const g = await client(account);
        const t = encodeURIComponent(id);
        if (action === 'trash') await g.call('POST', `threads/${t}/trash`);
        else if (action === 'restore') { await g.call('POST', `threads/${t}/untrash`); await g.call('POST', `threads/${t}/modify`, { addLabelIds: ['INBOX'] }); }
        else if (change) await g.call('POST', `threads/${t}/modify`, change);
        else throw Object.assign(new Error('פעולה לא מוכרת'), { status: 400 });
        fullThreads.delete(`${account}:${id}`);
        return true;
      });
    },
    /** הטיוטות שבתיבה: מזהה הטיוטה, וההודעה והשרשור שלה */
    drafts: account => wrapErr(async () => {
      const g = await client(account);
      const r = await g.call('GET', 'drafts?maxResults=100');
      return (r.drafts ?? []).map(d => ({ id: d.id, messageId: d.message?.id ?? null, threadId: d.message?.threadId ?? null }));
    }),
    /** שמירת טיוטה ב־Gmail (חדשה, או עדכון של קיימת) */
    saveDraft: (account, message, draftId = null) => wrapErr(async () => {
      const g = await client(account);
      const body = { message: { raw: buildMime(message), ...(message.threadId ? { threadId: message.threadId } : {}) } };
      const r = draftId ? await g.call('PUT', `drafts/${encodeURIComponent(draftId)}`, body) : await g.call('POST', 'drafts', body);
      if (r.message?.threadId) fullThreads.delete(`${account}:${r.message.threadId}`);
      return { id: r.id, messageId: r.message?.id ?? null, threadId: r.message?.threadId ?? null };
    }),
    deleteDraft: (account, draftId) => wrapErr(async () => {
      const g = await client(account);
      await g.call('DELETE', `drafts/${encodeURIComponent(draftId)}`);
      return true;
    }),
    /**
     * התראות על סמס נכנס שאיבנט שולחת למייל: יוצאות מהדואר הנכנס (לארכיון) ומסומנות כנקראו, כדי שלא יציפו את התיבה.
     * ההודעות עצמן נשארות ב־Gmail ובחיפוש, וההתכתבות בכרטיס התלמיד ממשיכה למצוא אותן.
     */
    archiveNotices: async (account, max = 100) => {
      if (!canModify(await tokenOf(account))) return 0;
      return wrapErr(async () => {
        const g = await client(account);
        const list = await g.call('GET', `threads?${new URLSearchParams({ maxResults: String(max), q: 'from:evant.app in:inbox' })}`);
        const ids = (list.threads ?? []).map(t => t.id);
        await pool(ids, 5, id => g.call('POST', `threads/${encodeURIComponent(id)}/modify`, { removeLabelIds: ['INBOX', 'UNREAD'] }));
        return ids.length;
      });
    },
    attachment: (account, messageId, attachmentId) => wrapErr(async () => {
      const g = await client(account);
      const r = await g.call('GET', `messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
      return b64(r.data);
    }),
    send: (account, message) => wrapErr(async () => {
      const g = await client(account);
      const r = await g.call('POST', 'messages/send', { raw: buildMime(message), ...(message.threadId ? { threadId: message.threadId } : {}) });
      return { id: r.id, threadId: r.threadId };
    }),
  };
}

/** תיבת הדגמה: שרשורים מומצאים, כדי שאפשר יהיה לנסות את המסך בלי חשבון אמיתי. */
export function createDemoMailService(people = []) {
  const now = Date.now();
  const mk = (i, p, subject, body, hoursAgo, unread = false) => ({
    id: `demo-t${i}`, messages: [{ id: `demo-m${i}`, threadId: `demo-t${i}`, at: new Date(now - hoursAgo * 3_600_000).toISOString(), snippet: body.slice(0, 90),
      from: { name: p.name, email: p.email }, to: [{ name: 'הנהלת הישיבה', email: 'hanhala@example.test' }], cc: [], subject, messageId: `<demo-${i}@example.test>`,
      references: null, unread, sent: false, text: body, attachments: [] }],
  });
  const samples = [
    ['אישור נסיעה לחתונת אח', 'שלום וברכה,\nבננו צריך לנסוע ביום שלישי לחתונת אחיו ויחזור ביום חמישי בבוקר.\nנודה לאישורכם.\n\nבברכה'],
    ['אישור להחזקת מכשיר חכם', 'לכבוד הנהלת הישיבה,\nאנו מאשרים לבננו להחזיק מכשיר חכם עם חסימה מלאה, לצורך קשר עם המשפחה.\n\nתודה רבה'],
    ['שאלה לגבי הנוכחות', 'שלום,\nקיבלנו את דוח הנוכחות ורצינו להבין מדוע סדר חסידות בוקר נמוך כל כך. האם אפשר לדבר עם המשגיח?\n\nתודה'],
    ['תור לרופא', 'שלום וברכה,\nלבננו יש תור לרופא שיניים ביום רביעי בשעה 14:00. נבקש לאשר את ההיעדרות מסדר נגלה אחה״צ.'],
  ];
  const threads = people.slice(0, 8).map((p, i) => mk(i + 1, p, samples[i % samples.length][0], samples[i % samples.length][1], 2 + i * 7, i < 3));
  // מיילים "קשים" כמו שהם מגיעים מ־Gmail (HTML, quoted-printable, ציטוטים מקוננים, התראות איבנט), דרך אותו פענוח של התיבה האמיתית
  threads.push(...demoTrickyThreads(people, now));
  const summary = t => {
    const last = t.messages[t.messages.length - 1];
    const noticePhones = t.messages.some(m => NOTICE_SENDERS.test(m.from.email)) ? [...new Set(t.messages.map(m => smsNoticePhone(m.text)).filter(Boolean))] : [];
    return { id: t.id, subject: t.messages[0].subject, snippet: last.snippet, at: last.at, lastInAt: [...t.messages].reverse().find(m => !m.sent)?.at ?? null, count: t.messages.length, unread: t.messages.some(m => m.unread), starred: !!t.starred,
      participants: [...new Map(t.messages.flatMap(m => [m.from, ...m.to]).map(a => [a.email, a])).values()], lastFrom: last.from, hasAttachment: false, ...(noticePhones.length ? { noticePhones } : {}) };
  };
  return {
    demo: true,
    sent: [],
    accounts: async () => [{ key: 'hanhala', address: 'hanhala@example.test', connected: true, canMarkRead: true }, { key: 'hanhalakvutza', address: 'hanhalakvutza@example.test', connected: true, canMarkRead: true }],
    markRead: async (_account, id, unread = false) => { const t = threads.find(x => x.id === id); if (t) for (const m of t.messages) if (!m.sent) m.unread = unread; return true; },
    star: async (_account, id, on = true) => { const t = threads.find(x => x.id === id); if (t) t.starred = !!on; return true; },
    move: async (_account, id, action) => { const t = threads.find(x => x.id === id); if (t) t.place = { archive: 'ARCHIVE', inbox: 'INBOX', trash: 'TRASH', restore: 'INBOX', spam: 'SPAM', notspam: 'INBOX' }[action] ?? t.place; return true; },
    drafts: async () => threads.filter(t => t.place === 'DRAFT').map(t => ({ id: `draft-${t.id}`, messageId: t.messages[0].id, threadId: t.id })),
    saveDraft: async function (_account, message, draftId = null) {
      const existing = draftId ? threads.find(t => `draft-${t.id}` === draftId) : null;
      const id = existing?.id ?? `demo-d${Date.now().toString(36)}`;
      const msg = { id: `${id}-m`, threadId: id, at: new Date().toISOString(), snippet: message.text.slice(0, 90), from: { name: 'הנהלת הישיבה', email: 'hanhala@example.test' },
        to: message.to.map(email => ({ name: '', email })), cc: (message.cc ?? []).map(email => ({ name: '', email })), subject: message.subject || '(ללא נושא)', messageId: `<${id}@example.test>`, references: null,
        unread: false, sent: false, text: message.text, ...(message.html ? { html: message.html } : {}), attachments: [] };
      if (existing) existing.messages = [msg]; else threads.unshift({ id, place: 'DRAFT', messages: [msg] });
      return { id: `draft-${id}`, messageId: msg.id, threadId: id };
    },
    deleteDraft: async (_account, draftId) => { const i = threads.findIndex(t => `draft-${t.id}` === draftId); if (i >= 0) threads.splice(i, 1); return true; },
    archiveNotices: async () => {
      const due = threads.filter(t => (t.place ?? 'INBOX') === 'INBOX' && t.messages.some(m => NOTICE_SENDERS.test(m.from.email)));
      for (const t of due) { t.place = 'ARCHIVE'; for (const m of t.messages) m.unread = false; }
      return due.length;
    },
    listThreads: async (_account, { q = '', label = 'INBOX' } = {}) => {
      // חיפוש מפושט: מילים (אחת מהן מספיקה), "-מילה" מוציא, ו־in:/is: מטופלים לפי התיקייה
      const pos = [], neg = [];
      for (const raw of q.toLowerCase().match(/-?"[^"]*"|-?[^\s(){}]+/g) ?? []) {
        if (/^-?(in|is|label):/.test(raw)) continue;
        const w = raw.replace(/^-/, '').replace(/^(from|to|cc|subject):/, '').replace(/"/g, '').trim();
        if (!w || w === 'or') continue;
        (raw.startsWith('-') ? neg : pos).push(w);
      }
      const match = t => { const s = JSON.stringify(t).toLowerCase(); return (!pos.length || pos.some(w => s.includes(w))) && !neg.some(w => s.includes(w)); };
      const place = t => t.place ?? 'INBOX';
      const live = threads.filter(t => place(t) !== 'TRASH' && place(t) !== 'SPAM' && place(t) !== 'DRAFT');
      const pick = ['DRAFT', 'TRASH', 'SPAM', 'ARCHIVE'].includes(label) ? threads.filter(t => place(t) === label)
        : label === 'SENT' ? live.filter(t => t.messages.some(m => m.sent)) : label === 'STARRED' ? live.filter(t => t.starred)
          : label === 'ALL' ? live : live.filter(t => place(t) === 'INBOX' && t.messages.some(m => !m.sent));
      return { threads: pick.filter(match).map(summary).sort((a, b) => b.at.localeCompare(a.at)), nextPageToken: null };
    },
    getThread: async (_account, id) => {
      const t = threads.find(x => x.id === id);
      if (!t) throw Object.assign(new Error('השרשור לא נמצא'), { status: 404 });
      return t;
    },
    attachment: async () => Buffer.from(''),
    send: async function (_account, message) {
      const id = `demo-s${this.sent.length + 1}`;
      const msg = { id, threadId: message.threadId ?? `demo-ts${this.sent.length + 1}`, at: new Date().toISOString(), snippet: message.text.slice(0, 90),
        from: { name: 'הנהלת הישיבה', email: 'hanhala@example.test' }, to: message.to.map(email => ({ name: '', email })), cc: (message.cc ?? []).map(email => ({ name: '', email })),
        subject: message.subject, messageId: `<${id}@example.test>`, references: null, unread: false, sent: true, text: message.text,
        attachments: (message.attachments ?? []).map((a, i) => ({ id: `a${i}`, name: a.name, mime: a.mime, size: a.bytes.length })) };
      const thread = threads.find(t => t.id === message.threadId);
      if (thread) thread.messages.push(msg); else threads.unshift({ id: msg.threadId, messages: [msg] });
      this.sent.push(message);
      return { id, threadId: msg.threadId };
    },
  };
}

// ===== מיילים "קשים" להדגמה ולבדיקות. כל הפרטים מומצאים. =====
const b64url = s => Buffer.from(s).toString('base64url');
/** חלק בהודעה כפי ש־Gmail מחזיר אותו (format=full) */
export const gmailPart = (mimeType, data, { charset = 'UTF-8', cte = null } = {}) => ({ mimeType, filename: '',
  headers: [{ name: 'Content-Type', value: `${mimeType}; charset="${charset}"` }, ...(cte ? [{ name: 'Content-Transfer-Encoding', value: cte }] : [])], body: { data: b64url(data), size: data.length } });
/** הודעה כפי ש־Gmail מחזיר אותה */
export const gmailMessage = ({ id, threadId = id, from, to = 'hanhala@example.test', subject, at, parts, labels = ['INBOX'] }) => ({ id, threadId, internalDate: String(at), snippet: '', labelIds: labels,
  payload: { mimeType: parts.length > 1 ? 'multipart/alternative' : parts[0].mimeType, headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@example.test>` }],
    ...(parts.length > 1 ? { parts } : { body: parts[0].body, headers: [...parts[0].headers, { name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@example.test>` }] }) } });
/** קידוד quoted-printable (כמו ששולח מקודד אותו), כדי לבדוק את הפענוח */
export function qpEncode(text) {
  let out = '', line = 0;
  for (const byte of Buffer.from(text, 'utf8')) {
    const ch = byte === 0x0a ? '\n' : byte >= 33 && byte <= 126 && byte !== 61 ? String.fromCharCode(byte) : byte === 32 ? ' ' : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    if (ch === '\n') { out += '\n'; line = 0; continue; }
    if (line + ch.length > 73) { out += '=\n'; line = 0; }
    out += ch; line += ch.length;
  }
  return out;
}
/** עברית ב־Windows-1255 (א..ת = 0xE0..0xFA), כמו בתוכנות דואר ישנות */
const win1255 = text => Uint8Array.from([...text].map(c => (c >= 'א' && c <= 'ת' ? 0xe0 + c.charCodeAt(0) - 0x5d0 : c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 0x3f)));

export function demoTrickyThreads(people = [], now = Date.now(), { raw: asRaw = false } = {}) {
  const p0 = people[0] ?? { name: 'משפחת כהן', email: 'cohen.family@example.test', phone: null };
  const p1 = people[1] ?? { name: 'משפחת לוי', email: 'levi.family@example.test', phone: null };
  const ago = minutes => now - minutes * 60_000;
  // raw: the messages as Gmail returns them, not parsed (round 22: a test compares the old and the new text decoder on them)
  const parse = (raw, extra = {}) => { if (asRaw) return raw; const m = parseMessage(raw); return { ...m, snippet: m.snippet || m.text.replace(/\s+/g, ' ').slice(0, 120), ...extra }; };
  const out = [];
  // 1. התראת סמס נכנס מאיבנט: SendGrid משאיר בטקסט <%...%>, והנושא מגיע עם &quot;
  const notice = (i, minutes, phone, name, text) => ({ id: `demo-evant${i}`, messages: [parse(gmailMessage({ id: `demo-evant${i}`, from: 'hello@evant.app', at: ago(minutes),
    subject: `Evant: New member message from ${name} קבוצה פ&quot;ז`,
    parts: [gmailPart('text/plain', `Hello,\r\n\r\nA community member sent you a message.\r\n\r\nMember details:\r\n- User ID: 100000${i}\r\n- Name: ${name}\r\n- Phone: ${phone ?? '+19295550123'}\r\n- Email: N/A\r\n\r\nMessage:\r\n"${text}"\r\n\r\nUnsubscribe ( <%asm_group_unsubscribe_raw_url%> ) - Unsubscribe Preferences ( <%asm_preferences_raw_url%> )`),
      gmailPart('text/html', `<html><body><p>Hello,</p><p>A community member sent you a message.</p><p>Member details:<br>- User ID: 100000${i}<br>- Name: ${name}<br>- Phone: ${phone ?? '+19295550123'}<br>- Email: N/A</p><p>Message:<br>&quot;${text}&quot;</p><p><a href="https://example.org/u">Unsubscribe</a></p></body></html>`)] }), { unread: true })] });
  out.push(notice(1, 6, people[2]?.phone, 'תלמיד לדוגמה', 'מה המצב של הנוכחות שלי?'), notice(2, 3, people[3]?.phone, 'תלמיד נוסף', 'יש היום שיעור?'));
  // 2. ניוזלטר ב־HTML בלבד: head, style, הערות של Outlook, תקציר מוסתר, ישויות
  out.push({ id: 'demo-news', messages: [parse(gmailMessage({ id: 'demo-news', from: 'מרכז האירועים <news@example.org>', at: ago(95), subject: 'שבת התאחדות &ndash; פרטים והרשמה',
    parts: [gmailPart('text/html', `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html><head><meta charset="utf-8"><title>עדכון</title>
<style type="text/css">body{font-family:Arial,sans-serif} .btn{background:#123;color:#fff} @media (max-width:600px){.col{display:block!important}}</style>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]--></head>
<body style="margin:0"><div style="display:none;max-height:0;overflow:hidden">תקציר מוסתר שלא אמור להופיע&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0"><tr><td style="font-size:0px"><div class="col" style="font-size:16px;direction:rtl">
<h1>שבת התאחדות &ndash; פרטים</h1><p>שלום רב,<br>ההרשמה לשבת נפתחה. המקומות מוגבלים&hellip;</p>
<p><a class="btn" href="https://example.org/register?ref=mail&amp;id=7">להרשמה לחצו כאן</a></p>
<ul><li>מחיר: 50&#36; לבחור</li><li>מקום: אולם הישיבה</li></ul><!-- הערה פנימית: לא להציג --></div></td></tr></table>
<p style="font-size:11px;color:#999">להסרה מרשימת התפוצה <a href="https://example.org/unsubscribe">לחצו כאן</a> &copy; 2026</p></body></html>`)] }))] });
  // 3. תשובה עם ציטוטים מקוננים (Gmail: טקסט עם > ו־>>, ו־HTML עם blockquote בתוך blockquote)
  out.push({ id: 'demo-reply', messages: [parse(gmailMessage({ id: 'demo-reply', from: `${p0.name} <${p0.email}>`, at: ago(150), subject: 'Re: אישור יציאה לחתונה',
    parts: [gmailPart('text/plain', `תודה רבה, נשמח לדעת גם באיזו שעה הוא צריך לחזור.\n\nבתאריך יום ב׳, 18 בנוב׳ 2026 ב-10:12 מאת הנהלת הישיבה <hanhala@example.test>:\n\n> שלום,\n> האישור התקבל. הבחור יכול לצאת ביום שלישי אחרי הסדר.\n>\n> בתאריך יום א׳, 17 בנוב׳ 2026 ב-21:40 מאת ${p0.name} <${p0.email}>:\n>\n>> שלום וברכה,\n>> נבקש אישור יציאה לחתונת האח ביום שלישי.\n>> בברכה\n`),
      gmailPart('text/html', `<div dir="rtl">תודה רבה, נשמח לדעת גם באיזו שעה הוא צריך לחזור.</div><br><div class="gmail_quote"><div dir="rtl" class="gmail_attr">בתאריך יום ב׳, 18 בנוב׳ 2026 ב-10:12 מאת הנהלת הישיבה &lt;<a href="mailto:hanhala@example.test">hanhala@example.test</a>&gt;:<br></div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><div dir="rtl">שלום,<br>האישור התקבל. הבחור יכול לצאת ביום שלישי אחרי הסדר.</div><br><div class="gmail_quote"><div class="gmail_attr">בתאריך יום א׳, 17 בנוב׳ 2026 ב-21:40 מאת ${p0.name}:<br></div><blockquote class="gmail_quote"><div dir="rtl">שלום וברכה,<br>נבקש אישור יציאה לחתונת האח ביום שלישי.<br>בברכה</div></blockquote></div></blockquote></div>`)] }), { unread: true })] });
  // 4. תשובה מ־Outlook: שורות CRLF עם רווחים, קישורים ארוכים בסוגריים משולשים, וגוש From/Sent של ההודעה המקורית
  out.push({ id: 'demo-outlook', messages: [parse(gmailMessage({ id: 'demo-outlook', from: `${p1.name} <${p1.email}>`, at: ago(320), subject: 'RE: טופס רישום לשנה הבאה',
    parts: [gmailPart('text/plain', `שלום רב, \r\n\r\nמילאנו את הטופס, ומצורף האישור החתום.\r\n\r\nבברכה,\r\n${p1.name}\r\n\r\n \r\n\r\n \r\n\r\nFrom: הנהלת הישיבה <hanhala@example.test> \r\nSent: Sunday, June 21, 2026 22:23\r\nTo: undisclosed-recipients:\r\nSubject: טופס רישום לשנה הבאה\r\n\r\n \r\n\r\nלכבוד ההורים הנכבדים,\r\n\r\n <https://docs.example.org/forms/d/e/1FAIpQLSc-very-long-form-identifier-0123456789/viewform?usp=header> לפתיחת הטופס לחצו כאן\r\n\r\n \r\n\r\nבברכה,\r\nההנהלה\r\n`)] }))] });
  // 5. HTML שהגיע עדיין בקידוד quoted-printable, וטקסט ישן ב־Windows-1255
  const qpHtml = `<div dir="rtl" style="font-family:Arial">שלום וברכה,<br>מצורף לוח הזמנים המעודכן לחנוכה. הסדר מתחיל ב־9:30 בבוקר, והשיעור הכללי אחרי תפילת מנחה.<br><br>בברכה,<br>המזכירות</div>`;
  out.push({ id: 'demo-qp', messages: [parse(gmailMessage({ id: 'demo-qp', from: 'המזכירות <office@example.org>', at: ago(600), subject: 'לוח זמנים לחנוכה',
    parts: [gmailPart('text/html', qpEncode(qpHtml), { cte: 'quoted-printable' })] }))] });
  out.push({ id: 'demo-1255', messages: [parse({ ...gmailMessage({ id: 'demo-1255', from: 'old.mailer@example.org', at: ago(900), subject: 'הודעה ממערכת ישנה',
    parts: [{ mimeType: 'text/plain', filename: '', headers: [{ name: 'Content-Type', value: 'text/plain; charset=windows-1255' }], body: { data: Buffer.from(win1255('שלום, זו הודעה בקידוד ישן של חלונות.')).toString('base64url') } }] }) })] });
  return out;
}
