// תיבת המייל של ההנהלה בתוך המערכת: שרשורים, קריאה, כתיבה ומענה, ושיוך לתלמידים לפי כתובת.
import { createHash } from 'node:crypto';
import { audit, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { studentsInScope } from './staff.mjs';
import { validEmail, smsNoticePhone } from './phones.mjs';
import { phoneIndex } from './sms.mjs';
import { recordFault } from './faults.mjs';
import { blockedOf } from './mail-bounces.mjs';
import { NOTICE_QUERY } from './integrations/mail-service.mjs';
import { sanitizeMailHtml, htmlToPlain, SUBJECT_MAX, MAIL_HTML_MAX } from '../public/mail-html.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABELS = new Set(['INBOX', 'SENT', 'UNREAD', 'STARRED', 'ALL', 'DRAFT', 'ARCHIVE', 'SPAM', 'TRASH']);
const MOVES = new Set(['archive', 'inbox', 'trash', 'restore', 'spam', 'notspam']);
/** the subject line of an e-mail: one line, up to SUBJECT_MAX characters */
const subjectOf = v => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, SUBJECT_MAX);

/**
 * The body of an e-mail from a request: plain text (text), or formatted (html). HTML is cleaned by the closed list of
 * public/mail-html.mjs (the same one the composer uses) and the text/plain part is made from it. HTML without any text falls back to text.
 */
export function mailBodyOf(body) {
  const raw = typeof body?.html === 'string' ? body.html : '';
  if (raw.length > MAIL_HTML_MAX) throw fail(413, 'ההודעה ארוכה מדי');
  if (raw.trim()) {
    const html = sanitizeMailHtml(raw);
    const text = htmlToPlain(html);
    if (text.trim()) return { text, html };
  }
  return { text: String(body?.text ?? ''), html: null };
}

const ATTACH_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);

/** מפת כתובת מייל -> התלמידים שהיא שייכת להם (התלמיד עצמו או אחד מהוריו). רק תלמידים שהמשתמש רשאי לראות. */
export async function emailIndex(db, me) {
  const students = await studentsInScope(db, me);
  const names = displayNames(students);
  const index = new Map();
  const add = (email, s, who) => {
    const key = String(email ?? '').trim().toLowerCase();
    if (!key) return;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ id: s.id, name: names.get(s.id), who });
  };
  for (const s of students) { add(s.email, s, 'תלמיד'); add(s.father_email, s, 'אב'); add(s.mother_email, s, 'אם'); }
  return { index, students, names };
}

export function studentAddresses(s) {
  return [...new Set([s.email, s.father_email, s.mother_email].map(e => String(e ?? '').trim().toLowerCase()).filter(Boolean))];
}

/**
 * הפעלת תזכורות שהגיע זמנן: השרשור חוזר ל"לא נקרא", ואם נבחר נשלחת הודעה למשתמש.
 * נקראת פעם בדקה מהשרת, וגם כשנטען מסך המייל. כל תזכורת מופעלת פעם אחת בלבד (גם כשרצים כמה תהליכים).
 */
