// How a document the system makes is dated on Shabbat and Yom Tov (the user, 2026-11-25; plan 4.4 R2, decision 7.7).
// A file made on Shabbat or Yom Tov is never dated by the day it was made:
// - the civil day before them (from the midnight it starts at) says ערב: on Friday "ערש״ק פ׳ {parsha}", before Yom Tov
//   "ערב {the holiday}";
// - from the midnight at the start of the first day of rest to the midnight at the end of the last one it says מוצאי:
//   "מוצ״ש פ׳ {parsha}" after Shabbat, "מוצאי {the holiday}" after Yom Tov.
// Shabbat and Yom Tov next to each other are one block: its start by its first day and its end by its last ("מוצ״ש פ׳ …" when
// the block ends on a Shabbat). A day that is both Shabbat and Yom Tov is named by the holiday. The diaspora calendar
// (@hebcal/core, il = false, flags.CHAG), and the civil day by New York, as every date of the system.
import { HDate, HebrewCalendar, flags, months } from '@hebcal/core';
import { localDate, weekdayOf, addDays } from './schedule.mjs';
import { parshaOf } from './portal-card.mjs';

const hdate = iso => new HDate(new Date(`${iso}T12:00:00Z`));
const chagMemo = new Map();
/** Yom Tov in the diaspora (a day that is assur bemelacha: not Chol HaMoed, not a fast) */
export function isChag(iso) {
  let hit = chagMemo.get(iso);
  if (hit === undefined) {
    hit = (HebrewCalendar.getHolidaysOnDate(hdate(iso), false) ?? []).some(e => (e.getFlags() & flags.CHAG) !== 0);
    if (chagMemo.size > 5000) chagMemo.clear();
    chagMemo.set(iso, hit);
  }
  return hit;
}
const isShabbat = iso => weekdayOf(iso) === 6;
const isRest = iso => isShabbat(iso) || isChag(iso);

/**
 * The name of a Yom Tov in the date line, by its Hebrew day (the user's wording, 2026-11-25): ערב / מוצאי ראש השנה, יום
 * הכיפורים, חג הסוכות, חג הפסח (the first days), חג השבועות; ערב שמיני עצרת and מוצאי שמחת תורה; ערב שביעי של פסח and מוצאי
 * אחרון של פסח. So "ערב" is followed by the name of a block's first day and "מוצאי" by the name of its last.
 */
const CHAG_NAME = {
  [months.TISHREI]: { 1: 'ראש השנה', 2: 'ראש השנה', 10: 'יום הכיפורים', 15: 'חג הסוכות', 16: 'חג הסוכות', 22: 'שמיני עצרת', 23: 'שמחת תורה' },
  [months.NISAN]: { 15: 'חג הפסח', 16: 'חג הפסח', 21: 'שביעי של פסח', 22: 'אחרון של פסח' },
  [months.SIVAN]: { 6: 'חג השבועות', 7: 'חג השבועות' },
};
/** A Shabbat of Chol HaMoed has no parsha of its own: it is named by the festival */
const CHOL_HAMOED = { [months.TISHREI]: [17, 21, 'חול המועד סוכות'], [months.NISAN]: [17, 20, 'חול המועד פסח'] };
function chagName(iso) {
  const hd = hdate(iso);
  return CHAG_NAME[hd.getMonth()]?.[hd.getDate()] ?? null;
}
/** what follows ערש״ק / מוצ״ש: "פ׳ וישלח"; on a Shabbat of Chol HaMoed "חול המועד פסח"; otherwise nothing */
function shabbatName(iso) {
  const parsha = parshaOf(iso);
  if (parsha) return `פ׳ ${parsha}`;
  const hd = hdate(iso);
  const [from, to, name] = CHOL_HAMOED[hd.getMonth()] ?? [];
  return name && hd.getDate() >= from && hd.getDate() <= to ? name : '';
}
const joined = (head, tail) => (tail ? `${head} ${tail}` : head);

/**
 * How a document made on a civil day ('YYYY-MM-DD', New York) is dated, or null on an ordinary day.
 * @returns {{ text: string, date: string }|null}
 *   text: "ערש״ק פ׳ וישלח", "מוצ״ש פ׳ וישלח", "ערב חג השבועות", "מוצאי חג השבועות" (Hebrew gershayim and geresh);
 *   date: the civil day the text speaks of, for the Hebrew date next to it: the day itself before a block (ערב), and the last
 *   day of the block inside it (מוצאי), so a file made on the first day of a two-day Yom Tov carries the date of the second.
 */
export function restDayText(iso) {
  if (isRest(iso)) {
    let end = iso;
    for (let k = 0; k < 7 && isRest(addDays(end, 1)); k++) end = addDays(end, 1);
    const name = isChag(end) ? chagName(end) : null;
    return { text: name ? `מוצאי ${name}` : joined('מוצ״ש', shabbatName(end)), date: end };
  }
  const first = addDays(iso, 1);
  if (!isRest(first)) return null;
  const name = isChag(first) ? chagName(first) : null;
  return { text: name ? `ערב ${name}` : joined('ערש״ק', shabbatName(first)), date: iso };
}

/** the same for a moment: its civil day in New York */
export const restDayAt = (at = new Date()) => restDayText(localDate(at));
