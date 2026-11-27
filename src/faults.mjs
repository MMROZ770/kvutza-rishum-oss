// רשימת התקלות: כל חריגה מוכרעת אוטומטית (מתקבלת או נדחית), ורק מתועדת כאן כדי שהמנהל יוכל לראות מה קרה.
export async function recordFault(q, { kind, severity = 'warn', summary, details = null, userId = null, deviceId = null, studentId = null }) {
  try {
    await q.query('INSERT INTO faults (kind, severity, summary, details, user_id, device_id, student_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [kind, severity, String(summary).slice(0, 300), details && JSON.stringify(details), userId, deviceId, studentId]);
  } catch (error) {
    console.error('fault not recorded', error.message);   // תיעוד תקלה לעולם לא מפיל את הפעולה עצמה
  }
}

export const FAULT_TEXT = {
  'no-such-seder-that-day': 'רישום לסדר שלא מתקיים באותו יום. הרישום לא התקבל.',
  'student-out-of-scope': 'רישום לתלמיד שאינו בקבוצות של הרושם. הרישום לא התקבל.',
  'outside-registration-window': 'רישום אחרי שחלון הרישום נסגר. הרישום לא התקבל.',
  'clock-ahead': 'שעון הטאבלט מקדים בהרבה.',
  'arrived-after-device-synced': 'רישום שהגיע הרבה אחרי שהטאבלט כבר שלח רישומים מאוחרים ממנו.',
  'unknown-device': 'רישום ממכשיר שאינו רשום במערכת. הרישום לא התקבל.',
  'device-revoked': 'רישום ממכשיר שבוטל. הרישום לא התקבל.',
  'bad-signature': 'רישום עם חתימה לא תקינה. הרישום לא התקבל.',
  'session-not-valid-at-mark-time': 'רישום שנעשה כשהמשתמש לא היה מחובר. הרישום לא התקבל.',
  'session-not-bound-to-device': 'רישום מחיבור שאינו שייך למכשיר החותם. הרישום לא התקבל.',
  'unknown-user-or-student': 'רישום עם משתמש או תלמיד לא מוכרים. הרישום לא התקבל.',
};
