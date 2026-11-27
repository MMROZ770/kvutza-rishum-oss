// APK 1.6.2: what the Android app on a revoked device does with what it keeps, in one wording for the tablets screen
// (public/screens/admin.mjs), the security screen (public/security.mjs) and the AI cards (src/android-tools.mjs,
// src/security-tools.mjs). Only the app from 1.6.2 (versionCode 35) sends what waits and then deletes (android/.../Revoked.kt).
// An older app deletes nothing. A revoked tablet gets no update from the server any more (src/android.mjs answers a revoked
// device with "revoked" only), and an app updated after the revocation (by hand, or a phone from Google Play) deletes only if it
// still holds the device's number, which the page drops as soon as it hears of the revocation: so it is not promised.

/** the first versionCode that deletes (1.6.2) */
export const WIPES_FROM = 35;

const parse = info => {
  if (!info) return null;
  if (typeof info === 'object') return info;
  try { const o = JSON.parse(info); return o && typeof o === 'object' ? o : null; } catch { return null; }
};

/** the device's app, from its native_info: { wipes, version } (version: "1.6.1"), or null for a browser (no app reported) */
export function deviceApp(info) {
  const n = parse(info);
  if (!n) return null;
  const version = String(n.app ?? '').replace(/[^\d.]/g, '').slice(0, 12);
  return { wipes: Number(n.versionCode) >= WIPES_FROM, version };
}

const TAKEN = 'רישומים שנחתמו בו לפני הביטול עדיין יתקבלו כשיישלחו.';
const UPDATE_FIRST = 'כדי שיימחקו, צריך לעדכן את האפליקציה לגרסה 1.6.2 ומעלה לפני הביטול.';
// the count is in the audit log only from the device's own signed report (not by the one-day safety net, not without its app key)
const LOST = 'מה שלא יישלח יימחק, ומספרם יירשם ביומן הפעולות כשהמכשיר מדווח.';

/** one device (the tablets screen, the AI card): what happens to what it keeps, after "new marks from it are refused" */
export function revokeOneText(info) {
  const app = deviceApp(info);
  if (!app) return TAKEN;                         // a browser keeps its queue and sends it
  if (app.wipes) return `האפליקציה במכשיר (מגרסה 1.6.2) תנסה קודם לשלוח את הרישומים שממתינים (עד דקה, כשיש רשת), ואחר כך תמחק ממנו את הנתונים שנשמרו בו. ${LOST}`;
  return `${TAKEN} האפליקציה במכשיר (${app.version ? `גרסה ${app.version}` : 'גרסה ישנה'}) לא מוחקת את הנתונים שבו, וגם עדכון אחרי הביטול לא מבטיח שיימחקו. ${UPDATE_FIRST}`;
}

/**
 * "Sign out of all devices" with revoking the tablets (the security screen, the AI card): devices = [{ label, info }] (info: the
 * device's native_info), each device once. The apps from 1.6.2 send first and delete, with everybody's marks on the tablet; older
 * apps keep everything (update first); a browser keeps its queue and sends it (no app to update). Each kind is named when they differ.
 */
export function revokeManyText(devices) {
  const list = (devices ?? []).map(d => ({ label: String(d.label ?? 'טאבלט'), app: deviceApp(d.info) }));
  const wipes = list.filter(d => d.app?.wipes);
  const old = list.filter(d => d.app && !d.app.wipes);
  const browsers = list.filter(d => !d.app);
  const names = ds => ds.map(d => `"${d.label}"`).join(', ');
  const parts = [];
  if (wipes.length && wipes.length === list.length) {
    parts.push(`האפליקציה בהם (מגרסה 1.6.2) תנסה קודם לשלוח את הרישומים שממתינים (עד דקה, כשיש רשת), ואחר כך תמחק את הנתונים שנשמרו בהם, כולל הרישומים של כל הרושמים בטאבלט. ${LOST}`);
  } else if (wipes.length) {
    parts.push(`ב־${names(wipes)} (גרסה 1.6.2 ומעלה) האפליקציה תנסה קודם לשלוח את הרישומים שממתינים (עד דקה, כשיש רשת), ואחר כך תמחק את הנתונים שנשמרו ${wipes.length === 1 ? 'בו' : 'בהם'}, כולל הרישומים של כל הרושמים בטאבלט. ${LOST}`);
  }
  if (old.length) {
    const versions = [...new Set(old.map(d => `גרסה ${d.app.version || 'ישנה'}`))].join(', ');
    parts.push(`ב־${names(old)} (${versions}) הנתונים לא יימחקו, ורישומים שנחתמו שם לפני הביטול עדיין יתקבלו כשיישלחו. ${UPDATE_FIRST}`);
  }
  if (browsers.length) parts.push(`ב־${names(browsers)} (דפדפן) רישומים שנחתמו שם לפני הביטול עדיין יתקבלו כשיישלחו.`);
  return parts.join(' ');
}
