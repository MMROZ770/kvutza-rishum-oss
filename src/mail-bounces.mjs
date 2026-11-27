// כתובות מייל לא אמינות (סבב 13): מייל שחזר כי תיבת הנמען מלאה מסמן את הכתובת כ"לא אמינה", והמערכת לא שולחת אליה שוב.
// הסימון שמור לפי הכתובת עצמה (בטבלה mail_unreliable), ולא לפי התלמיד או איש הקשר: גם אם הכתובת נמחקת ומוזנת שוב, היא נשארת חסומה,
// עד שמי שרשאי לשלוח מייל משחרר אותה במפורש (מסך המייל ← "כתובות לא אמינות").
// הזיהוי: סריקה של תיבות המייל המחוברות בחיפוש הודעות "Delivery Status Notification" ממערכת הדואר (mailer-daemon / postmaster),
// וזיהוי של סיבת "תיבה מלאה" (552 / 5.2.2 / mailbox full / over quota). כל הודעת החזרה נבדקת פעם אחת (mail_bounce_seen).
import { audit } from './store.mjs';
import { can } from './permissions.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, perm) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, perm)) throw fail(403, 'אין הרשאה'); };

/** "התיבה מלאה" בכל הנוסחים הנפוצים של שרתי דואר (Gmail, Outlook, Yahoo ועוד) */
export const MAILBOX_FULL = /\b(?:552[ -]5\.2\.2|5\.2\.2)\b|mailbox (?:is )?full|mailbox (?:has )?exceeded|over (?:its |the )?quota|quota exceeded|exceeded (?:the |its |their )?(?:storage |mailbox )?(?:quota|storage)|insufficient (?:system )?storage|out of storage|inbox is (?:out of space|full)|account is over (?:its )?(?:storage )?quota|תיבת הדואר מלאה/i;
const BOUNCE_FROM = /^(?:mailer-daemon|postmaster|mail-daemon)@/i;
export const norm = a => String(a ?? '').trim().toLowerCase();

const isLocal = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 46 || c === 95 || c === 37 || c === 43 || c === 45;   // [A-Za-z0-9._%+-]
const isDomain = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 46 || c === 45;                                // [A-Za-z0-9.-]
const isLetter = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/**
 * The addresses in a text, exactly as text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) found them, in one pass.
 * (round 22: that regex tried every start of every long run of letters, quadratic on the text of a notice anyone can send.)
 * For each '@': the run of address characters right before it (from where the search stands), and the longest domain after it that
 * ends in "." and two or more letters.
 */
export function emailsIn(text) {
  const s = String(text ?? '');
  const out = [];
  let from = 0;
  for (let at = s.indexOf('@'); at >= 0; at = s.indexOf('@', Math.max(at + 1, from))) {
    let start = at;
    while (start > from && isLocal(s.charCodeAt(start - 1))) start--;
    if (start === at) continue;                                    // nothing before the '@'
    let r = at + 1;
    while (r < s.length && isDomain(s.charCodeAt(r))) r++;
    let end = -1;
    for (let p = r - 1; p >= at + 2; p--) {                        // the last "." that has two letters or more after it
      if (s.charCodeAt(p) !== 46) continue;
      let q = p + 1;
      while (q < r && isLetter(s.charCodeAt(q))) q++;
      if (q - p - 1 >= 2) { end = q; break; }
    }
    if (end < 0) continue;
    out.push(s.slice(start, end));
    from = end;
  }
  return out;
}

/**
 * הכתובות שהמייל לא הגיע אליהן בגלל תיבה מלאה, מתוך הודעת החזרה אחת.
 * Gmail כותב את הנמען בשורה "Your message wasn't delivered to x@y" ובכותרת X-Failed-Recipients; אחרים כותבים אותו ליד הסיבה.
 */
export function mailboxFullRecipients(message, own = []) {
  const text = `${message.subject ?? ''}\n${message.text ?? message.snippet ?? ''}`;
  if (!BOUNCE_FROM.test(norm(message.from?.email ?? message.from))) return [];
  if (!MAILBOX_FULL.test(text)) return [];
  const skip = new Set(own.map(norm));
  const ok = a => !BOUNCE_FROM.test(a) && !skip.has(a);
  // X-Failed-Recipients (when the notice has it) names the recipients exactly
  const header = String(message.headers?.['x-failed-recipients'] ?? message.failedRecipients ?? '');
  const fromHeader = [...new Set(emailsIn(header).map(norm))].filter(ok);
  if (fromHeader.length) return fromHeader;
  // otherwise the failed recipient is the first other address in the notice ("wasn't delivered to x@y")
  const first = emailsIn(text).map(norm).find(ok);
  return first ? [first] : [];
}

