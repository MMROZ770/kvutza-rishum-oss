// Round 22, test registration groups (registration_groups.is_test, migration 053).
//
// The user's rule: a test group's students are left out of every summary, list, report, the bot, the sheets and the automatic
// messages of the staff. Who still sees them:
// - the Google Play reviewer account (src/play-reviewer.mjs), whose whole world is its test group;
// - whoever picks the group explicitly in a filter (the group filter of the students list and of the attendance table, a group
//   named to the assistant or an MCP tool, a search in the parents' portal);
// - whoever opens or acts on one student by id (the card, an edit, a correction, a note, the bin, his tracking lists, his grades):
//   that is not a list;
// - a message (the user's decision): only to a student picked by hand, or to the test group picked in the group filter (SMS,
//   WhatsApp and mail in src/messages.mjs; in the parents' portal, src/portal-messages.mjs, also a filter that names the group).
//   Never through "everyone", a saved view, a tracking list or anything scheduled.
// Where:
// - the server's cache leaves them out of students() and report() unless asked (src/cache.mjs: tests = true, or the set of test
//   groups picked in a filter; a report asked for by student ids has them). studentsInScope (src/staff.mjs) is the cache, so every
//   list, summary and job built on it leaves them out by itself: the dashboard, the reports, the tracking lists and sheets, the bot
//   and its scheduled messages, Evant, the reminders' rules and morning report. studentInScope finds one student by id, test or not.
// - code that reads the cache's rows itself filters on group_is_test: the register screen and the tablets (rosterFor), the name
//   matching of attendance lists, the chavruta list, the study material.
// - SQL that reads the students table directly adds testFree() / TEST_FREE: the parents' default summaries (portal-notify), the
//   registrars' counts and pay (src/declarations.mjs) and the number of students in "מצב המערכת" (src/logs.mjs). portal-notify also
//   skips a test group's student in standing(), so a due summary of his makes no mail and no row.
// - Identifying a phone or an e-mail (whose number is this) is not a list, and does not look at test groups.

/** SQL condition on a students row by its alias: the student is not in a test group */
export const testFree = (alias = 's') => `NOT EXISTS (SELECT 1 FROM registration_groups tg WHERE tg.id = ${alias}.group_id AND tg.is_test)`;
/** the same, for a students row aliased "s" */
export const TEST_FREE = testFree('s');

/**
 * Whether the test group's students show for this principal and this request.
 * @param {object|null} me
 * @param {string|null} groupId
 * @param {true|Set<string>|string[]|null|undefined} tests  true = every test group; a set or list = only those groups (picked in a filter)
 */
export function showsTest(me, groupId, tests) {
  if (me?.reviewer) return true;
  if (tests === true) return true;
  if (!tests || !groupId) return false;
  return tests instanceof Set ? tests.has(groupId) : Array.isArray(tests) && tests.includes(groupId);
}

/**
 * The groups a filter tree picks by name (a "group" rule with "in", the default; never "notIn"), as a set, or null.
 * A test group among them counts as picked: e.g. a message whose filter is "group: the test group" (src/messages.mjs,
 * src/portal-messages.mjs). The caller decides where that applies: never to "everyone", a saved view or a tracking list.
 */
export function testGroupsNamed(filter) {
  const ids = new Set();
  const walk = n => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.rules)) { n.rules.forEach(walk); return; }
    if (n.field === 'group' && n.cmp !== 'notIn' && Array.isArray(n.values)) for (const v of n.values) if (v != null && v !== '') ids.add(String(v));
  };
  walk(filter);
  return ids.size ? ids : null;
}

/** the test groups picked in a request (?tests=a,b), as a set, or null */
export function testsParam(url) {
  const raw = url?.searchParams?.get('tests');
  if (!raw) return null;
  const ids = raw.split(',').map(x => x.trim()).filter(Boolean).slice(0, 20);
  return ids.length ? new Set(ids) : null;
}

/** whether one student is in a test group */
export async function isTestStudent(db, studentId) {
  if (!studentId) return false;
  return (await db.query('SELECT 1 FROM students s JOIN registration_groups g ON g.id = s.group_id WHERE s.id = $1 AND g.is_test', [String(studentId)])).rows.length > 0;
}
