// הבוט בסמס (איבנט) ובוואטסאפ, בשני ערוצים: רבנים וצוות (src/bot-staff.mjs) ותלמידים (src/bot-students.mjs).
// כל הודעה נכנסת עוברת כאן את אותו מסלול, וכל שלב נרשם ביומן הבוט (bot_log) עם התוצאה והסיבה:
//   1. תשובה של איש צוות בקוד בן 3 ספרות לבקשה שנשלחה אליו (src/bot-requests.mjs) קודמת לכל דבר, גם כשהבוט כבוי.
//   2. מי השולח, לפי מספר הטלפון בלבד: איש צוות → ערוץ הצוות; תלמיד (והורה, אם הופעל) → ערוץ התלמידים; אחר → אין תשובה.
//   3. שערים: הערוץ פעיל, המספר לא חסום, לתלמיד יש גישה (src/bot-access.mjs), לא תגובת אימוג'י, שפה נתמכת, מגבלות קצב.
//   4. שעות שקט ושבת: לענות ולהוסיף משפט / לענות כשהשקט נגמר (תור השליחה) / לא לענות.
//   5. ניסוח (קריאה למודל), ומשלוח: לכולם אחרי עלייה לאוויר, לפני כן רק למספרי הבדיקה (לשאר: טיוטה במסך ההודעות).
// כל מה שאיש צוות צריך לשנות נמצא בהגדרות (src/bot-config.mjs, מסך "הבוט"), ולא בקוד.
import { audit, loadPrincipal, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { addDays, localDate, zonedTime } from './schedule.mjs';
import { intlPhone, formatPhone } from './phones.mjs';
import { recordFault } from './faults.mjs';
import { senderOf } from './evant-hook.mjs';
import { styleGuide, costOf } from './ai.mjs';
import { botRequests, codesIn, bareYesNo } from './bot-requests.mjs';
import { disabledFeatures } from './features.mjs';
import { restAt as realRestAt, nextAllowed as realNextAllowed } from './tracking-core.mjs';
import { botConfig, saveBotConfig } from './bot-config.mjs';
import { accessChecker, accessRoutes, SYSTEM } from './bot-access.mjs';
import { studentsChannel, isReaction, unsupportedScript, cleanReply } from './bot-students.mjs';
import { studentTurns } from './bot-student-turn.mjs';
import { staffChannel, staffToolMap } from './bot-staff.mjs';
import { runBotCommand } from './staff-tools/index.mjs';
import { defaultStaffGuide, STAFF_GUIDE_HINT } from './staff-guide.mjs';   // the staff channel's editable instructions
import { adminRoutes, greetingFor, phraseFor } from './staff-tools/admin.mjs';   // round 11 P7: greeting, phrases, phone blocks
import { botAudit } from './bot-audit.mjs';                                        // round 11 P7: daily audit and retention
import { botSchedules } from './bot-schedule.mjs';
import { matchStudents } from './filters.mjs';
import { staffMessaging } from './staff-messaging.mjs';   // round 11 P1/P2
import { evantSync } from './evant-sync.mjs';      // round 11 P3: student phones and the Evant contact
import { evantSelfReg } from './evant-selfreg.mjs';   // round 11 (bot-selfreg): self-registration in Evant → the student's card
import { inQuiet, BOT_MODELS, STUDENT_TOPICS, STAFF_TOPICS, LANGUAGES, ACCESS_MODES, QUIET_MODES, STUDENT_TEXTS, STAFF_TEXTS, PLACEHOLDERS, OUTCOME_LABEL, REASON_LABEL, CHANNEL_LABEL, BOT_EFFORTS } from '../public/bot-shared.mjs';
import { EXTRAS_EVERY } from '../public/bot-shared.mjs';

export { cleanReply };
const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const WHO_WORD = { student: 'התלמיד עצמו', father: 'אבי התלמיד', mother: 'אם התלמיד', parents: 'הורי התלמיד', staff: 'איש צוות', unknown: 'מספר לא מזוהה' };
const PARENTS = new Set(['father', 'mother', 'parents']);
/** תוצאות שבהן הבוט עבד בשביל השולח (נספרות במגבלה היומית, ומשמשות כזיכרון השיחה) */
const COUNTED = ['answered', 'draft', 'request', 'proposal', 'held'];
const CONVERSATION = [...COUNTED, 'greeting', 'decided', 'command'];
const hmOf = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/** הרגע הבא שבו השעה בניו יורק היא hm (סוף שעות השקט) */
function nextAt(hm, after) {
  const day = localDate(after);
  const t = zonedTime(day, hm);
  return t > after ? t : zonedTime(addDays(day, 1), hm);
}

/**
 * @param {{ db: any, cipher: any, ai: any, transports?: any, now?: () => Date, routes?: Record<string, Function>, whatsapp?: () => any, mail?: any, evant?: any, calendar?: { restAt: Function, nextAllowed: Function } }} deps
 */
export function smsBot({ db, cipher, ai, transports = {}, now = () => new Date(), routes: allRoutes = {}, whatsapp = () => null, mail = null, evant = null, calendar = null }) {
  // שבת ויום טוב (src/tracking-core.mjs). בבדיקות אפשר להחליף, כדי שהבדיקה לא תלויה ביום שבו היא רצה.
  const restAt = calendar?.restAt ?? realRestAt, nextAllowed = calendar?.nextAllowed ?? realNextAllowed;
  const config = () => botConfig(db);
  const requests = botRequests({ db, cipher, ai, transports, now, routes: allRoutes, whatsapp, mail, model: async () => (await config()).students.model, staffSettings: async () => (await config()).staff });
  const checker = accessChecker(db, { evant });
  const students = studentsChannel({ db, ai, now });
  const staff = staffChannel({ db, cipher, ai, mail, routes: allRoutes, requests, now, evant });
  // students' channel, one message after the gates: quotas, opening / encouragement, language, pause (src/bot-student-turn.mjs)
  const turns = studentTurns({ db, cipher, ai, students, encouragementFor: (...a) => encouragementFor(...a), now });

  // ===== מי השולח =====
  async function whoIs(phone) {
    const key = intlPhone(phone);
    if (!key) return { who: 'unknown', studentId: null, userId: null };
    const users = (await db.query('SELECT id, phone, extra_phones FROM users WHERE is_active AND deleted_at IS NULL')).rows;
    const u = users.find(r => intlPhone(r.phone) === key || (r.extra_phones ?? []).some(p => intlPhone(p) === key));
    // a user is "staff" for the bot only with the assistant (or as an approver who answers codes). A student registrar
    // (role registrar, the same phone as his student record) stays a student and keeps the students' channel.
    const principal = u ? await loadPrincipal(db, u.id).catch(() => null) : null;
    if (u && principal && (can(principal, 'ai.use') || can(principal, 'approvals.create'))) return { who: 'staff', studentId: null, userId: u.id };
    // a phone of more than one student (brothers sharing a phone): no answer, so one student never gets another's data
    const own = (await cacheStudents()).filter(s => intlPhone(s.phone) === key || intlPhone(s.phone_alt) === key);
    const ids = [...new Set(own.map(s => s.id))];
    if (ids.length > 1) return { who: 'ambiguous', studentId: null, userId: null };
    if (ids.length === 1) return { who: 'student', studentId: ids[0], userId: null };
    if (u) return { who: 'no-assistant', studentId: null, userId: u.id };
    return senderOf(db, key);
  }
  const studentRow = async id => (await cacheStudents()).find(s => s.id === id) ?? null;
  const cacheStudents = async () => (await import('./staff.mjs')).studentsInScope(db, SYSTEM);

  /**
   * round 11 P0: a bare "כן" / "לא" without a code (the old bot's isYes_ / isNo_ words). It decides only when this person has exactly one
   * open assistant proposal, its question really reached him, and it is still the bot's last word to him (no later answer in the
   * conversation). Otherwise null: the text goes on to the assistant like any message (codes always work). In the simulator: described only.
   */
  async function bareYes({ userId, phone, text, via, sim = false }) {
    const word = bareYesNo(text);
    if (!word || !userId) return null;
    const last = (await db.query("SELECT outcome, at FROM bot_log WHERE phone = $1 AND channel = 'staff' AND via <> 'sim' AND outcome = ANY($2::text[]) ORDER BY id DESC LIMIT 1", [phone, CONVERSATION])).rows[0];
    if (!last || last.outcome !== 'proposal') return null;
    // a new proposal closes the older ones (createAssistant supersede), so what is open now came with that last answer
    const open = (await requests.openAssistant(userId)).filter(r => Object.values(r.deliveries?.[userId] ?? {}).includes('sent') && new Date(r.created_at) <= new Date(last.at));
    if (!open.length) return null;
    if (open.length > 1) return { reply: `יש ${open.length} הצעות פתוחות (${open.map(r => r.code).join(', ')}). נא להשיב עם הקוד של ההצעה.`, status: 'ambiguous', handled: false };
    const row = open[0];
    if (sim) return { reply: `(סימולציה: לא בוצע דבר) "${text}" היה ${word === 'yes' ? 'מאשר' : 'מבטל'} את ההצעה ${row.code}: ${row.summary}`, status: 'simulation' };
    return requests.decide(row, userId, { via, approve: word === 'yes' });
  }

  // ===== יומן =====
  async function logRow(r) {
    const row = (await db.query(`INSERT INTO bot_log (channel, via, phone, who, student_id, user_id, in_enc, out_enc, outcome, reason, model, cost, ms, sms_id, kind, followup, ai, lang)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [r.channel ?? 'none', r.via, r.phone ?? null, r.who ?? null, r.studentId ?? null, r.userId ?? null, r.text ? cipher.encrypt(String(r.text).slice(0, 4000)) : null,
      r.reply ? cipher.encrypt(String(r.reply).slice(0, 4000)) : null, r.outcome, r.reason ?? null, r.model ?? null, r.cost ?? null, r.ms ?? null, r.smsId ?? null,
      r.kind ?? null, typeof r.followup === 'boolean' ? r.followup : null, r.ai === true, r.lang ?? null])).rows[0];
    return Number(row.id);
  }

  /** השיחה הקודמת עם אותו מספר באותו ערוץ (בתוך זמן השיחה): השאלות והתשובות */
  async function historyFor(phone, channel, minutes, studentId = null) {
    const since = new Date(now().getTime() - minutes * 60_000);
    // also by student: a parent of two sons must never get one son's earlier answers in a question about the other
    const rows = (await db.query(`SELECT in_enc, out_enc, outcome FROM bot_log WHERE phone = $1 AND channel = $2 AND via <> 'sim' AND at > $3 AND outcome = ANY($4::text[])
      AND student_id IS NOT DISTINCT FROM $5 ORDER BY id DESC LIMIT 6`, [phone, channel, since, CONVERSATION, studentId])).rows.reverse();
    return rows.flatMap(r => [{ role: 'user', content: String(cipher.decrypt(r.in_enc) ?? '').slice(0, 1500) || '(הודעה)' }, { role: 'assistant', content: String(r.out_enc ? cipher.decrypt(r.out_enc) ?? '' : '').slice(0, 1500) || '(לא נענה)' }]);
  }

  /** מגבלות קצב: כמה הודעות בדקה האחרונה, וכמה פניות היום (רק הודעות אמיתיות, לא סימולציה) */
  async function limits(phone, channel, ch) {
    const t = now();
    const minute = new Date(t.getTime() - 60_000);
    const dayStart = zonedTime(localDate(t), '00:00');
    const r = (await db.query(`SELECT count(*) FILTER (WHERE at > $3)::int AS burst, count(*) FILTER (WHERE at > $3 AND reason = 'burst-notice')::int AS burst_notice,
        count(*) FILTER (WHERE at >= $4 AND outcome = ANY($5::text[]))::int AS day, count(*) FILTER (WHERE at >= $4 AND reason = 'limit-notice')::int AS day_notice
      FROM bot_log WHERE phone = $1 AND channel = $2 AND via <> 'sim' AND at > $6`, [phone, channel, minute, dayStart, COUNTED, new Date(Math.min(minute.getTime(), dayStart.getTime()))])).rows[0];
    if (r.burst >= ch.limits.burst) return { limited: true, notice: !r.burst_notice, reason: r.burst_notice ? 'burst' : 'burst-notice', text: ch.texts.burst };
    if (ch.limits.perDay && r.day >= ch.limits.perDay) return { limited: true, notice: !r.day_notice, reason: r.day_notice ? 'limit' : 'limit-notice', text: ch.texts.limit };
    return { limited: false };
  }

  /** שבת ושעות שקט: hold = לשלוח ברגע הזה; silent = לא לענות; note = לענות ולהוסיף את משפט הלילה */
  function timing(ch) {
    const t = now();
    if (restAt(t)) {
      if (ch.shabbat === 'silent') return { silent: true, reason: 'shabbat' };
      if (ch.shabbat === 'hold') return { hold: nextAllowed(t), reason: 'shabbat' };
    }
    if (inQuiet(ch.quiet, hmOf(t))) {
      if (ch.quiet.mode === 'silent') return { silent: true, reason: 'quiet' };
      if (ch.quiet.mode === 'hold') { const end = nextAt(ch.quiet.to, t); return { hold: restAt(end) ? nextAllowed(end) : end, reason: 'quiet' }; }
      return { note: true };
    }
    return {};
  }

  /** האם בתחילת שיחה (אין תשובה קודמת בזמן השיחה) */
  async function firstInSession(phone, channel, minutes) {
    const since = new Date(now().getTime() - minutes * 60_000);
    return !(await db.query("SELECT 1 FROM bot_log WHERE phone = $1 AND channel = $2 AND via <> 'sim' AND at > $3 AND outcome = ANY($4::text[]) LIMIT 1", [phone, channel, since, [...COUNTED, 'greeting']])).rows.length;
  }

  /**
   * the encouragement sentences for this student: the list in its order of priority (cfg.students.encourage.rules); each applies by
   * the attendance percentage since the year start (one percentage, as in the portal) and its own filter. pick 'first' = only the first that applies
   * (the old bot), 'all' = every one that applies, in order. Returns a list of texts (empty = none).
   */
  async function encouragementFor(cfg, student, overall) {
    const e = cfg.students.encourage;
    if (!e.enabled || !overall || !e.rules?.length) return [];
    const matched = new Map();
    const inFilter = async f => { const key = JSON.stringify(f); if (!matched.has(key)) matched.set(key, await matchStudents(db, SYSTEM, f).catch(() => null)); return !!matched.get(key)?.has(student.id); };
    if (e.filter && !(await inFilter(e.filter))) return [];
    // calc-line round: the one percentage (as in the portal). A sentence saved with basis "with" (approvals as presence) reads it too.
    const v = Math.round(overall.actual * 100);
    const out = [];
    for (const r of e.rules) {
      if (!r.enabled) continue;
      if (r.when === 'below' && !(v < r.percent)) continue;
      if (r.when === 'above' && !(v > r.percent)) continue;
      if (r.filter && !(await inFilter(r.filter))) continue;
      out.push(r.text);
      if (e.pick !== 'all') break;
    }
    return out;
  }

  async function deliver({ via, phone, text, code = null }) {
    if (via === 'whatsapp') return requests.waSend(phone, text, { code });
    if (!transports.sms) throw fail(503, 'שליחת SMS לא הוגדרה');
    return transports.sms(phone, text);
  }

  // ===== round 11 P5: long staff answers in numbered parts [i/N], and the conversation's memory (src/staff-reports.mjs) =====
  /** what this staff conversation remembers (bot_log.ctx.memory): the newest students and the newest list, within staff.reports.contextMinutes */
  async function reportMemory(phone, sim, cfg) {
    if (sim && !(sim.history ?? []).length) return null;
    const since = new Date(now().getTime() - cfg.staff.reports.contextMinutes * 60_000);
    const newest = async field => (await db.query(`SELECT ctx->'memory'->'${field}' AS v FROM bot_log WHERE phone = $1 AND channel = 'staff' AND ${sim ? "via = 'sim'" : "via <> 'sim'"} AND at > $2
      AND ctx->'memory'->'${field}' IS NOT NULL ORDER BY id DESC LIMIT 1`, [phone, since])).rows[0]?.v ?? null;
    const [students, list] = [await newest('students'), await newest('list')];
    return students || list ? { ...(students ? { students } : {}), ...(list ? { list } : {}) } : null;
  }
  /** the parts a fixed command ("המשך" / "שלח שוב חלק N") wants sent, from its result */
  const partsOfCommand = c => (Array.isArray(c.parts) && c.parts.length > 1 ? { parts: c.parts, partsSend: c.partsSend, partsOf: c.partsOf, partsStatus: c.partsStatus } : {});
  /**
   * Sends the parts of a long answer one by one: all of them (up to staff.reports.partsAtOnce; the rest on "המשך"), or those a command asked for.
   * A part that fails stops the rest; its state is "unknown" and it is never re-sent by itself (the old bot's rule). Simulator / draft / held
   * like a one-part answer; held parts wait in the queue in order.
   */
  async function sendParts(r, { via, phone, live, sim, hold }) {
    const atOnce = (await config()).staff.reports.partsAtOnce;
    const index = Array.isArray(r.partsSend) ? r.partsSend : r.parts.map((_, i) => i).slice(0, atOnce);
    const status = Array.isArray(r.partsStatus) && r.partsStatus.length === r.parts.length ? [...r.partsStatus] : r.parts.map(() => 'pending');
    const joined = index.map(i => r.parts[i]).join('\n\n');
    if (sim) return { ...r, reply: joined, sent: live ? (hold ? 'held' : 'would-send') : 'draft', partsStatus: status };
    if (!live) return { ...r, reply: joined, outcome: r.outcome === 'answered' ? 'draft' : r.outcome, sent: 'draft', partsStatus: status };
    if (hold) { for (const i of index) status[i] = 'queued'; return { ...r, reply: joined, outcome: r.outcome === 'answered' ? 'held' : r.outcome, sent: 'held', hold, queueParts: index.map(i => r.parts[i]), partsStatus: status }; }
    const done = [];
    for (const i of index) {
      try { await deliver({ via, phone, text: r.parts[i] }); status[i] = 'sent'; done.push(i); }
      catch (error) {
        status[i] = 'unknown';
        recordFault(db, { kind: 'bot', severity: 'error', summary: 'חלק מתשובה ארוכה של הבוט לא נשלח.', details: { part: i + 1, of: r.parts.length, error: String(error.message).slice(0, 200) } }).catch(() => {});
        break;
      }
    }
    const failed = done.length < index.length;
    return { ...r, reply: (done.length ? done : index).map(i => r.parts[i]).join('\n\n'), partsStatus: status, sent: done.length ? 'now' : 'failed',
      ...(failed ? { reason: 'send-failed', ...(done.length ? {} : { outcome: 'error' }) } : {}) };
  }
  /** after the log row: the parts (encrypted) and their state, and the memory, on the row; "המשך" updates the state on the answer's row */
  async function keepReport(logId, r, sent) {
    if (r.partsOf && sent.partsStatus) {
      await db.query("UPDATE bot_log SET ctx = jsonb_set(COALESCE(ctx, '{}'::jsonb), '{parts}', $2::jsonb) WHERE id = $1", [r.partsOf, JSON.stringify({ total: r.parts.length, status: sent.partsStatus })]);
      return;
    }
    const parts = r.parts?.length > 1 ? { total: r.parts.length, status: sent.partsStatus ?? r.parts.map(() => 'pending') } : null;
    if (!parts && !r.memory) return;
    await db.query('UPDATE bot_log SET ctx = $2::jsonb, parts_enc = $3 WHERE id = $1', [logId, JSON.stringify({ ...(r.memory ? { memory: r.memory } : {}), ...(parts ? { parts } : {}) }), parts ? cipher.encrypt(JSON.stringify(r.parts)) : null]);
  }
  // ===== end P5 =====

  /**
   * הלב: הודעה אחת, מכל ערוץ. sim = סימולציה מהמסך: אותו מסלול בדיוק, בלי שליחה, בלי לספור במגבלות, ועם ההיסטוריה שהמסך שלח.
   * @returns {Promise<{ channel: string, outcome: string, reason?: string, reply: string, sent?: string, who: string, studentId?: string, userId?: string, cost: number, model?: string, ms: number, logId?: number, request?: any, proposals?: any[] }>}
   */
  async function handle({ via, phone: rawPhone, text: rawText, smsId = null, at = null, sim = null, replay = false }) {
    const t0 = Date.now();
    const phone = intlPhone(rawPhone);
    const text = String(rawText ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 4000);
    const cfg = await config();
    const sender = await whoIs(phone);
    const base = { via: sim ? 'sim' : via, phone, who: sender.who, studentId: sender.studentId, userId: sender.userId, text, smsId };
    const finish = async (r) => {
      const out = { channel: 'none', reply: '', cost: 0, ...r, who: sender.who, studentId: sender.studentId, userId: sender.userId, ms: Date.now() - t0 };
      out.logId = await logRow({ ...base, ...out });
      return out;
    };
    if (!phone || !text) return finish({ outcome: 'ignored', reason: 'empty' });

    if (cfg.blockedPhones.includes(phone)) return finish({ channel: sender.who === 'staff' ? 'staff' : 'none', outcome: 'blocked', reason: 'phone' });

    // 1. תשובה של איש צוות בקוד (גם כשהבוט כבוי): אישור, ביטול או תיקון של בקשה שנשלחה אליו.
    // בסימולציה קוד לעולם לא מבוצע (גם לא בשמך): רק מוצג מה היה קורה, כדי ששום כלי "קריאה" לא יאשר פעולה במקום האדם.
    let staffText = text;
    if (sender.who === 'staff' && sim) {
      const codes = codesIn(text);
      const open = codes.length ? (await db.query("SELECT code, summary FROM bot_requests WHERE status = 'open' AND expires_at > $1 AND $2 = ANY(recipients) AND code = ANY($3::text[]) ORDER BY id DESC LIMIT 1", [now(), sender.userId, codes])).rows[0] : null;
      if (open) return finish({ channel: 'staff', outcome: 'decided', reason: 'simulation', reply: `(סימולציה: לא בוצע דבר) תשובה עם ${open.code} הייתה מאשרת, מבטלת או מתקנת את: ${open.summary}` });
      const y = cfg.staff.yesConfirms && !codes.length ? await bareYes({ userId: sender.userId, phone, text, via, sim: true }) : null;
      if (y) return finish({ channel: 'staff', outcome: 'decided', reason: 'simulation', reply: y.reply });
    }
    if (sender.who === 'staff' && !sim) {
      const assistantOk = cfg.staff.enabled && cfg.staff.users[sender.userId]?.enabled !== false && !!ai?.configured;
      let d = await requests.handleReply({ userId: sender.userId, via, text, allowPassthrough: assistantOk });
      // round 11 P0: a bare "כן" / "לא" (the old bot's words) decides this person's one open assistant proposal (setting staff.yesConfirms)
      if (!d && cfg.staff.yesConfirms) d = await bareYes({ userId: sender.userId, phone, text, via });
      if (d?.passthrough) staffText = `תיקון להצעה הקודמת ("${d.previous}"): ${d.text}`;
      else if (d) {
        // round 11 P7: after a completed action, the old bot's closing phrase (setting admin.phrases, off by default)
        const closing = d.status === 'done' && d.reply && d.reply.length <= 700 ? await phraseFor(db, cfg, phone, 'complete').catch(() => '') : '';
        const r = { channel: 'staff', outcome: 'decided', reason: d.status, reply: closing ? `${d.reply}\n${closing}` : d.reply, cost: 0 };
        if (!sim && r.reply && phone) { try { await deliver({ via, phone, text: r.reply, code: d.proposed ? d.code : null }); r.sent = 'now'; } catch (error) { r.reason = 'send-failed'; recordFault(db, { kind: 'bot', severity: 'warn', summary: 'תשובת הבוט לאיש צוות לא נשלחה.', details: { error: String(error.message).slice(0, 200) } }).catch(() => {}); } }
        return finish(r);
      }
    }

    // 2. הערוץ
    const channel = sender.who === 'staff' ? 'staff' : sender.who === 'student' || (PARENTS.has(sender.who) && cfg.students.parents) ? 'students' : null;
    if (!channel) return finish({ outcome: 'outsider', reason: PARENTS.has(sender.who) ? 'parents-off' : sender.who === 'ambiguous' ? 'shared-phone' : sender.who === 'no-assistant' ? 'no-assistant' : 'unknown' });
    const ch = cfg[channel];
    if (!ch.enabled) return finish({ channel, outcome: 'closed', reason: 'channel-off' });
    let student = null, me = null;
    if (channel === 'students') {
      student = await studentRow(sender.studentId);
      const a = await checker.check(cfg, student, { phone, via: sim ? 'sim' : via });
      if (!a.allowed) return finish({ channel, outcome: a.why === 'blocked' ? 'blocked' : 'outsider', reason: a.why });
    } else {
      if (cfg.staff.users[sender.userId]?.enabled === false) return finish({ channel, outcome: 'blocked', reason: 'staff-off' });
      me = await loadPrincipal(db, sender.userId).catch(() => null);
      if (!me) return finish({ channel, outcome: 'outsider', reason: 'no-user' });
    }

    // 3. תגובות אימוג'י ושפות שאינן נתמכות: בלי תשובה
    if (isReaction(text)) return finish({ channel, outcome: 'reaction' });
    if (unsupportedScript(text)) return finish({ channel, outcome: 'language' });
    // students' channel paused ("answer later"): kept in the log and answered when switched back (src/bot-student-turn.mjs)
    if (channel === 'students' && ch.paused && !sim) return finish({ channel, outcome: 'paused' });

    // 4. מגבלות קצב (לא בסימולציה)
    const live = ch.live || cfg.testPhones.includes(phone);
    const send = async (r, { hold = null, code = null } = {}) => {
      // מה עושים בתשובה: סימולציה (כלום), באוויר (עכשיו או בתור), או טיוטה
      if (!r.reply) return r;
      if (sim) return { ...r, sent: live ? (hold ? 'held' : 'would-send') : 'draft' };
      if (!live) return { ...r, outcome: r.outcome === 'answered' ? 'draft' : r.outcome, sent: 'draft' };
      if (hold) return { ...r, outcome: r.outcome === 'answered' ? 'held' : r.outcome, sent: 'held', hold };
      try { await deliver({ via, phone, text: r.reply, code }); return { ...r, sent: 'now' }; }
      catch (error) {
        recordFault(db, { kind: 'bot', severity: 'error', summary: 'תשובת הבוט לא נשלחה.', details: { channel, via, error: String(error.message).slice(0, 200) } }).catch(() => {});
        return { ...r, outcome: 'error', reason: 'send-failed', sent: 'failed' };
      }
    };
    // 5. שבת ושעות שקט (לפני המגבלות, כדי שגם הודעת "מגבלה" לא תצא בשבת או בשקט)
    const when = timing(ch);
    if (when.silent) return finish({ channel, outcome: 'quiet', reason: when.reason });
    if (!sim && !replay) {
      const l = await limits(phone, channel, ch);
      if (l.limited) {
        const r = await send({ channel, outcome: 'limited', reason: l.reason, reply: l.notice ? l.text : '' }, { hold: when.hold ?? null });
        const out = await finish(r);
        if (r.sent === 'held') await enqueue({ kind: 'reply', channel, via, phone, studentId: sender.studentId, userId: sender.userId, text: r.reply, sendAfter: r.hold, logId: out.logId });
        return out;
      }
    }

    // 6. ניסוח
    const history = sim ? (sim.history ?? []) : await historyFor(phone, channel, ch.session, channel === 'students' ? sender.studentId : null);
    const first = sim ? !(sim.history ?? []).length : await firstInSession(phone, channel, ch.session);
    const style = await styleGuide(db).catch(() => '');
    let result;
    try {
      // 5b. round 11 P0: fixed text commands of the work packages (src/staff-tools/index.mjs), before the model: no model call, not counted
      const command = await runBotCommand(channel, text, { db, cipher, me, student, phone, via: sim ? 'sim' : via, sim: !!sim, cfg, now, requests, routes: allRoutes, evant, history });
      if (command) result = { channel, outcome: command.outcome ?? 'command', reason: command.reason ?? command.id, reply: command.reply, cost: 0, ...partsOfCommand(command), ...(command.proposals?.length ? { proposals: command.proposals } : {}) };
      else if (channel === 'students') {
        result = await turns.turn({ cfg, student, text, phone, sender, via, at, history, first, when, sim, style, live });
      } else {
        if (!ai?.configured) throw fail(503, 'עוזר ה־AI לא מחובר');
        const r = await staff.answer({ me, phone, text: staffText, history, cfg, style, channel: sim ? 'test' : via, previewOnly: !!sim, memory: await reportMemory(phone, sim, cfg) });
        if (r.ignored) result = { channel, outcome: 'ignored', model: r.model, cost: r.cost };
        else {
          // round 11 P7: the greeting's words and form (admin.greetStyle: "הרב" and surname, as the old bot) and the old bot's phrase before a proposal
          const greet = first && ch.greet ? greetingFor(cfg, me, now()) : '';
          const intro = r.proposals.length ? await phraseFor(db, cfg, phone, 'preview').catch(() => '') : '';
          const head = `${greet}${intro ? `${intro}\n` : ''}`;
          result = { channel, outcome: r.proposals.length ? 'proposal' : 'answered', reply: `${head}${r.reply}`, model: r.model, cost: r.cost, proposals: r.proposals.map(p => ({ id: p.id == null ? null : Number(p.id), code: p.code, preview: !!p.preview })), tools: r.tools,
            ...(r.parts ? { parts: [`${head}${r.parts[0]}`, ...r.parts.slice(1)] } : {}), ...(r.memory ? { memory: r.memory } : {}) };   // round 11 P5
        }
      }
    } catch (error) {
      console.error('bot answer failed', error.message);
      recordFault(db, { kind: 'bot', severity: 'error', summary: `הבוט לא הצליח לנסח תשובה (${CHANNEL_LABEL[channel]}).`, details: { error: String(error.message).slice(0, 200) } }).catch(() => {});
      result = { channel, outcome: 'error', reason: String(error.message).slice(0, 120), reply: ch.texts.failure, ai: error.aiCalled === true };
    }
    // round 11 P5: a long answer (or "המשך") goes out in numbered parts
    const sent = result.parts?.length > 1 ? await sendParts(result, { via, phone, live, sim: !!sim, hold: when.hold ?? null })
      : await send(result, { hold: when.hold ?? null, code: result.proposals?.length === 1 && !result.proposals[0].preview ? result.proposals[0].code : null });
    // the question reached him now: only such a proposal can later be confirmed with a bare "כן"
    if (sent.sent === 'now' && result.proposals?.length) await requests.markDelivered(result.proposals.filter(p => !p.preview).map(p => p.id), sender.userId, via).catch(() => {});
    const out = await finish(sent);
    await keepReport(out.logId, result, sent).catch(error => console.error('bot report memory', error.message));   // round 11 P5
    if (sent.sent === 'held') for (const text of sent.queueParts ?? [sent.reply]) await enqueue({ kind: 'reply', channel, via, phone, studentId: sender.studentId, userId: sender.userId, text, sendAfter: sent.hold, logId: out.logId });
    return out;
  }

  // ===== תור השליחה =====
  async function enqueue({ kind, channel, via = 'sms', phone, studentId = null, userId = null, text, sendAfter = now(), scheduleId = null, runId = null, logId = null, status = 'waiting' }) {
    return Number((await db.query(`INSERT INTO bot_outbox (kind, channel, via, phone, student_id, user_id, text_enc, send_after, status, schedule_id, run_id, log_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [kind, channel, via, phone, studentId, userId, cipher.encrypt(text), sendAfter, status, scheduleId, runId, logId])).rows[0].id);
  }
  let flushing = false;
  /** שולח את מה שהגיע זמנו. כל שורה נתפסת (sending) לפני השליחה, ולא נשלחת שוב גם אם השליחה נכשלה באמצע. */
  async function flushOutbox() {
    if (flushing) return 0;
    flushing = true;
    let sent = 0;
    try {
      const t = now();
      if (restAt(t)) return 0;
      // SKIP LOCKED + status in the outer WHERE: two servers never take the same rows
      const due = (await db.query(`UPDATE bot_outbox SET status = 'sending' WHERE status = 'waiting' AND id IN (SELECT id FROM bot_outbox WHERE status = 'waiting' AND send_after <= $1 ORDER BY send_after, id LIMIT 100 FOR UPDATE SKIP LOCKED) RETURNING *`, [t])).rows;
      const cfg = due.length ? await config() : null;
      const paused = due.length ? (await disabledFeatures(db)).includes('bot_schedules') : false;
      for (const row of due) {
        // checked again at the moment of sending: blocked since, channel switched off or taken off the air, automatic messages paused or the message deleted
        const why = await stillAllowed(row, cfg, paused);
        if (why) { await db.query("UPDATE bot_outbox SET status = 'cancelled', error = $2 WHERE id = $1", [row.id, why]); continue; }
        try {
          await deliver({ via: row.via, phone: row.phone, text: String(cipher.decrypt(row.text_enc) ?? '') });
          await db.query("UPDATE bot_outbox SET status = 'sent', sent_at = now() WHERE id = $1", [row.id]);
          if (row.log_id) {
            await db.query("UPDATE bot_log SET outcome = 'answered', reason = 'after-hold' WHERE id = $1 AND outcome = 'held'", [row.log_id]);
            await db.query("UPDATE sms_incoming SET draft_state = 'sent' WHERE id = (SELECT sms_id FROM bot_log WHERE id = $1)", [row.log_id]);
          }
          sent++;
        } catch (error) {
          await db.query("UPDATE bot_outbox SET status = 'failed', error = $2 WHERE id = $1", [row.id, String(error.message).slice(0, 300)]);
          recordFault(db, { kind: 'bot', severity: 'warn', summary: row.kind === 'schedule' ? 'הודעה אוטומטית של הבוט לא נשלחה.' : 'תשובה ממתינה של הבוט לא נשלחה.', details: { id: Number(row.id), error: String(error.message).slice(0, 200) } }).catch(() => {});
        }
      }
    } finally { flushing = false; }
    return sent;
  }

  /** null = still fine to send; otherwise why not */
  async function stillAllowed(row, cfg, paused) {
    const ch = cfg[row.channel];
    if (!ch) return 'channel';
    if (cfg.blockedPhones.includes(row.phone)) return 'phone';
    if (!(ch.live || cfg.testPhones.includes(row.phone))) return 'not-live';
    if (row.kind === 'reply' && !ch.enabled) return 'channel-off';
    if (row.kind === 'schedule') {
      if (paused) return 'paused';
      const sch = (await db.query('SELECT enabled, deleted_at FROM bot_schedules WHERE id = $1', [row.schedule_id])).rows[0];
      if (!sch || sch.deleted_at) return 'deleted';
    }
    if (row.student_id) {
      const a = await checker.check(cfg, await studentRow(row.student_id), row.kind === 'reply' ? { phone: row.phone, via: row.via } : {});
      if (a.why === 'blocked' || a.why === 'status' || (row.kind === 'reply' && !a.allowed)) return a.why ?? 'no-access';
    }
    if (row.user_id && row.channel === 'staff' && cfg.staff.users[row.user_id]?.enabled === false) return 'staff-off';
    return null;
  }

  // ===== round 11 P3: student phones from the staff channel, with the Evant contact and its groups (src/evant-sync.mjs) =====
  // the job's routes run with the same Evant client as the bot; a changed phone or contact clears the access caches ('unique' mode)
  const phones = evantSync({ db, cipher, evant, now, config, onChange: () => checker.reset({ evant: true }) });
  // round 11 (bot-selfreg): numbers that register in Evant by themselves (a watched group) go to the student's card (src/evant-selfreg.mjs)
  const selfreg = evantSelfReg({ db, cipher, evant, transports, ai, costOf, now, config, onChange: () => checker.reset({ evant: true }) });   // ai: the fallback match

  const schedules = botSchedules({ db, cipher, now, config, checker, enqueue, flush: flushOutbox, calendar: { restAt, nextAllowed } });
  // ===== round 11 P1/P2: messages from the staff channel (Evant groups, one phone) and personal schedules (src/staff-messaging.mjs) =====
  // (a personal schedule goes into the system's queue, src/send-queue.mjs, which runs on its own every 15 seconds)
  const messaging = staffMessaging({ db, evant, transports, now, config, routes: allRoutes });
  // round 11 P7: the daily audit with its report to the managers, and the retention of the bot's stored texts (src/bot-audit.mjs)
  const daily = botAudit({ db, cipher, ai, transports, now, config, evant, waSend: requests.waSend, whatsapp, calendar: { restAt, nextAllowed } });

  // ===== חיבור להודעות נכנסות =====
  /** סמס מאיבנט (אחרי רשימת נוכחות בהודעה, שמטופלת קודם בשרת). מעדכן גם את הטיוטה שליד ההודעה במסך ההודעות. */
  /** the draft next to the SMS in the messages screen */
  async function draftFor(row, r) {
    if (['closed', 'outsider', 'paused'].includes(r.outcome)) return;
    const state = r.sent === 'now' ? 'sent' : r.reply && ['draft', 'held'].includes(r.sent) ? 'ready' : r.reply && r.sent === 'failed' ? 'failed' : 'dismissed';
    await db.query('UPDATE sms_incoming SET draft_enc = $2, draft_state = $3, draft_at = now(), draft_meta = $4 WHERE id = $1', [row.id, r.reply ? cipher.encrypt(r.reply) : null, state,
      JSON.stringify({ model: r.model ?? null, cost: r.cost ?? 0, who: r.who, channel: r.channel, outcome: r.outcome, auto: state === 'sent', ...(r.request?.id ? { request: r.request.id } : {}), ...(r.outcome === 'decided' ? { decided: true } : {}), ...(r.sent === 'held' ? { held: true } : {}) })]);
  }
  /** students' channel back from a pause: answer what waited (src/bot-student-turn.mjs) */
  const resumePaused = async () => turns.resumePaused(await config(), handle, draftFor);
  async function onIncoming(row) {
    try {
      const r = await handle({ via: 'sms', phone: row.phone, text: row.text, smsId: row.id, at: row.at });
      await draftFor(row, r);
    } catch (error) {
      console.error('bot sms failed', error.message);
      recordFault(db, { kind: 'bot', severity: 'error', summary: 'הבוט לא הצליח לטפל בהודעה נכנסת.', details: { error: String(error.message).slice(0, 200), id: row.id } }).catch(() => {});
    }
  }
  async function onWhatsApp(m) {
    if (m?.kind !== 'text' || !String(m.text ?? '').trim()) return;
    try { await handle({ via: 'whatsapp', phone: m.phone, text: m.text, at: m.at }); }
    catch (error) {
      console.error('bot whatsapp failed', error.message);
      recordFault(db, { kind: 'bot', severity: 'error', summary: 'הבוט לא הצליח לטפל בהודעת וואטסאפ נכנסת.', details: { error: String(error.message).slice(0, 200) } }).catch(() => {});
    }
  }

  // ===== נתיבים =====
  async function staffUsers(cfg) {
    const rows = (await db.query('SELECT id, display_name, role, phone FROM users WHERE is_active AND deleted_at IS NULL AND phone IS NOT NULL ORDER BY display_name')).rows;
    const out = [];
    for (const u of rows) {
      const p = await loadPrincipal(db, u.id).catch(() => null);
      if (!p || !(can(p, 'ai.use') || can(p, 'approvals.create'))) continue;   // e.g. a student registrar: the bot treats him as a student
      out.push({ id: u.id, name: u.display_name, role: u.role, phone: formatPhone(u.phone), enabled: cfg.staff.users[u.id]?.enabled !== false,
        can: p ? { approvals: can(p, 'approvals.create'), fixes: can(p, 'attendance.fix_past'), notes: can(p, 'notes.add'), messages: can(p, 'messages.send'), students: can(p, 'students.view_full') } : {} });
    }
    return out;
  }
  async function simulateAs(me, body) {
    let phone = intlPhone(body.phone);
    if (!phone && body.studentId) {
      const s = (await db.query('SELECT phone, phone_alt FROM students WHERE id = $1', [String(body.studentId)])).rows[0];
      phone = intlPhone(s?.phone) ?? intlPhone(s?.phone_alt);
      if (!phone) throw fail(400, 'לתלמיד הזה אין מספר טלפון במערכת');
    }
    if (!phone && body.userId) {
      phone = intlPhone((await db.query('SELECT phone FROM users WHERE id = $1', [String(body.userId)])).rows[0]?.phone);
      if (!phone) throw fail(400, 'לאיש הצוות הזה אין מספר טלפון בכרטיס המשתמש');
    }
    if (!phone) throw fail(400, 'מספר לא תקין');
    // in another staff member's name the assistant's tools run with his permissions: only for whoever may manage users anyway
    const as = await whoIs(phone);
    if (as.who === 'staff' && as.userId !== me.id && !can(me, 'users.manage')) throw fail(403, 'סימולציה בשם איש צוות אחר: רק למי שמנהל משתמשים');
    const text = String(body.text ?? '').trim();
    if (!text) throw fail(400, 'ההודעה ריקה');
    const history = (Array.isArray(body.history) ? body.history : []).slice(-6).flatMap(h => [{ role: 'user', content: String(h.q ?? '').slice(0, 1500) }, { role: 'assistant', content: String(h.a ?? '').slice(0, 1500) || '(לא נענה)' }]);
    const r = await handle({ via: 'sms', phone, text, sim: { me, history } });
    const st = r.studentId ? await studentRow(r.studentId) : null;
    return { ...r, reason: r.outcome === 'decided' ? null : REASON_LABEL[r.reason] ?? r.reason, phone: formatPhone(phone), whoLabel: WHO_WORD[r.who] ?? WHO_WORD.unknown, outcomeLabel: OUTCOME_LABEL[r.outcome] ?? r.outcome, channelLabel: CHANNEL_LABEL[r.channel] ?? 'מחוץ לבוט',
      student: st ? displayNames([st]).get(st.id) : null };
  }

  const routes = {
    'GET /api/bot/config': async ({ me }) => {
      need(me, 'settings.manage');
      const cfg = await config();
      return { config: cfg, aiReady: !!ai?.configured, aiDemo: !!ai?.demo, canSend: !!transports.sms, whatsapp: !!whatsapp?.(), evantGroups: !!evant?.groupMembers, staffUsers: await staffUsers(cfg),
        options: { models: BOT_MODELS, efforts: BOT_EFFORTS, studentTopics: STUDENT_TOPICS, staffTopics: STAFF_TOPICS, languages: LANGUAGES, accessModes: ACCESS_MODES, quietModes: QUIET_MODES, studentTexts: STUDENT_TEXTS, staffTexts: STAFF_TEXTS, placeholders: PLACEHOLDERS, outcomes: OUTCOME_LABEL, staffTools: staffToolMap(), extrasEvery: EXTRAS_EVERY, staffGuideDefault: defaultStaffGuide(), staffGuideHint: STAFF_GUIDE_HINT } };
    },
    'POST /api/bot/config': async ({ me, body }) => {
      need(me, 'settings.manage');
      const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
      const next = await saveBotConfig(db, me, patch, { confirmLive: body.confirmLive === true });
      checker.reset();
      if (!next.students.paused) resumePaused().catch(error => console.error('bot resume', error.message));
      return { ok: true, config: next };
    },
    /** תמונת מצב: לכל ערוץ, מה קרה היום ובשבוע, כמה עלה, מה ממתין */
    'GET /api/bot/overview': async ({ me }) => {
      need(me, 'settings.manage');
      const cfg = await config();
      const t = now();
      const dayStart = zonedTime(localDate(t), '00:00');
      const week = new Date(t.getTime() - 7 * 86_400_000);
      const rows = (await db.query(`SELECT channel, outcome, count(*) FILTER (WHERE at >= $1)::int AS today, count(*)::int AS week, COALESCE(sum(cost) FILTER (WHERE at >= $1), 0)::float AS cost_today, COALESCE(sum(cost), 0)::float AS cost_week
        FROM bot_log WHERE at >= $2 AND via <> 'sim' GROUP BY channel, outcome`, [dayStart, week])).rows;
      const month = (await db.query("SELECT COALESCE(sum(cost), 0)::float AS cost FROM bot_log WHERE at >= date_trunc('month', now())")).rows[0].cost;
      const waiting = (await db.query("SELECT kind, count(*)::int AS n FROM bot_outbox WHERE status = 'waiting' GROUP BY kind")).rows;
      // round 22: the staff's proposals that wait for a code (a student's old request is not counted; it is closed, src/bot-requests.mjs)
      const open = (await db.query("SELECT count(*)::int AS n FROM bot_requests WHERE status = 'open' AND origin = 'staff' AND expires_at > now()")).rows[0].n;
      const access = (await db.query('SELECT state, count(*)::int AS n FROM bot_access GROUP BY state')).rows;
      const selfregReview = (await db.query("SELECT count(*)::int AS n FROM evant_selfreg WHERE state = 'review'")).rows[0].n;   // round 11 (bot-selfreg)
      const per = c => { const list = rows.filter(r => r.channel === c); return { outcomes: Object.fromEntries(list.map(r => [r.outcome, { today: r.today, week: r.week }])), costToday: list.reduce((n, r) => n + r.cost_today, 0), costWeek: list.reduce((n, r) => n + r.cost_week, 0) }; };
      return { students: { ...per('students'), enabled: cfg.students.enabled, live: cfg.students.live, mode: cfg.students.access.mode }, staff: { ...per('staff'), enabled: cfg.staff.enabled, live: cfg.staff.live },
        outsiders: rows.filter(r => r.channel === 'none').reduce((n, r) => n + r.today, 0), costMonth: Math.round(month * 100) / 100, waiting: Object.fromEntries(waiting.map(w => [w.kind, w.n])), openRequests: open,
        access: Object.fromEntries(access.map(a => [a.state, a.n])), selfregReview, testPhones: cfg.testPhones.length, aiReady: !!ai?.configured, aiDemo: !!ai?.demo, canSend: !!transports.sms };
    },
    /** יומן הבוט: כל הודעה ומה נעשה בה. channel / outcome / phone / q (בשם התלמיד או איש הצוות) */
    'GET /api/bot/log': async ({ me, url }) => {
      need(me, 'settings.manage');
      const p = url.searchParams;
      const where = [], args = [];
      const add = (sql, v) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
      if (['students', 'staff', 'none'].includes(p.get('channel'))) add('l.channel = ?', p.get('channel'));
      if (p.get('outcome')) add('l.outcome = ?', p.get('outcome'));
      if (intlPhone(p.get('phone'))) add('l.phone = ?', intlPhone(p.get('phone')));
      if (p.get('student')) add('l.student_id = ?', p.get('student'));
      if (p.get('sim') !== '1') where.push("l.via <> 'sim'");
      const before = Number(p.get('before'));
      if (Number.isInteger(before) && before > 0) add('l.id < ?', before);
      const limit = Math.max(1, Math.min(300, Number(p.get('limit')) || 80));
      args.push(limit);
      const rows = (await db.query(`SELECT l.*, s.first_name, s.last_name, u.display_name FROM bot_log l LEFT JOIN students s ON s.id = l.student_id LEFT JOIN users u ON u.id = l.user_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY l.id DESC LIMIT $${args.length}`, args)).rows;
      return { log: rows.map(r => ({ id: Number(r.id), at: r.at, channel: r.channel, via: r.via, phone: r.phone ? formatPhone(r.phone) : null, who: r.who, whoLabel: WHO_WORD[r.who] ?? '',
        name: r.student_id ? `${r.last_name ?? ''} ${r.first_name ?? ''}`.trim() : r.display_name ?? null, studentId: r.student_id, userId: r.user_id,
        text: r.in_enc ? cipher.decrypt(r.in_enc) : '', reply: r.out_enc ? cipher.decrypt(r.out_enc) : '', outcome: r.outcome, outcomeLabel: OUTCOME_LABEL[r.outcome] ?? r.outcome, reason: r.outcome === 'decided' ? null : REASON_LABEL[r.reason] ?? r.reason,
        model: r.model, cost: r.cost == null ? null : Number(r.cost), ms: r.ms })), more: rows.length === limit };
    },
    /** סימולציה מהמסך: מה הבוט היה עונה, ממי ובאיזה ערוץ. לא נשלח דבר; פעולה בשם איש צוות אחר מוצגת ולא נשמרת. */
    'POST /api/bot/simulate': async ({ me, body }) => {
      need(me, 'settings.manage');
      try {
        const r = await simulateAs(me, body);
        await audit(db, { userId: me.id, action: 'bot.test', entity: 'settings', after: { who: r.who, channel: r.channel, outcome: r.outcome, cost: r.cost } });
        return r;
      } catch (error) {
        if (error.status) throw error;
        throw fail(502, ai?.errorText?.(error) ?? 'הבוט לא הצליח לנסח תשובה. נסה שוב.');
      }
    },
    /** שליחה עכשיו של מה שהגיע זמנו (תור השליחה והודעות אוטומטיות) */
    'POST /api/bot/tick': async ({ me }) => {
      need(me, 'settings.manage');
      const ran = await schedules.tick();
      const sent = await flushOutbox();
      return { ok: true, schedules: ran, sent };
    },
    /** טיוטה שטופלה במסך ההודעות: נשלחה על ידי איש צוות, או שהוחלט לא להשתמש בה */
    'POST /api/bot/draft': async ({ me, body }) => {
      need(me, 'sms.inbox');
      const state = body.state === 'sent' ? 'sent' : 'dismissed';
      await db.query("UPDATE sms_incoming SET draft_state = $2 WHERE id = $1 AND draft_state = 'ready'", [Number(body.id), state]);
      // a reply that waited for the end of the quiet hours / Shabbat and was handled here by hand is not sent again by the queue
      await db.query("UPDATE bot_outbox SET status = 'cancelled', error = 'handled-in-inbox' WHERE status = 'waiting' AND log_id IN (SELECT id FROM bot_log WHERE sms_id = $1)", [Number(body.id)]);
      return { ok: true };
    },
    ...accessRoutes({ db, evant, checker, config }),
    ...schedules.routes,
    ...messaging.routes,          // round 11 P1/P2
    ...phones.routes,                                   // round 11 P3
    ...selfreg.routes,                                  // round 11 (bot-selfreg)
    ...daily.routes, ...adminRoutes({ db }),   // round 11 P7
  };

  let timer = null;
  const tick = async () => {
    await schedules.tick().catch(error => console.error('bot schedules', error.message)); await flushOutbox().catch(error => console.error('bot outbox', error.message));
    await resumePaused().catch(error => console.error('bot resume', error.message));
    await daily.tick().catch(error => console.error('bot audit', error.message));                 // round 11 P7
    await selfreg.tick().catch(error => console.error('bot selfreg', error.message));              // round 11 (bot-selfreg)
  };
  return { routes: { ...routes, ...requests.routes }, onIncoming, onWhatsApp, handle, tick, flushOutbox, schedules, messaging, config, checker, resumePaused, audit: daily, selfreg,
    start: () => { requests.start(); if (!timer) { timer = setInterval(tick, 60_000); timer.unref?.(); } } };
}