/** כתובות חסומות מתוך רשימה (Set) */
export async function blockedOf(db, addresses) {
  const list = [...new Set((addresses ?? []).map(norm).filter(Boolean))];
  if (!list.length) return new Set();
  return new Set((await db.query('SELECT address FROM mail_unreliable WHERE released_at IS NULL AND address = ANY($1)', [list])).rows.map(r => r.address));
}

export async function markUnreliable(db, address, { reason = 'mailbox_full', detail = null, source = null, by = 'system' } = {}) {
  const a = norm(address);
  if (!a) return false;
  await db.query(`INSERT INTO mail_unreliable (address, reason, detail, source) VALUES ($1,$2,$3,$4)
    ON CONFLICT (address) DO UPDATE SET last_at = now(), count = mail_unreliable.count + 1, reason = EXCLUDED.reason, detail = COALESCE(EXCLUDED.detail, mail_unreliable.detail),
      released_at = NULL, released_by = NULL`, [a, reason, detail ? String(detail).slice(0, 300) : null, source]);
  await audit(db, { userId: by, action: 'mail.unreliable', entity: 'mail_address', entityId: a, after: { reason, source } }).catch(() => {});
  return true;
}

/**
 * @param {{ db: any, service: () => any, accounts?: string[], now?: () => Date }} deps
 */
export function mailBounces({ db, service, accounts = ['hanhala', 'hanhalakvutza'] }) {
  let timer = null;
  /** סריקה אחת של הודעות ההחזרה מהימים האחרונים בכל התיבות המחוברות */
  async function scan({ days = 3 } = {}) {
    const svc = service();
    if (!svc) return { scanned: 0, marked: [] };
    const own = (await svc.accounts().catch(() => [])).map(a => a.address).filter(Boolean);
    const marked = [];
    let scanned = 0;
    for (const account of accounts) {
      let list;
      try { list = await svc.listThreads(account, { q: `from:(mailer-daemon OR postmaster) newer_than:${days}d`, label: 'ALL', max: 50 }); }
      catch { continue; }                                                   // a mailbox that is not connected
      for (const t of list.threads ?? []) {
        let thread;
        try { thread = await svc.getThread(account, t.id); } catch { continue; }
        for (const m of thread.messages ?? []) {
          const mid = `${account}:${m.id}`;
          if ((await db.query('SELECT 1 FROM mail_bounce_seen WHERE message_id = $1', [mid])).rows.length) continue;
          scanned++;
          for (const a of mailboxFullRecipients(m, own)) {
            await markUnreliable(db, a, { reason: 'mailbox_full', detail: (String(m.text ?? m.snippet ?? '').match(MAILBOX_FULL) ?? [])[0] ?? null, source: mid });
            marked.push(a);
          }
          await db.query('INSERT INTO mail_bounce_seen (message_id) VALUES ($1) ON CONFLICT DO NOTHING', [mid]);
        }
      }
    }
    return { scanned, marked };
  }

  return {
    scan,
    start(everyMs = 20 * 60_000) {
      clearInterval(timer);
      timer = setInterval(() => scan().catch(error => console.error('mail bounces', error.message)), everyMs);
      timer.unref?.();
      setTimeout(() => scan().catch(() => {}), 30_000).unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
    routes: {
      /** הכתובות הלא אמינות (גם אלה ששוחררו, לתיעוד) */
      'GET /api/mail/unreliable': async ({ me }) => {
        need(me, 'mail.view');
        const rows = (await db.query('SELECT address, reason, detail, first_at, last_at, count, released_at, released_by FROM mail_unreliable ORDER BY released_at IS NOT NULL, last_at DESC LIMIT 500')).rows;
        return { addresses: rows.map(r => ({ address: r.address, reason: r.reason, detail: r.detail, firstAt: r.first_at, lastAt: r.last_at, count: r.count, released: !!r.released_at, releasedAt: r.released_at })) };
      },
      /** שחרור כתובת (למשל אחרי שהנמען פינה את התיבה), או חסימה ידנית */
      'POST /api/mail/unreliable': async ({ me, body }) => {
        need(me, 'mail.send');
        const address = norm(body.address);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) throw fail(400, 'כתובת לא תקינה');
        if (body.release) {
          await db.query('UPDATE mail_unreliable SET released_at = now(), released_by = $2 WHERE address = $1 AND released_at IS NULL', [address, me.id]);
          await audit(db, { userId: me.id, action: 'mail.unreliable.release', entity: 'mail_address', entityId: address });
          return { ok: true, released: true };
        }
        await markUnreliable(db, address, { reason: 'manual', detail: body.note ?? null, by: me.id });
        return { ok: true };
      },
      /** סריקה עכשיו (במקום לחכות לסריקה הבאה) */
      'POST /api/mail/unreliable/scan': async ({ me }) => { need(me, 'mail.view'); return scan(); },
    },
  };
}
