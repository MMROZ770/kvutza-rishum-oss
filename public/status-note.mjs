// התראת המצב הקבועה (נייד): מצב החיבור ותור הרישומים, בהתראה שקטה אחת שמתעדכנת במקום.
// הקובץ רץ גם בדף וגם ב־Service Worker (כשהרישומים נשלחים ברקע), ולכן לא נוגע ב־window או ב־document.
//
// "קבועה": אתר לא יכול לבקש מהדפדפן התראה שאי אפשר להחליק הצידה. לכן: לחיצה עליה לא סוגרת אותה (sw.js),
// ואם היא הוחלקה הצידה, ה־Service Worker מציג אותה מחדש מיד (notificationclose). גם בכל עדכון מצב נבדק שהיא מוצגת.
// באנדרואיד, המספר על סמל האפליקציה וסמל המצב בשורת השעון נלקחים מההתראה הזו (Chrome באנדרואיד לא תומך ב־setAppBadge).
import { kvGet, kvSet, queueCounts } from './offline.mjs';

export const NOTE_TAG = 'rishum-sync';

/** קודי שגיאה לרישומים שהשרת לא קיבל, ולתקלות שליחה. הקוד מוצג לרושם, והפירוט המלא נמצא ברשימת התקלות. */
export const REJECT_CODES = {
  'outside-registration-window': 'R10', 'no-such-seder-that-day': 'R11', 'student-out-of-scope': 'R12', 'clock-ahead': 'R13', 'arrived-after-device-synced': 'R14',
  'device-revoked': 'R20', 'unknown-device': 'R21', 'bad-signature': 'R22', 'session-not-valid-at-mark-time': 'R30', 'session-not-bound-to-device': 'R31',
  'unknown-user-or-student': 'R40', malformed: 'R41', 'server-error': 'R90', 'no-declaration-group': 'R15',
};
export const rejectCode = reason => REJECT_CODES[reason] ?? 'R99';

/** פס התקדמות דק בטקסט (התראה של אתר לא מאפשרת עיצוב): שתים־עשרה משבצות דקות ואחוז */
export const greenBar = (done, total) => {
  const ratio = total ? Math.min(1, done / total) : 0;
  const n = Math.round(ratio * 12);
  return `${'▰'.repeat(n)}${'▱'.repeat(12 - n)}  ${Math.round(ratio * 100)}%`;
};

/**
 * הטקסט שמתאר את המצב עכשיו.
 * @param {{ online: boolean, pending: number, sent: number, rejected: number, batchTotal?: number, error?: string|null, justSynced?: boolean }} s
 */
export function statusText(s) {
  const waiting = s.pending + s.sent;
  if (s.error) return { title: 'שגיאה ברישום הנוכחות', body: `נא לפנות למנהל המערכת. קוד שגיאה ${s.error} · ${waiting} רישומים שמורים במכשיר`, tone: 'error' };
  // round 16 (the user): connected only when the server answers; no count of waiting marks, and "עדכונים" (not only marks wait now)
  if (!s.online) return waiting
    ? { title: 'אופליין', body: 'יש עדכונים שממתינים לשליחה. הם יישלחו לבד כשהחיבור לשרת יחזור.', tone: 'offline' }
    : { title: 'אופליין', body: 'אין עדכונים שממתינים לשליחה.', tone: 'offline' };
  if (s.pending) {
    const total = Math.max(s.batchTotal ?? 0, s.pending);
    const done = total - s.pending;
    return { title: 'מסנכרן…', body: `${Math.round((done / total) * 100)}% הושלמו\n${greenBar(done, total)}`, tone: 'busy' };
  }
  if (s.justSynced) return { title: 'הכל עודכן', body: `100% הושלמו\n${greenBar(1, 1)}`, tone: 'ok' };
  return { title: 'מחובר', body: 'הכל מעודכן.', tone: 'ok' };
}

/** פעילה, אלא אם המשתמש כיבה אותה. בטאבלט של רושם היא מופעלת כברירת מחדל (app.mjs), ומוצגת רק אם יש הרשאה להתראות. */
export const noteEnabled = async () => (await kvGet('statusNote').catch(() => false)) === true;
export const setNoteEnabled = on => kvSet('statusNote', !!on);
/** המשתמש בחר בעצמו (הפעיל או כיבה): לא מפעילים לו שוב אוטומטית */
export const noteChosen = async () => (await kvGet('statusNote').catch(() => undefined)) !== undefined;

async function isShowing(registration) {
  try { return (await registration.getNotifications({ tag: NOTE_TAG })).length > 0; } catch { return false; }
}

/**
 * מציג או מעדכן את ההתראה. registration: ה־ServiceWorkerRegistration (בדף: navigator.serviceWorker.ready; ב־SW: self.registration).
 * extra: { online, error, force } (force: להציג מחדש גם אם הטקסט לא השתנה, למשל אחרי שהוחלקה הצידה)
 * online: true / false; null = "מתחבר…" לרגע: לא משנים את מה שמוצג, אלא אם מספר הממתינים השתנה (אז לפי המצב האחרון שדווח);
 * בלי online (ב־SW, אחרי שההתראה הוחלקה): המצב האחרון שדווח.
 * Round 22: one report at a time, in the order asked. Two at once (a quick "connecting" and then "connected") could finish the other
 * way round, and leave the app showing the older state.
 */
