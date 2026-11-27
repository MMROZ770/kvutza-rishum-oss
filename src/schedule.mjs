// לוח הסדרים: אילו סדרים מתקיימים בכל תאריך, ובאיזו שעה (לפי שעון ניו יורק).
import { HDate } from '@hebcal/core';
import { withMarcheshvan } from '../public/hebrew.mjs';
import { columnIdOf } from '../public/shared/summary-columns.mjs';

export const TIMEZONE = 'America/New_York';

/** ממיר תאריך ושעה מקומיים בניו יורק לרגע מדויק (Date). */
export function zonedTime(isoDate, hhmm, tz = TIMEZONE) {
  const [h, m] = hhmm.split(':').map(Number);
  const guess = new Date(`${isoDate}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const offset = tzOffsetMinutes(guess, tz);
  const result = new Date(guess.getTime() - offset * 60_000);
  // תיקון ליד מעבר שעון קיץ/חורף
  const offset2 = tzOffsetMinutes(result, tz);
  return offset2 === offset ? result : new Date(guess.getTime() - offset2 * 60_000);
}

const offsetFormats = new Map();   // one formatter per time zone: building one is far slower than using it
function tzOffsetMinutes(date, tz) {
  let format = offsetFormats.get(tz);
  if (!format) offsetFormats.set(tz, format = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }));
  const parts = Object.fromEntries(format.formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - date.getTime()) / 60_000);
}

/** התאריך המקומי (ניו יורק) של רגע מסוים, בפורמט ISO. */
export function localDate(at = new Date(), tz = TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** the time of a moment in New York, "HH:MM" */
export const localTime = (at = new Date()) => timeFormat.format(at);

export const weekdayOf = iso => new Date(iso + 'T12:00:00Z').getUTCDay();

export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** תאריך עברי לתצוגה, למשל "ה׳ כסלו תשפ״ז" ("מרחשון", לא "חשון" של @hebcal/core) */
export function hebrewDate(iso) {
  return withMarcheshvan(new HDate(new Date(iso + 'T12:00:00Z')).renderGematriya(true));
}

/** תאריך לועזי עם שם החודש, למשל "12 במרץ 2008". */
export function gregorianLong(iso) {
  return new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T12:00:00Z'));
}

// ===== round 23: the seder time rules (migration 055; docs/decisions.md, "זמני הסדרים: כללים") =====
// The weekly table stays the base. A rule gives one seder another start and / or end time on the dates it applies to, and is one
// step for each date inside slotsBetween: so the roster's slots[], the mesh windows, the dashboard, the registration window, late,
// the bots, the parents' portal, the assistant and MCP all get the real times of every date, with no change to the slot's shape.

export const SEASONS = Object.freeze(['all', 'winter', 'summer']);
const seasonMemo = new Map();
const roshChodeshMemo = new Map();
const memo = (map, key, compute) => {
  let value = map.get(key);
  if (value === undefined) { if (map.size > 5000) map.clear(); value = compute(); map.set(key, value); }
  return value;
};

/** 'winter' when New York is on standard time (EST) at 12:00 of that date, 'summer' on daylight saving time (EDT) */
export function seasonOf(isoDate, tz = TIMEZONE) {
  return memo(seasonMemo, `${tz}|${isoDate}`, () => {
    const standard = tzOffsetMinutes(zonedTime(`${isoDate.slice(0, 4)}-01-15`, '12:00', tz), tz);   // mid-January: standard time (northern hemisphere)
    return tzOffsetMinutes(zonedTime(isoDate, '12:00', tz), tz) === standard ? 'winter' : 'summer';
  });
}

/** Rosh Chodesh: the 1st of a Hebrew month, and the 30th of the month before it (only a full month has one) */
export function isRoshChodesh(isoDate) {
  return memo(roshChodeshMemo, isoDate, () => { const day = new HDate(new Date(`${isoDate}T12:00:00Z`)).getDate(); return day === 1 || day === 30; });
}

const hhmm = t => (t == null || t === '' ? null : String(t).slice(0, 5));
const ruleWeekdays = rule => (Array.isArray(rule.weekdays) ? rule.weekdays.map(Number) : []);

/**
 * Whether a rule applies on a date: it is on, and every condition chosen holds. Inside the days condition: one of the weekdays
 * OR (when marked) Rosh Chodesh; no weekdays and no Rosh Chodesh = every day; no weekdays with Rosh Chodesh = Rosh Chodesh only.
 */
export function ruleApplies(rule, date) {
  if (rule.is_active === false) return false;
  if (rule.from_date && date < iso(rule.from_date)) return false;
  if (rule.until_date && date > iso(rule.until_date)) return false;
  if (rule.season && rule.season !== 'all' && seasonOf(date) !== rule.season) return false;
  const days = ruleWeekdays(rule);
  if (!days.length && !rule.rosh_chodesh) return true;
  return days.includes(weekdayOf(date)) || (!!rule.rosh_chodesh && isRoshChodesh(date));
}

/**
 * A seder's times on a date by its rules (in list order): each time on its own, the last rule that sets it.
 * null = the weekly table's. startRule / endRule: the id of the rule that set it.
 */
export function ruleTimes(rules, date) {
  let startsAt = null, endsAt = null, startRule = null, endRule = null;
  for (const rule of rules ?? []) {
    if (!ruleApplies(rule, date)) continue;
    if (hhmm(rule.starts_at)) { startsAt = hhmm(rule.starts_at); startRule = rule.id; }
    if (hhmm(rule.ends_at)) { endsAt = hhmm(rule.ends_at); endRule = rule.id; }
  }
  return { startsAt, endsAt, startRule, endRule };
}

/** the rules that are on, by seder, in list order (sort_order, then id) */
export function rulesBySeder(rules) {
  const by = new Map();
  const list = [...(rules ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || Number(a.id) - Number(b.id));
  for (const rule of list) {
    if (rule.is_active === false) continue;
    if (!by.has(rule.seder_id)) by.set(rule.seder_id, []);
    by.get(rule.seder_id).push(rule);
  }
  return by;
}

/** whether a seder is held at all on a date: on, inside its dates, and in its season ("only in winter time" / "only in summer time") */
export function sederActiveOn(seder, date) {
  if (!seder.is_active) return false;
  if (seder.active_from && date < iso(seder.active_from)) return false;
  if (seder.active_until && date > iso(seder.active_until)) return false;
  const season = seder.active_season ?? 'all';
  return season === 'all' || seasonOf(date) === season;
}

const NO_RULE = Object.freeze({ startsAt: null, endsAt: null, startRule: null, endRule: null });

/**
 * Every seder held on every date in the range, in slotsBetween's order, with what decides its times: the weekly table (sched),
 * the rules (ruled), and a change for that day only (timeOverride, which beats a rule). A rule never creates a seder: only a seder
 * the weekly table, its dates, its season and the vacations hold that day gets one. options.rules false: without the rules;
 * options.only: a Set of seder ids.
 */
function eachHeld(config, from, to, visit, { rules = true, only = null } = {}) {
  const byKey = new Map((config.schedules ?? []).map(s => [`${s.seder_id}|${s.weekday}`, s]));
  const overrides = new Map();
  const vacations = config.vacations ?? [];
  for (const o of config.overrides ?? []) {
    const k = `${o.seder_id}|${iso(o.on_date)}`;
    if (!overrides.has(k)) overrides.set(k, []);
    overrides.get(k).push(o);
  }
  const order = new Map(config.sedarim.map(s => [s.id, s.sort_order]));
  const byRule = rules ? rulesBySeder(config.rules) : new Map();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const vacation = vacations.find(v => iso(v.starts_on) <= date && date <= iso(v.ends_on));
    for (const seder of config.sedarim) {
      if (only && !only.has(seder.id)) continue;
      if (!sederActiveOn(seder, date)) continue;
      const sched = byKey.get(`${seder.id}|${weekdayOf(date)}`);
      if (!sched) continue;
      if (vacation && !vacationAllows(vacation, date, seder, order)) continue;
      const dayOverrides = overrides.get(`${seder.id}|${date}`) ?? [];
      const allCancel = dayOverrides.find(o => o.cancelled && !o.group_id);
      const timeOverride = dayOverrides.find(o => !o.cancelled && !o.group_id);
      const sederRules = byRule.get(seder.id);
      const ruled = sederRules ? ruleTimes(sederRules, date) : NO_RULE;
      const startsHHMM = hhmm(timeOverride?.starts_at) ?? ruled.startsAt ?? hhmm(sched.starts_at);
      const endsHHMM = hhmm(timeOverride?.ends_at) ?? ruled.endsAt ?? hhmm(sched.ends_at);
      visit({ date, seder, sched, dayOverrides, allCancel, timeOverride, ruled, startsHHMM, endsHHMM });
    }
  }
}

/**
 * כל הסדרים בטווח תאריכים, בזמנים שלהם בפועל: הטבלה השבועית, הכללים (round 23), ושינוי ליום אחד.
 * @param {{ sedarim: any[], schedules: any[], overrides: any[], vacations: any[], rules?: any[] }} config
 * @param {string} from ISO
 * @param {string} to ISO (inclusive)
 */
export function slotsBetween(config, from, to) {
  const slots = [];
  eachHeld(config, from, to, ({ date, seder, dayOverrides, allCancel, timeOverride, startsHHMM, endsHHMM }) => {
    const cancelledFor = new Set(dayOverrides.filter(o => o.cancelled).map(o => o.group_id ?? '*'));
    slots.push({
      date,
      sederId: seder.id,
      name: seder.name,
      order: seder.sort_order,
      bucket: columnIdOf(seder),                     // the summary column it counts in (public/shared/summary-columns.mjs)
      countsInOverall: seder.counts_in_overall,
      cancelledFor: cancelledFor.size ? cancelledFor : null,
      startsAt: timeOverride?.late_start_at ? new Date(timeOverride.late_start_at) : zonedTime(date, startsHHMM),
      endsAt: zonedTime(date, endsHHMM),
      allCancelled: !!allCancel,
    });
  });
  return slots;
}

/**
 * round 23: the times each seder is really held in a range ("HH:MM", New York), next to the weekly table's: what a rule changed
 * (startRule / endRule: the rule's id), and a change for that day only (dayOverride). For the settings' "השבוע הקרוב לפי הכללים",
 * the assistant and MCP. The same walk as slotsBetween, so the times are the same.
 */
export function effectiveTimes(config, from, to) {
  const out = [];
  eachHeld(config, from, to, ({ date, seder, sched, dayOverrides, allCancel, timeOverride, ruled, startsHHMM, endsHHMM }) => {
    const late = timeOverride?.late_start_at ? localTime(new Date(timeOverride.late_start_at)) : null;
    const startByDay = !!(late || hhmm(timeOverride?.starts_at)), endByDay = !!hhmm(timeOverride?.ends_at);
    out.push({
      date, sederId: seder.id, name: seder.name, order: seder.sort_order,
      startsAt: late ?? startsHHMM, endsAt: endsHHMM, baseStartsAt: hhmm(sched.starts_at), baseEndsAt: hhmm(sched.ends_at),
      startRule: startByDay ? null : ruled.startRule, endRule: endByDay ? null : ruled.endRule, dayOverride: startByDay || endByDay,
      cancelled: !!allCancel, cancelledGroups: dayOverrides.filter(o => o.cancelled && o.group_id).map(o => o.group_id),
    });
  });
  return out;
}

/**
 * round 23: the dates on which, after the rules, a seder would start at or after it ends (a save that makes it so is refused).
 * Only where a rule set one of the two times: a time changed for one day, or the weekly table itself, is not the rules' doing.
 * @param {{ sederIds?: Set<string> | null, max?: number }} [options]
 */
export function ruleConflicts(config, from, to, { sederIds = null, max = 3 } = {}) {
  const out = [];
  if (!config.rules?.length) return out;
  const only = sederIds ?? new Set(config.rules.map(r => r.seder_id));
  eachHeld(config, from, to, ({ date, seder, timeOverride, ruled, startsHHMM, endsHHMM }) => {
    if (out.length >= max) return;
    const byRule = (ruled.startsAt && !hhmm(timeOverride?.starts_at) && !timeOverride?.late_start_at) || (ruled.endsAt && !hhmm(timeOverride?.ends_at));
    if (byRule && startsHHMM >= endsHHMM) out.push({ date, sederId: seder.id, name: seder.name, startsAt: startsHHMM, endsAt: endsHHMM });
  }, { only });
  return out;
}

/**
 * round 23: the weekdays each seder is held on in a range (0 = Sunday), by the same walk as slotsBetween: its dates, its season
 * and the vacations count, and a rule never adds or removes a day. A seder not held at all in the range keeps the weekly table's
 * days (so "no days" never comes to mean "every day" for a seder out of season).
 * @returns {Map<string, number[]>}
 */
export function heldWeekdays(config, from, to) {
  const days = new Map();
  eachHeld(config, from, to, ({ date, seder }) => {
    if (!days.has(seder.id)) days.set(seder.id, new Set());
    days.get(seder.id).add(weekdayOf(date));
  }, { rules: false });
  const out = new Map();
  for (const s of config.sedarim) {
    const set = days.get(s.id) ?? new Set((config.schedules ?? []).filter(x => x.seder_id === s.id).map(x => Number(x.weekday)));
    out.set(s.id, [...set].sort((a, b) => a - b));
  }
  return out;
}

/**
 * The seder the "תיקון רישום" dialog opens on (docs/decisions.md, 24.11): the seder held now; when none is, the last one that ended,
 * even yesterday's (or before, across days without sedarim, up to `days` back). New York time, by each date's own schedule
 * (slotsBetween): a seder not held on that weekday is not there, a Saturday-night seder is on Saturday's date, and a seder cancelled
 * for everyone that day is not "held", so it is skipped. With groupId (the student's group), a seder cancelled for that group is skipped too.
 * @param {{ sedarim: any[], schedules: any[], overrides: any[], vacations: any[] }} config
 * @param {Date} at
 * @param {{ days?: number, groupId?: string | null }} [options]
 * @returns {(ReturnType<typeof slotsBetween>[number] & { running: boolean }) | null}
 */
export function fixDefaultSlot(config, at = new Date(), { days = 7, groupId = null } = {}) {
  const today = localDate(at);
  const t = at.getTime();
  const end = s => Math.max(s.endsAt.getTime(), s.startsAt.getTime());
  const held = slotsBetween(config, addDays(today, -days), today).filter(s => !s.allCancelled && !(groupId && s.cancelledFor?.has(groupId)));
  const running = held.filter(s => s.startsAt.getTime() <= t && t < end(s));
  if (running.length) return { ...running.reduce((a, b) => (b.startsAt >= a.startsAt ? b : a)), running: true };
  const ended = held.filter(s => end(s) <= t);
  return ended.length ? { ...ended.reduce((a, b) => (end(b) >= end(a) ? b : a)), running: false } : null;
}

function vacationAllows(v, date, seder, order) {
  if (date === iso(v.starts_on) && v.leave_after_seder) return seder.sort_order <= order.get(v.leave_after_seder);
  if (date === iso(v.ends_on) && v.return_at_seder) return seder.sort_order >= order.get(v.return_at_seder);
  return false;
}

const iso = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
