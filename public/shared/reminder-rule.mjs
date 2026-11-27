// Round 23: the rule behind the reminder to a registrar who did not sign "סיימתי לרשום" (docs/decisions.md, 24.11; the plan
// "נתונים בלי רשת ותזכורת לרושם", chapter 4). Used by the page (public/reminder-data.mjs, public/offline.mjs); written so the server
// can import it too (src/declarations.mjs, when it computes "unsigned" for /api/roster), so a tablet and the server decide alike.
// Pure: no imports, no window, no indexedDB.
//
// - "Unsigned" is computed, never stored: the user marked at least one present or late in a group, on a date and seder whose group
//   needed a declaration, and did not sign himself, for that group or for all groups. An approval afterwards and another
//   registrar's declaration do not cancel it (decision 8). A signature known anywhere (this device, the server, later the
//   Bluetooth mesh) beats an "unsigned" from anywhere: a declaration signed here and not sent yet wins over the server's list.
// - What is not known does not count: a row without a group, or whose requirement is not known, is not "unsigned", and a device
//   that heard of no reminder shown counts none.
// - Dates are New York dates. The week runs Sunday to Saturday. Everything is kept and counted for 8 days (today and 7 before).

export const REMINDER_DAYS = 8;
/** where a fact came from, in the order a row names its first source */
export const SOURCES = Object.freeze(['device', 'server', 'mesh']);

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = d => typeof d === 'string' && ISO.test(d) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
export const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const NY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** the New York date of a moment (ms since 1970), as YYYY-MM-DD */
export function nyDate(ms = Date.now()) {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** the Sunday that opens the week of a date */
export const weekStart = date => addDays(date, -new Date(`${date}T12:00:00Z`).getUTCDay());
/** the first date still kept: today and the 7 days before it */
export const windowStart = today => addDays(today, -(REMINDER_DAYS - 1));
export const inWindow = (date, today) => isIsoDate(date) && date >= windowStart(today) && date <= today;

/**
 * Is a declaration required for a group on a date, by the settings the register screen gets (/api/roster: declaration
 * { mode, from, required: { groupId: boolean } }). null: not known, and then nothing is "unsigned".
 * The server's rule (requiredFor in src/declaration-rule.mjs) asks for a declaration only from the start date (from) on; /api/roster
 * does not send that date yet, so without it the device does not decide at all: better a reminder missed than one shown in error
 * for 8 days. With it, required[groupId] (the group's own setting, or else mode "required") from that date on is the server's rule.
 * When declaration-rule.mjs moves to public/shared and the roster sends { mode, from, groupRequired }, this calls
 * requiredFor({ mode, from }, new Map(Object.entries(groupRequired)), date, groupId) instead.
 * Mode "off": the server refuses every declaration, so none is asked for.
 */
export function requiredByConfig(config, date, groupId) {
  if (!config || typeof config !== 'object' || !groupId || !isIsoDate(date)) return null;
  if (config.mode === 'off') return false;
  if (!isIsoDate(config.from)) return null;
  if (date < config.from) return false;
  const req = config.required;
  if (req && typeof req === 'object' && Object.hasOwn(req, groupId)) return req[groupId] === true;
  return null;
}

const slotKey = r => `${r.date}|${r.sederId}|${r.groupId ?? '*'}`;
const order = s => { const i = SOURCES.indexOf(s); return i < 0 ? SOURCES.length : i; };

/** does a signature cover a row: the same user, date and seder, for the row's group or for all groups (groupId null) */
export const covers = (sig, row) => !!sig && sig.userId === row.userId && sig.date === row.date && sig.sederId === row.sederId && (sig.groupId == null || sig.groupId === row.groupId);

/**
 * The "unsigned" rows of one user, joined from every source, once per date + seder + group.
 * @param {string} userId
 * @param {string} today  the New York date
 * @param {Array<{ source: string, activity?: object[], unsigned?: object[], signed?: object[] }>} sources
 *   activity: { userId, date, sederId, groupId, marks, required } what the user marked (marks: distinct students present or late;
 *             required: true / false / null = not known)
 *   unsigned: { userId?, date, sederId, groupId, marks? } already decided by that source (the server's list for this user)
 *   signed:   { userId, date, sederId, groupId|null } a declaration; it counts only with this user's own id (a registrar's or an
 *             approval afterwards never does)
 * @returns {Array<{ userId, date, sederId, groupId, marks, source, sources }>}
 */
export function unsignedFor(userId, today, sources) {
  const list = [...(sources ?? [])].filter(Boolean).sort((a, b) => order(a.source) - order(b.source));
  const signed = list.flatMap(s => (s.signed ?? []).filter(x => x && x.userId === userId));
  const out = new Map();
  const add = (row, source) => {
    const r = { userId, date: row.date, sederId: row.sederId, groupId: row.groupId ?? null };
    if (!inWindow(r.date, today) || typeof r.sederId !== 'string' || !r.sederId) return;
    if (signed.some(sig => covers(sig, r))) return;
    const marks = Number.isFinite(row.marks) ? row.marks : null;
    const cur = out.get(slotKey(r));
    if (cur) {
      if (marks != null && (cur.marks == null || marks > cur.marks)) cur.marks = marks;
      if (!cur.sources.includes(source)) cur.sources.push(source);
      return;
    }
    out.set(slotKey(r), { ...r, marks, source, sources: [source] });
  };
  for (const s of list) {
    for (const a of s.activity ?? []) if (a && a.userId === userId && a.groupId && a.marks > 0 && a.required === true) add(a, s.source);
    for (const u of s.unsigned ?? []) if (u && (u.userId ?? userId) === userId) add(u, s.source);
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date) || a.sederId.localeCompare(b.sederId) || String(a.groupId).localeCompare(String(b.groupId)));
}

/** every "reminder shown" of one user, once per id (the same showing heard from two sources is one), oldest first */
export function mergeShown(userId, today, sources) {
  const list = [...(sources ?? [])].filter(Boolean).sort((a, b) => order(a.source) - order(b.source));
  const byId = new Map();
  for (const s of list) {
    for (const x of s.shown ?? []) {
      if (!x || typeof x.id !== 'string' || !x.id || (x.userId ?? userId) !== userId || !inWindow(x.date, today)) continue;
      const cur = byId.get(x.id);
      if (cur) { if (!cur.sources.includes(s.source)) cur.sources.push(s.source); continue; }
      byId.set(x.id, { id: x.id, userId, date: x.date, at: x.at ?? null, deviceId: x.deviceId ?? null, source: s.source, sources: [s.source] });
    }
  }
  return [...byId.values()].sort((a, b) => String(a.at ?? a.date).localeCompare(String(b.at ?? b.date)));
}

/** the counter: was a reminder shown today, and on how many different dates this week (Sunday to Saturday) */
export function shownCounts(shown, today) {
  const from = weekStart(today);
  const dates = new Set((shown ?? []).filter(x => x && x.date >= from && x.date <= today).map(x => x.date));
  return { today: dates.has(today), week: dates.size, weekStart: from };
}

/** everything the bubble needs for one user, from the given sources */
export function reminderFactsFrom(userId, today, sources) {
  const shown = mergeShown(userId, today, sources);
  return { today, unsigned: unsignedFor(userId, today, sources), shown, counts: shownCounts(shown, today) };
}
