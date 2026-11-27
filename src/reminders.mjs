// תזכורות ומשימות אישיות מכל מקום במערכת, הודעות במערכת, התראות קבועות ודוח בוקר.
// תזכורת יכולה להיות קשורה לתלמיד, למייל, לשיחת סמס או וואטסאפ, לאישור, לקישור, או לשום דבר ("תזכורת חופשית").
// במועד שנקבע היא מופיעה במערכת (הפעמון למעלה, היומן ולוח הבקרה), ואם נבחר: גם במייל, בסמס ובוואטסאפ, כמה ערוצים יחד.
// התזכורות הישנות על מייל (mail_reminders, src/mail.mjs) ממשיכות לעבוד כמו שהן, ומוצגות גם כאן (ביומן וברשימות).
import { audit, getSetting, loadPrincipal, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { studentsInScope, studentInScope, attendanceReport } from './staff.mjs';
import { matchStudents } from './filters.mjs';
import { recordFault } from './faults.mjs';
import { intlPhone, validEmail } from './phones.mjs';
import { zonedTime, localDate, addDays, weekdayOf, hebrewDate, TIMEZONE } from './schedule.mjs';
import { normalizeFilter, flatRules, describeFilter } from '../public/filter-core.mjs';
import { effectiveLayout, allDayAbsent } from './dashboard.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const needUser = me => { if (!me) throw fail(401, 'לא מחובר'); };
const CHANNELS = ['email', 'sms', 'whatsapp'];
const KINDS = new Set(['reminder', 'task']);
const REPEATS = new Set(['daily', 'weekly', 'monthly']);
const STATUSES = new Set(['open', 'doing', 'done', 'cancelled']);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const iso = v => (v ? new Date(v).toISOString() : null);
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const hmOf = at => new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
/** "ז׳ כסלו, 09:00" (שעון ניו יורק) */
export const whenText = (at, allDay = false) => { const d = new Date(at); const day = hebrewDate(localDate(d)); return allDay ? day : `${day}, ${hmOf(d)}`; };
const baseUrl = () => process.env.PUBLIC_URL || 'https://rishum.school.example';

/** שעת ברירת המחדל לתזכורת ביום בלי שעה (שעון ניו יורק): מה שהמשתמש בחר, או מה שהאדמין קבע לכולם, או 08:00 */
export const REMIND_TIME_DEFAULT = '08:00';
export async function defaultRemindTime(db, userId) {
  const mine = userId ? (await db.query("SELECT value FROM user_prefs WHERE user_id = $1 AND key = 'remindTime'", [userId])).rows[0]?.value : null;
  if (HM.test(String(mine ?? ''))) return mine;
  const all = (await getSetting(db, 'ui_defaults', {}))?.remindTime;
  return HM.test(String(all ?? '')) ? all : REMIND_TIME_DEFAULT;
}

/** הקישור בתוך המערכת לדבר שהתזכורת קשורה אליו */
export function linkOf(r) {
  const c = r.context ?? {};
  const enc = encodeURIComponent;
  if (c.type === 'student' || (!c.type && r.student_id)) return `/student/${enc(c.studentId ?? r.student_id)}`;
  if (c.type === 'mail') return `/mail?account=${enc(c.account ?? 'hanhala')}&label=ALL&thread=${enc(c.threadId ?? '')}`;
  if (c.type === 'sms') return `/sms?tab=inbox&conv=${enc(c.userId ?? '')}`;
  if (c.type === 'wa') return `/sms?tab=wa&conv=${enc(c.phone ?? '')}`;
  if (c.type === 'approval') return r.student_id ? `/student/${enc(r.student_id)}/approvals` : `/approvals${c.day ? `?day=${enc(c.day)}` : ''}`;
  if (c.type === 'link' && typeof c.path === 'string') return c.path;
  if (c.type === 'rule') return '/calendar?tab=alerts';
  return `/calendar?item=${enc(r.id)}`;
}

/** context שהגיע מהדפדפן: רק השדות המוכרים לכל סוג */
function cleanContext(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const label = text(c.label, 160) || undefined;
  switch (c.type) {
    case 'student': return { type: 'student', studentId: text(String(c.studentId ?? ''), 60), label };
    case 'mail': return { type: 'mail', account: text(String(c.account ?? 'hanhala'), 40) || 'hanhala', threadId: text(String(c.threadId ?? ''), 120), subject: text(c.subject, 250) || undefined, label };
    case 'sms': { const userId = Number(c.userId); return { type: 'sms', userId: Number.isInteger(userId) && userId > 0 ? userId : undefined, phone: intlPhone(c.phone) ?? undefined, label }; }
    case 'wa': return { type: 'wa', phone: intlPhone(c.phone) ?? undefined, label };
    case 'approval': return { type: 'approval', approvalId: text(String(c.approvalId ?? ''), 80), day: ISO_DAY.test(c.day ?? '') ? c.day : undefined, label };
    case 'link': { const path = text(String(c.path ?? ''), 400); return path.startsWith('/') && !path.startsWith('//') ? { type: 'link', path, label } : { type: 'free', label }; }
    default: return { type: 'free', label };
  }
}

/** רשימת כתובות או מספרים מהדפדפן, עם בדיקה */
function targetList(v, channel) {
  const list = [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map(x => String(x).trim()).filter(Boolean))].slice(0, 5);
  return list.map(x => {
    if (channel === 'email') { if (!validEmail(x)) throw fail(400, `כתובת מייל לא תקינה: ${x}`); return x.toLowerCase(); }
    const p = intlPhone(x);
    if (!p) throw fail(400, `מספר טלפון לא תקין: ${x}`);
    return p;
  });
}

