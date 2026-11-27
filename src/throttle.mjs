// הגנה מניחוש סיסמאות ומבוטים: מגבלת קצב לכל כתובת IP ולכל חשבון, עם המתנה שגדלה אחרי כל ניסיון כושל.
//
// - ניסיונות כושלים: הראשונים חופשיים; אחריהם כל ניסיון נוסף דורש המתנה שמכפילה את עצמה (15 שניות, 30, דקה...) עד תקרה.
//   אין נעילה קבועה שדורשת מנהל: נעילה כזו הייתה מאפשרת לכל אחד לנעול חשבון של איש צוות בכוונה.
// - כניסה מוצלחת מאפסת את הספירה של החשבון.
// - הספירה בזיכרון השרת (שרת אחד ב־Heroku). הפעלה מחדש מאפסת אותה, וזה בסדר: היא עוצרת ניחוש מהיר, לא שומרת היסטוריה.
//   ההיסטוריה נשמרת ביומן הכניסות (auth.blocked, auth.login_failed).
import { randomBytes } from 'node:crypto';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const errorCode = status => `E${status}-${Array.from(randomBytes(6), b => CODE_CHARS[b % CODE_CHARS.length]).join('')}`;

/** הכללים לכל סוג בקשה: כמה כישלונות חופשיים בחלון, וההמתנה הבסיסית והמרבית אחריהם */
export const RULES = {
  password: { free: 5, windowMs: 15 * 60_000, baseMs: 15_000, maxMs: 15 * 60_000 },        // לפי חשבון
  passwordIp: { free: 40, windowMs: 15 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 },     // לפי כתובת IP (כל החשבונות יחד; כל הטאבלטים בישיבה יוצאים מאותה כתובת)
  code: { free: 10, windowMs: 60 * 60_000, baseMs: 15 * 60_000, maxMs: 15 * 60_000 },     // קוד שגוי לאותו מייל: 10 בשעה, ואז 15 דקות (מדיניות הכניסה, סבב 15)
  // סבב 11: קוד רושם באתר (4 עד 6 ספרות, בלי שליחה): המתנה ארוכה יותר אחרי 5 שגויים, עד 6 שעות לחשבון
  regcode: { free: 5, windowMs: 60 * 60_000, baseMs: 5 * 60_000, maxMs: 6 * 60 * 60_000 },
  regcodeIp: { free: 30, windowMs: 15 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 },
  regcodeDay: { free: 15, windowMs: 24 * 60 * 60_000, baseMs: 6 * 60 * 60_000, maxMs: 24 * 60 * 60_000 },   // לחשבון, ביממה
  codeIp: { free: 300, windowMs: 10 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 },     // לפי IP רק תקרה גבוהה: גולשי נטפרי ורימון חולקים כתובות
  passkeyIp: { free: 20, windowMs: 15 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 },
  passwordChange: { free: 5, windowMs: 15 * 60_000, baseMs: 15_000, maxMs: 15 * 60_000 }, // סיסמה נוכחית שגויה, לפי משתמש
  token: { free: 20, windowMs: 15 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 },          // OAuth / MCP: מפתחות שגויים מאותה כתובת
  webhook: { free: 30, windowMs: 15 * 60_000, baseMs: 10_000, maxMs: 15 * 60_000 },        // כתובות webhook עם מפתח או חתימה שגויים
  marks: { free: 300, windowMs: 10 * 60_000, baseMs: 30_000, maxMs: 15 * 60_000 },        // רישומים מזויפים (מכשיר לא מוכר, חתימה שגויה)
  // round 22: mesh envelopes that fail before they are verified (format, unknown device, bad signature), by IP, in the relay's
  // own throttle (src/mesh.mjs). High: every tablet in the yeshiva leaves from one address. The Play Integrity route the same way,
  // and the carry (POST /api/mesh/carry) under its own key, so a flood of forged carries never blocks the members' relay.
  meshForged: { free: 300, windowMs: 10 * 60_000, baseMs: 30_000, maxMs: 15 * 60_000 },
};

/** מגבלות קצב פשוטות (בלי קשר להצלחה): כמה בקשות מותרות בחלון זמן */
export const RATES = {
  // round 15, the sign-in policy: counted by the address or number, not by IP (NetFree and Rimon users share addresses)
  codeSendMinute: { max: 1, windowMs: 60_000 },       // קוד לאותה כתובת או אותו מספר: פעם בדקה
  codeSend: { max: 5, windowMs: 60 * 60_000 },        // עד 5 בשעה
  codeSendDay: { max: 10, windowMs: 24 * 60 * 60_000 },   // עד 10 ביממה
  codeSendIp: { max: 300, windowMs: 10 * 60_000 },    // לפי IP: תקרה גבוהה בלבד
  loginIp: { max: 300, windowMs: 10 * 60_000 },       // כל ניסיונות הכניסה מאותה כתובת IP: תקרה גבוהה בלבד
  passkeyOptions: { max: 300, windowMs: 15 * 60_000 },  // כל מסך כניסה פתוח מבקש אתגר חדש כל 4 דקות (מילוי אוטומטי)
  passkeyRegister: { max: 20, windowMs: 60 * 60_000 },
  // round 22, the Bluetooth mesh (POST /api/mesh/relay): counted by the device, never by IP (every tablet in the yeshiva
  // leaves from one address). A device sends at most every few seconds; this only stops a runaway loop.
  meshRelay: { max: 60, windowMs: 60_000 },
  // round 22, the carry (POST /api/mesh/carry): a phone nobody signed in to has no device row, so every request counts.
  // By IP: a ceiling only, as the other IP limits here (every phone in the yeshiva leaves from one address: about ten carriers
  // at their full rate). By the phone's key, once its signature checked out: one request every 30 seconds on average.
  meshCarryIp: { max: 300, windowMs: 10 * 60_000 },
  meshCarryKey: { max: 20, windowMs: 10 * 60_000 },
  // round 22: GET /api/mesh/keys (public: the keys and the search windows), by IP. A ceiling only: a phone asks about once an
  // hour and a page rarely, and all of them share the yeshiva's address.
  meshKeysIp: { max: 600, windowMs: 10 * 60_000 },
  // round 22: Play Integrity checks (POST /api/devices/integrity): a phone asks once a day, or every 3 hours while it is not trusted
  integrityIp: { max: 120, windowMs: 10 * 60_000 },
  integrityDevice: { max: 10, windowMs: 60 * 60_000 },
};

