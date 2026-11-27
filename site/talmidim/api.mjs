// קריאות לשרת של האתר הציבורי (‎/api/apply/…‎), ובדיקת "אני לא רובוט" (סבב 21: ALTCHA מהשרת שלנו, בלי שום אתר אחר).
import { T } from './strings.mjs';
import { el } from './dom.mjs';
import { altchaCheck } from '/altcha-client.mjs';

export class ApiError extends Error {
  constructor(message, status, data = {}) { super(message); this.status = status; this.data = data ?? {}; }
}

/** בקשה לשרת. שגיאה נזרקת כ־ApiError עם הודעה בעברית שאפשר להציג כמו שהיא. */
export async function api(method, path, body, { keepalive = false } = {}) {
  let res;
  try {
    res = await fetch(`/api/apply/${path}`, { method, credentials: 'same-origin', cache: 'no-store', keepalive,
      headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(T.errors.offline, 0); }
  let data = null;
  try { data = await res.json(); } catch { /* תשובה שאינה JSON */ }
  if (!res.ok) {
    const code = res.status >= 500 && data?.code ? T.errors.code(data.code) : '';
    throw new ApiError((data?.error || T.errors.generic) + code, res.status, data);
  }
  return data ?? {};
}

/**
 * בדיקת בוט בתוך טופס, בלי שום דבר על המסך: הדפדפן פותר ברקע חישוב קטן מהשרת שלנו (ALTCHA), כך שסינון אינטרנט (נטפרי, רימון)
 * לא חוסם אותה. on: האם הבדיקה פעילה (site.bot.altcha). אסימון משמש פעם אחת: אחרי כל שליחה קוראים ל־reset().
 */
export function botCheck(host, on) {
  if (!on) return { token: async () => undefined, reset() {} };
  const check = altchaCheck({ challenge: '/api/apply/altcha' });
  const status = host ? el('p', { class: 'bot-status', role: 'status' }) : null;
  if (host) { host.replaceChildren(status); host.hidden = false; }
  return {
    async token() {
      if (status) status.textContent = 'רק רגע…';
      try { return await check.token(); }
      finally { if (status) status.textContent = ''; }
    },
    reset() { check.reset(); },
  };
}
