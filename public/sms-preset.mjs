// העברת רשימת נמענים ונוסח מוכן למסך השליחה לרבים (/sms?tab=send&preset=<מזהה>), למשל מאסיפה או ממבחן.
// הרשימה נשמרת בלשונית הדפדפן בלבד (sessionStorage), כי היא יכולה להיות ארוכה מדי לכתובת. היא תקפה לשעה,
// ונשארת כל עוד הכתובת עם אותו מזהה פתוחה (כך שרענון של מסך השליחה לא מאבד אותה).
const KEY = 'sms-preset';
const TTL_MS = 60 * 60_000;

/**
 * @param {{ studentIds: string[], text?: string, subject?: string, channels?: Record<string, boolean>, source?: string }} preset
 *   channels: אילו ערוצים מסומנים מראש, באותם שמות כמו במסך השליחה (smsStudent, waStudent, emailStudent, smsParents...)
 * @returns {string} המזהה לכתובת
 */
export function setSmsPreset(preset) {
  const id = Math.random().toString(36).slice(2, 10);
  try { sessionStorage.setItem(KEY, JSON.stringify({ ...preset, id, at: Date.now() })); } catch { /* מצב פרטי: נפתח מסך שליחה רגיל */ }
  return id;
}

/** הרשימה שנשמרה עם המזהה הזה (או null) */
export function smsPreset(id) {
  if (!id) return null;
  try {
    const p = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    if (!p || p.id !== id || Date.now() - p.at > TTL_MS || !Array.isArray(p.studentIds)) return null;
    return p;
  } catch { return null; }
}