/** חודש קדימה (לועזי), באותו יום בחודש או ביום האחרון שלו */
function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last), 12)).toISOString().slice(0, 10);
}
/** המועד הבא של תזכורת חוזרת, אחרי now, באותה שעה מקומית */
export function nextRepeat(dueAt, repeat, now = new Date()) {
  const start = localDate(new Date(dueAt));
  const hm = hmOf(new Date(dueAt));
  for (let i = 1; i < 2000; i++) {
    const day = repeat === 'daily' ? addDays(start, i) : repeat === 'weekly' ? addDays(start, 7 * i) : addMonths(start, i);
    const t = zonedTime(day, hm);
    if (t > now) return t;
  }
  return null;
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WORK_DAYS = [0, 1, 2, 3, 4, 5];
/** ניקוי תזמון של התראה קבועה. שבועי: הבדיקה בשבת ב־02:00, והמשלוח ביום ראשון בשעה שנבחרה. */
export function cleanSchedule(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const every = s.every === 'weekly' ? 'weekly' : 'daily';
  const time = HM.test(s.time ?? '') ? s.time : '08:00';
  const days = [...new Set((Array.isArray(s.days) ? s.days : WORK_DAYS).map(Number).filter(d => ALL_DAYS.includes(d)))].sort();
  return every === 'weekly' ? { every, time } : { every, time, days: days.length ? days : WORK_DAYS };
}
/** מתי ההתראה רצה בפעם הבאה (אחרי after) */
export function nextRun(schedule, after = new Date()) {
  const s = cleanSchedule(schedule);
  let day = localDate(after);
  for (let i = 0; i < 16; i++, day = addDays(day, 1)) {
    if (s.every === 'weekly') { if (weekdayOf(day) !== 6) continue; const t = zonedTime(day, '02:00'); if (t > after) return t; continue; }
    if (!s.days.includes(weekdayOf(day))) continue;
    const t = zonedTime(day, s.time);
    if (t > after) return t;
  }
  return null;
}
/** מתי לשלוח את התוצאה של ריצה: יומי מיד, שבועי (שרץ בשבת) ביום ראשון בשעה שנבחרה */
export function deliverAt(schedule, ranAt) {
  const s = cleanSchedule(schedule);
  if (s.every !== 'weekly') return ranAt;
  const sunday = addDays(localDate(ranAt), (7 - weekdayOf(localDate(ranAt))) % 7 || 7);
  return zonedTime(sunday, s.time);
}

/** אנשי צוות שאפשר להטיל עליהם משימה: משתמשים פעילים שרואים תלמידים */
async function staffList(db) {
  const rows = (await db.query(`SELECT u.id, u.display_name, u.role, u.email, u.phone,
      (SELECT granted FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = 'students.view_full') AS view_full
    FROM users u WHERE u.is_active AND u.deleted_at IS NULL ORDER BY u.display_name`)).rows;
  return rows.filter(u => u.view_full ?? u.role !== 'registrar');
}

export function remindersModule({ db, transports = null, whatsapp = () => null, mail = null, ai = null, cipher = null, routes = null, now = () => new Date() }) {
  const userRow = async id => (await db.query('SELECT id, display_name, email, phone, is_active FROM users WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0] ?? null;

  /** שורה מהמסד → פריט לדפדפן */
  function shape(r, me, names = new Map()) {
    const alert = !!r.fired_at && (r.status === 'open' || r.status === 'doing') && (!r.seen_at || new Date(r.seen_at) < new Date(r.fired_at));
    return {
      id: Number(r.id), kind: r.kind, title: r.title, note: r.note ?? null, body: r.body ?? null,
      dueAt: iso(r.due_at), allDay: !!r.all_day, repeat: r.repeat ?? null,
      channels: r.channels ?? [], targets: r.user_id === me.id ? r.targets ?? null : null, content: r.content, aiSummary: !!r.ai_summary,
      context: r.context ?? { type: 'free' }, studentId: r.student_id ?? null, studentName: r.student_id ? names.get(r.student_id) ?? null : null,
      status: r.status, firedAt: iso(r.fired_at), alert, userId: r.user_id, userName: r.user_name ?? null, createdBy: r.created_by, createdByName: r.creator_name ?? null,
      mine: r.user_id === me.id, canEdit: r.created_by === me.id && r.kind !== 'notice',
      link: linkOf(r), doneAt: iso(r.done_at),
    };
  }
  const SELECT = `SELECT r.*, u.display_name AS user_name, c.display_name AS creator_name FROM reminders r
    LEFT JOIN users u ON u.id = r.user_id LEFT JOIN users c ON c.id = r.created_by`;

  /** התזכורות הישנות על מייל, באותה צורה */
  async function legacyMail(me, { from, to, open = true }) {
    const rows = (await db.query(`SELECT id, account, thread_id, subject, due_at, note, fired_at, done_at, created_at FROM mail_reminders WHERE user_id = $1
      ${open ? 'AND done_at IS NULL' : ''} ${from ? 'AND due_at >= $2 AND due_at < $3' : ''} ORDER BY due_at`, from ? [me.id, from, to] : [me.id])).rows;
    return rows.map(r => ({ id: `m${r.id}`, legacy: true, kind: 'reminder', title: r.subject || 'מייל שביקשת לחזור אליו', note: r.note ?? null, dueAt: iso(r.due_at), allDay: false, repeat: null,
      channels: [], content: 'full', context: { type: 'mail', account: r.account, threadId: r.thread_id, subject: r.subject }, studentId: null, status: r.done_at ? 'done' : 'open',
      firedAt: iso(r.fired_at), alert: !!r.fired_at && !r.done_at, userId: me.id, createdBy: me.id, mine: true, canEdit: false,
      link: linkOf({ context: { type: 'mail', account: r.account, threadId: r.thread_id } }) }));
  }

  async function studentNames(me, rows) {
    if (!rows.some(r => r.student_id) || !can(me, 'students.view_full')) return new Map();
    return displayNames(await studentsInScope(db, me, { tests: true }));   // round 22: a reminder about one student names him, test group or not
  }

  /**
   * הפריטים של המשתמש: מה שהוא צריך לעשות (שלו), ומשימות שהוא הטיל על אחרים.
   * range: [from, to) כרגעים. undated: גם משימות בלי מועד.
   */
  async function itemsFor(me, { from = null, to = null, open = true, undated = true, created = true, notices = false } = {}) {
    const where = [`(r.user_id = $1${created ? " OR (r.created_by = $1 AND r.kind = 'task')" : ''})`];
    const params = [me.id];
    if (!notices) where.push("r.kind <> 'notice'");
    if (open) where.push("r.status IN ('open','doing')");
    if (from) {
      params.push(from, to);
      where.push(`((r.due_at >= $2 AND r.due_at < $3)${undated ? ' OR r.due_at IS NULL' : ''}${open ? ' OR (r.due_at < $2 AND r.kind = \'task\')' : ''})`);
    }
    const rows = (await db.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY r.due_at NULLS LAST, r.id LIMIT 1000`, params)).rows;
    const names = await studentNames(me, rows);
    return [...rows.map(r => shape(r, me, names)), ...(await legacyMail(me, { from, to, open }))];
  }

  /** מה שמחכה למשתמש עכשיו (הפעמון): תזכורות שהגיע זמנן, משימות שהוטלו עליו והודעות שלא ראה */
  async function alertsFor(me) {
    const rows = (await db.query(`${SELECT} WHERE r.user_id = $1 AND r.status IN ('open','doing') AND r.fired_at IS NOT NULL AND (r.seen_at IS NULL OR r.seen_at < r.fired_at)
      ORDER BY r.fired_at DESC LIMIT 60`, [me.id])).rows;
    const names = await studentNames(me, rows);
    const legacy = (await legacyMail(me, {})).filter(r => r.alert);
    const items = [...rows.map(r => shape(r, me, names)), ...legacy];
    return { count: items.length, items };
  }

  // ===== תוכן התזכורת כשהיא נשלחת =====
  async function contextText(r, principal) {
    const c = r.context ?? {};
    try {
      if ((c.type === 'student' || r.student_id) && principal && can(principal, 'students.view_full')) {
        const id = c.studentId ?? r.student_id;
        const s = await studentInScope(db, principal, id);
        if (!s) return '';
        const today = localDate(now());
        const yearStart = await getSetting(db, 'report_start', '2026-10-12');
        const rep = await attendanceReport(db, principal, { from: yearStart, to: today, studentIds: [id] });
        const st = rep.students[0];
        const todayCodes = rep.slots.map((sl, i) => (sl.date === today ? `${sl.shortName ?? sl.name}: ${{ P: 'נוכח', L: 'איחור', A: 'חסר', R: 'באישור' }[st?.cells[i]] ?? '—'}` : null)).filter(Boolean);
        return [`${displayNames([s]).get(s.id) ?? ''}${s.group_name ? ` · ${s.group_name}` : ''}`, st?.overall?.primary && st.overall.primary !== '—' ? `נוכחות מתחילת השנה: ${st.overall.primary}` : null,
          todayCodes.length ? `היום: ${todayCodes.join(', ')}` : null].filter(Boolean).join('\n');
      }
      if (c.type === 'mail' && mail) {
        const t = await (mail.getThread ?? mail.thread)(c.account ?? 'hanhala', c.threadId);
        const last = t?.messages?.at(-1);
        if (!last) return '';
        return `${c.subject ?? last.subject ?? ''}\nמאת ${last.from?.name || last.from?.email || ''}:\n${String(last.text ?? '').trim()}`;
      }
      if (c.type === 'sms' && c.userId && routes?.['GET /api/sms/conversation'] && principal && can(principal, 'sms.inbox')) {
        const conv = await routes['GET /api/sms/conversation']({ me: principal, url: new URL(`http://local/api/sms/conversation?user=${c.userId}`), body: {} });
        return conv.messages.slice(-6).map(m => `${m.incoming ? 'הוא' : 'אנחנו'}: ${m.text}`).join('\n');
      }
      if (c.type === 'wa' && c.phone && cipher && principal && can(principal, 'sms.inbox')) {
        const rows = (await db.query('SELECT direction, body_enc FROM wa_messages WHERE phone = $1 ORDER BY at DESC, id DESC LIMIT 6', [c.phone])).rows.reverse();
        return rows.map(m => { let body = ''; try { body = m.body_enc ? cipher.decrypt(m.body_enc) : ''; } catch { body = ''; } return `${m.direction === 'in' ? 'הוא' : 'אנחנו'}: ${body}`; }).join('\n');
      }
      if (c.type === 'approval' && c.approvalId) {
        const a = (await db.query(`SELECT a.reason, a.starts_on, a.ends_on, a.note_parents, (SELECT name FROM sedarim WHERE id = a.start_seder) AS s1, (SELECT name FROM sedarim WHERE id = a.end_seder) AS s2,
          a.cancelled_at FROM approvals a WHERE a.id = $1`, [c.approvalId])).rows[0];
        if (!a) return '';
        const REASON = { home: 'נסיעה הביתה', family_event: 'אירוע משפחתי', medical: 'רפואי', shlichus: 'שליחות', ohel: 'נסיעה לאוהל', military: 'צבא', other: 'אחר' };
        const day = d => hebrewDate(new Date(d).toISOString().slice(0, 10));
        return `אישור: ${REASON[a.reason] ?? a.reason}, מ${day(a.starts_on)} (${a.s1}) עד ${day(a.ends_on)} (${a.s2})${a.cancelled_at ? ' · בוטל' : ''}${a.note_parents ? `\n${a.note_parents}` : ''}`;
      }
    } catch (error) { console.error('reminder context', error.message); }
    return '';
  }

  async function aiSummary(content, userId) {
    if (!ai?.configured || !content.trim()) return null;
    try {
      const model = 'claude-haiku-5-5';
      const msg = await ai.run({ model, effort: 'low', tools: [], system: 'סכם בעברית, בשניים עד שלושה משפטים קצרים, את מה שחשוב לדעת מהטקסט הבא, עבור איש צוות בישיבה שקיבל תזכורת. בלי פתיחה ובלי סיום.',
        messages: [{ role: 'user', content: content.slice(0, 8000) }] });
      await audit(db, { userId, action: 'ai.draft', entity: 'ai', after: { kind: 'reminder-summary', model, usage: msg.usage ?? {} } }).catch(() => {});
      return msg.content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim().slice(0, 700) || null;
    } catch (error) { console.error('reminder summary', error.message); return null; }
  }

  /** הנוסח: כותרת, הערה, תוכן (מלא או קצר), סיכום AI אם נבחר, וקישור */
  async function compose(r, owner) {
    const principal = await loadPrincipal(db, r.user_id);
    const creator = r.created_by !== r.user_id ? await userRow(r.created_by) : null;
    const due = r.due_at && r.kind === 'task' ? ` (עד ${whenText(r.due_at, r.all_day)})` : '';
    const head = r.kind === 'task' ? `משימה${creator ? ` מ${creator.display_name}` : ''}: ${r.title}${due}`
      : r.kind === 'notice' ? r.title : `תזכורת ממערכת הרישום: ${r.title}`;
    const note = r.note ? `\n${creator ? `הערה מ${creator.display_name}` : 'ההערה שלך'}: ${r.note}` : '';
    const content = r.content === 'brief' ? '' : (r.body ?? await contextText(r, principal));
    const summary = r.ai_summary && content ? await aiSummary(content, r.user_id) : null;
    const link = `${baseUrl()}${linkOf(r)}`;
    const full = [`${head}${note}`, summary ? `סיכום: ${summary}` : null, content || null, link].filter(Boolean).join('\n\n');
    const short = [`${head}${note}`.slice(0, 500), summary ?? (content ? `${content.slice(0, 600)}${content.length > 600 ? '…' : ''}` : null), link].filter(Boolean).join('\n\n');
    const subject = r.kind === 'task' ? `משימה: ${r.title}` : r.kind === 'notice' ? r.title : `תזכורת: ${r.title}`;
    return { subject, full, short, owner };
  }

  async function deliver(r) {
    const channels = (r.channels ?? []).filter(c => CHANNELS.includes(c));
    if (!channels.length || !transports) return 0;
    const owner = await userRow(r.user_id);
    if (!owner?.is_active) return 0;
    const t = r.targets ?? {};
    const targets = {
      email: t.email?.length ? t.email : [owner.email].filter(Boolean),
      sms: t.sms?.length ? t.sms : [intlPhone(owner.phone)].filter(Boolean),
      whatsapp: t.whatsapp?.length ? t.whatsapp : [intlPhone(owner.phone)].filter(Boolean),
    };
    const msg = await compose(r, owner);
    let sent = 0;
    for (const ch of channels) for (const to of targets[ch] ?? []) {
      try {
        if (ch === 'email') await transports.email(to, msg.subject, msg.full);
        else if (ch === 'sms') await transports.sms(to, msg.short);
        else if (ch === 'whatsapp') {
          const wa = typeof whatsapp === 'function' ? whatsapp() : whatsapp;
          if (!wa) throw new Error('וואטסאפ לא מחובר');
          const tpl = await getSetting(db, 'wa_reminder_template', null);
          if (tpl?.name) await wa.sendTemplate(to, tpl.name, tpl.language ?? 'he', [owner.display_name ?? '', msg.short.slice(0, 900)]);
          else await wa.sendText(to, msg.short);
        }
        sent++;
      } catch (error) {
        await recordFault(db, { kind: 'reminder', severity: 'warn', summary: `תזכורת לא נשלחה ב${{ email: 'מייל', sms: 'סמס', whatsapp: 'וואטסאפ' }[ch]}. היא מוצגת במערכת.`,
          details: { id: Number(r.id), channel: ch, error: String(error.message).slice(0, 200) }, userId: r.user_id });
      }
    }
    return sent;
  }

  /**
   * הפעלת כל מה שהגיע זמנו. כל תזכורת מופעלת פעם אחת לכל מועד, גם כשרצים כמה תהליכים במקביל
   * (העדכון של fired_at הוא שתופס אותה). תזכורת חוזרת עוברת מיד למועד הבא.
   */
  async function fireDue() {
    const due = (await db.query(`UPDATE reminders SET fired_at = now() WHERE status IN ('open','doing') AND due_at IS NOT NULL AND due_at <= now()
      AND (fired_at IS NULL OR fired_at < due_at) RETURNING *`)).rows;
    for (const r of due) {
      if (r.repeat) {
        const next = nextRepeat(r.due_at, r.repeat, now());
        if (next) await db.query('UPDATE reminders SET due_at = $2 WHERE id = $1', [r.id, next]);
      }
      if (r.context?.type === 'mail' && r.context.threadId) await db.query('DELETE FROM mail_read WHERE account = $1 AND thread_id = $2', [r.context.account ?? 'hanhala', r.context.threadId]).catch(() => {});
      await deliver(r).catch(error => console.error('reminder deliver', error.message));
    }
    return due.length;
  }

  /** הודעה במערכת למשתמש (ואם נבחר, גם בערוצים) */
  async function notice(userId, { title, body = null, createdBy = userId, channels = [], context = null, ruleId = null, dueAt = null, content = 'full', aiSummary = false, targets = null, studentId = null }) {
    const r = await db.query(`INSERT INTO reminders (kind, user_id, created_by, title, body, due_at, channels, targets, content, ai_summary, context, rule_id, student_id)
      VALUES ('notice', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [userId, createdBy, String(title).slice(0, 300), body, dueAt ?? now(), channels, targets ? JSON.stringify(targets) : null, content, aiSummary, context ? JSON.stringify(context) : null, ruleId, studentId]);
    return Number(r.rows[0].id);
  }

  // ===== שמירה =====
  async function save(me, body) {
    needUser(me);
    const id = body.id != null ? Number(body.id) : null;
    const prev = id ? (await db.query('SELECT * FROM reminders WHERE id = $1', [id])).rows[0] : null;
    if (id && !prev) throw fail(404, 'התזכורת לא נמצאה');
    if (prev && prev.created_by !== me.id && prev.user_id !== me.id) throw fail(403, 'אין הרשאה');
    if (prev && prev.kind === 'notice') throw fail(400, 'אי אפשר לערוך הודעה של המערכת');
    // מי שהמשימה הוטלה עליו (ולא הוא יצר אותה) משנה רק את המצב שלה
    if (prev && prev.created_by !== me.id) {
      if (body.status && STATUSES.has(body.status)) return setStatus(me, id, body.status);
      throw fail(403, 'רק מי שיצר את המשימה יכול לשנות אותה');
    }
    const kind = KINDS.has(body.kind) ? body.kind : prev?.kind ?? 'reminder';
    const title = text(body.title ?? body.text ?? prev?.title, 200);
    if (!title) throw fail(400, 'צריך לכתוב על מה התזכורת');
    const note = body.note !== undefined ? text(body.note, 1000) || null : prev?.note ?? null;
    let due = null;
    // יום בלי שעה: המייל והוואטסאפ יוצאים בשעת ברירת המחדל של המשתמש (08:00 שעון ניו יורק, ניתן לשינוי בהגדרות האישיות).
    // היום, אחרי השעה הזו: יוצאים מיד.
    let noTime = false;
    if (body.dueDate && ISO_DAY.test(body.dueDate) && (body.allDay || !body.dueAt)) {
      noTime = !HM.test(body.time ?? '');
      due = zonedTime(body.dueDate, noTime ? await defaultRemindTime(db, me.id) : body.time);
      if (noTime && body.dueDate === localDate() && due.getTime() < now().getTime()) due = now();
    }
    else if (body.dueAt) { due = new Date(String(body.dueAt)); if (Number.isNaN(due.getTime())) throw fail(400, 'מועד לא תקין'); }
    else if (body.dueAt === undefined && body.dueDate === undefined && prev) due = prev.due_at ? new Date(prev.due_at) : null;
    if (kind === 'reminder' && !due) throw fail(400, 'צריך לבחור מתי להזכיר');
    const changedDue = !prev || String(iso(prev.due_at)) !== String(iso(due));
    if (due && changedDue && due.getTime() < now().getTime() - 60_000 && kind === 'reminder') throw fail(400, 'צריך לבחור מועד עתידי לתזכורת');
    if (due && due.getTime() > now().getTime() + 2 * 366 * 86_400_000) throw fail(400, 'אפשר לקבוע עד שנתיים קדימה');
    const allDay = !!body.allDay || noTime;
    const repeat = REPEATS.has(body.repeat) ? body.repeat : body.repeat === undefined && prev ? prev.repeat : null;
    // למי: תזכורת תמיד לעצמי. משימה: לעצמי או לאיש צוות אחר.
    let owner = me.id;
    if (kind === 'task' && body.assignee && body.assignee !== me.id) {
      const staff = await staffList(db);
      const hit = staff.find(u => u.id === body.assignee);
      if (!hit) throw fail(400, 'אפשר להטיל משימה רק על איש צוות פעיל');
      owner = hit.id;
    } else if (kind === 'task' && body.assignee === undefined && prev) owner = prev.user_id;
    const channels = Array.isArray(body.channels) ? [...new Set(body.channels.filter(c => CHANNELS.includes(c)))] : prev?.channels ?? [];
    // הכתובות: רק כשהתזכורת לעצמי. משימה לאחר נשלחת לכתובות שלו.
    let targets = null;
    if (owner === me.id && body.targets && typeof body.targets === 'object') {
      targets = {};
      for (const ch of channels) { const list = targetList(body.targets[ch], ch); if (list.length) targets[ch] = list; }
      if (!Object.keys(targets).length) targets = null;
    } else if (owner === me.id && body.targets === undefined && prev) targets = prev.targets;
    if (owner === me.id) {
      for (const ch of channels) if (!(targets?.[ch]?.length) && !(ch === 'email' ? me.email : me.phone)) throw fail(400, ch === 'email' ? 'צריך כתובת מייל לתזכורת' : 'צריך מספר טלפון לתזכורת');
    }
    const content = body.content === 'brief' ? 'brief' : body.content === 'full' ? 'full' : prev?.content ?? 'full';
    const summary = body.aiSummary !== undefined ? body.aiSummary === true : !!prev?.ai_summary;
    const context = body.context !== undefined ? cleanContext(body.context) : prev?.context ?? { type: 'free' };
    let studentId = body.studentId !== undefined ? (body.studentId ? String(body.studentId) : null) : context.type === 'student' ? context.studentId : prev?.student_id ?? null;
    if (studentId) {
      if (!can(me, 'students.view_full')) throw fail(403, 'אין הרשאה לתלמידים');
      if (!(await studentInScope(db, me, studentId))) throw fail(404, 'התלמיד לא נמצא');
    }
    if (context.type === 'student' && !context.studentId) context.studentId = studentId;
    const status = kind === 'task' && STATUSES.has(body.status) && body.status !== 'cancelled' ? body.status : prev?.status ?? 'open';
    const values = [kind, owner, title, note, due, allDay, repeat, channels, targets ? JSON.stringify(targets) : null, content, summary, JSON.stringify(context), studentId, status];
    let rid = id;
    if (prev) {
      await db.query(`UPDATE reminders SET kind = $2, user_id = $3, title = $4, note = $5, due_at = $6, all_day = $7, repeat = $8, channels = $9, targets = $10, content = $11, ai_summary = $12,
        context = $13, student_id = $14, status = $15, updated_at = now(), done_at = CASE WHEN $15 = 'done' THEN COALESCE(done_at, now()) ELSE NULL END
        ${changedDue ? ', fired_at = NULL, seen_at = NULL' : ''} WHERE id = $1`, [id, ...values]);
    } else {
      const r = await db.query(`INSERT INTO reminders (kind, user_id, title, note, due_at, all_day, repeat, channels, targets, content, ai_summary, context, student_id, status, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, [...values, me.id]);
      rid = Number(r.rows[0].id);
    }
    await audit(db, { userId: me.id, action: prev ? 'reminder.update' : `${kind}.create`, entity: 'reminder', entityId: String(rid), after: { kind, owner, dueAt: iso(due), channels, context: context.type } });
    // משימה שהוטלה על איש צוות אחר: הודעה אליו מיד (במערכת, ובערוצים שנבחרו)
    if (kind === 'task' && owner !== me.id && (!prev || prev.user_id !== owner)) {
      await notice(owner, { title: `משימה חדשה מ${me.name}: ${title}`, body: [note, due ? `עד ${whenText(due, allDay)}` : null].filter(Boolean).join('\n') || null, createdBy: me.id, channels,
        context: { type: 'link', path: `/calendar?item=${rid}`, label: title }, studentId });
      await fireDue();
    }
    return { ok: true, id: rid };
  }

  async function mine(me, id) {
    const r = (await db.query('SELECT * FROM reminders WHERE id = $1', [id])).rows[0];
    if (!r) throw fail(404, 'התזכורת לא נמצאה');
    if (r.user_id !== me.id && r.created_by !== me.id) throw fail(403, 'אין הרשאה');
    return r;
  }

  async function setStatus(me, id, status) {
    const r = await mine(me, id);
    if (!STATUSES.has(status)) throw fail(400, 'מצב לא מוכר');
    if (status === 'cancelled' && r.created_by !== me.id && r.kind === 'task') throw fail(403, 'רק מי שיצר את המשימה יכול לבטל אותה');
    await db.query(`UPDATE reminders SET status = $2, updated_at = now(), seen_at = now(), done_at = CASE WHEN $2 = 'done' THEN now() ELSE NULL END, done_by = CASE WHEN $2 = 'done' THEN $3 ELSE NULL END WHERE id = $1`, [id, status, me.id]);
    await audit(db, { userId: me.id, action: `reminder.${status}`, entity: 'reminder', entityId: String(id) });
    // משימה שבוצעה על ידי מי שהוטלה עליו: הודעה למי שיצר אותה (במערכת)
    if (status === 'done' && r.kind === 'task' && r.created_by !== me.id && r.status !== 'done') {
      await notice(r.created_by, { title: `המשימה בוצעה: ${r.title} (${me.name})`, createdBy: me.id, context: { type: 'link', path: `/calendar?item=${id}`, label: r.title }, studentId: r.student_id });
      await fireDue();
    }
    return { ok: true, status };
  }

  /** "טופל": תזכורת רגילה נסגרת; תזכורת חוזרת רק מסומנת כנראתה וממשיכה למועד הבא; הודעה נסגרת */
  async function done(me, rawId) {
    if (String(rawId).startsWith('m')) {
      await db.query('UPDATE mail_reminders SET done_at = now() WHERE id = $1 AND user_id = $2 AND done_at IS NULL', [Number(String(rawId).slice(1)), me.id]);
      return { ok: true };
    }
    const r = await mine(me, Number(rawId));
    if (r.repeat && r.kind !== 'task') { await db.query('UPDATE reminders SET seen_at = now() WHERE id = $1', [r.id]); return { ok: true, repeat: true }; }
    return setStatus(me, Number(rawId), 'done');
  }

  // ===== התראות קבועות ודוח הבוקר =====
  async function attentionLines(principal, layout, students) {
    const lines = [];
    const att = layout.widgets.find(w => w.type === 'attention');
    for (const rule of att?.rules ?? []) {
      if (!can(principal, 'smart.view') && flatRules(rule.filter).some(r => r.field.startsWith('smart'))) continue;
      const ids = await matchStudents(db, principal, rule.filter, { students });
      if (!ids?.size) continue;
      const names = displayNames(students);
      lines.push(`${rule.title}: ${ids.size} (${[...ids].slice(0, 12).map(id => names.get(id)).join(', ')}${ids.size > 12 ? '…' : ''})`);
    }
    return lines;
  }

  /** דוח הבוקר: לפי מה שהמשתמש בחר. מחזיר טקסט, או null כשאין בו כלום. */
  async function morningText(principal, options = {}) {
    const today = localDate(now());
    const want = { absences: true, tasks: true, reminders: true, attention: true, ...(options.sections ?? {}) };
    const groups = Array.isArray(options.groups) && options.groups.length ? new Set(options.groups) : null;
    const parts = [];
    if (can(principal, 'students.view_full')) {
      const students = (await studentsInScope(db, principal)).filter(s => !groups || groups.has(s.group_id));
      if (want.absences) {
        const y = await allDayAbsent(db, principal, addDays(today, -1));
        const list = y.students.filter(s => !groups || groups.has(s.groupId));
        parts.push(list.length ? `לא נכחו אתמול באף סדר (${list.length}): ${list.slice(0, 30).map(s => s.name).join(', ')}${list.length > 30 ? '…' : ''}` : (y.sedarim ? 'אתמול: כולם נכחו לפחות בסדר אחד, או שהיה להם אישור.' : 'אתמול לא התקיים רישום.'));
        const t = await allDayAbsent(db, principal, today, { partial: true });
        const todayList = t.students.filter(s => !groups || groups.has(s.groupId));
        if (t.sedarim && todayList.length) parts.push(`היום עד עכשיו, חסרו בכל הסדרים שהתקיימו (${todayList.length}): ${todayList.slice(0, 30).map(s => s.name).join(', ')}`);
      }
      if (want.attention) {
        const lines = await attentionLines(principal, await effectiveLayout(db, principal.id), students);
        const approvals = (await db.query(`SELECT count(DISTINCT x.student_id)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id
          WHERE a.cancelled_at IS NULL AND a.starts_on <= $1 AND a.ends_on >= $1 AND x.student_id = ANY($2)`, [today, students.map(s => s.id)])).rows[0].n;
        if (approvals) lines.unshift(`${approvals} תלמידים באישור היום`);
        if (lines.length) parts.push(`דורש טיפול:\n${lines.map(l => `• ${l}`).join('\n')}`);
      }
    }
    const end = zonedTime(addDays(today, 1), '00:00');
    if (want.tasks) {
      const tasks = (await db.query(`SELECT title, due_at, all_day FROM reminders WHERE user_id = $1 AND kind = 'task' AND status IN ('open','doing') AND (due_at IS NULL OR due_at < $2) ORDER BY due_at NULLS LAST LIMIT 30`, [principal.id, end])).rows;
      if (tasks.length) parts.push(`משימות פתוחות (${tasks.length}):\n${tasks.map(x => `• ${x.title}${x.due_at ? ` (עד ${whenText(x.due_at, x.all_day)})` : ''}`).join('\n')}`);
    }
    if (want.reminders) {
      const rem = (await db.query(`SELECT title, due_at FROM reminders WHERE user_id = $1 AND kind = 'reminder' AND status = 'open' AND due_at >= $2 AND due_at < $3 ORDER BY due_at LIMIT 30`,
        [principal.id, zonedTime(today, '00:00'), end])).rows;
      if (rem.length) parts.push(`תזכורות להיום (${rem.length}):\n${rem.map(x => `• ${hmOf(new Date(x.due_at))} ${x.title}`).join('\n')}`);
    }
    if (!parts.length) return null;
    return `בוקר טוב ${principal.name ?? ''}. הדוח האישי ל${hebrewDate(today)}:\n\n${parts.join('\n\n')}`;
  }

  /** ריצה אחת של התראה קבועה: מכינה הודעה במערכת, שנשלחת במועד המשלוח */
  async function runRule(rule, { force = false } = {}) {
    const principal = await loadPrincipal(db, rule.user_id);
    if (!principal) return null;
    const ranAt = now();
    const sendAt = force ? ranAt : deliverAt(rule.schedule, ranAt);
    const opts = rule.options ?? {};
    if (rule.kind === 'morning') {
      const body = await morningText(principal, opts);
      if (!body && !force) return null;
      const id = await notice(rule.user_id, { title: `הדוח האישי שלך, ${hebrewDate(localDate(ranAt))}`, body: body ?? 'אין היום דברים לדווח.', channels: rule.channels, targets: rule.targets,
        content: rule.content, aiSummary: rule.ai_summary, ruleId: rule.id, dueAt: sendAt, context: { type: 'rule', ruleId: Number(rule.id) } });
      return id;
    }
    if (!can(principal, 'students.view_full')) return null;
    const students = await studentsInScope(db, principal);
    const ids = await matchStudents(db, principal, rule.filter, { students }) ?? new Set();
    const before = new Set(rule.last_ids ?? []);
    const fresh = opts.onlyNew ? [...ids].filter(id => !before.has(id)) : [...ids];
    await db.query('UPDATE reminder_rules SET last_ids = $2, last_run_at = now() WHERE id = $1', [rule.id, [...ids].slice(0, 2000)]);
    if (!fresh.length && !force) return null;
    const names = displayNames(students);
    const byId = new Map(students.map(s => [s.id, s]));
    const list = fresh.map(id => `${names.get(id) ?? id}${byId.get(id)?.group_name ? ` (${byId.get(id).group_name})` : ''}`);
    const body = fresh.length ? `${opts.onlyNew ? 'תלמידים חדשים שמתאימים' : 'מתאימים עכשיו'} (${fresh.length}):\n${list.slice(0, 80).join('\n')}${list.length > 80 ? `\nועוד ${list.length - 80}` : ''}\n\nהכלל: ${describeFilter(rule.filter)}`
      : `אין כרגע תלמידים שמתאימים.\n\nהכלל: ${describeFilter(rule.filter)}`;
    return notice(rule.user_id, { title: `${rule.title}: ${fresh.length} תלמידים`, body, channels: rule.channels, targets: rule.targets, content: rule.content, aiSummary: rule.ai_summary,
      ruleId: rule.id, dueAt: sendAt, context: { type: 'rule', ruleId: Number(rule.id), ids: fresh.slice(0, 300) } });
  }

  /** כל ההתראות הקבועות שהגיע זמנן. כל אחת נתפסת לפני הריצה (כדי שלא תרוץ פעמיים). */
  async function runDueRules() {
    const due = (await db.query('SELECT * FROM reminder_rules WHERE active AND next_run_at IS NOT NULL AND next_run_at <= now() ORDER BY next_run_at LIMIT 50')).rows;
    let n = 0;
    for (const rule of due) {
      const next = nextRun(rule.schedule, now());
      const claimed = (await db.query('UPDATE reminder_rules SET next_run_at = $2 WHERE id = $1 AND next_run_at = $3 RETURNING id', [rule.id, next, rule.next_run_at])).rows.length;
      if (!claimed) continue;
      try { if (await runRule(rule)) n++; } catch (error) {
        console.error('reminder rule', error.message);
        await recordFault(db, { kind: 'reminder', severity: 'warn', summary: 'התראה קבועה לא רצה.', details: { id: Number(rule.id), error: String(error.message).slice(0, 200) }, userId: rule.user_id });
      }
    }
    return n;
  }

  async function tick() {
    await runDueRules();
    return fireDue();
  }

  function shapeRule(r) {
    return { id: Number(r.id), kind: r.kind, title: r.title, filter: r.filter ?? null, filterText: r.filter ? describeFilter(r.filter) : null, options: r.options ?? {}, schedule: cleanSchedule(r.schedule),
      channels: r.channels ?? [], targets: r.targets ?? null, content: r.content, aiSummary: !!r.ai_summary, active: r.active, nextRunAt: iso(r.next_run_at), lastRunAt: iso(r.last_run_at) };
  }

  async function saveRule(me, body) {
    needUser(me);
    const id = body.id != null ? Number(body.id) : null;
    const prev = id ? (await db.query('SELECT * FROM reminder_rules WHERE id = $1 AND user_id = $2', [id, me.id])).rows[0] : null;
    if (id && !prev) throw fail(404, 'ההתראה לא נמצאה');
    const kind = body.kind === 'morning' ? 'morning' : prev?.kind ?? 'filter';
    let filter = null;
    if (kind === 'filter') {
      if (!can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      filter = normalizeFilter(body.filter ?? prev?.filter);
      if (!filter) throw fail(400, 'צריך לבחור לפחות כלל אחד בסינון');
      if (JSON.stringify(filter).length > 20_000) throw fail(400, 'הסינון ארוך מדי');
      if (!can(me, 'smart.view') && flatRules(filter).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
    }
    const title = text(body.title, 120) || prev?.title || (kind === 'morning' ? 'דוח בוקר' : 'התראה');
    const schedule = cleanSchedule(body.schedule ?? prev?.schedule);
    const channels = Array.isArray(body.channels) ? [...new Set(body.channels.filter(c => CHANNELS.includes(c)))] : prev?.channels ?? [];
    let targets = null;
    if (body.targets && typeof body.targets === 'object') {
      targets = {};
      for (const ch of channels) { const list = targetList(body.targets[ch], ch); if (list.length) targets[ch] = list; }
      if (!Object.keys(targets).length) targets = null;
    } else if (body.targets === undefined) targets = prev?.targets ?? null;
    for (const ch of channels) if (!(targets?.[ch]?.length) && !(ch === 'email' ? me.email : me.phone)) throw fail(400, ch === 'email' ? 'צריך כתובת מייל' : 'צריך מספר טלפון');
    const raw = body.options && typeof body.options === 'object' ? body.options : prev?.options ?? {};
    const options = kind === 'morning'
      ? { sections: Object.fromEntries(['absences', 'tasks', 'reminders', 'attention'].map(k => [k, raw.sections?.[k] !== false])), groups: (Array.isArray(raw.groups) ? raw.groups : []).map(String).slice(0, 40) }
      : { onlyNew: raw.onlyNew === true };
    const active = body.active !== undefined ? body.active !== false : prev?.active ?? true;
    const content = body.content === 'brief' ? 'brief' : body.content === 'full' ? 'full' : prev?.content ?? 'full';
    const aiSum = body.aiSummary !== undefined ? body.aiSummary === true : !!prev?.ai_summary;
    const next = active ? nextRun(schedule, now()) : null;
    const values = [title, filter ? JSON.stringify(filter) : null, JSON.stringify(options), JSON.stringify(schedule), channels, targets ? JSON.stringify(targets) : null, content, aiSum, active, next];
    let rid = id;
    if (prev) await db.query(`UPDATE reminder_rules SET title = $2, filter = $3, options = $4, schedule = $5, channels = $6, targets = $7, content = $8, ai_summary = $9, active = $10, next_run_at = $11, updated_at = now() WHERE id = $1`, [id, ...values]);
    else if (kind === 'morning') {
      // דוח בוקר אחד לכל משתמש: שמירה נוספת מעדכנת את הקיים
      const r = await db.query(`INSERT INTO reminder_rules (user_id, kind, title, filter, options, schedule, channels, targets, content, ai_summary, active, next_run_at) VALUES ($1,'morning',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT (user_id) WHERE kind = 'morning' DO UPDATE SET title = EXCLUDED.title, options = EXCLUDED.options, schedule = EXCLUDED.schedule, channels = EXCLUDED.channels, targets = EXCLUDED.targets,
        content = EXCLUDED.content, ai_summary = EXCLUDED.ai_summary, active = EXCLUDED.active, next_run_at = EXCLUDED.next_run_at, updated_at = now() RETURNING id`, [me.id, ...values]);
      rid = Number(r.rows[0].id);
    } else {
      const count = (await db.query("SELECT count(*)::int AS n FROM reminder_rules WHERE user_id = $1 AND kind = 'filter'", [me.id])).rows[0].n;
      if (count >= 30) throw fail(400, 'אפשר עד 30 התראות קבועות');
      const r = await db.query(`INSERT INTO reminder_rules (user_id, kind, title, filter, options, schedule, channels, targets, content, ai_summary, active, next_run_at) VALUES ($1,'filter',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [me.id, ...values]);
      rid = Number(r.rows[0].id);
    }
    await audit(db, { userId: me.id, action: prev ? 'reminder_rule.update' : 'reminder_rule.create', entity: 'reminder_rule', entityId: String(rid), after: { kind, schedule, channels, active } });
    return { ok: true, id: rid, nextRunAt: iso(next) };
  }

  const routes2 = {
    'GET /api/reminders': async ({ me, url }) => {
      needUser(me);
      const p = url.searchParams;
      const from = ISO_DAY.test(p.get('from') ?? '') ? zonedTime(p.get('from'), '00:00') : null;
      const to = ISO_DAY.test(p.get('to') ?? '') ? zonedTime(addDays(p.get('to'), 1), '00:00') : null;
      if ((from && !to) || (from && to <= from)) throw fail(400, 'טווח תאריכים לא תקין');
      const items = await itemsFor(me, { from, to, open: p.get('all') !== '1', undated: p.get('undated') !== '0' });
      return { items, myEmail: me.email ?? null, myPhone: me.phone ?? null };
    },
    'GET /api/reminders/alerts': async ({ me }) => {
      needUser(me);
      await fireDue();
      return alertsFor(me);
    },
    'GET /api/reminders/item': async ({ me, url }) => {
      needUser(me);
      const r = (await db.query(`${SELECT} WHERE r.id = $1 AND (r.user_id = $2 OR r.created_by = $2)`, [Number(url.searchParams.get('id')), me.id])).rows[0];
      if (!r) throw fail(404, 'התזכורת לא נמצאה');
      return { item: shape(r, me, await studentNames(me, [r])) };
    },
    /** לוח השנה: תזכורות ומשימות, אישורים וחופשות בטווח */
    'GET /api/reminders/calendar': async ({ me, url }) => {
      needUser(me);
      const p = url.searchParams;
      const fromDay = p.get('from'), toDay = p.get('to');
      if (!ISO_DAY.test(fromDay ?? '') || !ISO_DAY.test(toDay ?? '') || toDay < fromDay) throw fail(400, 'טווח תאריכים לא תקין');
      if (new Date(toDay) - new Date(fromDay) > 120 * 86_400_000) throw fail(400, 'טווח ארוך מדי');
      const items = await itemsFor(me, { from: zonedTime(fromDay, '00:00'), to: zonedTime(addDays(toDay, 1), '00:00'), open: p.get('done') !== '1', undated: true, notices: false });
      let approvals = [];
      if (can(me, 'students.view_full') && p.get('approvals') !== '0') {
        const visible = new Map((await studentsInScope(db, me)).map(s => [s.id, s]));
        const names = displayNames([...visible.values()]);
        const rows = (await db.query(`SELECT a.id, a.reason, a.starts_on, a.ends_on, array_agg(x.student_id) AS ids FROM approvals a JOIN approval_students x ON x.approval_id = a.id
          WHERE a.cancelled_at IS NULL AND a.starts_on <= $2 AND a.ends_on >= $1 GROUP BY a.id ORDER BY a.starts_on LIMIT 400`, [fromDay, toDay])).rows;
        approvals = rows.map(a => ({ id: a.id, reason: a.reason, startsOn: new Date(a.starts_on).toISOString().slice(0, 10), endsOn: new Date(a.ends_on).toISOString().slice(0, 10),
          students: a.ids.filter(id => visible.has(id)).map(id => ({ id, name: names.get(id) })) })).filter(a => a.students.length);
      }
      const vacations = (await db.query('SELECT id, name, starts_on, ends_on FROM vacations WHERE starts_on <= $2 AND ends_on >= $1 ORDER BY starts_on', [fromDay, toDay])).rows
        .map(v => ({ id: Number(v.id), name: v.name, startsOn: new Date(v.starts_on).toISOString().slice(0, 10), endsOn: new Date(v.ends_on).toISOString().slice(0, 10) }));
      return { items, approvals, vacations, myEmail: me.email ?? null, myPhone: me.phone ?? null };
    },
    'POST /api/reminders': async ({ me, body }) => save(me, body ?? {}),
    'POST /api/reminders/done': async ({ me, body }) => { needUser(me); return done(me, body.id); },
    'POST /api/reminders/status': async ({ me, body }) => { needUser(me); return setStatus(me, Number(body.id), String(body.status ?? '')); },
    'POST /api/reminders/cancel': async ({ me, body }) => { needUser(me); if (String(body.id).startsWith('m')) return done(me, body.id); return setStatus(me, Number(body.id), 'cancelled'); },
    'POST /api/reminders/seen': async ({ me, body }) => {
      needUser(me);
      const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map(Number).filter(Number.isInteger).slice(0, 200);
      // הודעות נסגרות כשמסמנים שנראו; תזכורות נשארות פתוחות (עד "טופל")
      await db.query("UPDATE reminders SET seen_at = now(), status = CASE WHEN kind = 'notice' THEN 'done' ELSE status END WHERE user_id = $1 AND id = ANY($2)", [me.id, ids]);
      return { ok: true };
    },
    'POST /api/reminders/snooze': async ({ me, body }) => {
      needUser(me);
      if (String(body.id).startsWith('m')) throw fail(400, 'דחייה של תזכורת על מייל נעשית במסך המייל');
      const r = await mine(me, Number(body.id));
      const until = body.dueAt ? new Date(String(body.dueAt)) : new Date(now().getTime() + Math.min(7 * 1440, Math.max(5, Number(body.minutes) || 60)) * 60_000);
      if (Number.isNaN(until.getTime()) || until <= now()) throw fail(400, 'צריך מועד עתידי');
      await db.query("UPDATE reminders SET due_at = $2, seen_at = now(), status = CASE WHEN status IN ('done','cancelled') THEN 'open' ELSE status END, kind = CASE WHEN kind = 'notice' THEN 'reminder' ELSE kind END, updated_at = now() WHERE id = $1", [r.id, until]);
      return { ok: true, dueAt: until.toISOString() };
    },
    'GET /api/reminders/staff': async ({ me }) => {
      needUser(me);
      // רושם (מי שלא רואה פרטי תלמידים) מטיל משימות רק על עצמו, ולכן מקבל רק את עצמו ולא את רשימת הצוות
      const all = await staffList(db);
      const list = can(me, 'students.view_full') ? all : all.filter(u => u.id === me.id);
      return { staff: list.map(u => ({ id: u.id, name: u.display_name, role: u.role, hasEmail: !!u.email, hasPhone: !!u.phone })), me: me.id, myEmail: me.email ?? null, myPhone: me.phone ?? null,
        remindTime: await defaultRemindTime(db, me.id) };
    },

    'GET /api/reminders/rules': async ({ me }) => {
      needUser(me);
      const rows = (await db.query('SELECT * FROM reminder_rules WHERE user_id = $1 ORDER BY kind DESC, id', [me.id])).rows;
      return { rules: rows.map(shapeRule), myEmail: me.email ?? null, myPhone: me.phone ?? null };
    },
    'POST /api/reminders/rules': async ({ me, body }) => saveRule(me, body ?? {}),
    'POST /api/reminders/rules/delete': async ({ me, body }) => {
      needUser(me);
      await db.query('DELETE FROM reminder_rules WHERE id = $1 AND user_id = $2', [Number(body.id), me.id]);
      await audit(db, { userId: me.id, action: 'reminder_rule.delete', entity: 'reminder_rule', entityId: String(body.id) });
      return { ok: true };
    },
    /** "שלח לי עכשיו": ריצה מיידית של התראה (לבדיקה), גם כשאין תוצאות */
    'POST /api/reminders/rules/run': async ({ me, body }) => {
      needUser(me);
      const rule = (await db.query('SELECT * FROM reminder_rules WHERE id = $1 AND user_id = $2', [Number(body.id), me.id])).rows[0];
      if (!rule) throw fail(404, 'ההתראה לא נמצאה');
      const id = await runRule(rule, { force: true });
      await fireDue();
      return { ok: true, noticeId: id };
    },
    /** תצוגה מקדימה של דוח הבוקר, בלי לשלוח */
    'GET /api/reminders/morning/preview': async ({ me, url }) => {
      needUser(me);
      const rule = (await db.query("SELECT options FROM reminder_rules WHERE user_id = $1 AND kind = 'morning'", [me.id])).rows[0];
      let options = rule?.options ?? {};
      try { if (url.searchParams.get('options')) options = JSON.parse(url.searchParams.get('options')); } catch { /* ברירת המחדל */ }
      return { text: (await morningText(me, options)) ?? 'אין כרגע מה לדווח.' };
    },
  };

  function start() {
    const run = () => tick().catch(error => console.error('reminders', error.message));
    setTimeout(run, 15_000).unref?.();
    setInterval(run, 60_000).unref?.();
  }

  return { routes: routes2, start, tick, fireDue, runDueRules, runRule, itemsFor, alertsFor, save, done, setStatus, saveRule, morningText, staffList: () => staffList(db), notice };
}

