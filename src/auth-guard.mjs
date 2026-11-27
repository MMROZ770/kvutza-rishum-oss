// שומר הכניסה: מגבלות קצב והמתנה שגדלה (src/throttle.mjs), ורישום של ניסיונות כושלים וחסימות ביומן הכניסות.
// כל חסימה מקבלת קוד שגיאה (E429-XXXXXX) שמוצג למשתמש ונשמר ביומן, כדי שאפשר יהיה למצוא בדיוק מה קרה.
import { audit } from './store.mjs';
import { errorCode, waitText, maskIdent } from './throttle.mjs';

export function authGuard({ db, throttle }) {
  async function blocked({ kind, key, ip = null, userId = null, retryAfter, ident = null }) {
    const code = errorCode(429);
    if (throttle.firstBlock(`${kind}:${key}`, retryAfter)) {
      await audit(db, { userId, action: 'auth.blocked', entity: 'auth', entityId: kind, after: { kind, ip, ident: maskIdent(ident), retryAfter, code } }).catch(() => {});
    }
    return Object.assign(new Error(`יותר מדי ניסיונות. אפשר לנסות שוב ${waitText(retryAfter)}.`), { status: 429, code, retryAfter });
  }
  return {
    blocked,
    /** האם אחד המפתחות חסום כרגע (המתנה אחרי כישלונות) */
    async gate(kind, keys, ctx = {}) {
      for (const key of keys) {
        const c = throttle.check(key);
        if (!c.ok) throw await blocked({ kind, key, retryAfter: c.retryAfter, ...ctx });
      }
    },
    /** מגבלת קצב פשוטה */
    async rate(kind, key, rule, ctx = {}) {
      const r = throttle.rate(key, rule);
      if (!r.ok) throw await blocked({ kind, key, retryAfter: r.retryAfter, ...ctx });
    },
    /** ניסיון כושל: נספר לכל המפתחות, ואם החשבון ידוע נרשם ביומן הכניסות */
    async failed(kind, entries, { ip = null, userId = null, reason = null, method = null } = {}) {
      let wait = 0;
      for (const [key, rule] of entries) wait = Math.max(wait, throttle.fail(key, rule));
      if (userId) await audit(db, { userId, action: 'auth.login_failed', entity: 'auth', entityId: kind, after: { method: method ?? kind, reason, ip, ...(wait ? { waitSeconds: wait } : {}) } }).catch(() => {});
      return wait;
    },
    success(...keys) { for (const k of keys) throttle.success(k); },
  };
}
