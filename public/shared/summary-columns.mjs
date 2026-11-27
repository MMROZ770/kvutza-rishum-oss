// The attendance summary columns: one rule, used by every place that shows them (the staff's screens, the reports, the PDF, the
// parents' portal through the API, the assistant and MCP; the server builds them once, in src/cache.mjs).
// A seder counted inside another (נגלה מוצ"ש inside נגלה אחה"צ, a test seder inside חסידות ערב) has no column of its own: its marks
// add to the column of the seder it counts in, its main seder. A column's name and short name are always its main seder's own,
// whatever the sort order, the times or the active state of the sedarim counted in it, and never a slot's: the last slot of a
// column on a day may be a seder counted in it (the live site, 2026-11-25: two test sedarim counted in חסידות ערב, sorted after it,
// and the column was called "בדיקה טכנית 1", the last of them, until they were turned off).

/** The column a seder's marks are summed into: the seder it counts in (summary_bucket), or its own id */
export function columnIdOf(seder) {
  const target = seder?.summary_bucket;
  return target && target !== seder.id ? String(target) : seder.id;
}

/** A seder that has a column of its own (it is not counted in another) */
export const isMainSeder = seder => columnIdOf(seder) === seder.id;

/**
 * The summary columns, in the sedarim's order: one for each main seder that is not a one-time seder, named after that seder.
 * @param {Array<{ id: string, name: string, short_name?: string|null, summary_bucket?: string|null, is_one_time?: boolean, sort_order?: number }>} sedarim  rows of rishum.sedarim
 * @returns {Array<{ id: string, name: string, shortName: string }>}
 */
export function summaryColumns(sedarim) {
  return [...(sedarim ?? [])].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    .filter(s => isMainSeder(s) && !s.is_one_time)
    .map(s => ({ id: s.id, name: s.name, shortName: s.short_name ?? s.name }));
}

/**
 * The label of each column by its id, from the columns alone (a report's buckets, the API's sedarim). Never from the slots.
 * @param {Array<{ id: string, name: string, shortName?: string|null }>} columns
 * @returns {Map<string, { name: string, shortName: string }>}
 */
export function columnLabels(columns) {
  return new Map((columns ?? []).map(c => [c.id, { name: c.name, shortName: c.shortName ?? c.name }]));
}
