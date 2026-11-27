// round 23: the seder time rules (migration 055; docs/decisions.md, "זמני הסדרים: כללים").
// The weekly table (seder_schedules) stays the base. A rule belongs to one seder and gives it another start and / or end time on
// the dates it applies to; the times are computed in one place, slotsBetween (src/schedule.mjs), so every part of the system gets
// them. Here: the routes of the settings screen (ניהול ← סדרים ולוח שנה ← "כללים לזמני הסדרים"), and the same routes for the
// internal assistant (src/ai.mjs) and MCP (src/mcp.mjs), with the same permission: reading for the staff (students.view_full or
// settings.manage; a registrar gets the times through the roster), changing for whoever manages the settings (settings.manage). A save that would make a seder start at or
// after it ends, on any date in the next two years (or in the rule's own dates), is refused and nothing is saved.
// Also a seder's own season (POST /api/settings/seder-active): "only in winter time" / "only in summer time", next to its dates.
// And a change to one seder for the assistant and MCP (name, short name, days and times, dates, active, the column it counts in),
// through the route of the screen "סדרים ולוח שנה" (POST /api/settings/save): sederUpdatePlan.
import { audit, loadScheduleConfig } from './store.mjs';
import { can } from './permissions.mjs';
import { addDays, localDate, effectiveTimes, ruleConflicts, seasonOf, isRoshChodesh, weekdayOf, SEASONS } from './schedule.mjs';
import { hebrewDate } from '../public/hebrew.mjs';
import { ruleWhenText, ruleChangeText, ruleText, DAY_WORDS, SEASON_WORDS, SEDER_SEASON_WORDS } from '../public/seder-rules-text.mjs';
import { columnIdOf, isMainSeder } from '../public/shared/summary-columns.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const iso = d => (d == null || d === '' ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const hhmm = t => (t == null || t === '' ? null : String(t).slice(0, 5));
/** a save is checked over the next two years (and over the rule's own dates when they lie outside them) */
const CHECK_DAYS = 730;
/** the longest range of seder-times */
const MAX_RANGE = 62;
const ONE_RULE_SQL = `SELECT id::int AS id, seder_id, sort_order, weekdays, rosh_chodesh, from_date::text AS from_date, until_date::text AS until_date,
  season, starts_at::text AS starts_at, ends_at::text AS ends_at, is_active, note FROM seder_rules WHERE id = $1`;
const DRY_RUN = Symbol('seder-rules.dry-run');