let reports = Promise.resolve();
// round 22: "הכל עודכן · 100% הושלמו" is shown for a moment after a send, then "מחובר · הכל מעודכן" (it used to stay until the next
// mark, and the tablet's notification looked stuck at 100%)
const SYNCED_MS = 3000;
let syncedTimer = null;
export function updateStatusNote(registration, extra = {}) {
  // a report that hangs (storage held by another tab) does not hold the ones after it for more than a few seconds
  const run = reports.then(() => Promise.race([writeStatusNote(registration, extra), new Promise(resolve => setTimeout(resolve, 4000))]));
  reports = run.catch(() => {});
  return run;
}

async function writeStatusNote(registration, extra) {
  try {
    // inside the Android app the app shows the notification itself (a real one that stays, and the number on the icon): same text, sent over the bridge
    const app = typeof window !== 'undefined' && window.RishumNative && typeof window.RishumNative.setStatus === 'function' ? window.RishumNative : null;
    if (!app && (!registration?.showNotification || !(await noteEnabled()))) return;
    if (!app && typeof Notification !== 'undefined' && Notification.permission !== 'granted') return;
    const counts = await queueCounts().catch(() => ({ pending: 0, sent: 0, rejected: 0 }));
    const prev = (await kvGet('statusNoteState').catch(() => null)) ?? {};
    const waiting = (counts.pending ?? 0) + (counts.sent ?? 0);
    // round 22: a moment of "connecting" (a page that just opened, the network just back) does not flash "offline" in the app's code
    // screen and notification; they keep what they show (the app's own view of the network meanwhile), until the channel decides.
    // Only a change in what waits is sent meanwhile, with the state reported last.
    if (extra.online === null && !extra.force && (prev.online === undefined
      || (prev.waiting === waiting && prev.pending === (counts.pending ?? 0) && (prev.error ?? null) === (extra.error ?? null)))) return;
    const online = extra.online ?? prev.online ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
    // גודל המנה הנוכחית: הכי הרבה שהמתינו מאז הפעם האחרונה שהתור היה ריק
    const batchTotal = waiting ? Math.max(prev.batchTotal ?? 0, waiting) : 0;
    // "הכל עודכן · 100% הושלמו" אחרי שליחה (ולא מתחלף מיד ב"מחובר"), עד שהשרת אישר הכל ועוד 3 שניות, ואז "מחובר · הכל מעודכן".
    // רישום שהשרת כבר קיבל ורק מחכה לאישור הסופי נחשב "סונכרן" (כמו בסרגל העליון). בלי זה, לשנייה וחצי בין השליחה לאישור
    // הוצג "0 רישומים ממתינים" ורק אחר כך "X מתוך X סונכרנו".
    const syncedCount = (counts.pending ?? 0) || !online || extra.error ? 0 : (prev.batchTotal ?? 0) > 0 ? Math.max(prev.batchTotal, batchTotal) : (prev.syncedCount ?? 0);
    const now = Date.now();
    const syncedAt = syncedCount > 0 ? ((prev.syncedCount ?? 0) > 0 && prev.syncedAt ? prev.syncedAt : now) : 0;
    const justSynced = syncedCount > 0 && (waiting > 0 || now - syncedAt < SYNCED_MS);
    const text = statusText({ online, pending: counts.pending ?? 0, sent: 0, rejected: counts.rejected ?? 0, batchTotal, error: extra.error ?? null, justSynced, syncedCount });
    const key = `${text.title}|${text.body}`;
    await kvSet('statusNoteState', { batchTotal, key, syncedCount, syncedAt, online, waiting, pending: counts.pending ?? 0, error: extra.error ?? null });
    // the final state is reported by itself once the moment is over, also when nothing else happens meanwhile (while the server
    // has not confirmed everything yet, its confirmation reports again)
    clearTimeout(syncedTimer);
    if (justSynced && !waiting) syncedTimer = setTimeout(() => updateStatusNote(registration, { error: extra.error ?? null }), Math.max(SYNCED_MS - (now - syncedAt), 0) + 250);
    if (app) {
      const total = Math.max(batchTotal, counts.pending ?? 0);
      try { app.setStatus(JSON.stringify({ ...text, waiting, pending: counts.pending ?? 0, done: total - (counts.pending ?? 0), total, online, error: extra.error ?? null })); } catch { /* the app is closing */ }
      return;
    }
    // מספר הרישומים שממתינים מוצג גם על סמל האפליקציה, איפה שהמכשיר תומך בזה (מחשב, אייפון). באנדרואיד: לפי ההתראה.
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    try { if (waiting && nav?.setAppBadge) await nav.setAppBadge(waiting); else if (!waiting && nav?.clearAppBadge) await nav.clearAppBadge(); } catch { /* לא נתמך */ }
    // אותו מצב, וההתראה עדיין מוצגת: לא מחליפים אותה (כדי שלא תקפוץ). אם היא נעלמה, מציגים מחדש.
    if (prev.key === key && !extra.force && await isShowing(registration)) return;
    // badge: הסמל הקטן בשורת השעון של אנדרואיד. סמל שונה לכל מצב: ✓ מחובר, ↑ מסנכרן, אופליין, ! שגיאה
    await registration.showNotification(text.title, { body: text.body, tag: NOTE_TAG, renotify: false, silent: true, requireInteraction: true,
      icon: '/icon-192.png', badge: `/badge-${text.tone}.png`, dir: 'rtl', lang: 'he', data: { url: '/register', statusNote: true }, timestamp: Date.now() });
  } catch { /* התראה היא תוספת; כישלון שלה לא נוגע לרישום עצמו */ }
}

export async function clearStatusNote(registration) {
  try { for (const n of await registration.getNotifications({ tag: NOTE_TAG })) n.close(); await kvSet('statusNoteState', {}); } catch { /* אין התראות */ }
  try { await navigator.clearAppBadge?.(); } catch { /* לא נתמך */ }
}