/** How many keys each of a throttle's maps keeps; one more and the map is cleared, so a flood of new keys cannot fill the memory */
export const THROTTLE_CAPACITY = 20_000;

/**
 * capacity: THROTTLE_CAPACITY, except in a test that floods past it (createApp's throttleCapacity, tests only). Anything but a
 * positive whole number (null, 0, a string) is THROTTLE_CAPACITY: a capacity that never clears, or always does, is not one.
 */
export function createThrottle({ clock = () => Date.now(), capacity: asked = THROTTLE_CAPACITY } = {}) {
  const capacity = Number.isSafeInteger(asked) && asked > 0 ? asked : THROTTLE_CAPACITY;
  const fails = new Map();     // key -> { list: [t...], until }
  const hits = new Map();      // key -> [t...]
  const logged = new Map();    // key -> t: חסימה נרשמת ביומן פעם אחת לכל תקופת חסימה
  const trim = map => { if (map.size > capacity) map.clear(); };

  return {
    capacity,
    /** האם מותר לנסות עכשיו. אם לא: כמה שניות לחכות */
    check(key) {
      const f = fails.get(key);
      const wait = f?.until ? f.until - clock() : 0;
      return wait > 0 ? { ok: false, retryAfter: Math.ceil(wait / 1000) } : { ok: true };
    },
    /** ניסיון כושל: אחרי הכישלונות החופשיים, המתנה שמכפילה את עצמה */
    fail(key, rule) {
      const t = clock();
      const f = fails.get(key) ?? { list: [], until: 0 };
      f.list = f.list.filter(x => t - x < rule.windowMs);
      f.list.push(t);
      const over = f.list.length - rule.free;
      if (over > 0) f.until = t + Math.min(rule.maxMs, rule.baseMs * 2 ** (over - 1));
      fails.set(key, f);
      trim(fails);
      return over > 0 ? Math.ceil((f.until - t) / 1000) : 0;
    },
    success(key) { fails.delete(key); },
    /** מגבלת קצב: true אם מותר (ונספר), false אם עבר את המכסה */
    rate(key, { max, windowMs }) {
      const t = clock();
      const list = (hits.get(key) ?? []).filter(x => t - x < windowMs);
      if (list.length >= max) { hits.set(key, list); return { ok: false, retryAfter: Math.ceil((list[0] + windowMs - t) / 1000) }; }
      list.push(t);
      hits.set(key, list);
      trim(hits);
      return { ok: true };
    },
    /** חסימה שעוד לא נרשמה ביומן (כדי לא להציף את היומן בזמן מתקפה) */
    firstBlock(key, retryAfter) {
      const t = clock();
      if ((logged.get(key) ?? 0) > t) return false;
      logged.set(key, t + Math.max(60_000, retryAfter * 1000));
      trim(logged);
      return true;
    },
    reset() { fails.clear(); hits.clear(); logged.clear(); },
  };
}

/** "בעוד 3 דקות" / "בעוד 40 שניות" */
export function waitText(seconds) {
  if (seconds < 60) return `בעוד ${Math.max(1, seconds)} שניות`;
  const m = Math.ceil(seconds / 60);
  return m === 1 ? 'בעוד דקה' : `בעוד ${m} דקות`;
}

/** מזהה חשבון מוסתר לחצאין ליומן (בלי לשמור את מה שהוקלד במלואו כשהחשבון לא קיים) */
export function maskIdent(ident) {
  const s = String(ident ?? '');
  if (!s) return '';
  if (s.includes('@')) { const [a, d] = s.split('@'); return `${a.slice(0, 2)}…@${d}`; }
  return s.length <= 3 ? `${s[0]}…` : `${s.slice(0, 3)}…${s.slice(-2)}`;
}

/** אמת לכל היותר פעם אחת לכל מפתח בחלון זמן: כדי לרשום תקלה פעם אחת, ולא על כל בקשה בזמן הצפה */
const seenOnce = new Map();
export function onceEvery(key, ms = 10 * 60_000) {
  const t = Date.now();
  if ((seenOnce.get(key) ?? 0) > t) return false;
  seenOnce.set(key, t + ms);
  if (seenOnce.size > 5000) seenOnce.clear();
  return true;
}
