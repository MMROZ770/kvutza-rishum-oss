// יכולות שאפשר להפעיל ולכבות. האדמין קובע לכל המערכת (ההגדרה features), וכל משתמש יכול לכבות לעצמו יכולת שהאדמין השאיר פעילה
// (העדפה אישית בשם features). יכולת חדשה שמתווספת למערכת נרשמת כאן, וכך היא מקבלת מתג אצל האדמין ואצל כל משתמש.
import { audit, getSetting } from './store.mjs';
import { can } from './permissions.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });

/**
 * Round 15, the user's decision (21-22.11.2026): the settings screen keeps only "marks that do not count", passkeys and the
 * Cloudflare check; the bot's three switches (place: 'bot') show on the bot screen. Everything else is always on:
 * Round 15, the user's decision: these are always on and have no switch (neither the admin's nor a personal one):
 * self_enroll, auto_refresh, sheets_export, grades_grid, tracking, mail_fold_quotes (the quoted mail is folded, one click opens it),
 * attendance_text (the attendance list by SMS or
 * WhatsApp is one of the bot's functions). The code that still asks about them always gets "on" (public/ctx.mjs).
 */
export const ALWAYS_ON = Object.freeze(['self_enroll', 'auto_refresh', 'sheets_export', 'grades_grid', 'tracking', 'attendance_text', 'mail_fold_quotes', 'student_menu', 'returned_hint', 'ai_draft', 'ai_history', 'ai_files', 'reminders', 'saved_views', 'chavrutas', 'study', 'mail_quick', 'filter_text', 'approval_templates', 'approval_from_message', 'multi_select', 'undo_toast', 'smart_autocomplete', 'evant_selfreg', 'portal_card', 'wa_presence']);

export const FEATURES = [
  { key: 'uncounted_marks', group: 'נוכחות', label: 'הצגת רישום שלא נספר', hint: 'סדר שלא הגיע לסף או שלא נחתם: מי שנרשם נוכח מוצג עם ✓, והשאר בפס אפור (לא נספר). תלמיד מושהה: ✓ אם נרשם, אחרת פס מקווקו. כבוי: גם מי שנרשם בסדר שלא נספר מוצג בפס אפור.' },
  // round 10: extras
  // round 10, security
  { key: 'passkeys', group: 'אבטחה', adminOnly: true, label: 'כניסה עם טביעת אצבע / מפתח גישה', hint: 'כל משתמש יכול להוסיף ב"החשבון שלי" מפתח גישה (טביעת אצבע בטלפון, זיהוי פנים, Windows Hello או מפתח במחשב) ולהיכנס בלחיצה אחת. הקוד החד־פעמי נשאר כגיבוי. כבוי: הכניסה עם מפתח גישה חסומה לכולם.' },
  { key: 'bot_check', group: 'אבטחה', adminOnly: true, label: 'בדיקת "אני לא רובוט" של Cloudflare בכניסה', hint: 'בכניסה בסיסמה ובבקשת קוד, כמו באזור האישי של ההורים. רוב האנשים לא רואים כלום; רק חשוד מתבקש ללחוץ. פועל רק כשהוגדרו מפתחות Turnstile. רישומי נוכחות בטאבלט (גם בלי אינטרנט) וכניסה עם מפתח גישה לא נבדקים.' },
  // round 11, the bot
  { key: 'bot_schedules', place: 'bot', group: 'הבוט', adminOnly: true, label: 'הודעות אוטומטיות של הבוט', hint: 'הודעות בסמס לפי שעה וימים בשבוע, או פעם אחת, לתלמידים מהסינון המתקדם או לאנשי צוות (הבוט ← הודעות אוטומטיות). כבוי: אף הודעה אוטומטית לא נשלחת, וההגדרות נשמרות.' },
  // round 11 P7
  { key: 'bot_commands', place: 'bot', group: 'הבוט', adminOnly: true, label: 'פקודות קבועות וניהול הבוט בהודעות', hint: 'בערוץ הרבנים: "עזרה", "?", "מה ממתין", "בדוק מצב", ההרשאות, ולמנהלים מצב הבוט, כיבוי והפעלה של ערוץ, חסימה ופתיחת גישה (כל שינוי בקוד). בלי מודל ובלי עלות. המילים והנוסחים: הבוט ← פקודות ודוח. כבוי: כל הודעה עוברת לעוזר כרגיל.' },
  { key: 'bot_audit', place: 'bot', group: 'הבוט', adminOnly: true, label: 'בדיקה יומית של הבוט ודוח למנהלים', hint: 'כל יום בשעה שנקבעה (ברירת מחדל 08:00, כמו בבוט הישן): חיבורים, קליטת הודעות מאיבנט, תקלות, תור השליחה, בקשות ועלות, ודוח במייל (או בסמס / וואטסאפ) למנהלים. כבוי: אין בדיקה ואין דוח (מחיקת הטקסטים הישנים ממשיכה לפי ההגדרה).' },
  // round 11 (bot-selfreg)
  // round 12, the parents' portal
];
const KEYS = new Set(FEATURES.map(f => f.key));

/** היכולות שהאדמין כיבה לכל המערכת */
export async function disabledFeatures(db) {
  const set = await getSetting(db, 'features', {});
  return FEATURES.filter(f => set?.[f.key] === false).map(f => f.key);
}

export function featureRoutes({ db }) {
  return {
    'GET /api/features': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const off = new Set(await disabledFeatures(db));
      return { features: FEATURES.map(f => ({ ...f, enabled: !off.has(f.key) })), canManage: can(me, 'settings.manage') };
    },
    'POST /api/features': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      const key = String(body.key ?? '');
      if (!KEYS.has(key)) throw fail(400, 'יכולת לא מוכרת');
      const next = { ...(await getSetting(db, 'features', {})), [key]: body.enabled !== false };
      await db.tx(async q => {
        await q.query("INSERT INTO settings (key, value) VALUES ('features', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(next)]);
        await audit(q, { userId: me.id, action: 'settings.feature', entity: 'settings', entityId: key, after: { enabled: body.enabled !== false } });
      });
      return { ok: true };
    },
  };
}
