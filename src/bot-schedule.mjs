// הודעות אוטומטיות של הבוט: לפי שעה וימים בשבוע (או פעם אחת בתאריך ושעה), לקהל מהסינון המתקדם.
// קהל: כל מי שיש לו גישה לבוט, או מי שמתאים לסינון (וגם / או, כל שדות הסינון המתקדם), או אנשי צוות שנבחרו.
// הנוסח יכול לכלול ממלאי מקום ({שם}, {נוכחות_שבוע}...), שמחושבים לכל תלמיד בזמן השליחה. בשבת וביום טוב לא נשלח דבר:
// מה שהגיע זמנו נכנס לתור ונשלח בצאת השבת. לפני עלייה לאוויר של הערוץ ההודעה נשלחת רק למספרי הבדיקה, ולשאר נרשמת "בבדיקה".
import { fullFirstName } from './names.mjs';   // round 15: the full first name ("מנחם מענדל", not "מ\"מ") when only the short one is stored
import { audit, displayNames, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { addDays, localDate, zonedTime } from './schedule.mjs';
import { intlPhone, formatPhone } from './phones.mjs';
import { cacheFor } from './cache.mjs';
import { studentsInScope } from './staff.mjs';
import { matchStudents } from './filters.mjs';
import { disabledFeatures } from './features.mjs';
import { nextRun, restAt as realRestAt, nextAllowed as realNextAllowed, cleanSchedule } from './tracking-core.mjs';
import { scheduleText } from '../public/tracking-shared.mjs';
import { hebrewDate, hebrewMonth } from '../public/hebrew.mjs';
import { SYSTEM } from './bot-access.mjs';
import { familyOverall } from './bot-student-data.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LIVE = new Set(['active', 'trial']);

/** תזמון נקי: daily / weekly (כמו ברשימות המעקב) או once (תאריך ושעה אחת) */
export function cleanBotSchedule(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  if (s.every === 'once') {
    const date = ISO.test(s.date ?? '') ? s.date : null;
    const time = [s.time, ...(Array.isArray(s.times) ? s.times : [])].find(t => HM.test(String(t ?? ''))) ?? '10:00';
    return { every: 'once', date, times: [time], days: [] };
  }
  return cleanSchedule(s);
}
export function botScheduleText(s) {
  const c = cleanBotSchedule(s);
  return c.every === 'once' ? (c.date ? `פעם אחת: ${hebrewDate(c.date, { style: 'short' })} ב־${c.times[0]}` : 'פעם אחת (בלי תאריך)') : scheduleText(c);
}
export function nextBotRun(s, after) {
  const c = cleanBotSchedule(s);
  if (c.every === 'once') { if (!c.date) return null; const at = zonedTime(c.date, c.times[0]); return at > after ? at : null; }
  return nextRun(c, after);
}
function cleanAudience(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const kind = ['access', 'filter', 'staff'].includes(a.kind) ? a.kind : 'access';
  return { kind, filter: kind === 'filter' && a.filter && typeof a.filter === 'object' ? a.filter : null,
    userIds: kind === 'staff' ? [...new Set((Array.isArray(a.userIds) ? a.userIds : []).map(String))].slice(0, 200) : [],
    includeNoAccess: kind === 'filter' && a.includeNoAccess === true };
}

/**
 * @param {{ db: any, cipher: any, now: () => Date, config: () => Promise<any>, checker: any, enqueue: Function, flush: () => Promise<number> }} deps
 */
export function botSchedules({ db, cipher, now, config, checker, enqueue, flush, calendar = null }) {
  const restAt = calendar?.restAt ?? realRestAt, nextAllowed = calendar?.nextAllowed ?? realNextAllowed;
  /** מי מקבל: תלמידים (עם הנתונים לממלאי המקום) או אנשי צוות. skipped: כמה לא קיבלו ולמה. */
  async function recipients(row, cfg) {
    const audience = cleanAudience(row.audience);
    const skipped = { noPhone: 0, noAccess: 0, blocked: 0 };
    if (audience.kind === 'staff') {
      const users = audience.userIds.length ? (await db.query('SELECT id, display_name, phone FROM users WHERE id = ANY($1::text[]) AND is_active AND deleted_at IS NULL', [audience.userIds])).rows : [];
      const out = [];
      for (const u of users) { const p = intlPhone(u.phone); if (!p) { skipped.noPhone++; continue; } if (cfg.blockedPhones.includes(p) || cfg.staff.users[u.id]?.enabled === false) { skipped.blocked++; continue; } out.push({ kind: 'staff', id: u.id, name: u.display_name, phone: p }); }
      return { channel: 'staff', list: out, skipped };
    }
    const all = (await studentsInScope(db, SYSTEM)).filter(s => LIVE.has(s.status ?? 'active'));
    let pool = all;
    if (audience.kind === 'filter') {
      const ids = audience.filter ? await matchStudents(db, SYSTEM, audience.filter) : null;
      pool = ids ? all.filter(s => ids.has(s.id)) : [];
    }
    const names = displayNames(all);
    const out = [];
    for (const s of pool) {
      // blocked in the bot = never, even when the message is also for students without access
      const a = await checker.check(cfg, s);
      if (a.why === 'blocked') { skipped.blocked++; continue; }
      if (!audience.includeNoAccess && !a.allowed) { skipped.noAccess++; continue; }
      const p = intlPhone(s.phone) ?? intlPhone(s.phone_alt);
      if (!p) { skipped.noPhone++; continue; }
      if (cfg.blockedPhones.includes(p)) { skipped.blocked++; continue; }
      out.push({ kind: 'student', id: s.id, name: names.get(s.id), phone: p, st: s });
    }
    return { channel: 'students', list: out, skipped };
  }

  /** ממלאי המקום, לכל התלמידים יחד (דוח אחד לכל תקופה שבשימוש) */
  async function metrics(list, body) {
    const need = k => body.includes(k);
    const today = localDate(now());
    const yesterday = addDays(today, -1);
    const yearStart = String(await getSetting(db, 'report_start', '2026-10-12'));
    const ids = list.filter(r => r.kind === 'student').map(r => r.id);
    const out = new Map(ids.map(id => [id, {}]));
    if (!ids.length) return out;
    // calc-line round: the students' numbers are the parents' (every late is presence, a long late too), not the staff's report
    const base = await cacheFor(db).base();
    const overallBy = new Map(base.config.sedarim.map(x => [x.id, x.counts_in_overall !== false]));
    const pctOf = async (from, to, key) => {
      if (from > to || to < yearStart) return;
      const r = await cacheFor(db).report(SYSTEM, { from: from < yearStart ? yearStart : from, to, studentIds: ids });
      const family = familyOverall(r, id => overallBy.get(id) !== false);
      for (const s of r.students) { const o = family.get(s.id); out.get(s.id)[key] = o?.denominator ? `${Math.round(o.actual * 100)}%` : '—'; out.get(s.id)[`${key}_n`] = o; }
    };
    if (need('{נוכחות_שנה}')) await pctOf(yearStart, yesterday, 'year');
    if (need('{נוכחות_חודש}')) await pctOf(hebrewMonth(today).days[0], yesterday, 'month');
    if (need('{נוכחות_שבוע}')) await pctOf(addDays(yesterday, -6), yesterday, 'week');
    if (need('{נוכחות_אתמול}')) { await pctOf(yesterday, yesterday, 'y'); for (const v of out.values()) v.yesterday = v.y_n?.denominator ? `${v.y_n.attended} מתוך ${v.y_n.denominator}` : 'לא התקיים רישום'; }
    if (need('{משגיח}')) {
      const rows = (await db.query(`SELECT sc.scope_id AS group_id, string_agg(u.display_name, ', ' ORDER BY u.display_name) AS names FROM users u JOIN user_scopes sc ON sc.user_id = u.id
        WHERE u.is_active AND u.deleted_at IS NULL AND u.role IN ('mashgiach', 'rav_kita') AND sc.scope_kind = 'group' GROUP BY sc.scope_id`)).rows;
      const byGroup = new Map(rows.map(r => [r.group_id, r.names]));
      for (const r of list) if (r.kind === 'student') out.get(r.id).mashgiach = byGroup.get(r.st.group_id) ?? 'המשגיח';
    }
    return out;
  }
  function render(body, r, m = {}) {
    if (r.kind !== 'student') return body.replace(/\{שם(_מלא)?\}/g, r.name ?? '');
    const s = r.st;
    const first = (s.first_name_full || fullFirstName(s.first_name ?? ''));
    return body.replace(/\{שם_מלא\}/g, `${first} ${s.last_name ?? ''}`.trim()).replace(/\{שם\}/g, first).replace(/\{פתיחה\}/g, `הת׳ ${first} שיחי׳ ${s.last_name ?? ''}`.trim())
      .replace(/\{נוכחות_שנה\}/g, m.year ?? '—').replace(/\{נוכחות_חודש\}/g, m.month ?? '—').replace(/\{נוכחות_שבוע\}/g, m.week ?? '—')
      .replace(/\{נוכחות_אתמול\}/g, m.yesterday ?? '—').replace(/\{משגיח\}/g, m.mashgiach ?? 'המשגיח');
  }

  /** ריצה אחת: מי מתאים עכשיו, ותור שליחה לכל אחד (באוויר או למספרי הבדיקה), או "בבדיקה" בלי שליחה */
  async function run(row, { manual = false, me = null } = {}) {
    const cfg = await config();
    const { channel, list, skipped } = await recipients(row, cfg);
    const live = cfg[channel].live;
    const m = await metrics(list, row.body);
    const run = Number((await db.query('INSERT INTO bot_schedule_runs (schedule_id, manual, live, matched, queued, skipped, ran_by) VALUES ($1,$2,$3,$4,0,$5,$6) RETURNING id',
      [row.id, manual, live, list.length, JSON.stringify(skipped), me?.id ?? null])).rows[0].id);
    const t = now();
    const sendAfter = restAt(t) ? nextAllowed(t) : t;
    let queued = 0;
    for (const r of list) {
      const real = live || cfg.testPhones.includes(r.phone);
      await enqueue({ kind: 'schedule', channel, via: 'sms', phone: r.phone, studentId: r.kind === 'student' ? r.id : null, userId: r.kind === 'staff' ? r.id : null,
        text: render(row.body, r, m.get(r.id)).slice(0, 1500), sendAfter, scheduleId: row.id, runId: run, status: real ? 'waiting' : 'test' });
      if (real) queued++;
    }
    await db.query('UPDATE bot_schedule_runs SET queued = $2 WHERE id = $1', [run, queued]);
    await db.query('UPDATE bot_schedules SET last_run = now() WHERE id = $1', [row.id]);
    // a one-time message sent by hand is done: it does not go out again on its date
    if (manual && cleanBotSchedule(row.schedule).every === 'once') await db.query('UPDATE bot_schedules SET enabled = false, next_run = NULL WHERE id = $1', [row.id]);
    return { run, matched: list.length, queued, live, skipped };
  }

  let ticking = false;
  /** הודעות שהגיע זמנן (פעם בדקה בשרת). כל הודעה נתפסת לפני הריצה, כך ששני תהליכים לא ישלחו אותה פעמיים. */
  async function tick() {
    if (ticking) return 0;
    ticking = true;
    let ran = 0;
    try {
      if ((await disabledFeatures(db)).includes('bot_schedules')) return 0;
      const t = now();
      const due = (await db.query('SELECT * FROM bot_schedules WHERE deleted_at IS NULL AND enabled AND next_run IS NOT NULL AND next_run <= $1 ORDER BY next_run LIMIT 20', [t])).rows;
      for (const row of due) {
        // a one-time message runs once, even if it was run before its date (by hand, or by a changed clock)
        const next = cleanBotSchedule(row.schedule).every === 'once' ? null : nextBotRun(row.schedule, new Date(Math.max(t.getTime(), new Date(row.next_run).getTime()) + 1000));
        // claimed by "still due now" (not by equality with the stored time, which Postgres keeps in microseconds): the second server finds it moved on
        const claimed = (await db.query(`UPDATE bot_schedules SET next_run = $3, enabled = CASE WHEN $3::timestamptz IS NULL THEN false ELSE enabled END
          WHERE id = $1 AND enabled AND deleted_at IS NULL AND next_run IS NOT NULL AND next_run <= $2 RETURNING id`, [row.id, t, next])).rows.length;
        if (!claimed) continue;
        try { await run(row); ran++; } catch (error) { console.error('bot schedule run', error.message); }
      }
    } finally { ticking = false; }
    return ran;
  }

  const view = (r, last = null) => ({ id: Number(r.id), title: r.title, channel: r.channel, enabled: r.enabled, schedule: cleanBotSchedule(r.schedule), scheduleText: botScheduleText(r.schedule),
    audience: cleanAudience(r.audience), body: r.body, nextRun: r.next_run, lastRun: r.last_run, last: last ? { at: last.ran_at, matched: last.matched, queued: last.queued, live: last.live, manual: last.manual, skipped: last.skipped } : null });
  async function load(id) {
    const r = (await db.query('SELECT * FROM bot_schedules WHERE id = $1 AND deleted_at IS NULL', [Number(id)])).rows[0];
    if (!r) throw fail(404, 'ההודעה לא נמצאה');
    return r;
  }
  function validated(body) {
    const title = String(body.title ?? '').trim().slice(0, 120);
    const text = String(body.body ?? '').trim().slice(0, 1500);
    if (!title) throw fail(400, 'חסרה כותרת');
    if (!text) throw fail(400, 'חסר נוסח להודעה');
    const schedule = cleanBotSchedule(body.schedule);
    if (schedule.every === 'once' && !schedule.date) throw fail(400, 'חסר תאריך להודעה החד פעמית');
    const audience = cleanAudience(body.audience);
    if (audience.kind === 'filter' && !audience.filter) throw fail(400, 'חסר סינון לקהל');
    if (audience.kind === 'staff' && !audience.userIds.length) throw fail(400, 'לא נבחרו אנשי צוות');
    return { title, text, schedule, audience, channel: audience.kind === 'staff' ? 'staff' : 'students', enabled: body.enabled !== false };
  }

  const routes = {
    'GET /api/bot/schedules': async ({ me }) => {
      need(me, 'settings.manage');
      const rows = (await db.query('SELECT * FROM bot_schedules WHERE deleted_at IS NULL ORDER BY created_at DESC')).rows;
      const lasts = rows.length ? (await db.query('SELECT DISTINCT ON (schedule_id) * FROM bot_schedule_runs WHERE schedule_id = ANY($1::bigint[]) ORDER BY schedule_id, ran_at DESC', [rows.map(r => r.id)])).rows : [];
      const lastOf = new Map(lasts.map(l => [String(l.schedule_id), l]));
      return { schedules: rows.map(r => view(r, lastOf.get(String(r.id)))), paused: (await disabledFeatures(db)).includes('bot_schedules') };
    },
    'POST /api/bot/schedules/save': async ({ me, body }) => {
      need(me, 'settings.manage');
      const v = validated(body);
      const next = v.enabled ? nextBotRun(v.schedule, now()) : null;
      if (v.enabled && v.schedule.every === 'once' && !next) throw fail(400, 'המועד שנבחר כבר עבר');
      let id;
      if (body.id) {
        await load(body.id);
        await db.query('UPDATE bot_schedules SET title = $2, channel = $3, enabled = $4, schedule = $5, audience = $6, body = $7, next_run = $8, updated_by = $9, updated_at = now() WHERE id = $1',
          [Number(body.id), v.title, v.channel, v.enabled, JSON.stringify(v.schedule), JSON.stringify(v.audience), v.text, next, me.id]);
        id = Number(body.id);
      } else {
        id = Number((await db.query('INSERT INTO bot_schedules (title, channel, enabled, schedule, audience, body, next_run, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id',
          [v.title, v.channel, v.enabled, JSON.stringify(v.schedule), JSON.stringify(v.audience), v.text, next, me.id])).rows[0].id);
      }
      await audit(db, { userId: me.id, action: 'bot.schedule.save', entity: 'bot_schedule', entityId: String(id), after: { title: v.title, schedule: botScheduleText(v.schedule), audience: v.audience.kind, enabled: v.enabled } });
      return { ok: true, id, nextRun: next };
    },
    'POST /api/bot/schedules/delete': async ({ me, body }) => {
      need(me, 'settings.manage');
      const r = await load(body.id);
      await db.query('UPDATE bot_schedules SET deleted_at = now(), enabled = false, next_run = NULL WHERE id = $1', [r.id]);
      await db.query("UPDATE bot_outbox SET status = 'cancelled' WHERE schedule_id = $1 AND status = 'waiting'", [r.id]);
      await audit(db, { userId: me.id, action: 'bot.schedule.delete', entity: 'bot_schedule', entityId: String(r.id), after: { title: r.title } });
      return { ok: true };
    },
    /** תצוגה מקדימה: כמה יקבלו עכשיו, וכמה דוגמאות של הנוסח אחרי מילוי. לא נשמר ולא נשלח דבר. */
    'POST /api/bot/schedules/preview': async ({ me, body }) => {
      need(me, 'settings.manage');
      const row = body.id && !body.body ? await load(body.id) : { id: 0, audience: cleanAudience(body.audience), body: String(body.body ?? '').slice(0, 1500), schedule: cleanBotSchedule(body.schedule) };
      const cfg = await config();
      const { channel, list, skipped } = await recipients(row, cfg);
      const sample = list.slice(0, 5);
      const m = await metrics(sample, row.body);
      return { channel, live: cfg[channel].live, count: list.length, skipped, testCount: list.filter(r => cfg.testPhones.includes(r.phone)).length,
        nextRun: nextBotRun(row.schedule, now()), scheduleText: botScheduleText(row.schedule),
        sample: sample.map(r => ({ name: r.name, phone: formatPhone(r.phone), text: render(row.body, r, m.get(r.id)) })) };
    },
    /** שליחה עכשיו (מחוץ לתזמון). לפני עלייה לאוויר: רק למספרי הבדיקה. */
    'POST /api/bot/schedules/run': async ({ me, body }) => {
      need(me, 'settings.manage');
      const row = await load(body.id);
      const r = await run(row, { manual: true, me });
      await audit(db, { userId: me.id, action: 'bot.schedule.run', entity: 'bot_schedule', entityId: String(row.id), after: { matched: r.matched, queued: r.queued, live: r.live } });
      await flush();
      return { ok: true, ...r };
    },
    /** הריצות האחרונות, ולריצה אחת: מי קיבל ומה מצב השליחה */
    'GET /api/bot/schedules/runs': async ({ me, url }) => {
      need(me, 'settings.manage');
      const row = await load(url.searchParams.get('id'));
      const runs = (await db.query('SELECT r.*, u.display_name FROM bot_schedule_runs r LEFT JOIN users u ON u.id = r.ran_by WHERE schedule_id = $1 ORDER BY ran_at DESC LIMIT 20', [row.id])).rows;
      const runId = Number(url.searchParams.get('run')) || (runs[0] ? Number(runs[0].id) : null);
      const items = runId ? (await db.query(`SELECT o.phone, o.status, o.error, o.sent_at, o.text_enc, o.student_id, o.user_id, s.first_name, s.last_name, u.display_name FROM bot_outbox o
        LEFT JOIN students s ON s.id = o.student_id LEFT JOIN users u ON u.id = o.user_id WHERE o.run_id = $1 ORDER BY o.id LIMIT 500`, [runId])).rows : [];
      return { runs: runs.map(r => ({ id: Number(r.id), at: r.ran_at, matched: r.matched, queued: r.queued, live: r.live, manual: r.manual, skipped: r.skipped, by: r.display_name ?? null })), runId,
        items: items.map(i => ({ name: i.student_id ? `${i.last_name ?? ''} ${i.first_name ?? ''}`.trim() : i.display_name, phone: formatPhone(i.phone), status: i.status, error: i.error, sentAt: i.sent_at, text: cipher.decrypt(i.text_enc) })) };
    },
  };

  return { routes, tick, run, recipients, render };
}