export async function fireMailReminders(db, { transports, mail = null, whatsapp = null } = {}) {
  const due = (await db.query(`UPDATE mail_reminders r SET fired_at = now() FROM users u
    WHERE u.id = r.user_id AND r.fired_at IS NULL AND r.done_at IS NULL AND r.due_at <= now()
    RETURNING r.id, r.account, r.thread_id, r.subject, r.via, r.note, r.user_id, r.channels, r.targets, r.content, u.email, u.phone, u.display_name`)).rows;
  for (const r of due) {
    await db.query('DELETE FROM mail_read WHERE account = $1 AND thread_id = $2', [r.account, r.thread_id]).catch(() => {});
    // ערוצים: החדשים (channels + targets), או הישן (via) לתזכורות שנקבעו קודם
    const channels = r.channels?.length ? r.channels : r.via && r.via !== 'app' ? [r.via] : [];
    const targets = r.targets ?? { email: r.email ? [r.email] : [], sms: r.phone ? [r.phone] : [], whatsapp: r.phone ? [r.phone] : [] };
    if (!channels.length || !transports) continue;
    // התוכן: כל הנוסח של ההודעה האחרונה בשרשור (ברירת מחדל), או רק הנושא והשולח. ההערה האישית תמיד מצורפת.
    let from = '', body = '';
    if (mail) {
      try { const t = await (mail.getThread ?? mail.thread)(r.account, r.thread_id); const last = t?.messages?.at(-1); from = last?.from?.name || last?.from?.email || ''; if (r.content !== 'brief') body = String(last?.text ?? '').trim(); } catch { /* בלי התוכן */ }
    }
    const head = `תזכורת ממערכת הרישום: מייל שביקשת לחזור אליו${r.subject ? `: "${r.subject}"` : ''}${from ? `, מאת ${from}` : ''}.`;
    const note = r.note ? `\nההערה שלך: ${r.note}` : '';
    const full = body ? `${head}${note}\n\n${body}` : `${head}${note}`;
    const short = `${head}${note}`.slice(0, 600) + (body ? `\n\n${body.slice(0, 900)}${body.length > 900 ? '…' : ''}` : '');
    try {
      for (const ch of channels) for (const to of targets[ch] ?? []) {
        if (ch === 'email') await transports.email(to, `תזכורת: ${r.subject ?? 'מייל שביקשת לחזור אליו'}`, full);
        else if (ch === 'sms') await transports.sms(to, short);
        else if (ch === 'whatsapp' && whatsapp) {
          const tpl = (await db.query("SELECT value FROM settings WHERE key = 'wa_reminder_template'")).rows[0]?.value;
          if (tpl?.name) await whatsapp.sendTemplate(to, tpl.name, tpl.language ?? 'he', [r.display_name ?? '', short.slice(0, 900)]);
          else await whatsapp.sendText(to, short);
        }
      }
    } catch (error) {
      await recordFault(db, { kind: 'email', severity: 'warn', summary: 'תזכורת על מייל לא נשלחה. היא מוצגת במסך המייל.', details: { via: r.via, error: String(error.message).slice(0, 200) }, userId: r.user_id });
    }
  }
  return due.length;
}