/** a time from the user, "HH:MM" (also "9:30" or "09:30:00"); null when empty; undefined when it is not a time */
function timeOf(v) {
  if (v == null || v === '') return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(v).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return undefined;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

/** a rule as the screen, the assistant and MCP see it, with the same words everywhere (public/seder-rules-text.mjs) */
export function shapeRule(r, names = new Map()) {
  const rule = {
    id: Number(r.id), sederId: r.seder_id, sederName: names.get(r.seder_id) ?? r.seder_id, sortOrder: Number(r.sort_order ?? 0),
    weekdays: [...new Set((r.weekdays ?? []).map(Number))].sort((a, b) => a - b), roshChodesh: !!r.rosh_chodesh,
    fromDate: iso(r.from_date), untilDate: iso(r.until_date), season: r.season ?? 'all', startsAt: hhmm(r.starts_at), endsAt: hhmm(r.ends_at),
    isActive: r.is_active !== false, note: r.note ?? '',
  };
  return { ...rule, when: ruleWhenText(rule), change: ruleChangeText(rule), text: ruleText(rule) };
}

/** the windows a save is checked over: the next two years, and the rule's own dates when they lie outside them */
function checkWindows(today, { from = null, until = null } = {}) {
  const out = [{ from: today, to: addDays(today, CHECK_DAYS) }];
  if ((from && from > out[0].to) || (until && until < today)) {
    const start = from ?? addDays(until, -CHECK_DAYS);
    const cap = addDays(start, CHECK_DAYS);
    out.push({ from: start, to: until && until < cap ? until : cap });
  }
  return out;
}

/** the error of a refused save: the first date on which a seder would start at or after it ends */
export function conflictError(conflicts, prefix) {
  const c = conflicts[0];
  return fail(400, `${prefix}: אחרי הכללים, ${c.name} ב${hebrewDate(c.date, { weekday: true })} היה מתחיל ב־${c.startsAt} ומסתיים ב־${c.endsAt}. שעת ההתחלה צריכה להיות לפני שעת הסיום.`,
    { code: 'E_SEDER_TIMES', conflicts });
}

/**
 * Checks the rules against the tables as they are now inside the transaction (q). A conflict throws, and the transaction
 * (and with it the save) rolls back. Used by every route here and by POST /api/settings/save (the weekly table, a new seder).
 */
export async function assertNoRuleConflicts(q, today, prefix, hint = {}) {
  const config = await loadScheduleConfig(q);
  if (!config.rules.length) return;
  for (const w of checkWindows(today, hint)) {
    const bad = ruleConflicts(config, w.from, w.to);
    if (bad.length) throw conflictError(bad, prefix);
  }
}

/** the rule a save asks for: the body over the rule as it is (a field that was not sent stays). Throws on anything not valid. */
function checkedRule(b, current) {
  const has = k => Object.hasOwn(b, k);
  const cur = current ?? { sederId: null, weekdays: [], roshChodesh: false, fromDate: null, untilDate: null, season: 'all', startsAt: null, endsAt: null, isActive: true, note: '' };
  const pick = k => (has(k) ? b[k] : cur[k]);
  const sederId = String(pick('sederId') ?? '').trim();
  if (!sederId) throw fail(400, 'צריך לבחור סדר');
  const rawDays = pick('weekdays') ?? [];
  const daysError = 'ימים בשבוע: רשימה של מספרים מ־0 (ראשון) עד 6 (מוצ״ש)';
  if (!Array.isArray(rawDays)) throw fail(400, daysError);
  const weekdays = [...new Set(rawDays.map(Number))].sort((x, y) => x - y);
  if (weekdays.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw fail(400, daysError);
  if (has('roshChodesh') && typeof b.roshChodesh !== 'boolean') throw fail(400, 'ראש חודש: true או false');
  const roshChodesh = pick('roshChodesh') === true;
  const date = k => { const v = pick(k); if (v == null || v === '') return null; if (!validDate(v)) throw fail(400, 'תאריך לא תקין'); return v; };
  const fromDate = date('fromDate'), untilDate = date('untilDate');
  if (fromDate && untilDate && fromDate > untilDate) throw fail(400, 'תאריך הסיום של הכלל מוקדם מתאריך ההתחלה');
  const season = pick('season') ?? 'all';
  if (!SEASONS.includes(season)) throw fail(400, 'עונה: all (כל השנה), winter (שעון חורף) או summer (שעון קיץ)');
  const time = k => { const t = timeOf(pick(k)); if (t === undefined) throw fail(400, 'שעה לא תקינה. כותבים HH:MM, למשל 11:15'); return t; };
  const startsAt = time('startsAt'), endsAt = time('endsAt');
  if (!startsAt && !endsAt) throw fail(400, 'כלל צריך לקבוע שעת התחלה חדשה, שעת סיום חדשה או את שתיהן');
  if (startsAt && endsAt && startsAt >= endsAt) throw fail(400, 'שעת ההתחלה צריכה להיות לפני שעת הסיום');
  if (has('isActive') && typeof b.isActive !== 'boolean') throw fail(400, 'פעיל: true או false');
  const isActive = pick('isActive') !== false;
  const note = String(pick('note') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return { sederId, weekdays, roshChodesh, fromDate, untilDate, season, startsAt, endsAt, isActive, note };
}

/** each date of a range with the sedarim held on it and their real times (effectiveTimes), for the screen, the assistant and MCP */
function daysOf(config, from, to) {
  const byDate = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    byDate.set(d, { date: d, hebrew: hebrewDate(d, { weekday: true }), weekday: weekdayOf(d), season: seasonOf(d), roshChodesh: isRoshChodesh(d), sedarim: [] });
  }
  for (const t of effectiveTimes(config, from, to)) byDate.get(t.date)?.sedarim.push(t);
  return [...byDate.values()];
}

export function sederRulesRoutes({ db, now = () => new Date() }) {
  const today = () => localDate(now());
  const needLogin = me => { if (!me) throw fail(401, 'לא מחובר'); };
  /** reading: the staff (whoever sees the students or manages the settings), as the assistant's and MCP's reading tools.
   *  A registrar gets the real times through the roster only (test/round11-registrar.test.mjs keeps his routes on a list). */
  const needRead = me => { needLogin(me); if (!(can(me, 'settings.manage') || can(me, 'students.view_full'))) throw fail(403, 'אין הרשאה'); };
  const needManage = me => { needLogin(me); if (!can(me, 'settings.manage')) throw fail(403, 'שינוי זמני הסדרים: רק למי שמנהל את ההגדרות'); };
  const namesOf = config => new Map(config.sedarim.map(s => [s.id, s.name]));
  /** runs fn in a transaction; with dryRun, everything is checked (the conflicts too) and then rolled back */
  async function tx(fn, dryRun) {
    let out;
    try {
      await db.tx(async q => { out = await fn(q); if (dryRun) throw DRY_RUN; });
    } catch (error) { if (error !== DRY_RUN) throw error; }
    return out;
  }

  return {
    /** the rules in list order, the sedarim (with the weekly table and their season), and the coming week's real times */
    'GET /api/settings/seder-rules': async ({ me }) => {
      needRead(me);
      const config = await loadScheduleConfig(db);
      const names = namesOf(config);
      const t = today();
      return {
        today: t, season: seasonOf(t), canEdit: can(me, 'settings.manage'),
        rules: config.rules.map(r => shapeRule(r, names)),
        sedarim: config.sedarim.filter(s => !s.is_one_time).map(s => ({
          id: s.id, name: s.name, shortName: s.short_name ?? s.name, order: s.sort_order, isActive: s.is_active !== false,
          activeFrom: iso(s.active_from), activeUntil: iso(s.active_until), activeSeason: s.active_season ?? 'all',
          weekly: config.schedules.filter(x => x.seder_id === s.id).map(x => ({ weekday: Number(x.weekday), startsAt: hhmm(x.starts_at), endsAt: hhmm(x.ends_at) })).sort((a, b) => a.weekday - b.weekday),
        })),
        week: { from: t, to: addDays(t, 6), days: daysOf(config, t, addDays(t, 6)) },
      };
    },

    /** the real times of every seder in a range (from..to, at most 62 days; default: the coming week). seder: one seder only. */
    'GET /api/settings/seder-times': async ({ me, url }) => {
      needRead(me);
      const q = k => url?.searchParams?.get(k) ?? null;
      for (const k of ['from', 'to']) if (q(k) && !validDate(q(k))) throw fail(400, 'תאריך לא תקין (YYYY-MM-DD)');
      const from = q('from') ?? today();
      const to = q('to') ?? addDays(from, 6);
      if (to < from) throw fail(400, 'תאריך הסיום מוקדם מתאריך ההתחלה');
      if (to > addDays(from, MAX_RANGE - 1)) throw fail(400, `אפשר עד ${MAX_RANGE} ימים בבקשה אחת`);
      const config = await loadScheduleConfig(db);
      const seder = q('seder');
      if (seder && !config.sedarim.some(s => s.id === seder)) throw fail(400, 'הסדר לא נמצא');
      const days = daysOf(config, from, to).map(d => (seder ? { ...d, sedarim: d.sedarim.filter(x => x.sederId === seder) } : d));
      const used = new Set(days.flatMap(d => d.sedarim.flatMap(x => [x.startRule, x.endRule])).filter(x => x != null));
      const names = namesOf(config);
      return { from, to, rules: config.rules.filter(r => used.has(r.id)).map(r => { const s = shapeRule(r, names); return { id: s.id, text: s.text }; }), days };
    },

    /**
     * A new rule (no id: it goes last in the list) or a change to one ({ id, ... }: a field that was not sent stays).
     * Fields: sederId, weekdays [0..6], roshChodesh, fromDate, untilDate, season (all | winter | summer), startsAt, endsAt
     * ("HH:MM", at least one), isActive, note. dryRun: true checks everything and saves nothing (the assistant, before its card).
     */
    'POST /api/settings/seder-rules/save': async ({ me, body = {} }) => {
      needManage(me);
      const b = body && typeof body === 'object' ? body : {};
      const id = b.id == null || b.id === '' ? null : Number(b.id);
      if (id != null && !Number.isInteger(id)) throw fail(400, 'מזהה כלל לא תקין');
      const rule = await tx(async q => {
        const before = id == null ? null : (await q.query(ONE_RULE_SQL, [id])).rows[0];
        if (id != null && !before) throw fail(404, 'הכלל לא נמצא');
        const names = new Map((await q.query('SELECT id, name FROM sedarim')).rows.map(s => [s.id, s.name]));
        const next = checkedRule(b, before ? shapeRule(before, names) : null);
        if (!names.has(next.sederId)) throw fail(400, 'הסדר לא נמצא');
        const values = [next.sederId, next.weekdays, next.roshChodesh, next.fromDate, next.untilDate, next.season, next.startsAt, next.endsAt, next.isActive, next.note || null, me.id];
        let ruleId = id;
        if (id == null) {
          const order = Number((await q.query('SELECT COALESCE(max(sort_order), 0) AS m FROM seder_rules')).rows[0].m) + 1;
          ruleId = Number((await q.query(`INSERT INTO seder_rules (seder_id, weekdays, rosh_chodesh, from_date, until_date, season, starts_at, ends_at, is_active, note, created_by, updated_by, sort_order)
            VALUES ($1, $2::int[], $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, $12) RETURNING id`, [...values, order])).rows[0].id);
        } else {
          await q.query(`UPDATE seder_rules SET seder_id = $1, weekdays = $2::int[], rosh_chodesh = $3, from_date = $4, until_date = $5, season = $6, starts_at = $7, ends_at = $8,
            is_active = $9, note = $10, updated_by = $11, updated_at = now() WHERE id = $12`, [...values, id]);
        }
        await assertNoRuleConflicts(q, today(), 'הכלל לא נשמר', { from: next.fromDate, until: next.untilDate });
        const saved = shapeRule((await q.query(ONE_RULE_SQL, [ruleId])).rows[0], names);
        if (!b.dryRun) {
          await audit(q, { userId: me.id, action: id == null ? 'seder_rule.create' : 'seder_rule.update', entity: 'seder_rule', entityId: String(ruleId),
            before: before ? shapeRule(before, names) : null, after: saved });
        }
        return saved;
      }, b.dryRun === true);
      return { ok: true, rule, ...(b.dryRun === true ? { dryRun: true } : {}) };
    },

    /** removes one rule { id }. Refused when, without it, a seder would start at or after it ends. */
    'POST /api/settings/seder-rules/delete': async ({ me, body = {} }) => {
      needManage(me);
      const id = Number(body?.id);
      if (!Number.isInteger(id)) throw fail(400, 'מזהה כלל לא תקין');
      const removed = await tx(async q => {
        const before = (await q.query(ONE_RULE_SQL, [id])).rows[0];
        if (!before) throw fail(404, 'הכלל לא נמצא');
        const names = new Map((await q.query('SELECT id, name FROM sedarim')).rows.map(s => [s.id, s.name]));
        await q.query('DELETE FROM seder_rules WHERE id = $1', [id]);
        await assertNoRuleConflicts(q, today(), 'הכלל לא נמחק');
        const rule = shapeRule(before, names);
        await audit(q, { userId: me.id, action: 'seder_rule.delete', entity: 'seder_rule', entityId: String(id), before: rule });
        return rule;
      });
      return { ok: true, removed };
    },

    /** a new order of the list { ids: every rule's id, in the new order }: for each time, the last rule that sets it wins */
    'POST /api/settings/seder-rules/order': async ({ me, body = {} }) => {
      needManage(me);
      const ids = Array.isArray(body?.ids) ? body.ids.map(Number) : null;
      if (!ids || ids.some(x => !Number.isInteger(x)) || new Set(ids).size !== ids.length) throw fail(400, 'ids: מזהי כל הכללים, בסדר החדש');
      await tx(async q => {
        const all = (await q.query('SELECT id::int AS id FROM seder_rules ORDER BY sort_order, id')).rows.map(r => Number(r.id));
        if (ids.length !== all.length || !all.every(x => ids.includes(x))) throw fail(409, 'הרשימה צריכה לכלול את כל הכללים, כל אחד פעם אחת. ייתכן שהכללים השתנו בינתיים: נא לרענן את המסך.');
        await q.query('UPDATE seder_rules r SET sort_order = x.ord FROM unnest($1::int[]) WITH ORDINALITY AS x(id, ord) WHERE r.id = x.id', [ids]);
        await assertNoRuleConflicts(q, today(), 'הסדר החדש של הכללים לא נשמר');
        await audit(q, { userId: me.id, action: 'seder_rule.order', entity: 'seder_rule', before: { ids: all }, after: { ids } });
      });
      return { ok: true, ids };
    },

    /**
     * A seder's own activity { sederId, season?, activeFrom?, activeUntil? }: season all (always) | winter (only in winter time) |
     * summer (only in summer time, New York), and its dates. A field that was not sent stays. Both must hold for the seder to be held.
     */
    'POST /api/settings/seder-active': async ({ me, body = {} }) => {
      needManage(me);
      const b = body && typeof body === 'object' ? body : {};
      const sederId = String(b.sederId ?? '');
      if (!['season', 'activeFrom', 'activeUntil'].some(k => Object.hasOwn(b, k))) throw fail(400, 'לא נשלח שום שינוי (season, activeFrom או activeUntil)');
      const seder = await tx(async q => {
        const before = (await q.query('SELECT id, name, active_from::text AS active_from, active_until::text AS active_until, active_season FROM sedarim WHERE id = $1', [sederId])).rows[0];
        if (!before) throw fail(404, 'הסדר לא נמצא');
        const season = Object.hasOwn(b, 'season') ? b.season : before.active_season ?? 'all';
        if (!SEASONS.includes(season)) throw fail(400, 'עונה: all (תמיד), winter (רק בשעון חורף) או summer (רק בשעון קיץ)');
        const date = (k, cur) => { if (!Object.hasOwn(b, k)) return iso(cur); const v = b[k]; if (v == null || v === '') return null; if (!validDate(v)) throw fail(400, 'תאריך לא תקין'); return v; };
        const activeFrom = date('activeFrom', before.active_from), activeUntil = date('activeUntil', before.active_until);
        if (activeFrom && activeUntil && activeFrom > activeUntil) throw fail(400, 'תאריך הסיום של הסדר מוקדם מתאריך ההתחלה');
        await q.query('UPDATE sedarim SET active_season = $2, active_from = $3, active_until = $4 WHERE id = $1', [sederId, season, activeFrom, activeUntil]);
        await assertNoRuleConflicts(q, today(), 'השינוי לא נשמר');
        const after = { id: sederId, name: before.name, activeSeason: season, activeFrom, activeUntil };
        await audit(q, { userId: me.id, action: 'seder.active', entity: 'seder', entityId: sederId,
          before: { activeSeason: before.active_season ?? 'all', activeFrom: iso(before.active_from), activeUntil: iso(before.active_until) }, after });
        return { ...after, text: sederActiveText(after) };
      });
      return { ok: true, seder };
    },
  };
}

/** a seder's activity in words: "רק בשעון חורף · מ־… עד …" ("כל השנה" when nothing limits it) */
export function sederActiveText({ activeSeason = 'all', activeFrom = null, activeUntil = null } = {}) {
  const parts = [];
  if (activeSeason === 'winter' || activeSeason === 'summer') parts.push(SEDER_SEASON_WORDS[activeSeason]);
  if (activeFrom && activeUntil) parts.push(`מ־${hebrewDate(activeFrom)} עד ${hebrewDate(activeUntil)}`);
  else if (activeFrom) parts.push(`מ־${hebrewDate(activeFrom)}`);
  else if (activeUntil) parts.push(`עד ${hebrewDate(activeUntil)}`);
  return parts.join(' · ') || 'כל השנה';
}

// ===== the internal assistant (src/ai.mjs) and MCP (src/mcp.mjs): the screen's routes and permissions =====
const ABOUT = 'כללי זמני הסדרים: הטבלה השבועית של הסדרים היא הבסיס. כלל חל על סדר אחד, וקובע לו שעת התחלה ו/או שעת סיום אחרת בתאריכים שבהם הוא חל: ימים בשבוע ו/או ראש חודש (א׳ בחודש העברי, וגם ל׳ בחודש מלא), טווח תאריכים, ושעון חורף או קיץ (לפי שעון ניו יורק). כל התנאים שנבחרו צריכים להתקיים; בתוך תנאי הימים מספיק אחד הימים או ראש חודש. כשכמה כללים חלים על אותו סדר ותאריך, לכל שעה קובע הכלל האחרון ברשימה שקובע אותה. כלל לא יוצר סדר: הוא חל רק על סדר שמתקיים באותו יום. הזמנים לפי הכללים חלים בכל המערכת: חלון הרישום, איחור, לוח הבקרה, הדוחות, האזור האישי, הבוט והטאבלטים. שמירה שבה סדר היה מתחיל אחרי שהוא מסתיים לא נשמרת.';
/** reading: the same as the routes and the assistant (whoever sees the students or manages the settings) */
const READ_PERMS = ['students.view_full', 'settings.manage'];
const WEEKDAYS_HELP ='weekdays: 0 = ראשון ... 5 = שישי, 6 = מוצ״ש. רשימה ריקה עם roshChodesh: רק בראש חודש; ריקה בלי ראש חודש: כל הימים.';
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const nullableDate = description => ({ type: ['string', 'null'], description: `${description} (YYYY-MM-DD; null = בלי)` });
const nullableTime = description => ({ type: ['string', 'null'], description: `${description} (HH:MM; null = לפי הטבלה)` });
const RULE_FIELDS = {
  sederId: str('מזהה הסדר (מ־seder_rules_list או lookups_get)'),
  weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: WEEKDAYS_HELP },
  roshChodesh: { type: 'boolean', description: 'גם בראש חודש (א׳ בחודש, וגם ל׳ בחודש מלא)' },
  fromDate: nullableDate('מתאריך'), untilDate: nullableDate('עד תאריך'),
  season: str('עונה', { enum: SEASONS }), startsAt: nullableTime('שעת התחלה חדשה'), endsAt: nullableTime('שעת סיום חדשה'),
  isActive: { type: 'boolean', description: 'פעיל' }, note: str('הערה (עד 300 תווים)'),
};

// ===== a change to one seder (the user, 2026-11-25): what the screen "סדרים ולוח שנה" saves, for the assistant and MCP =====
// The same route and permission as the screen (POST /api/settings/save, settings.manage). The seder is read first (GET /api/settings)
// and only what was sent changes: the route writes the dates, the active state and the late minutes of every seder it gets, so those
// go as they are; the weekly times change only when a schedule is sent (the whole week of the seder: a day not in it = no seder).
const UPDATE_ABOUT = 'עדכון של סדר קיים, כמו במסך "סדרים ולוח שנה": שם, קיצור (עד 6 תווים), ימים ושעות (schedule: כל השבוע של הסדר; יום שלא נשלח = אין סדר באותו יום; weekday 0 = ראשון ... 6 = מוצ״ש), מתאריך ועד תאריך (null = בלי), פעיל (false = הסדר כבוי ולא מתקיים, למשל סדר בדיקה שהסתיים), ועם איזה סדר הוא נספר בסיכומים (own = עמודה משלו, או מזהה של סדר שיש לו עמודה משלו). שדה שלא נשלח נשאר כמו שהוא. שם העמודה בסיכומים הוא תמיד של הסדר הראשי שלה.';
const dash = '—';
const dateWords = d => (d ? hebrewDate(d) : 'בלי');
const weekWords = list => (list.length ? list.map(w => `${DAY_WORDS[w.weekday]} ${w.starts_at}–${w.ends_at}`).join(', ') : 'אין ימים');
const nameList = list => list.map(s => s.name).join(', ');
const countsWords = (id, sedarim) => (id ? `בתוך ${sedarim.find(s => s.id === id)?.name ?? id}` : 'עמודה משלו');

/**
 * The save of a change to one seder: the body for POST /api/settings/save, and what changes, in words, for the card and the answer.
 * Every check the route makes on these fields, before anything is sent (the time rules are checked by the route itself).
 * @param {{ sedarim: any[], schedules: any[] }} settings  GET /api/settings
 * @param {string} sederId
 * @param {{ name?: string, shortName?: string, schedule?: Array<{ weekday: number, starts_at: string, ends_at: string }>,
 *   activeFrom?: string|null, activeUntil?: string|null, active?: boolean, countsAs?: string }} change  undefined = as it is
 * @returns {{ seder: any, body: object, changes: Array<[string, string, string]> }}  changes: [field, before, after]
 */
export function sederUpdatePlan(settings, sederId, change) {
  const sedarim = (settings?.sedarim ?? []).filter(s => !s.is_one_time);
  const seder = sedarim.find(s => s.id === String(sederId ?? ''));
  if (!seder) throw fail(404, `הסדר לא נמצא: ${String(sederId ?? '').slice(0, 40)}. הסדרים: ${nameList(sedarim)}`);
  // the route sets these on every seder it gets: sent as they are unless changed
  const entry = { id: seder.id, active_from: iso(seder.active_from), active_until: iso(seder.active_until), is_active: seder.is_active !== false, late_after_minutes: seder.late_after_minutes ?? null };
  const changes = [];
  if (change.name !== undefined) {
    const name = String(change.name ?? '').trim();
    if (!name) throw fail(400, 'שם הסדר ריק');
    if (name.length > 60) throw fail(400, 'שם הסדר ארוך מדי (עד 60 תווים)');
    if (name !== seder.name) { entry.name = name; changes.push(['שם', seder.name, name]); }
  }
  if (change.shortName !== undefined) {
    const short = String(change.shortName ?? '').trim();
    if (!short) throw fail(400, 'הקיצור ריק');
    if ([...short].length > 6) throw fail(400, 'הקיצור ארוך מדי (עד 6 תווים)');
    if (short !== (seder.short_name ?? '')) { entry.short_name = short; changes.push(['קיצור', seder.short_name || dash, short]); }
  }
  for (const [key, field, label] of [['activeFrom', 'active_from', 'פעיל מתאריך'], ['activeUntil', 'active_until', 'פעיל עד תאריך']]) {
    if (change[key] === undefined) continue;
    const value = change[key] === null || change[key] === '' ? null : String(change[key]);
    if (value && !validDate(value)) throw fail(400, `תאריך לא תקין: ${value.slice(0, 20)}`);
    if (value !== entry[field]) { changes.push([label, dateWords(entry[field]), dateWords(value)]); entry[field] = value; }
  }
  if (entry.active_from && entry.active_until && entry.active_from > entry.active_until) throw fail(400, 'תאריך ההתחלה אחרי תאריך הסיום');
  if (change.active !== undefined) {
    if (typeof change.active !== 'boolean') throw fail(400, 'פעיל: true או false');
    if (change.active !== entry.is_active) { changes.push(['מצב', entry.is_active ? 'פעיל' : 'כבוי', change.active ? 'פעיל' : 'כבוי']); entry.is_active = change.active; }
  }
  if (change.countsAs !== undefined) {
    const raw = change.countsAs == null || change.countsAs === '' ? 'own' : String(change.countsAs);
    const target = raw === 'own' ? null : raw;
    if (target === seder.id) throw fail(400, 'סדר לא נספר בתוך עצמו');
    const row = target ? sedarim.find(s => s.id === target) : null;
    if (target && !row) throw fail(400, `הסדר שאליו הוא נספר לא נמצא: ${target.slice(0, 40)}`);
    if (row && !isMainSeder(row)) throw fail(400, `אפשר לצרף רק לסדר שיש לו עמודה משלו. ${row.name} נספר בתוך סדר אחר.`);
    const inside = sedarim.filter(s => s.id !== seder.id && columnIdOf(s) === seder.id);
    if (target && inside.length) throw fail(400, `לסדר הזה מצורפים סדרים אחרים (${nameList(inside)}), ולכן הוא צריך עמודה משלו`);
    const current = isMainSeder(seder) ? null : columnIdOf(seder);
    if (target !== current) { entry.countsAs = target ?? 'own'; changes.push(['בסיכומים', countsWords(current, sedarim), countsWords(target, sedarim)]); }
  }
  let schedules = [];
  if (change.schedule !== undefined) {
    if (!Array.isArray(change.schedule) || !change.schedule.length) throw fail(400, 'צריך לפחות יום אחד עם שעות. כדי שהסדר לא יתקיים בכלל: פעיל = false.');
    const next = new Map();
    for (const r of change.schedule) {
      const weekday = Number(r?.weekday);
      const starts = timeOf(r?.starts_at), ends = timeOf(r?.ends_at);
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw fail(400, 'יום לא תקין (0 = ראשון ... 6 = מוצ״ש)');
      if (next.has(weekday)) throw fail(400, `יום ${DAY_WORDS[weekday]} מופיע פעמיים`);
      if (!starts || !ends) throw fail(400, `שעה לא תקינה ביום ${DAY_WORDS[weekday]} (HH:MM)`);
      if (starts >= ends) throw fail(400, `ביום ${DAY_WORDS[weekday]} שעת ההתחלה צריכה להיות לפני שעת הסיום`);
      next.set(weekday, { weekday, starts_at: starts, ends_at: ends });
    }
    const before = (settings.schedules ?? []).filter(x => x.seder_id === seder.id).map(x => ({ weekday: Number(x.weekday), starts_at: hhmm(x.starts_at), ends_at: hhmm(x.ends_at) })).sort((a, b) => a.weekday - b.weekday);
    const after = [...next.values()].sort((a, b) => a.weekday - b.weekday);
    const had = new Map(before.map(x => [x.weekday, x]));
    schedules = [
      ...after.filter(x => had.get(x.weekday)?.starts_at !== x.starts_at || had.get(x.weekday)?.ends_at !== x.ends_at).map(x => ({ seder_id: seder.id, ...x })),
      ...before.filter(x => !next.has(x.weekday)).map(x => ({ seder_id: seder.id, weekday: x.weekday, remove: true })),
    ];
    if (schedules.length) changes.push(['ימים ושעות', weekWords(before), weekWords(after)]);
  }
  if (!changes.length) throw fail(400, 'אין שינוי: כל הערכים שנשלחו כבר כאלה');
  return { seder, body: { sedarim: [entry], ...(schedules.length ? { schedules } : {}) }, changes };
}

export function sederRuleMcpTools() {
  return [
    { name: 'seder_rules_list', title: 'כללי זמני הסדרים', description: `${ABOUT} מחזיר את הכללים לפי הסדר ברשימה (לכל כלל text: הכלל במילים), את הסדרים עם הטבלה השבועית והעונה שלהם, ואת הזמנים בפועל בשבוע הקרוב.`,
      perm: READ_PERMS, input: obj({}),
      run: (_a, api) => api.call('GET /api/settings/seder-rules') },
    { name: 'seder_times', title: 'הזמנים בפועל של הסדרים', description: 'הזמנים בפועל של כל סדר בכל תאריך בטווח (עד 62 ימים; ברירת מחדל: השבוע הקרוב), אחרי הטבלה השבועית, כללי זמני הסדרים ושינויים ליום אחד. לכל סדר: startsAt / endsAt בפועל, baseStartsAt / baseEndsAt מהטבלה, startRule / endRule (מזהה הכלל ששינה, והכלל במילים ב־rules), dayOverride, cancelled. לשאלות כמו "מתי מתחיל נגלה בוקר ביום חמישי".',
      perm: READ_PERMS, input: obj({ from: str('מתאריך (YYYY-MM-DD)'), to: str('עד תאריך (YYYY-MM-DD)'), seder: str('מזהה סדר אחד (רשות)') }),
      run: (a, api) => api.call('GET /api/settings/seder-times', { query: a }) },
    { name: 'seder_rule_save', title: 'שמירת כלל בזמני הסדרים', description: `${ABOUT} בלי id: כלל חדש, בסוף הרשימה. עם id: שינוי של כלל קיים, ושדה שלא נשלח נשאר כמו שהוא. לפחות אחת משתי השעות. קרא קודם את seder_rules_list.`,
      perm: 'settings.manage', write: true,
      input: obj({ id: { type: 'integer', description: 'מזהה כלל קיים (לשינוי)' }, ...RULE_FIELDS }),
      run: (a, api) => api.call('POST /api/settings/seder-rules/save', { body: a }) },
    { name: 'seder_rule_delete', title: 'מחיקת כלל מזמני הסדרים', description: 'מחיקת כלל אחד לפי id (מ־seder_rules_list). הזמנים חוזרים לטבלה השבועית (או לכללים האחרים). לא נמחק אם בלעדיו סדר היה מתחיל אחרי שהוא מסתיים.',
      perm: 'settings.manage', write: true, destructive: true, idempotent: true, input: obj({ id: { type: 'integer', description: 'מזהה הכלל' } }, ['id']),
      run: (a, api) => api.call('POST /api/settings/seder-rules/delete', { body: { id: a.id } }) },
    { name: 'seder_rules_order_set', title: 'שינוי הסדר של כללי זמני הסדרים', description: 'סדר חדש לרשימת הכללים: ids = מזהי כל הכללים, בסדר החדש. כשכמה כללים חלים על אותו סדר ותאריך, לכל שעה קובע האחרון ברשימה.',
      perm: 'settings.manage', write: true, idempotent: true, input: obj({ ids: { type: 'array', items: { type: 'integer' }, description: 'מזהי כל הכללים' } }, ['ids']),
      run: (a, api) => api.call('POST /api/settings/seder-rules/order', { body: { ids: a.ids } }) },
    { name: 'seder_active_set', title: 'עונה ותאריכים של סדר', description: 'מתי סדר מתקיים בכלל: season all (תמיד) / winter (רק בשעון חורף) / summer (רק בשעון קיץ), לפי שעון ניו יורק; activeFrom / activeUntil: תאריכים (null = בלי). שניהם צריכים להתקיים. שדה שלא נשלח נשאר כמו שהוא. למשל נגלה מוצ״ש "רק בשעון חורף" במקום תאריכים קבועים.',
      perm: 'settings.manage', write: true, idempotent: true,
      input: obj({ sederId: str('מזהה הסדר'), season: str('עונה', { enum: SEASONS }), activeFrom: nullableDate('פעיל מתאריך'), activeUntil: nullableDate('פעיל עד תאריך') }, ['sederId']),
      run: (a, api) => api.call('POST /api/settings/seder-active', { body: a }) },
    { name: 'seder_update', title: 'עדכון סדר', description: `${UPDATE_ABOUT} sederId: מזהה הסדר (מ־settings_get או lookups_get). מחזיר מה השתנה. קרא קודם את settings_get.`,
      perm: 'settings.manage', write: true, idempotent: true,
      input: obj({ sederId: str('מזהה הסדר'), name: str('שם חדש'), short_name: str('קיצור חדש (עד 6 תווים)'),
        schedule: { type: 'array', description: 'כל השבוע של הסדר: יום שלא נשלח = אין סדר באותו יום', items: obj({ weekday: { type: 'integer', minimum: 0, maximum: 6 }, starts_at: str('HH:MM'), ends_at: str('HH:MM') }, ['weekday', 'starts_at', 'ends_at']) },
        active_from: nullableDate('פעיל מתאריך'), active_until: nullableDate('פעיל עד תאריך'), is_active: { type: 'boolean', description: 'פעיל (false = כבוי)' },
        countsAs: str('own (עמודה משלו) או מזהה של סדר שיש לו עמודה משלו') }, ['sederId']),
      run: async (a, api) => {
        const plan = sederUpdatePlan(await api.call('GET /api/settings'), a.sederId,
          { name: a.name, shortName: a.short_name, schedule: a.schedule, activeFrom: a.active_from, activeUntil: a.active_until, active: a.is_active, countsAs: a.countsAs });
        await api.call('POST /api/settings/save', { body: plan.body });
        return { ok: true, seder: plan.seder.name, changes: plan.changes.map(([field, before, after]) => ({ field, before, after })) };
      } },
  ];
}

const plain = s => String(s ?? '').replace(/["״׳'`]/g, '').replace(/\s+/g, ' ').trim();
/** a seder by its id or (a part of) its name */
function sederOf(list, value) {
  const v = plain(value);
  const hit = list.find(s => s.id === String(value)) ?? list.find(s => plain(s.name) === v) ?? list.find(s => plain(s.name).includes(v) && v.length >= 2);
  if (!hit) throw new Error(`סדר לא מוכר: ${String(value).slice(0, 40)}. הסדרים: ${list.map(s => s.name).join(', ')}`);
  return hit;
}
const weeklyText = s => (s?.weekly?.length ? s.weekly.map(w => `${DAY_WORDS[w.weekday]} ${w.startsAt}–${w.endsAt}`).join(', ') : 'אין שעות בטבלה');
/** a day's sedarim for the model: { seder: "נגלה בוקר", time: "11:15–14:15", note: "התחלה לפי כלל 3 (בטבלה 11:00)" } */
function dayLines(days) {
  return days.map(d => ({ date: d.date, day: d.hebrew, ...(d.roshChodesh ? { roshChodesh: true } : {}), season: SEASON_WORDS[d.season],
    sedarim: d.sedarim.map(x => {
      const notes = [];
      if (x.startRule != null) notes.push(`התחלה לפי כלל ${x.startRule} (בטבלה ${x.baseStartsAt})`);
      if (x.endRule != null) notes.push(`סיום לפי כלל ${x.endRule} (בטבלה ${x.baseEndsAt})`);
      if (x.dayOverride) notes.push('שינוי ליום הזה בלבד');
      if (x.cancelled) notes.push('בוטל');
      return { seder: x.name, time: `${x.startsAt}–${x.endsAt}`, ...(notes.length ? { note: notes.join('; ') } : {}) };
    }) }));
}

/** the assistant: reading (whoever sees students or manages the settings), and every change as a card to approve (settings.manage) */
export function sederRuleAiTools({ me, propose, routes }) {
  if (!me || me.reviewer || !routes?.['GET /api/settings/seder-rules']) return [];
  if (!(can(me, 'settings.manage') || can(me, 'students.view_full'))) return [];
  const call = (key, { body = {}, query = {} } = {}) => {
    const url = new URL(`http://local${key.split(' ')[1]}`);
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    return routes[key]({ me, url, body, req: { headers: {} }, res: null, ip: 'ai' });
  };
  const tools = [{
    name: 'seder_rules', label: () => 'בודק את כללי זמני הסדרים',
    description: `${ABOUT} מחזיר את כל הכללים לפי הסדר ברשימה (מזהה, הכלל במילים, פעיל), את הטבלה השבועית והעונה של כל סדר, ואת הזמנים בפועל בשבוע הקרוב.`,
    input_schema: { type: 'object', properties: {} },
    run: async () => {
      const r = await call('GET /api/settings/seder-rules');
      return { today: r.today, season: SEASON_WORDS[r.season], canEdit: r.canEdit,
        rules: r.rules.map(x => ({ id: x.id, position: r.rules.indexOf(x) + 1, text: x.text, active: x.isActive, ...(x.note ? { note: x.note } : {}) })),
        sedarim: r.sedarim.filter(s => s.isActive).map(s => ({ id: s.id, name: s.name, weekly: weeklyText(s), active: sederActiveText(s) })),
        thisWeek: dayLines(r.week.days) };
    },
  }, {
    name: 'seder_times', label: input => (input.seder ? `בודק מתי מתקיים ${String(input.seder).slice(0, 30)}` : 'בודק את זמני הסדרים'),
    description: 'הזמנים בפועל של כל סדר בטווח תאריכים (עד 62 ימים; ברירת מחדל: השבוע הקרוב), אחרי הטבלה השבועית, כללי זמני הסדרים ושינויים ליום אחד. השתמש בו לשאלות כמו "מתי מתחיל נגלה בוקר ביום חמישי" או "מתי מסתיים נגלה אחה״צ בחורף". לכל זמן שכלל שינה: איזה כלל, ומה היה בטבלה.',
    input_schema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: היום' }, to: { type: 'string', description: 'YYYY-MM-DD' }, seder: { type: 'string', description: 'שם סדר או מזהה (רשות)' } } },
    run: async input => {
      let seder = null;
      if (input.seder) seder = sederOf((await call('GET /api/settings/seder-rules')).sedarim, input.seder);
      const r = await call('GET /api/settings/seder-times', { query: { from: input.from, to: input.to, seder: seder?.id } });
      return { from: r.from, to: r.to, rules: r.rules, days: dayLines(r.days) };
    },
  }];
  if (!propose || !can(me, 'settings.manage')) return tools;

  const card = { icon: 'clock', confirm: 'מאשר ושומר', alwaysConfirm: true };
  tools.push({
    name: 'propose_seder_rule', label: input => (input.rule_id ? 'מכין שינוי בכלל של זמני הסדרים לאישורך' : 'מכין כלל חדש לזמני הסדרים לאישורך'),
    description: `${ABOUT} הצעה ליצור כלל חדש (בלי rule_id: הוא נכנס בסוף הרשימה) או לשנות כלל קיים (rule_id מ־seder_rules; שדה שלא נשלח נשאר כמו שהוא). seder: שם הסדר או המזהה. ${WEEKDAYS_HELP.replace('roshChodesh', 'rosh_chodesh')} rosh_chodesh: true = גם בראש חודש. from / until: YYYY-MM-DD (רשות). season: all / winter / summer. starts_at / ends_at: HH:MM (לפחות אחת; null = לפי הטבלה). active, note. לא משתנה דבר עד שהמשתמש מאשר בכרטיס.`,
    input_schema: { type: 'object', properties: {
      rule_id: { type: 'integer' }, seder: { type: 'string' }, weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } }, rosh_chodesh: { type: 'boolean' },
      from: { type: ['string', 'null'] }, until: { type: ['string', 'null'] }, season: { type: 'string', enum: SEASONS }, starts_at: { type: ['string', 'null'] }, ends_at: { type: ['string', 'null'] },
      active: { type: 'boolean' }, note: { type: 'string' } } },
    run: async input => {
      const data = await call('GET /api/settings/seder-rules');
      const current = input.rule_id == null ? null : data.rules.find(r => r.id === Number(input.rule_id));
      if (input.rule_id != null && !current) throw new Error(`הכלל לא נמצא: ${input.rule_id}`);
      const body = current ? { id: current.id } : {};
      if (input.seder != null && input.seder !== '') body.sederId = sederOf(data.sedarim, input.seder).id;
      else if (!current) throw new Error('צריך לבחור סדר');
      for (const [from, to] of [['weekdays', 'weekdays'], ['rosh_chodesh', 'roshChodesh'], ['from', 'fromDate'], ['until', 'untilDate'], ['season', 'season'],
        ['starts_at', 'startsAt'], ['ends_at', 'endsAt'], ['active', 'isActive'], ['note', 'note']]) if (input[from] !== undefined) body[to] = input[from];
      // everything the route checks (the times on every date too), before the card: nothing is saved here
      const { rule } = await call('POST /api/settings/seder-rules/save', { body: { ...body, dryRun: true } });
      const seder = data.sedarim.find(s => s.id === rule.sederId);
      const fields = [['מה משתנה', rule.change], ['מתי', rule.when], ['בטבלה השבועית', weeklyText(seder)],
        ...(current ? [['לפני השינוי', current.text]] : []), ...(rule.isActive ? [] : [['מצב', 'כבוי (לא חל עד שיופעל)']]), ...(rule.note ? [['הערה', rule.note]] : [])];
      return propose('seder_rule', { route: 'POST /api/settings/seder-rules/save', body },
        { ...card, title: current ? 'שינוי כלל בזמני הסדרים' : 'כלל חדש בזמני הסדרים', to: rule.sederName, fields, doneText: 'הכלל נשמר. הזמנים מתעדכנים בכל המערכת.' });
    },
  }, {
    name: 'propose_seder_rule_delete', label: () => 'מכין מחיקה של כלל בזמני הסדרים לאישורך',
    description: 'הצעה למחוק כלל אחד מזמני הסדרים (rule_id מ־seder_rules). הזמנים חוזרים לטבלה השבועית או לכללים האחרים. לא נמחק דבר עד שהמשתמש מאשר בכרטיס.',
    input_schema: { type: 'object', properties: { rule_id: { type: 'integer' } }, required: ['rule_id'] },
    run: async input => {
      const rule = (await call('GET /api/settings/seder-rules')).rules.find(r => r.id === Number(input.rule_id));
      if (!rule) throw new Error(`הכלל לא נמצא: ${input.rule_id}`);
      return propose('seder_rule', { route: 'POST /api/settings/seder-rules/delete', body: { id: rule.id } },
        { ...card, title: 'מחיקת כלל מזמני הסדרים', to: rule.sederName, fields: [['הכלל', rule.text]], confirm: 'מאשר ומוחק', doneText: 'הכלל נמחק' });
    },
  }, {
    name: 'propose_seder_rules_order', label: () => 'מכין סדר חדש לכללי זמני הסדרים לאישורך',
    description: 'הצעה לסדר חדש של רשימת הכללים (rule_ids: מזהי כל הכללים, בסדר החדש). כשכמה כללים חלים על אותו סדר ותאריך, לכל שעה קובע האחרון ברשימה. לא משתנה דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { rule_ids: { type: 'array', items: { type: 'integer' } } }, required: ['rule_ids'] },
    run: async input => {
      const rules = (await call('GET /api/settings/seder-rules')).rules;
      const ids = (input.rule_ids ?? []).map(Number);
      if (ids.length !== rules.length || !rules.every(r => ids.includes(r.id))) throw new Error(`צריך את מזהי כל הכללים, כל אחד פעם אחת: ${rules.map(r => r.id).join(', ')}`);
      const byId = new Map(rules.map(r => [r.id, r]));
      return propose('seder_rule', { route: 'POST /api/settings/seder-rules/order', body: { ids } },
        { ...card, title: 'סדר חדש לכללי זמני הסדרים', to: 'כל הכללים', fields: ids.map((id, i) => [`${i + 1}`, byId.get(id).text]), doneText: 'הסדר החדש נשמר' });
    },
  }, {
    name: 'propose_seder_active', label: input => `מכין שינוי בעונה של ${String(input.seder ?? 'סדר').slice(0, 30)} לאישורך`,
    description: 'הצעה לשנות מתי סדר מתקיים בכלל: season all (תמיד) / winter (רק בשעון חורף) / summer (רק בשעון קיץ), לפי שעון ניו יורק; active_from / active_until: YYYY-MM-DD או null (בלי). שניהם צריכים להתקיים, ושדה שלא נשלח נשאר. למשל נגלה מוצ״ש "רק בשעון חורף" במקום תאריכים קבועים. לא משתנה דבר עד שהמשתמש מאשר.',
    input_schema: { type: 'object', properties: { seder: { type: 'string' }, season: { type: 'string', enum: SEASONS }, active_from: { type: ['string', 'null'] }, active_until: { type: ['string', 'null'] } }, required: ['seder'] },
    run: async input => {
      const s = sederOf((await call('GET /api/settings/seder-rules')).sedarim, input.seder);
      const body = { sederId: s.id };
      if (input.season !== undefined) body.season = input.season;
      if (input.active_from !== undefined) body.activeFrom = input.active_from;
      if (input.active_until !== undefined) body.activeUntil = input.active_until;
      if (Object.keys(body).length === 1) throw new Error('לא נבחר שום שינוי');
      const next = { activeSeason: body.season ?? s.activeSeason, activeFrom: 'activeFrom' in body ? body.activeFrom : s.activeFrom, activeUntil: 'activeUntil' in body ? body.activeUntil : s.activeUntil };
      if (!SEASONS.includes(next.activeSeason)) throw new Error('season: all, winter או summer');
      for (const d of [next.activeFrom, next.activeUntil]) if (d && !validDate(d)) throw new Error(`תאריך לא תקין: ${d}`);
      return propose('seder_rule', { route: 'POST /api/settings/seder-active', body },
        { ...card, title: 'מתי הסדר מתקיים', to: s.name, fields: [['עכשיו', sederActiveText(s)], ['אחרי השינוי', sederActiveText(next)]], doneText: 'נשמר' });
    },
  }, {
    name: 'propose_seder_update', label: input => `מכין עדכון של ${String(input.seder ?? 'סדר').slice(0, 30)} לאישורך`,
    description: `הצעה ל${UPDATE_ABOUT} seder: שם הסדר או המזהה. counts_as: own, או שם / מזהה של סדר שיש לו עמודה משלו. starts_at / ends_at: HH:MM. לא משתנה דבר עד שהמשתמש מאשר בכרטיס.`,
    input_schema: { type: 'object', properties: {
      seder: { type: 'string' }, name: { type: 'string' }, short_name: { type: 'string' },
      schedule: { type: 'array', items: { type: 'object', properties: { weekday: { type: 'integer', minimum: 0, maximum: 6 }, starts_at: { type: 'string' }, ends_at: { type: 'string' } }, required: ['weekday', 'starts_at', 'ends_at'] } },
      active_from: { type: ['string', 'null'] }, active_until: { type: ['string', 'null'] }, active: { type: 'boolean' }, counts_as: { type: 'string' } }, required: ['seder'] },
    run: async input => {
      const settings = await call('GET /api/settings');
      const list = settings.sedarim.filter(s => !s.is_one_time);
      const seder = sederOf(list, input.seder);
      const own = v => ['own', 'עמודה משלו'].includes(String(v).trim());
      const countsAs = input.counts_as == null || input.counts_as === '' ? undefined : own(input.counts_as) ? 'own' : sederOf(list, input.counts_as).id;
      const plan = sederUpdatePlan(settings, seder.id, { name: input.name, shortName: input.short_name, schedule: input.schedule,
        activeFrom: input.active_from, activeUntil: input.active_until, active: input.active, countsAs });
      // everything the route checks (with the time rules too), before the card: nothing is saved here
      await call('POST /api/settings/save', { body: { ...plan.body, dryRun: true } });
      return propose('settings', { route: 'POST /api/settings/save', body: plan.body },
        { ...card, icon: 'settings', title: 'עדכון סדר', to: seder.name, fields: plan.changes.map(([field, before, after]) => [field, `${before} ← ${after}`]),
          doneText: 'הסדר עודכן. השינוי חל מיד בכל המערכת.' });
    },
  });
  return tools;
}
