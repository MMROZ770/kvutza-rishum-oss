// אימות Cloudflare Turnstile ("אני לא רובוט" בלי לחיצה, כמו באזור האישי של ההורים).
// פעיל רק כשמוגדרים TURNSTILE_SITE_KEY ו־TURNSTILE_SECRET_KEY. בלעדיהם (הדגמה, בדיקות) הכניסה עובדת בלי האימות.
//
// איפה הוא נבדק: רק בבקשות הכניסה ברשת (סיסמה, בקשת קוד). רישומי נוכחות מטאבלט, גם אופליין, לא עוברים דרכו לעולם.
// כניסה עם מפתח גישה (טביעת אצבע) לא נבדקת בו: חתימה של מפתח שנשמר במכשיר, אחרי אימות ביומטרי, היא הוכחה חזקה יותר
// מבדיקת בוט, ובוט לא יכול לייצר אותה. כך גם נשמרת הכניסה בלחיצה אחת.
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * @param {{ siteKey?: string, secret?: string, fetchImpl?: typeof fetch, hostnames?: string[] }} options
 */
export function createTurnstile({ siteKey, secret, fetchImpl = fetch, hostnames = [] } = {}) {
  const configured = !!(siteKey && secret);
  return {
    configured,
    siteKey: configured ? siteKey : null,
    /**
     * @returns {Promise<{ ok: true, skipped?: boolean, outage?: boolean } | { ok: false, reason: string }>}
     */
    async verify(token, { ip, action } = {}) {
      if (!configured) return { ok: true, skipped: true };
      if (typeof token !== 'string' || !token || token.length > 2048) return { ok: false, reason: 'missing' };
      let data;
      try {
        const form = new URLSearchParams({ secret, response: token });
        if (ip && ip !== 'mcp') form.set('remoteip', ip);
        const res = await fetchImpl(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(6000) });
        data = await res.json();
      } catch {
        // Cloudflare לא זמין: לא נועלים את כל הצוות מחוץ למערכת. מגבלות הקצב והסיסמה עדיין חלות.
        return { ok: true, outage: true };
      }
      if (!data?.success) return { ok: false, reason: (data?.['error-codes'] ?? []).join(',') || 'failed' };
      if (action && data.action && data.action !== action) return { ok: false, reason: 'action-mismatch' };
      if (hostnames.length && data.hostname && !hostnames.includes(data.hostname)) return { ok: false, reason: 'hostname-mismatch' };
      return { ok: true };
    },
  };
}
