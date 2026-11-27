// The phone app (24.11): "back to the code screen on the phone" in one wording for the tablets screen (public/screens/admin.mjs)
// and the AI card (src/android-tools.mjs). The setting itself is phone_idle (src/tablet-signin.mjs, phoneIdleMinutes).
// And the choices of the tablets' screen timeout beside it (the same card), in the same order.

/** the choices on the tablets screen: minutes without a touch; 0 = only on "יציאה" (default 12 hours) */
export const PHONE_IDLE_CHOICES = [30, 60, 120, 240, 480, 720, 1440, 0];

/** 30 -> "30 דקות", 60 -> "שעה", 120 -> "שעתיים", 480 -> "8 שעות", 90 -> "90 דקות" */
export function minutesText(m) {
  const n = Number(m);
  if (n === 1) return 'דקה';
  if (n < 60 || n % 60) return `${n} דקות`;
  const h = n / 60;
  return h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
}

/** the label of one choice: "אחרי 12 שעות", or 'רק בלחיצה על "יציאה"' for 0 */
export const phoneIdleLabel = m => (Number(m) ? `אחרי ${minutesText(m)}` : 'רק בלחיצה על "יציאה"');

/**
 * the choices with the saved value added when it is not one of them (set by the assistant or MCP), so "שמירה" keeps it: in its
 * place by size among the minutes, 0 always last
 */
function withCurrent(choices, current) {
  const c = Number(current);
  return !Number.isInteger(c) || c < 0 || choices.includes(c) ? choices
    : [...choices.filter(m => m && m < c), c, ...choices.filter(m => !m || m > c)];
}

/** the choices for a select, with the saved value added when it is not one of them (set by the assistant or MCP) */
export const phoneIdleOptions = current => withCurrent(PHONE_IDLE_CHOICES, current).map(m => [m, phoneIdleLabel(m)]);

/** round 16: the tablets' screen timeout (minutes without a touch; 0 = Android's own setting on the tablet) */
export const SCREEN_OFF_CHOICES = [5, 10, 15, 30, 60, 0];
export const screenOffLabel = m => (Number(m) ? `אחרי ${minutesText(m)}` : 'לפי הגדרת אנדרואיד בטאבלט');
/** the same for the screen timeout: a value set elsewhere (say 20, or 120) in its place by size, before "לפי הגדרת אנדרואיד" */
export const screenOffOptions = current => withCurrent(SCREEN_OFF_CHOICES, current).map(m => [m, screenOffLabel(m)]);