export function mailRoutes({ db, mail, transports }) {
  // round 13: addresses marked unreliable (mailbox full) get no mail
  const service = () => { if (!mail) throw fail(503, 'תיבת המייל לא הוגדרה בשרת'); return mail; };
  const tag = (index, addresses, phones = null, numbers = []) => [...new Map([...addresses.flatMap(a => index.get(a.email) ?? []), ...numbers.flatMap(n => phones?.get(n) ?? [])].map(x => [x.id, x])).values()];

  return {
    'GET /api/mail/accounts': async ({ me }) => {
      need(me, 'mail.view');
      const terms = (await db.query("SELECT value FROM settings WHERE key = 'approval_search_terms'")).rows[0]?.value;
      return { accounts: await service().accounts(), canSend: can(me, 'mail.send'), approvalTerms: Array.isArray(terms) && terms.length ? terms : null };
    },

    'GET /api/mail/threads': async ({ me, url }) => {
      need(me, 'mail.view');
      const p = url.searchParams;
      const account = p.get('account') ?? 'hanhala';
      const label = LABELS.has(p.get('label')) ? p.get('label') : 'INBOX';
      let q = (p.get('q') ?? '').trim().slice(0, 300);
      const { index, students } = await emailIndex(db, me);
      const studentId = p.get('student');
      if (studentId) {
        // התכתבות של תלמיד אחד: כל מה שנשלח אל הכתובות שלו ושל הוריו או התקבל מהן
        const s = students.find(x => x.id === studentId);
        if (!s) throw fail(404, 'התלמיד לא נמצא');
        const addrs = studentAddresses(s);
        if (!addrs.length) return { threads: [], nextPageToken: null, noAddresses: true };
        const group = addrs.map(a => `"${a}"`).join(' OR ');
        q = `{from:(${group}) to:(${group}) cc:(${group})} ${q}`.trim();
      }
      // ארכיון: כל מה שאינו בדואר הנכנס, בנשלחו, בטיוטות, בספאם או באשפה
      if (label === 'ARCHIVE' && !studentId) q = `-in:inbox -in:sent -in:drafts -in:spam -in:trash ${q}`.trim();
      // התראות הסמס של איבנט לא מוצגות בדואר הנכנס ובלא נקראו גם בדקות שעד שהן עוברות לארכיון (הן נשארות בכל הדואר, בחיפוש ובכרטיס התלמיד)
      const hideNotices = !studentId && (label === 'INBOX' || label === 'UNREAD') && !/evant/i.test(q) && (await noticesArchived(db));
      if (hideNotices) { q = `-${NOTICE_QUERY} ${q}`.trim(); sweepSoon(db, service(), account); }
      const r = await service().listThreads(account, { q, label: studentId || label === 'ARCHIVE' ? 'ALL' : label, pageToken: p.get('pageToken') || undefined });
      r.threads.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));        // מהחדש לישן, גם בתוך העמוד
      // שרשור שנפתח במערכת נחשב נקרא, גם אם הסימון עוד לא הגיע ל־Gmail. הודעה חדשה שהגיעה אחרי הפתיחה מחזירה אותו ל"לא נקרא".
      const read = new Map((r.threads.length ? (await db.query('SELECT thread_id, read_at FROM mail_read WHERE account = $1 AND thread_id = ANY($2)', [account, r.threads.map(t => t.id)])).rows : [])
        .map(x => [x.thread_id, new Date(x.read_at).getTime()]));
      const isUnread = t => t.unread && !(read.get(t.id) >= new Date(t.lastInAt ?? t.at).getTime());
      const phones = r.threads.some(t => t.noticePhones?.length) ? await phoneIndex(db, me) : null;
      const threads = r.threads.map(({ noticePhones, ...t }) => ({ ...t, unread: isUnread(t), students: tag(index, t.participants, phones, noticePhones ?? []) }));
      return { threads: label === 'UNREAD' && !studentId ? threads.filter(t => t.unread) : threads, nextPageToken: r.nextPageToken };
    },

    'GET /api/mail/thread': async ({ me, url }) => {
      need(me, 'mail.view');
      const account = url.searchParams.get('account') ?? 'hanhala';
      const thread = await service().getThread(account, String(url.searchParams.get('id')), { fresh: url.searchParams.get('fresh') === '1' });
      const { index } = await emailIndex(db, me);
      const numbers = [...new Set(thread.messages.map(m => smsNoticePhone(m.text)).filter(Boolean))];
      return { id: thread.id, account, messages: thread.messages, starred: thread.messages.some(m => m.starred) || thread.starred === true,
        students: tag(index, thread.messages.flatMap(m => [m.from, ...m.to, ...m.cc]), numbers.length ? await phoneIndex(db, me) : null, numbers) };
    },

    // פתיחת שרשור: נרשם ביומן, מסומן כנקרא במערכת מיד, והסימון נשלח גם ל־Gmail (ברקע, כדי לא לעכב את המסך).
    // unread: true מחזיר את השרשור ל"לא נקרא".
    'POST /api/mail/read': async ({ me, body }) => {
      need(me, 'mail.view');
      const account = String(body.account ?? 'hanhala');
      const id = String(body.threadId ?? '').slice(0, 120);
      if (!id) throw fail(400, 'חסר מזהה שרשור');
      const unread = body.unread === true;
      if (unread) await db.query('DELETE FROM mail_read WHERE account = $1 AND thread_id = $2', [account, id]);
      else {
        await db.query(`INSERT INTO mail_read (account, thread_id, read_by) VALUES ($1,$2,$3)
          ON CONFLICT (account, thread_id) DO UPDATE SET read_at = now(), read_by = EXCLUDED.read_by`, [account, id, me.id]);
        await audit(db, { userId: me.id, action: 'mail.read', entity: 'mail_thread', entityId: id, after: { account } });
      }
      const svc = service();
      const sync = Promise.resolve().then(() => svc.markRead?.(account, id, unread)).catch(error => {
        recordFault(db, { kind: 'email', severity: 'warn', summary: 'סימון הודעה כנקראה לא עבר ל־Gmail.', details: { account, error: String(error.message).slice(0, 200) }, userId: me.id }).catch(() => {});
        return false;
      });
      // "לא נקרא" הוא פעולה מפורשת של המשתמש, ולכן ממתינים לתשובה. פתיחה רגילה לא ממתינה.
      return { ok: true, gmail: unread ? await sync : undefined };
    },

    // סימון שרשור כחשוב (כוכב). הסימון נשמר ב־Gmail עצמו, ולכן הוא זהה כאן ובתיבה.
    'POST /api/mail/star': async ({ me, body }) => {
      need(me, 'mail.view');
      const account = String(body.account ?? 'hanhala');
      const id = String(body.threadId ?? '').slice(0, 120);
      if (!id) throw fail(400, 'חסר מזהה שרשור');
      await service().star(account, id, body.starred !== false);
      return { ok: true, starred: body.starred !== false };
    },

    // העברת שרשור: ארכיון, חזרה לדואר הנכנס, אשפה, שחזור, ספאם. הכל נעשה ב־Gmail עצמו, ולכן זהה כאן ובתיבה.
    // "מחיקה" מעבירה לאשפה (Gmail מוחק משם סופית אחרי 30 יום). מחיקה סופית מיידית לא נעשית מכאן.
    'POST /api/mail/move': async ({ me, body }) => {
      const action = String(body.action ?? '');
      if (!MOVES.has(action)) throw fail(400, 'פעולה לא מוכרת');
      need(me, action === 'archive' || action === 'inbox' ? 'mail.view' : 'mail.send');
      const account = String(body.account ?? 'hanhala');
      const ids = [...new Set((Array.isArray(body.threadIds) ? body.threadIds : [body.threadId]).map(x => String(x ?? '').slice(0, 120)).filter(Boolean))].slice(0, 50);
      if (!ids.length) throw fail(400, 'חסר מזהה שרשור');
      for (const id of ids) await service().move(account, id, action);
      if (action === 'trash' || action === 'spam') await audit(db, { userId: me.id, action: `mail.${action}`, entity: 'mail', entityId: ids[0], after: { account, count: ids.length } });
      return { ok: true, count: ids.length };
    },

    // ===== טיוטות (נשמרות ב־Gmail, בתיקיית הטיוטות של התיבה) =====
    'GET /api/mail/drafts': async ({ me, url }) => {
      need(me, 'mail.send');
      return { drafts: await service().drafts(url.searchParams.get('account') ?? 'hanhala') };
    },
    'POST /api/mail/draft': async ({ me, body }) => {
      need(me, 'mail.send');
      const account = String(body.account ?? 'hanhala');
      const list = v => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map(x => String(x).trim().toLowerCase()).filter(Boolean))].filter(validEmail).slice(0, 50);
      const { text, html } = mailBodyOf(body);
      if (text.length > 100_000) throw fail(413, 'ההודעה ארוכה מדי');
      const subject = subjectOf(body.subject);
      if (!subject && !text.trim() && !list(body.to).length) throw fail(400, 'הטיוטה ריקה');
      const draft = await service().saveDraft(account, { to: list(body.to), cc: list(body.cc), subject, text, html, threadId: body.threadId ? String(body.threadId) : undefined,
        inReplyTo: body.inReplyTo ? String(body.inReplyTo).slice(0, 300) : undefined, references: body.references ? String(body.references).slice(0, 2000) : undefined }, body.draftId ? String(body.draftId).slice(0, 120) : null);
      return { ok: true, ...draft };
    },
    'POST /api/mail/draft/delete': async ({ me, body }) => {
      need(me, 'mail.send');
      await service().deleteDraft(String(body.account ?? 'hanhala'), String(body.draftId ?? '').slice(0, 120));
      return { ok: true };
    },

    // ===== "הזכר לי בהמשך" =====
    // בזמן שנקבע השרשור חוזר ל"לא נקרא" ומופיע בראש מסך המייל, ואם נבחר: נשלחת גם הודעה למשתמש (מייל או SMS).
    'GET /api/mail/reminders': async ({ me }) => {
      need(me, 'mail.view');
      await fireMailReminders(db, { transports });
      const rows = (await db.query(`SELECT id, account, thread_id, subject, due_at, via, note, fired_at FROM mail_reminders
        WHERE user_id = $1 AND done_at IS NULL ORDER BY due_at`, [me.id])).rows;
      // התזכורות החדשות (חלונית התזכורת האחידה, src/reminders.mjs) שקשורות למייל: מוצגות כאן באותה רשימה
      const unified = (await db.query(`SELECT id, context, title, due_at, note, fired_at FROM reminders WHERE user_id = $1 AND kind = 'reminder' AND status IN ('open','doing')
        AND context->>'type' = 'mail' ORDER BY due_at`, [me.id]).catch(() => ({ rows: [] }))).rows;
      const list = [...rows.map(r => ({ id: Number(r.id), source: 'mail', account: r.account, threadId: r.thread_id, subject: r.subject, dueAt: r.due_at, via: r.via, note: r.note, due: !!r.fired_at })),
        ...unified.map(r => ({ id: Number(r.id), source: 'reminders', account: r.context?.account ?? 'hanhala', threadId: r.context?.threadId, subject: r.context?.subject ?? r.title, dueAt: r.due_at, note: r.note,
          due: !!r.fired_at && new Date(r.fired_at) >= new Date(r.due_at) }))].sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
      return { reminders: list,
        canSms: !!me.phone, canEmail: !!me.email, myEmail: me.email ?? null, myPhone: me.phone ?? null };
    },
    'POST /api/mail/remind': async ({ me, body }) => {
      need(me, 'mail.view');
      const account = String(body.account ?? 'hanhala');
      const id = String(body.threadId ?? '').slice(0, 120);
      const due = new Date(String(body.dueAt ?? ''));
      if (!id) throw fail(400, 'חסר מזהה שרשור');
      if (Number.isNaN(due.getTime()) || due.getTime() < Date.now() - 60_000) throw fail(400, 'צריך לבחור מועד עתידי לתזכורת');
      if (due.getTime() > Date.now() + 366 * 86_400_000) throw fail(400, 'אפשר לקבוע תזכורת עד שנה קדימה');
      // ערוצים: אפשר כמה יחד (מייל, סמס, וואטסאפ). הכתובות: של המשתמש כברירת מחדל, ואפשר לשנות ולהוסיף.
      const channels = Array.isArray(body.channels) ? [...new Set(body.channels.filter(c => ['email', 'sms', 'whatsapp'].includes(c)))] : (['email', 'sms'].includes(body.via) ? [body.via] : []);
      const list = (v, ok) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map(x => String(x).trim()).filter(Boolean))].slice(0, 5).map(x => { if (!ok(x)) throw fail(400, `כתובת או מספר לא תקינים: ${x}`); return x; });
      const targets = {
        email: channels.includes('email') ? list(body.targets?.email ?? me.email, x => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(x)) : [],
        sms: channels.includes('sms') ? list(body.targets?.sms ?? me.phone, x => /\d{7,}/.test(x.replace(/\D/g, ''))) : [],
        whatsapp: channels.includes('whatsapp') ? list(body.targets?.whatsapp ?? me.phone, x => /\d{7,}/.test(x.replace(/\D/g, ''))) : [],
      };
      for (const ch of channels) if (!targets[ch].length) throw fail(400, ch === 'email' ? 'צריך כתובת מייל לתזכורת' : 'צריך מספר טלפון לתזכורת');
      const via = channels.length === 1 && channels[0] !== 'whatsapp' ? channels[0] : 'app';
      const content = body.content === 'brief' ? 'brief' : 'full';
      const r = await db.query('INSERT INTO mail_reminders (account, thread_id, subject, user_id, due_at, via, note, channels, targets, content) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
        [account, id, String(body.subject ?? '').slice(0, 250) || null, me.id, due, via, String(body.note ?? '').trim().slice(0, 300) || null, channels, JSON.stringify(targets), content]);
      await audit(db, { userId: me.id, action: 'mail.remind', entity: 'mail_thread', entityId: id, after: { account, dueAt: due.toISOString(), via } });
      return { ok: true, id: Number(r.rows[0].id) };
    },
    'POST /api/mail/remind/done': async ({ me, body }) => {
      need(me, 'mail.view');
      await db.query('UPDATE mail_reminders SET done_at = now() WHERE id = $1 AND user_id = $2 AND done_at IS NULL', [Number(body.id), me.id]);
      return { ok: true };
    },

    'GET /api/mail/attachment': async ({ me, url }) => {
      need(me, 'mail.view');
      const p = url.searchParams;
      const bytes = await service().attachment(p.get('account') ?? 'hanhala', String(p.get('message')), String(p.get('id')));
      const name = String(p.get('name') ?? 'attachment').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120);
      // תמיד כהורדה, אף פעם לא לפתיחה בתוך האתר: קובץ מצורף הוא תוכן שהגיע מבחוץ
      return { raw: bytes, type: 'application/octet-stream', filename: name, inline: false };
    },

    // dryRun (scheduling, src/send-queue.mjs): every check without sending; the attachments come back as bytes, to be kept encrypted
    'POST /api/mail/send': async ({ me, body, dryRun }) => {
      need(me, 'mail.send');
      const account = String(body.account ?? 'hanhala');
      const list = v => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map(x => String(x).trim().toLowerCase()).filter(Boolean))];
      const to = list(body.to), cc = list(body.cc);
      if (!to.length) throw fail(400, 'צריך לפחות נמען אחד');
      if (to.length + cc.length > 50) throw fail(400, 'יותר מדי נמענים בהודעה אחת');
      const bad = [...to, ...cc].find(a => !validEmail(a));
      if (bad) throw fail(400, `כתובת לא תקינה: ${bad}`);
      const blocked = await blockedOf(db, [...to, ...cc]);
      if (blocked.size) throw Object.assign(fail(409, `לא נשלח: הכתובת מסומנת כלא אמינה (מייל קודם חזר כי התיבה מלאה): ${[...blocked].join(', ')}. אפשר לשחרר אותה במסך המייל ← "כתובות לא אמינות".`), { code: 'E_UNRELIABLE' });
      const subject = subjectOf(body.subject);
      const { html, text: written } = mailBodyOf(body);
      const text = written.trim();
      if (!subject) throw fail(400, 'חסר נושא להודעה');
      if (!text) throw fail(400, 'ההודעה ריקה');
      if (text.length > 100_000) throw fail(413, 'ההודעה ארוכה מדי');
      if (!UUID.test(String(body.idempotencyKey ?? ''))) throw fail(400, 'חסר מזהה שליחה');
      const attachments = (Array.isArray(body.attachments) ? body.attachments : []).slice(0, 8).map(a => {
        const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(a.dataUrl ?? ''));
        if (!m || !ATTACH_TYPES.has(m[1].toLowerCase())) throw fail(400, 'סוג קובץ מצורף לא נתמך');
        return { name: String(a.name ?? 'קובץ').replace(/["\r\n]/g, '').slice(0, 120), mime: m[1].toLowerCase(), bytes: Buffer.from(m[2], 'base64') };
      });
      if (attachments.reduce((n, a) => n + a.bytes.length, 0) > 15_000_000) throw fail(413, 'הקבצים המצורפים גדולים מדי (עד 15MB)');
      if (dryRun) {
        service();
        return { ok: true, dryRun: true, channel: 'email', to: [...to, ...cc].join(', '), studentIds: body.studentId ? [String(body.studentId)] : [], recipients: to.length + cc.length,
          preview: `${subject}: ${text}`.replace(/\s+/g, ' ').slice(0, 160), summary: `מייל ל${to.join(', ')}${cc.length ? ` (עותק: ${cc.join(', ')})` : ''}: ${subject}`.slice(0, 300), attachments };
      }
      return deliver(me, { key: body.idempotencyKey, account, to, cc, subject, text, html, studentId: body.studentId ? String(body.studentId) : null,
        threadId: body.threadId, inReplyTo: body.inReplyTo, references: body.references, attachments });
    },

    // round 11 P4: several e-mails under one key (the staff bot's e-mail to families: one per family, each with its own text).
    // Each e-mail gets its own fixed key derived from the request's key, so a repeat of the request sends only what was not sent yet.
    // Checked again here, before the first e-mail: every student is still his, and the addresses are still that student's (or, with
    // onlyFamilies, every address belongs to a family of his students). One fails: stop there, and say how many were sent.
    'POST /api/mail/send-batch': async ({ me, body }) => {
      need(me, 'mail.send');
      if (!UUID.test(String(body.idempotencyKey ?? ''))) throw fail(400, 'חסר מזהה שליחה');
      const account = String(body.account ?? 'hanhala');
      const raw = Array.isArray(body.items) ? body.items : [];
      if (!raw.length) throw fail(400, 'צריך לפחות נמען אחד');
      if (raw.length > 200) throw fail(400, 'עד 200 מיילים בבקשה אחת');
      const list = v => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map(x => String(x).trim().toLowerCase()).filter(Boolean))];
      const items = raw.map(x => {
        const to = list(x?.to), cc = list(x?.cc);
        const subject = subjectOf(x?.subject);
        const text = String(x?.text ?? '').trim();
        if (!to.length) throw fail(400, 'צריך לפחות נמען אחד');
        if (to.length + cc.length > 50) throw fail(400, 'יותר מדי נמענים בהודעה אחת');
        const bad = [...to, ...cc].find(a => !validEmail(a));
        if (bad) throw fail(400, `כתובת לא תקינה: ${bad}`);
        if (!subject) throw fail(400, 'חסר נושא להודעה');
        if (!text) throw fail(400, 'ההודעה ריקה');
        if (text.length > 100_000) throw fail(413, 'ההודעה ארוכה מדי');
        return { to, cc, subject, text, studentId: x.studentId ? String(x.studentId) : null, label: String(x.label ?? '').slice(0, 120) || to.join(', '), threadId: x.threadId, inReplyTo: x.inReplyTo, references: x.references };
      });
      // round 13: an address marked unreliable (a previous mail bounced, mailbox full) gets no mail; nothing is sent, as with the other checks
      const blocked = await blockedOf(db, items.flatMap(it => [...it.to, ...it.cc]));
      if (blocked.size) throw fail(409, `לא נשלח דבר: כתובת מסומנת כלא אמינה (מייל קודם חזר כי התיבה מלאה): ${[...blocked].join(', ')}. אפשר לשחרר אותה במסך המייל ← "כתובות לא אמינות".`);
      const { index, students, names } = await emailIndex(db, me);
      for (const it of items) {
        if (it.studentId) {
          const s = students.find(x => x.id === it.studentId);
          if (!s) throw fail(403, 'אחד התלמידים אינו בהרשאות שלך. לא נשלח דבר.');
          const his = new Set(studentAddresses(s));
          if ([...it.to, ...it.cc].some(a => !his.has(a))) throw fail(409, `פרטי המייל של ${names.get(s.id) ?? it.label} השתנו מאז ההצעה. לא נשלח דבר; אפשר לבקש שוב.`);
        }
        const outside = body.onlyFamilies === true ? [...it.to, ...it.cc].find(a => !index.has(a)) : null;
        if (outside) throw fail(403, `הכתובת ${outside} אינה של משפחה מהתלמידים שלך. לא נשלח דבר.`);
      }
      const results = [];
      for (let i = 0; i < items.length; i++) {
        const { label, ...it } = items[i];
        try { results.push({ i, ...(await deliver(me, { ...it, account, key: itemKey(body.idempotencyKey, i) })) }); }
        catch (error) {
          const done = results.length;
          const again = error.status !== 409 && !error.uncertain && items.length > 1 ? ' ניסיון חוזר של אותה בקשה לא ישלח שוב את מה שכבר נשלח.' : '';
          const why = String(error.message ?? 'שגיאה').trim();
          throw fail(error.status ?? 502, `${done ? `נשלחו ${done} מתוך ${items.length} מיילים. ` : ''}המייל ל־${label} לא נשלח: ${why}${/[.!?]$/.test(why) ? '' : '.'}${again}`);
        }
      }
      return { ok: true, total: items.length, sent: results.filter(r => !r.repeated).length, repeated: results.filter(r => r.repeated).length, results };
    },
  };

  /** one e-mail through the outbox. The one-time key: a double click or a retry after a disconnect never sends it twice. */
  async function deliver(me, { key, account, to, cc = [], subject, text, html = null, studentId = null, threadId, inReplyTo, references, attachments = [] }) {
    // מפתח חד־פעמי: לחיצה כפולה או ניסיון חוזר אחרי ניתוק לא שולחים את המייל פעמיים
    const claim = await db.query(`INSERT INTO mail_outbox (key, account, to_addr, cc_addr, subject, student_id, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (key) DO NOTHING RETURNING key`, [key, account, to.join(', '), cc.join(', ') || null, subject, studentId, me.id]);
    if (!claim.rows.length) {
      const prior = (await db.query('SELECT status, gmail_id, thread_id FROM mail_outbox WHERE key = $1', [key])).rows[0];
      if (prior.status === 'sent') return { ok: true, repeated: true, id: prior.gmail_id, threadId: prior.thread_id };
      // כישלון ודאי (ההודעה לא יצאה): מותר לנסות שוב עם אותו מפתח
      const retry = prior.status === 'failed'
        && (await db.query("UPDATE mail_outbox SET status = 'sending', error = NULL WHERE key = $1 AND status = 'failed' RETURNING key", [key])).rows.length > 0;
      if (!retry) throw fail(409, prior.status === 'sending' ? 'ההודעה כבר בשליחה. המתן רגע ורענן.' : 'לא ברור אם ההודעה הקודמת נשלחה. בדוק בתיקיית "נשלחו" לפני שליחה חוזרת.');
    }
    // only Gmail's call is the send: a failure there is certain or uncertain; what runs after it never turns a sent e-mail into "failed"
    // (a retry with the same key would send it again)
    let r;
    try {
      r = await service().send(account, { to, cc, subject, text, ...(html ? { html } : {}), threadId: threadId ? String(threadId) : undefined,
        inReplyTo: inReplyTo ? String(inReplyTo).slice(0, 300) : undefined, references: references ? String(references).slice(0, 2000) : undefined, attachments });
    } catch (error) {
      const uncertain = error.uncertain === true;
      await db.query('UPDATE mail_outbox SET status = $2, error = $3 WHERE key = $1', [key, uncertain ? 'uncertain' : 'failed', String(error.message).slice(0, 300)]);
      await recordFault(db, { kind: 'email', severity: 'error', summary: uncertain ? 'שליחת מייל: לא ברור אם ההודעה יצאה.' : 'שליחת מייל נכשלה.', details: { account, to, subject, error: error.message }, userId: me.id });
      throw Object.assign(fail(502, uncertain ? 'החיבור נותק באמצע השליחה. בדוק בתיקיית "נשלחו" אם ההודעה יצאה לפני שתשלח שוב.' : error.message), { uncertain });
    }
    await db.query("UPDATE mail_outbox SET status = 'sent', gmail_id = $2, thread_id = $3 WHERE key = $1", [key, r.id, r.threadId]);
    // מענה בשרשור: מי שענה קרא אותו. הודעה יוצאת לא מחזירה שרשור ל"לא נקרא"
    if (r.threadId) await db.query(`INSERT INTO mail_read (account, thread_id, read_by) VALUES ($1,$2,$3)
      ON CONFLICT (account, thread_id) DO UPDATE SET read_at = now(), read_by = EXCLUDED.read_by`, [account, r.threadId, me.id]).catch(() => {});
    await audit(db, { userId: me.id, action: 'mail.send', entity: 'mail', entityId: r.id, after: { account, to, cc, subject, studentId, attachments: attachments.length, ...(html ? { formatted: true } : {}) } });
    return { ok: true, id: r.id, threadId: r.threadId };
  }
}

