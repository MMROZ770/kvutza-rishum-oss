// ניתוב: לכל מסך, לשונית, סינון וחלונית יש כתובת משלהם, והמעבר ביניהם נעשה בלי לטעון את הדף מחדש.
// כך אפשר לשמור או לשלוח קישור לתצוגה מדויקת, וכפתורי "אחורה" ו"קדימה" של הדפדפן עובדים כצפוי.

const listeners = new Set();

/** המיקום הנוכחי: מקטעי הנתיב ופרמטרי השאילתה */
export function where() {
  const url = new URL(location.href);
  return { segments: url.pathname.split('/').filter(Boolean).map(decodeURIComponent), params: url.searchParams, path: url.pathname };
}

/** בניית כתובת: href('/students', { view: 'tiles', group: 'g1' }). ערך ריק או null לא נכנס לכתובת. */
export function href(path, params = {}) {
  const url = new URL(path, location.origin);
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)) continue;
    url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  return url.pathname + (url.searchParams.size ? `?${url.searchParams}` : '');
}

// ===== חזרה למקום שבו היית =====
// מיקום הגלילה של כל כתובת נשמר תוך כדי גלילה. "אחורה" בדפדפן, או כפתור "חזרה" במסך, מחזירים לאותה נקודה.
const scrolls = new Map();
const here = () => location.pathname + location.search;
export const nav = { from: null, pop: false, restore: false };
export const scrollFor = url => scrolls.get(url) ?? 0;
/** חוזרים לכתובת קודמת ולמקום הגלילה שלה (כפתור "חזרה" בכרטיס תלמיד, למשל) */
export function goBackTo(url) { nav.restore = true; go(url); }

/** מעבר למסך אחר (נכנס להיסטוריה של הדפדפן) */
export function go(path, params = {}, { replace = false } = {}) {
  const target = path.includes('?') || !Object.keys(params).length ? path : href(path, params);
  if (target === here()) return notify();
  scrolls.set(here(), scrollY);
  nav.from = here(); nav.pop = false;
  history[replace ? 'replaceState' : 'pushState'](null, '', target);
  notify();
}

/**
 * עדכון הפרמטרים של המסך הנוכחי בלי לצייר אותו מחדש (סינון, מיון, לשונית).
 * push=true מוסיף צעד להיסטוריה (למשל פתיחת חלונית), אחרת מחליף את הכתובת במקום.
 */
export function setParams(changes, { push = false } = {}) {
  const url = new URL(location.href);
  for (const [k, v] of Object.entries(changes)) {
    if (v == null || v === '' || v === false || (Array.isArray(v) && !v.length)) url.searchParams.delete(k);
    else url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const target = url.pathname + (url.searchParams.size ? `?${url.searchParams}` : '');
  if (target === location.pathname + location.search) return;
  history[push ? 'pushState' : 'replaceState'](null, '', target);
}

export const param = (name, fallback = null) => new URL(location.href).searchParams.get(name) ?? fallback;
export const paramList = name => (param(name) ?? '').split(',').filter(Boolean);

export function onRoute(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify() { for (const fn of listeners) fn(where()); }

export function startRouter() {
  // קישורים ישנים עם # עוברים לכתובת החדשה
  if (location.hash.startsWith('#/')) history.replaceState(null, '', location.hash.slice(1));
  history.scrollRestoration = 'manual';
  let t = null;
  addEventListener('scroll', () => { if (!t) t = setTimeout(() => { t = null; scrolls.set(here(), scrollY); }, 120); }, { passive: true });
  window.addEventListener('popstate', () => { nav.pop = true; nav.from = null; notify(); });
  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.('a[href]');
    if (!a || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) {
      // קישור חיצוני: תמיד בלשונית חדשה, בלי להעביר מידע על המערכת
      a.target = '_blank'; a.rel = 'noopener noreferrer';
      return;
    }
    if (a.target === '_blank' || url.pathname.startsWith('/api/')) return;
    e.preventDefault();
    go(url.pathname + url.search);
  });
}
