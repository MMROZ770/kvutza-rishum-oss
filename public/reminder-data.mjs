// Round 23: the facts behind the reminder to a registrar who did not sign "סיימתי לרשום" (docs/decisions.md, 24.11; the plan
// "נתונים בלי רשת ותזכורת לרושם", chapter 4). What this device knows (public/offline.mjs: who marked here, who signed here, which
// reminders were shown here) and what the server sent (the user's saved /api/roster: declarationReminder, and his own declarations),
// joined by one rule (public/shared/reminder-rule.mjs). The Bluetooth mesh comes in a later stage, as one more source.
// The bubble (public/declaration.mjs) reads reminderFacts only, and calls recordReminderShown when it shows. Nothing here waits for
// the network, and nothing here touches the screen.
// Only a registrar gets a reminder (decision 8), and on a shared tablet each user gets only his own facts, while he is signed in.
import { kvGet, reminderRecordsOf, recordSigned, addReminderShown, flushReminderShown } from './offline.mjs';
import { reminderFactsFrom, requiredByConfig, nyDate, weekStart } from './shared/reminder-rule.mjs';

/** a declaration saved on this device (also offline, before sending it): recordSigned(userId, { sederId, date, groupId, clientKey }) */
export { recordSigned };

/**
 * What is known about one user's reminder, at once, also offline. Empty unless userId is the signed-in user (as saved on the
 * device) and his role is registrar.
 * @param {string} userId
 * @param {{ extra?: Array<{ source: string, unsigned?: object[], signed?: object[], shown?: object[] }> }} [options]
 *   more sources (the mesh, in a later stage), in the shapes of public/shared/reminder-rule.mjs
 * @returns {Promise<{ unsigned: Array<{ userId, date, sederId, groupId, marks, source, sources }>,
 *   shown: Array<{ id, userId, date, at, deviceId, source, sources }>, asOf: string, today: string,
 *   counts: { today: boolean, week: number, weekStart: string }, sources: string[] }>}
 *   unsigned: the seder + group rows he marked and did not sign (8 days); shown: the reminders shown to him (8 days, once per id);
 *   counts: shown today, and on how many dates this week (Sunday to Saturday); sources: where the facts came from.
 */
export async function reminderFacts(userId, { extra = [] } = {}) {
  const me = await kvGet('me').catch(() => null);
  if (!userId || me?.id !== userId || me.role !== 'registrar') {
    const now = Date.now() + ((await kvGet('clockOffsetMs').catch(() => 0)) ?? 0);
    const today = nyDate(now);
    return { unsigned: [], shown: [], asOf: new Date(now).toISOString(), today, counts: { today: false, week: 0, weekStart: weekStart(today) }, sources: [] };
  }
  const local = await reminderRecordsOf(userId);
  const roster = await kvGet(`roster:${userId}`).catch(() => null);
  const server = roster && typeof roster.declarationReminder === 'object' ? roster.declarationReminder : null;
  const sources = [{
    source: 'device',
    // whether a declaration was required: from the latest saved settings, worked out now (not kept with the mark)
    activity: local.activity.map(a => ({ ...a, required: requiredByConfig(roster?.declaration, a.date, a.groupId) })),
    signed: local.signed,
    shown: local.shown,
  }];
  const declarations = Array.isArray(roster?.declarations) ? roster.declarations : [];
  if (server || declarations.length) {
    sources.push({
      source: 'server',
      unsigned: Array.isArray(server?.unsigned) ? server.unsigned : [],
      // his own declarations as the server knows them (the list's yesterday and today, and the reminder's 8 days when it sends them)
      signed: [...declarations, ...(Array.isArray(server?.signed) ? server.signed : [])],
      shown: Array.isArray(server?.shown) ? server.shown : [],
    });
  }
  for (const s of Array.isArray(extra) ? extra : []) if (s && typeof s.source === 'string') sources.push(s);
  const facts = reminderFactsFrom(userId, local.today, sources);
  return { unsigned: facts.unsigned, shown: facts.shown, asOf: new Date(local.now).toISOString(), today: local.today, counts: facts.counts,
    sources: [...new Set(sources.map(s => s.source))] };
}

/**
 * The reminder was shown to a user: kept on this device at once (without waiting for the network), and sent to the server when
 * it can take it. date: the New York date it was shown on (default: today).
 */
export async function recordReminderShown(userId, { date } = {}) {
  const row = await addReminderShown(userId, { date });
  if (typeof navigator === 'undefined' || navigator.onLine !== false) flushReminderShown().catch(() => {});
  return row;
}