/** the fixed key of e-mail i of a batch: a UUID derived from the batch's key (the same request always gives the same keys) */
export function itemKey(key, i) {
  const h = createHash('sha256').update(`mail-batch:${key}:${i}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** ההגדרה "התראות הסמס של איבנט עוברות לארכיון" (ברירת מחדל: כן) */
export async function noticesArchived(db) {
  return (await db.query("SELECT value FROM settings WHERE key = 'mail_archive_notices'")).rows[0]?.value !== false;
}

// כשמסך המייל נטען, ההתראות שהגיעו מאז הסבב האחרון עוברות לארכיון מיד (ברקע, לכל היותר פעם בדקה לכל תיבה)
const lastSweep = new Map();
function sweepSoon(db, mail, account) {
  if (!mail?.archiveNotices || Date.now() - (lastSweep.get(account) ?? 0) < 60_000) return;
  lastSweep.set(account, Date.now());
  Promise.resolve().then(() => mail.archiveNotices(account)).catch(error => {
    recordFault(db, { kind: 'email', severity: 'warn', summary: 'התראות הסמס של איבנט לא עברו לארכיון במייל.', details: { account, error: String(error.message).slice(0, 200) } }).catch(() => {});
  });
}

/**
 * התראות המייל של איבנט על סמס נכנס עוברות לארכיון ומסומנות כנקראו, בכל התיבות המחוברות.
 * רץ כל שתי דקות (main.mjs), וגם כשנטען הדואר הנכנס. כבוי כשההגדרה mail_archive_notices היא false.
 * תיבה שחוברה בלי הרשאת שינוי תוויות לא יכולה להעביר לארכיון: זה נרשם ביומן התקלות (פעם ביום), במקום להיכשל בשקט.
 */
let warnedNoModify = 0;
export async function archiveSmsNotices(db, mail) {
  if (!mail?.archiveNotices) return 0;
  if (!(await noticesArchived(db))) return 0;
  let moved = 0;
  for (const account of await mail.accounts()) {
    if (!account.connected) continue;
    lastSweep.set(account.key, Date.now());
    if (account.canMarkRead === false) {
      if (Date.now() - warnedNoModify > 86_400_000) { warnedNoModify = Date.now(); await recordFault(db, { kind: 'email', severity: 'warn', summary: `התראות הסמס של איבנט לא עוברות לארכיון בתיבה ${account.address}: צריך לחבר אותה מחדש עם הרשאת שינוי (ניהול ← חיבורים).`, details: { account: account.key } }).catch(() => {}); }
      continue;
    }
    try { moved += await mail.archiveNotices(account.key); } catch (error) {
      console.error('archive notices failed', account.key, error.message);
      await recordFault(db, { kind: 'email', severity: 'warn', summary: 'התראות הסמס של איבנט לא עברו לארכיון במייל.', details: { account: account.key, error: String(error.message).slice(0, 200) } }).catch(() => {});
    }
  }
  return moved;
}
