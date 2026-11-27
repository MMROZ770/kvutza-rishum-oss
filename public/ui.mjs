// ערכת הרכיבים של המערכת. כל מסך בנוי מהרכיבים האלה בלבד, כדי שהכל ייראה ויתנהג אותו דבר.
// כל טקסט נכנס דרך textContent (בלי innerHTML), כדי שלא תהיה הזרקת קוד.
import { icon } from './icons.mjs';
import { hebrewDate, hebrewMonth, hebrewParts, gematria, addDays, todayIso, weekdayIndex, WEEKDAY_LETTERS, gregorianLong } from './hebrew.mjs';
import { formatPhone, intlPhone } from './phones.mjs';
import { href as navHref } from './nav.mjs';
import { ctx } from './ctx.mjs';
import { onLiveState } from './live.mjs';

export { icon };
export * from './hebrew.mjs';

// ===== בניית אלמנטים =====
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') {
      // משתני CSS (--name) חייבים setProperty; השמה רגילה מתעלמת מהם בשקט
      for (const [prop, value] of Object.entries(v)) { if (prop.startsWith('--')) node.style.setProperty(prop, value); else node.style[prop] = value; }
    }
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'value' && 'value' in node) node.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected' || k === 'required' || k === 'open') node[k] = !!v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  append(node, children);
  return node;
}
function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === '') continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
let uid = 0;
export const nextId = (prefix = 'u') => `${prefix}${++uid}`;

// ===== תקשורת עם השרת =====
// כל תקלה שאינה באחריות המשתמש מוצגת עם קוד שגיאה. קוד שמתחיל ב־E5 נשמר גם ברשימת התקלות בשרת עם כל הפרטים,
// כך שמנהל המערכת מוצא לפיו בדיוק מה קרה. E000 = אין אינטרנט במכשיר · E001 = השרת לא ענה.
const withCode = (message, code) => (code ? `${message} (קוד שגיאה ${code})` : message);
function netError() {
  const offline = !navigator.onLine;
  const code = offline ? 'E000' : 'E001';
  return Object.assign(new Error(withCode(offline ? 'אין חיבור לאינטרנט. הפעולה הזו דורשת חיבור.' : 'השרת לא זמין כרגע. נסה שוב בעוד רגע.', code)), { status: 0, offline: true, code });
}
function serverError(res, data) {
  const code = data.code ?? (res.status >= 500 ? `E${res.status}` : null);
  // 502/503/504 בלי הסבר מהמערכת = השרת עצמו לא זמין (עולה מחדש, עומס). זו לא תקלה של המשתמש, וננסה שוב לבד.
  const unavailable = data.restarting || ([502, 503, 504].includes(res.status) && !data.error);
  const message = unavailable ? (data.error ?? 'השרת לא זמין כרגע. ננסה שוב לבד בעוד כמה שניות.') : (data.error ?? 'תקלה');
  return Object.assign(new Error(withCode(message, code)), { status: res.status, code, ...(unavailable ? { unavailable: true } : {}), ...(data.mustChangePassword ? { mustChangePassword: true } : {}) });
}
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch {
    throw netError();
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw serverError(res, data);
  // אחרי פעולה שמשנה נתונים: העותקים השמורים כבר לא נכונים, והמסך הבא נטען מהשרת
  if (method !== 'GET' && !QUIET_WRITES.some(p => path.startsWith(p))) invalidateData();
  return data;
}

// ===== נתוני מסך: מוצגים מיד מהעותק השמור במכשיר, ומתרעננים ברקע =====
// כל מסך טוען את הנתונים שלו דרך load(). אם יש עותק שמור (בזיכרון, או במכשיר מהפעם הקודמת), המסך מוצג מיד,
// ובמקביל נשלחת בדיקה לשרת. אם השרת מחזיר משהו שונה, המסך מתעדכן. כך המערכת מגיבה מיד גם בחיבור חלש.
// העותקים נשמרים לכל משתמש בנפרד, נמחקים ביציאה מהחשבון, ולא מוצגים אחרי שלושה ימים בלי בדיקה מול השרת.
const QUIET_WRITES = ['/api/prefs', '/api/marks', '/api/declaration', '/api/sms/mark', '/api/ai/', '/api/login', '/api/logout', '/api/messages/preview', '/api/messages/recipients', '/api/mail/read', '/api/mail/star', '/api/mail/remind'];
const DATA_PREFIX = 'rishum-data-';
const DATA_MAX_AGE = 3 * 86_400_000;
const RECHECK_MS = 5000;
const mem = new Map();
let screenLoads = { onChange: null };
let onUnauthorized = () => {};
const dataCacheName = () => `${DATA_PREFIX}${ctx.me?.id ?? 'anon'}`;
const staleBefore = () => { try { return Number(localStorage.getItem('data:staleBefore') ?? 0); } catch { return 0; } };

/** המסך הנוכחי נרשם כאן כדי לקבל הודעה כשהגיעו נתונים מעודכנים */
export function beginScreenLoads(onChange) { screenLoads = { onChange }; }
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }
export function invalidateData() {
  mem.clear();
  try { localStorage.setItem('data:staleBefore', String(Date.now())); } catch { /* מצב פרטי */ }
}
/** מחיקת כל הנתונים השמורים במכשיר (ביציאה מהחשבון, או כשהחיבור כבר לא בתוקף) */
export async function clearDataCache() {
  mem.clear();
  // preferences waiting to be sent belong to the user who is leaving; they must not be sent as the next user's
  try { localStorage.removeItem(prefsKey('dirty')); localStorage.removeItem(prefsKey('cache')); } catch { /* private mode */ }
  try { for (const key of await caches.keys()) if (key.startsWith(DATA_PREFIX)) await caches.delete(key); } catch { /* אין מטמון */ }
}

async function readStored(path) {
  try {
    const hit = await (await caches.open(dataCacheName())).match(path);
    if (!hit) return null;
    const at = Number(hit.headers.get('x-at'));
    if (!(at > staleBefore()) || Date.now() - at > DATA_MAX_AGE) return null;
    return { data: await hit.json(), etag: hit.headers.get('etag') || null, at, checkedAt: 0 };
  } catch { return null; }
}
function store(path, entry, text) {
  mem.set(path, entry);
  if (mem.size > 60) mem.delete(mem.keys().next().value);
  if (!('caches' in window)) return;
  caches.open(dataCacheName()).then(c => c.put(path, new Response(text, { headers: { 'content-type': 'application/json', etag: entry.etag ?? '', 'x-at': String(entry.at) } }))).catch(() => {});
}
async function fetchData(path, etag) {
  let res;
  try { res = await fetch(path, { credentials: 'same-origin', headers: etag ? { 'if-none-match': etag } : {} }); }
  catch { throw netError(); }
  if (res.status === 304) return { same: true };
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* תשובה לא תקינה */ }
  if (!res.ok) throw serverError(res, data);
  return { data, text, etag: res.headers.get('etag') };
}

/**
 * טעינת נתונים למסך. fresh: true = תמיד מהשרת (למשל אחרי לחיצה על "רענון").
 * @param {string} path כתובת GET, כולל פרמטרים
 */
export async function load(path, { fresh = false, onFresh = null } = {}) {
  const owner = screenLoads;
  const entry = fresh ? null : mem.get(path) ?? await readStored(path);
  if (entry) {
    mem.set(path, entry);
    if (Date.now() - entry.checkedAt > RECHECK_MS) {
      entry.checkedAt = Date.now();
      fetchData(path, entry.etag).then(r => {
        if (r.same) return;
        const changed = !r.etag || r.etag !== entry.etag;
        store(path, { data: r.data, etag: r.etag, at: Date.now(), checkedAt: Date.now() }, r.text);
        if (!changed) return;
        // onFresh: החלק במסך שביקש את הנתונים מעדכן את עצמו; בלי onFresh המסך כולו מצויר מחדש
        if (onFresh) onFresh(r.data);
        else if (owner === screenLoads) owner.onChange?.(path);
      }).catch(error => { if (error.status === 401) onUnauthorized(); });
    }
    return entry.data;
  }
  const r = await fetchData(path);
  store(path, { data: r.data, etag: r.etag, at: Date.now(), checkedAt: Date.now() }, r.text);
  return r.data;
}
/**
 * טקסט עם הדגשה צהובה של מילות חיפוש. מחזיר רשימת צמתים (הכל טקסט בלבד, בלי HTML).
 * @param {string} text
 * @param {string[]} terms
 */
export function markText(text, terms) {
  const list = (terms ?? []).map(t => String(t).trim()).filter(t => t.length >= 2);
  const str = String(text ?? '');
  if (!list.length || !str) return [str];
  const re = new RegExp(`(${list.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return str.split(re).map((part, i) => (i % 2 ? el('mark', {}, part) : part)).filter(x => x !== '');
}

/** נתונים שכבר נטענו (אם יש), בלי לפנות לשרת. למשל כדי להציג שם ותמונה מיד, לפני שהכרטיס המלא הגיע. */
export const peek = path => mem.get(path)?.data ?? null;
/** הורדה מוקדמת של נתונים שסביר שיידרשו מיד (למשל כשמרחפים מעל קישור) */
export function warm(path) { if (!mem.has(path)) load(path).catch(() => {}); }

// ===== העדפות תצוגה =====
// כל משתמש מתאים את התצוגה לעצמו. ההעדפות נשמרות בשרת (עוברות איתו בין מכשירים) וגם במכשיר (לעבודה בלי אינטרנט).
// סדר העדיפות: מה שהמשתמש בחר > ברירת המחדל שקבע האדמין לכולם > ברירת המחדל של המערכת.
const prefState = { user: {}, defaults: {}, canSetDefaults: false };
// round 21: everything saved on the device is under the user's id, so on a shared tablet one user's view never becomes another's
let prefUser = null;
const prefsKey = kind => `prefs:${kind}:${prefUser ?? '-'}`;
const prefKey = key => `pref:${prefUser ?? '-'}:${key}`;
/** the keys of the versions before round 21 belonged to whoever used the device last: they are dropped */
function dropSharedPrefs() {
  try {
    for (const k of Object.keys(localStorage)) if (k === 'prefs:cache' || k === 'prefs:dirty' || /^pref:[a-z][a-zA-Z0-9.:_-]{0,60}$/.test(k) && !/^pref:[^:]+:/.test(k)) localStorage.removeItem(k);
  } catch { /* private mode */ }
}
const prefKeyOk = key => /^[a-z][a-zA-Z0-9.:_-]{0,60}$/.test(key);
export async function initPrefs(userId = null) {
  if (prefUser !== userId) Object.assign(prefState, { user: {}, defaults: {}, canSetDefaults: false });
  prefUser = userId;
  dropSharedPrefs();
  const fromServer = async () => {
    const r = await api('GET', '/api/prefs');
    Object.assign(prefState, { user: r.prefs ?? {}, defaults: r.defaults ?? {}, canSetDefaults: !!r.canSetDefaults });
    // A change made on this device that has not reached the server yet (the page was closed or reloaded right after it)
    // wins over the older value the server still holds, and is sent again. Otherwise a quick toggle would snap back.
    for (const [key, value] of Object.entries(readDirtyPrefs())) { prefState.user[key] = value; sendPref(key, value); }
    try { localStorage.setItem(prefsKey('cache'), JSON.stringify(prefState)); } catch { /* private mode */ }
  };

  // אם ההעדפות כבר שמורות במכשיר: משתמשים בהן מיד, ומעדכנים מהשרת ברקע (בלי לעכב את פתיחת המערכת)
  let local = null;
  try { local = JSON.parse(localStorage.getItem(prefsKey('cache'))); } catch { /* אין מטמון */ }
  if (local) { Object.assign(prefState, local); fromServer().catch(() => {}); return; }
  // nothing saved on this device yet (a new user, or the last one signed out): the screens work with the defaults, so the
  // server is waited for only briefly, and not at all without a connection. A slow network or a tablet that just went offline
  // must not hold the opening of the system (round 13: a registrar who signed in by code offline got "could not open").
  if (!navigator.onLine) { fromServer().catch(() => {}); return; }
  await Promise.race([fromServer().catch(() => {}), new Promise(resolve => setTimeout(resolve, 2500))]);
}
export function loadPref(key, fallback) {
  if (key in prefState.user) return prefState.user[key];
  try { const local = JSON.parse(localStorage.getItem(prefKey(key))); if (local != null) return local; } catch { /* ממשיכים */ }
  return key in prefState.defaults ? prefState.defaults[key] : fallback;
}
const prefTimers = new Map();
const readDirtyPrefs = () => { try { return JSON.parse(localStorage.getItem(prefsKey('dirty'))) ?? {}; } catch { return {}; } };
const writeDirtyPrefs = dirty => { try { localStorage.setItem(prefsKey('dirty'), JSON.stringify(dirty)); } catch { /* private mode */ } };
/** Sends one preference to the server; once the server has it, it is no longer marked as waiting. */
function sendPref(key, value) {
  return api('POST', '/api/prefs', { key, value }).then(() => {
    const dirty = readDirtyPrefs();
    if (JSON.stringify(dirty[key]) === JSON.stringify(value)) { delete dirty[key]; writeDirtyPrefs(dirty); }
  }).catch(() => {});
}
export function savePref(key, value) {
  prefState.user[key] = value;
  if (prefKeyOk(key)) writeDirtyPrefs({ ...readDirtyPrefs(), [key]: value });
  try { localStorage.setItem(prefKey(key), JSON.stringify(value)); localStorage.setItem(prefsKey('cache'), JSON.stringify(prefState)); } catch { /* מצב פרטי */ }
  if (!prefKeyOk(key)) return;
  clearTimeout(prefTimers.get(key)?.timer);
  prefTimers.set(key, { value, timer: setTimeout(() => { prefTimers.delete(key); sendPref(key, value); }, 600) });
}
// העדפה ששונתה רגע לפני סגירת הדף או מעבר לדף אחר נשמרת בכל זאת (אחרת השינוי האחרון היה הולך לאיבוד).
// sendBeacon נועד בדיוק לזה: הדפדפן שולח את הבקשה גם כשהדף כבר נסגר.
function flushPrefs() {
  for (const [key, { value, timer }] of prefTimers) {
    clearTimeout(timer);
    const body = JSON.stringify({ key, value });
    try {
      if (!navigator.sendBeacon?.('/api/prefs', new Blob([body], { type: 'application/json' }))) {
        fetch('/api/prefs', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
      }
    } catch { /* הדף נסגר */ }
  }
  prefTimers.clear();
}
addEventListener('pagehide', flushPrefs);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPrefs(); });
/**
 * הגדרות התצוגה הכלליות של המשתמש: שוליים מכל הכיוונים, רוחב התוכן, והסתרת הסרגל העליון.
 * נשמרות לכל משתמש ועוברות איתו בין מכשירים. מוחלות על כל המסכים.
 */
export const DISPLAY_DEFAULTS = Object.freeze({ side: 16, top: 14, gap: 14, fullWidth: true, hideTopbar: false, hideSidebar: false });
export function displaySettings() { return { ...DISPLAY_DEFAULTS, ...(loadPref('display', null) ?? {}) }; }
export function applyDisplay(settings = displaySettings()) {
  const root = document.documentElement;
  const narrow = innerWidth < 700;
  root.style.setProperty('--pad-x', `${narrow ? Math.min(settings.side, 12) : settings.side}px`);
  root.style.setProperty('--pad-y', `${settings.top}px`);
  root.style.setProperty('--gap', `${settings.gap}px`);
  root.classList.toggle('wide-content', !!settings.fullWidth);
  root.classList.toggle('no-topbar', !!settings.hideTopbar);
  root.classList.toggle('no-sidebar-user', !!settings.hideSidebar);
}
export function saveDisplay(changes) {
  const next = { ...displaySettings(), ...changes };
  savePref('display', next);
  applyDisplay(next);
  return next;
}

/** קביעת הערך הנוכחי כברירת מחדל לכל המשתמשים (למי שמורשה) */
export async function savePrefAsDefault(key, value) {
  await api('POST', '/api/prefs', { key, value, asDefault: true });
  prefState.defaults[key] = value;
}
export const canSetPrefDefaults = () => prefState.canSetDefaults;

// ===== כפתורים =====
/**
 * כפתור עם נעילה מפני לחיצה כפולה: בזמן שהפעולה רצה הוא מושבת ומציג "רגע…".
 * variant: primary | secondary | quiet | danger
 */
export function button(label, onClick, { variant = 'secondary', iconName, type = 'button', busyLabel = 'רגע…', size, ariaLabel, title } = {}) {
  if (!label) busyLabel = '';                       // כפתור של סמל בלבד: בלי טקסט גם בזמן הפעולה (אחרת הוא קופץ ברוחב)
  const content = el('span', { class: 'btn-label' }, label);
  const b = el('button', { type, class: `btn btn-${variant}${size ? ` btn-${size}` : ''}`, 'aria-label': ariaLabel, title }, iconName ? icon(iconName) : null, content);
  if (onClick) {
    b.addEventListener('click', async e => {
      if (b.dataset.busy) return;
      const result = onClick(e);
      if (result && typeof result.then === 'function') {
        b.dataset.busy = '1'; b.disabled = true; b.setAttribute('aria-busy', 'true');
        const original = content.textContent;
        content.textContent = busyLabel;
        try { await result; } finally {
          delete b.dataset.busy; b.disabled = false; b.removeAttribute('aria-busy');
          if (b.isConnected) content.textContent = original;
        }
      }
    });
  }
  return b;
}

// ===== הודעות קופצות =====
let toastRegion;
export function toast(message, { kind = 'ok', action, duration = 4500 } = {}) {
  toastRegion ??= el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  // חלונית פתוחה מכסה את כל מה שמחוץ לה, ולכן כשיש חלונית ההודעה מוצגת בתוכה (אחרת רואים אותה רק אחרי הסגירה)
  const host = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  if (toastRegion.parentElement !== host) host.append(toastRegion);
  const t = el('div', { class: `toast toast-${kind}` }, icon(kind === 'error' ? 'alert' : 'checkCircle'), el('span', {}, message));
  let timer;
  const close = () => { clearTimeout(timer); t.classList.add('leaving'); setTimeout(() => t.remove(), 200); };
  if (action) t.append(el('button', { class: 'toast-action', onclick: () => { close(); action.onClick(); } }, action.label));
  t.append(el('button', { class: 'toast-close', 'aria-label': 'סגירת ההודעה', onclick: close }, icon('x', { size: 16 })));
  toastRegion.append(t);
  timer = setTimeout(close, duration);
  return close;
}

// ===== ביטול פעולה (סבב 10) =====
/**
 * הודעה קטנה עם "בטל" אחרי פעולה הפיכה: תיקון רישום, שינוי סטטוס, מחיקת הערה, ביטול אישור, קביעה לכמה משבצות.
 * revert: מחזירה את המצב הקודם (בדרך כלל קריאה לשרת). אחרי שהביטול הצליח נקרא onUndone (למשל רענון של החלק במסך).
 * Ctrl+Z מחוץ לשדה טקסט מבטל את הפעולה האחרונה כל עוד ההודעה שלה מוצגת. כשהיכולת כבויה (או אין מה לבטל): הודעה רגילה.
 * במסך הרישום בטאבלט אין ביטול בכוונה: לחיצה שנייה לא משנה רישום (החלטה של המשתמש).
 */
let lastUndo = null;
export function undoToast(message, revert, { onUndone, duration = 8000, undoneMessage = 'בוטל. המצב הקודם חזר.' } = {}) {
  if (typeof revert !== 'function' || ctx.feature?.('undo_toast') === false) return toast(message);
  let used = false;
  const run = async () => {
    if (used) return;
    used = true;
    if (lastUndo?.run === run) lastUndo = null;
    try { await revert(); toast(undoneMessage); onUndone?.(); }
    catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
  };
  const close = toast(message, { duration, action: { label: 'בטל', onClick: run } });
  lastUndo = { run, close, until: Date.now() + duration };
  return close;
}
addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !['z', 'Z', 'ז'].includes(e.key)) return;
  if (!lastUndo || Date.now() > lastUndo.until || e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
  e.preventDefault();
  const { run, close } = lastUndo;
  close(); run();
});

// ===== חלוניות =====
// Round 22 (the register tablet): a long press on a card opens the marking dialog while the finger is still down, and that same touch must
// not go on inside the new dialog: while held, select the words under the finger or open the browser's menu; lifted, tap what is under it
// (a WebView that did not take the hold as a long press sends that tap: on the backdrop it closed the dialog, on "נוכח" it marked).
// Touch only, tied to the touch itself (no clock): press counts the presses, held = the last one is still down, touch = it was a finger.
// A mouse behaves exactly as before.
let press = 0, held = false, touch = false;
addEventListener('pointerdown', e => { press += 1; held = true; touch = e.pointerType === 'touch'; }, true);
for (const t of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) addEventListener(t, () => { held = false; }, true);
const inField = e => (e.target?.nodeType === 1 ? e.target : e.target?.parentElement)?.closest?.('input, textarea, select, [contenteditable]');

/**
 * חלונית מודאלית. המיקוד נשאר בתוכה, Esc סוגר, והמיקוד חוזר למקום שממנו נפתחה.
 * @returns {{ root: HTMLDialogElement, close: () => void, body: HTMLElement }}
 */
export function dialog({ title, body, actions = [], size = 'md', onClose, labelledBy } = {}) {
  const returnTo = document.activeElement;
  const pressAtOpen = press, touchAtOpen = held && touch;
  /** the finger that opened the dialog (a long press, still down then), as long as no new press has come since */
  const openingTouch = () => touchAtOpen && press === pressAtOpen;
  const titleId = nextId('dlg');
  const content = el('div', { class: 'dialog-body' }, body);
  const root = el('dialog', { class: `dialog dialog-${size}`, 'aria-labelledby': labelledBy ?? titleId },
    el('header', { class: 'dialog-head' }, el('h2', { id: titleId }, title),
      el('button', { class: 'icon-btn', 'aria-label': 'סגירה', onclick: () => close() }, icon('x'))),
    content,
    actions.length ? el('footer', { class: 'dialog-foot' }, actions) : null);
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (toastRegion && root.contains(toastRegion)) document.body.append(toastRegion);   // הודעות שעוד מוצגות נשארות אחרי הסגירה
    if (root.open) root.close();
    root.remove();
    onClose?.();
    if (returnTo?.isConnected) returnTo.focus?.();
  }
  root.addEventListener('close', close);
  // the opening finger, lifted, taps nothing in the dialog: no closing on the backdrop, no button under it, no link. Registered first and
  // stopping immediately: an older WebView runs the listeners on the dialog itself (the backdrop) in this order, capture or not.
  root.addEventListener('click', e => { if (e.detail > 0 && openingTouch()) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  root.addEventListener('click', e => { if (e.target === root) close(); }); // לחיצה על הרקע
  // ...and while it is still held, it selects nothing in the dialog, opens no menu and drags nothing
  for (const t of ['selectstart', 'contextmenu', 'dragstart']) root.addEventListener(t, e => { if (openingTouch() && held && !inField(e)) e.preventDefault(); });
  document.body.append(root);
  root.showModal();
  (root.querySelector('[autofocus]') ?? root.querySelector('.dialog-body input, .dialog-body select, .dialog-body textarea, .dialog-body button') ?? root.querySelector('.dialog-foot .btn-primary'))?.focus();
  return { root, close, body: content };
}

/** אישור לפעולה. מחזיר true/false. */
export function confirmDialog({ title, message, confirmLabel = 'אישור', cancelLabel = 'ביטול', danger = false }) {
  return new Promise(resolve => {
    let answered = false;
    const d = dialog({
      title, size: 'sm',
      body: el('p', { class: 'confirm-text' }, message),
      actions: [
        button(confirmLabel, () => { answered = true; d.close(); resolve(true); }, { variant: danger ? 'danger' : 'primary' }),
        button(cancelLabel, () => d.close(), { variant: 'quiet' }),
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

// ===== שדות טופס =====
export function field(label, control, { hint, required, error, id } = {}) {
  const controlId = control.id || id || nextId('f');
  control.id = controlId;
  const hintId = hint ? `${controlId}-hint` : null;
  const errId = `${controlId}-err`;
  control.setAttribute('aria-describedby', [hintId, errId].filter(Boolean).join(' '));
  if (required) control.setAttribute('aria-required', 'true');
  const err = el('p', { class: 'field-error', id: errId }, error ?? '');
  const wrap = el('div', { class: 'field' },
    el('label', { for: controlId }, label, required ? el('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    control, hint ? el('p', { class: 'field-hint', id: hintId }, hint) : null, err);
  wrap.setError = message => { err.textContent = message ?? ''; control.toggleAttribute('aria-invalid', !!message); };
  return wrap;
}
export const input = (attrs = {}) => el('input', { class: 'input', ...attrs });
export const textarea = (attrs = {}) => el('textarea', { class: 'input', rows: 3, ...attrs });
export function select(options, attrs = {}) {
  return el('select', { class: 'input', ...attrs }, options.map(o => Array.isArray(o)
    ? el('option', { value: o[0], selected: String(attrs.value ?? '') === String(o[0]) }, o[1]) : o));
}

// ===== בוחר תאריך עברי =====
/**
 * שדה תאריך עברי. מציג "ז׳ בכסלו תשפ״ז" ופותח לוח חודש עברי. הערך (value) הוא תאריך ISO.
 */
export function hebrewDatePicker({ value = todayIso(), min, max, allowEmpty = false, label = 'תאריך', onChange } = {}) {
  let current = value;
  const text = el('span', { class: 'date-text' });
  const sub = el('span', { class: 'date-sub' });
  const trigger = el('button', { type: 'button', class: 'input date-trigger', 'aria-haspopup': 'dialog' }, icon('calendar'), el('span', { class: 'date-texts' }, text, sub));
  const wrap = el('div', { class: 'date-picker' }, trigger);
  const render = () => {
    text.textContent = current ? hebrewDate(current) : 'לא נבחר';
    sub.textContent = current ? new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(current + 'T12:00:00Z')) : '';
    trigger.setAttribute('aria-label', `${label}: ${current ? hebrewDate(current, { weekday: true }) : 'לא נבחר'}. לחץ לשינוי`);
  };
  render();
  Object.defineProperty(wrap, 'value', { get: () => current, set: v => { current = v; render(); } });
  Object.defineProperty(wrap, 'id', { get: () => trigger.id, set: v => { trigger.id = v; } });
  wrap.setAttribute = ((orig) => function (name, v) { if (name.startsWith('aria-')) trigger.setAttribute(name, v); else orig.call(wrap, name, v); })(wrap.setAttribute);

  trigger.addEventListener('click', () => {
    let monthOf = current ?? todayIso();
    let focusDay = current ?? todayIso();
    const grid = el('div', { class: 'cal-grid', role: 'grid', 'aria-label': 'ימי החודש' });
    const title = el('h3', { class: 'cal-title', 'aria-live': 'polite' });
    const d = dialog({ title: label, size: 'sm', body: el('div', { class: 'calendar' },
      el('div', { class: 'cal-head' },
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'החודש הקודם', onclick: () => { monthOf = hebrewMonth(monthOf).prev; focusDay = monthOf; draw(); } }, icon('chevronRight')),
        title,
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'החודש הבא', onclick: () => { monthOf = hebrewMonth(monthOf).next; focusDay = monthOf; draw(); } }, icon('chevronLeft'))),
      el('div', { class: 'cal-weekdays', 'aria-hidden': 'true' }, WEEKDAY_LETTERS.map(w => el('span', {}, w))),
      grid),
    actions: [
      button('היום', () => pick(todayIso()), { variant: 'secondary' }),
      allowEmpty ? button('ניקוי', () => pick(null), { variant: 'quiet' }) : null,
    ].filter(Boolean) });
    function pick(iso) {
      if (iso && ((min && iso < min) || (max && iso > max))) return;
      current = iso; render(); d.close(); onChange?.(iso); trigger.focus();
    }
    function draw() {
      const m = hebrewMonth(monthOf);
      title.textContent = m.title;
      const cells = [];
      for (let i = 0; i < weekdayIndex(m.days[0]); i++) cells.push(el('span', { class: 'cal-pad' }));
      for (const iso of m.days) {
        const disabled = (min && iso < min) || (max && iso > max);
        cells.push(el('button', {
          type: 'button', class: `cal-day${iso === current ? ' selected' : ''}${iso === todayIso() ? ' today' : ''}`, 'data-iso': iso, disabled,
          tabindex: iso === focusDay ? '0' : '-1', 'aria-pressed': String(iso === current), 'aria-label': hebrewDate(iso, { weekday: true }),
          onclick: () => pick(iso),
        }, el('span', { class: 'cal-heb' }, gematria(hebrewParts(iso).day)), el('span', { class: 'cal-greg', 'aria-hidden': 'true' }, String(new Date(iso + 'T12:00:00Z').getUTCDate()))));
      }
      grid.replaceChildren(...cells);
      (grid.querySelector(`[data-iso="${focusDay}"]`) ?? grid.querySelector('.cal-day:not([disabled])'))?.focus();
    }
    grid.addEventListener('keydown', e => {
      const moves = { ArrowLeft: 1, ArrowRight: -1, ArrowDown: 7, ArrowUp: -7 }; // RTL: שמאלה = קדימה
      if (!(e.key in moves)) return;
      e.preventDefault();
      focusDay = addDays(focusDay, moves[e.key]);
      if (!hebrewMonth(monthOf).days.includes(focusDay)) monthOf = focusDay;
      draw();
    });
    draw();
  });
  return wrap;
}

// ===== תצוגה =====
export const STATUS = {
  present: { label: 'נוכח', icon: 'check', cls: 'present' },
  late: { label: 'איחור', icon: 'clock', cls: 'late' },
  absent: { label: 'חסר', icon: 'x', cls: 'absent' },
  approved: { label: 'באישור', icon: 'file', cls: 'approved' },
  none: { label: 'לא התקיים רישום', icon: 'minus', cls: 'none' },      // round 15: a grey bar (app.css); the label stays, the PDF export reads it
  suspended: { label: 'מושהה', icon: 'pause', cls: 'suspended' },      // round 15: a hatched bar (app.css)
  // רישום שמוצג ולא נספר באחוזים: סדר שלא הגיע לסף או שהרושם לא חתם עליו, ותלמיד מושהה שנרשם (סימן שחזר)
  uncounted: { label: 'נרשם, הסדר לא נספר', icon: 'check', cls: 'uncounted' },
  'uncounted-late': { label: 'נרשם באיחור, הסדר לא נספר', icon: 'clock', cls: 'uncounted' },
  'suspended-marked': { label: 'מושהה שנרשם (לא נספר)', icon: 'check', cls: 'suspended-marked' },
  unmarked: { label: 'טרם נרשם', icon: null, cls: 'unmarked' },
};
export function statusPill(status, extra) {
  const s = STATUS[status] ?? STATUS.unmarked;
  return el('span', { class: `pill pill-${s.cls}` }, s.icon ? icon(s.icon, { size: 14 }) : el('span', { class: 'dot', 'aria-hidden': 'true' }), s.label, extra ? ` · ${extra}` : '');
}

export function pageHeader(title, { subtitle, actions = [] } = {}) {
  return el('header', { class: 'page-head' },
    el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, title), subtitle ? el('p', { class: 'page-sub' }, subtitle) : null),
    actions.length ? el('div', { class: 'page-actions' }, actions) : null);
}
export const card = (title, body, { actions, className = '' } = {}) => el('section', { class: `card ${className}` },
  title || actions ? el('header', { class: 'card-head' }, title ? el('h2', {}, title) : null, actions ? el('div', { class: 'card-actions' }, actions) : null) : null,
  el('div', { class: 'card-body' }, body));
export const emptyState = (iconName, title, text, action) => el('div', { class: 'empty' }, icon(iconName, { size: 36 }), el('h3', {}, title), text ? el('p', {}, text) : null, action ?? null);
export const skeleton = (rows = 6) => el('div', { class: 'skeleton', 'aria-busy': 'true', 'aria-label': 'טוען' }, Array.from({ length: rows }, () => el('span', { class: 'sk-line' })));
export function errorState(error, retry) {
  const node = el('div', { class: 'empty empty-error', role: 'alert' }, icon(error?.offline || error?.unavailable ? 'wifiOff' : 'alert', { size: 36 }),
    el('h3', {}, error?.offline ? 'אין חיבור לאינטרנט' : error?.unavailable ? 'השרת לא זמין כרגע' : 'לא הצלחנו לטעון את המסך'), el('p', {}, error?.message ?? ''),
    retry ? button('נסה שוב', retry, { variant: 'primary' }) : null);
  // The tries by themselves (below) are for the screen this error is on, while it is shown. A user who has moved to another screen
  // (the address changed; the new screen may still be loading, so this error is still shown for a moment) does not get the old screen
  // drawn over the one he chose: the dashboard's E000 came back over the students screen when the connection returned (CI, 24.11).
  const path = location.pathname;
  const auto = () => { if (node.isConnected && location.pathname === path) retry(); };
  // שרת שעולה מחדש: מנסים שוב לבד כל 10 שניות, כל עוד המסך הזה פתוח
  if (retry && (error?.unavailable || (error?.offline && navigator.onLine))) setTimeout(auto, 10_000);
  // round 22: no connection (E000 stayed on a tablet after the network came back, until "נסה שוב"): tried again by itself once, the
  // moment the connection is back; after that "נסה שוב" as before
  if (retry && (error?.offline || error?.unavailable)) retryWhenConnected(auto);
  return node;
}
/** once: when the live channel hears the server again, or the device says it is online, whichever comes first */
function retryWhenConnected(retry) {
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    removeEventListener('online', fire);
    stopLive();
    retry();
  };
  const stopLive = onLiveState(state => { if (state === 'online') fire(); });
  addEventListener('online', fire);
}

export function pctBlock(summary, { big = false } = {}) {
  if (!summary || summary.primary === '—') return el('span', { class: 'pct pct-none' }, '—');
  // one percentage only (calc-line round: no second line "כולל אישורים")
  return el('span', { class: `pct pct-${summary.color}${big ? ' pct-big' : ''}` }, el('strong', {}, summary.primary));
}

/** לשוניות נגישות עם מקשי חצים */
export function tabs(items, current, onSelect) {
  const list = el('div', { class: 'tabs', role: 'tablist' });
  for (const [key, label] of items) {
    list.append(el('button', { role: 'tab', class: 'tab', 'aria-selected': String(key === current), tabindex: key === current ? '0' : '-1', 'data-key': key, onclick: () => onSelect(key) }, label));
  }
  list.addEventListener('keydown', e => {
    const btns = [...list.querySelectorAll('[role=tab]')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    const next = e.key === 'ArrowLeft' ? i + 1 : e.key === 'ArrowRight' ? i - 1 : null;
    if (next == null) return;
    e.preventDefault();
    btns[(next + btns.length) % btns.length].focus();
  });
  return list;
}

export function downloadCsv(filename, rows) {
  const esc = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(['﻿' + rows.map(r => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  if (window.RishumNative?.saveFile) { import('./native.mjs').then(n => n.appSaveBlob(blob, filename)); return; }   // the Android app saves it in Downloads
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const timeHM = instant => new Date(instant).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' });
export { gregorianLong };

// ===== תוויות =====
/** כל הסיבות של אישור, כטקסט אחד ('נסיעה הביתה · רפואי') */
export const reasonText = a => (a?.reasons?.length ? a.reasons : [a?.reason]).filter(Boolean).map(r => REASONS[r] ?? r).join(' · ');
export const REASONS = { home: 'נסיעה הביתה', family_event: 'אירוע משפחתי', medical: 'רפואי', shlichus: 'שליחות', ohel: 'נסיעה לאוהל', military: 'צבא', other: 'אחר' };
export const ROLES = { admin: 'אדמין', manager: 'מנהל', mashgiach: 'משגיח / רב כיתה', registrar: 'רושם', readonly: 'קריאה בלבד' };
export const STATUSES = { active: 'פעיל', suspended: 'מושהה', trial: 'ניסיון', left: 'עזב' };
export { PERMISSION_LABELS } from './ui-labels.mjs';
/** קוד תא בדוח הנוכחות -> סטטוס */
export const CELL_STATUS = { P: 'present', L: 'late', A: 'absent', R: 'approved', '-': 'none', S: 'suspended', '.': null, C: 'none', p: 'uncounted', l: 'uncounted-late', s: 'suspended-marked' };
/** כשהיכולת "הצגת רישום שלא נספר" כבויה, הקודים האלה מוצגים כמו לפני כן: "לא התקיים רישום" ו"מושהה" */
export function showUncounted(on) {
  Object.assign(CELL_STATUS, on ? { p: 'uncounted', l: 'uncounted-late', s: 'suspended-marked' } : { p: 'none', l: 'none', s: 'suspended' });
}

// ===== תמונת תלמיד =====
/** כתובת התמונה. הגרסה (v) בכתובת מאפשרת לשמור אותה במכשיר, גם לעבודה בלי אינטרנט. */
export const photoUrl = (student, size = 'thumb') => (student?.photoV ? `/api/student/photo?id=${encodeURIComponent(student.id)}&size=${size}&v=${student.photoV}` : null);
const initialsOf = name => String(name ?? '').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('');
// Round 22 (the register tablet): by touch, the enlarged photo of the marking dialog (a long press) opens no browser menu ("save image")
// and does not drag. A mouse keeps the browser's menu and dragging, as before.
const byTouch = e => (e.pointerType ? e.pointerType === 'touch' : touch);
for (const t of ['contextmenu', 'dragstart']) document.addEventListener(t, e => { if (byTouch(e) && e.target?.closest?.('.mark-photo')) e.preventDefault(); });
/**
 * תמונה עגולה, או ראשי תיבות כשאין תמונה. zoom=true: לחיצה פותחת את התמונה מוגדלת.
 * student: { id, name, photoV }
 */
export function avatar(student, { size = 44, zoom = false, className = '', onReplace = null } = {}) {
  const url = photoUrl(student);
  const style = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(11, Math.round(size * 0.36))}px` };
  const fallback = () => el('span', { class: `avatar avatar-initials ${className}`, style, 'aria-hidden': 'true' }, initialsOf(student?.name));
  if (!url) return fallback();
  const img = el('img', { class: 'avatar-img', src: url, alt: '', loading: 'lazy', decoding: 'async', width: size, height: size });
  const wrap = zoom
    ? el('button', { type: 'button', class: `avatar avatar-zoom ${className}`, style, 'aria-label': `הגדלת התמונה של ${student.name}`, onclick: e => { e.stopPropagation(); openPhoto(student, { onReplace }); } }, img)
    : el('span', { class: `avatar ${className}`, style }, img);
  img.addEventListener('error', () => { wrap.replaceWith(fallback()); }, { once: true });
  return wrap;
}
/**
 * חלונית עם התמונה המוגדלת. התמונה הקטנה (שכבר שמורה במכשיר) מוצגת מיד, והגדולה מחליפה אותה כשהיא מגיעה,
 * כך שהחלונית אף פעם לא ריקה, גם בחיבור חלש או בלי אינטרנט. כאן גם ההורדה וההחלפה של התמונה.
 */
export function openPhoto(student, { onReplace = null } = {}) {
  const img = el('img', { class: 'photo-large', src: photoUrl(student, 'thumb'), alt: `התמונה של ${student.name}` });
  const full = new Image();
  full.onload = () => { img.src = full.src; };
  full.src = photoUrl(student, 'full');
  const d = dialog({ title: student.name, size: 'md',
    body: el('div', { class: 'photo-view' }, img, student.group ? el('p', { class: 'muted' }, [student.group, student.yeshiva].filter(Boolean).join(' · ')) : null),
    actions: [
      ctx.can('students.view_full') ? el('a', { class: 'btn btn-secondary', href: photoUrl(student, 'full'), download: `${student.name}.jpg` }, icon('download'), el('span', { class: 'btn-label' }, 'הורדת התמונה')) : null,
      onReplace ? button('החלפת תמונה', () => { d.close(); onReplace(); }, { iconName: 'upload', variant: 'quiet' }) : null,
    ].filter(Boolean) });
  return d;
}
/** הקטנת תמונה שנבחרה מהמחשב, בדפדפן, לפני ההעלאה: תמונה מלאה (עד 900 פיקסלים) ותמונה קטנה לרשימות. */
export async function preparePhoto(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('אפשר להעלות תמונה מסוג JPEG, PNG או WebP');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('לא הצלחנו לקרוא את התמונה'); });
  const draw = (max, quality, square) => {
    const side = Math.min(bitmap.width, bitmap.height);
    const sw = square ? side : bitmap.width, sh = square ? side : bitmap.height;
    const scale = Math.min(1, max / Math.max(sw, sh));
    const canvas = el('canvas', { width: Math.round(sw * scale), height: Math.round(sh * scale) });
    canvas.getContext('2d').drawImage(bitmap, (bitmap.width - sw) / 2, square ? Math.max(0, (bitmap.height - sh) / 4) : 0, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  };
  return { full: draw(900, 0.86, false), thumb: draw(200, 0.8, true) };
}

// ===== טלפון, מייל וקישורים =====
export { formatPhone };
/** מספר טלפון בתצוגה בינלאומית, כקישור לחיוג */
export function phoneLink(value) {
  if (!value) return el('span', { class: 'muted' }, '—');
  const e164 = intlPhone(value);
  if (!e164) return el('span', { class: 'ltr', dir: 'ltr' }, String(value));
  return el('a', { class: 'ltr contact-link', dir: 'ltr', href: `tel:${e164}`, title: 'חיוג' }, formatPhone(e164));
}
/** כתובת מייל: פותחת הודעה חדשה אל הכתובת בתוך המערכת */
export function emailLink(address, { studentId } = {}) {
  if (!address) return el('span', { class: 'muted' }, '—');
  return el('a', { class: 'ltr contact-link', dir: 'ltr', href: navHref('/mail', { compose: 1, to: address, student: studentId }), title: 'כתיבת מייל',
    // ההודעה נכתבת בחלונית מעל המסך הנוכחי, כך שסגירה שלה משאירה אותך במקום (למשל בכרטיס התלמיד)
    onclick: async e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      e.preventDefault();
      try {
        const [{ openComposer }, r] = await Promise.all([import('./screens/mail.mjs'), load('/api/mail/accounts')]);
        const connected = r.accounts.filter(a => a.connected);
        if (!r.canSend || !connected.length) { toast(r.canSend ? 'אין תיבת מייל מחוברת' : 'אין לך הרשאה לשלוח מייל', { kind: 'error' }); return; }
        openComposer({ accounts: connected, account: loadPref('mailAccount', connected[0].key), to: [address], studentId });
      } catch (err) { toast(err.message, { kind: 'error' }); }
    } }, address);
}
/** קישור חיצוני: תמיד נפתח בלשונית חדשה */
export const extLink = (url, label) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'ext-link' }, label ?? url, icon('external', { size: 14 }));

// ===== טקסט מעוצב (תשובות ה־AI): כותרות, רשימות, טבלאות קטנות, ציטוטים, הדגשה וקישורים. הכל נכנס כטקסט בלבד, בלי HTML. =====
/** קישור מתוך תשובה: student:ID פותח כרטיס תלמיד, mail:חשבון:שרשור פותח שרשור מייל, וכתובת https נפתחת בלשונית חדשה. כל דבר אחר מוצג כטקסט. */
function richLink(label, target) {
  const student = /^student:(.+)$/.exec(target);
  if (student) return el('a', { class: 'rich-link', href: navHref(`/student/${encodeURIComponent(student[1])}`), title: 'פתיחת כרטיס התלמיד' }, label);
  const mail = /^mail:([a-z]+):(.+)$/i.exec(target);
  if (mail) return el('a', { class: 'rich-link', href: navHref('/mail', { account: mail[1], label: 'ALL', thread: mail[2] }), title: 'פתיחת השרשור' }, label);
  if (/^go:\/[a-z0-9/_?=&-]*$/i.test(target)) return el('a', { class: 'rich-link', href: navHref(target.slice(3)) }, label);
  if (/^https:\/\//i.test(target)) return el('a', { class: 'rich-link', href: target, target: '_blank', rel: 'noopener noreferrer' }, label);
  return document.createTextNode(label);
}
function richInline(node, line) {
  for (const part of String(line).split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g)) {
    if (!part) continue;
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (/^\*\*[^*]+\*\*$/.test(part)) node.append(richInline(el('strong', {}), part.slice(2, -2)));
    else if (/^`[^`]+`$/.test(part)) node.append(el('code', {}, part.slice(1, -1)));
    else if (link) node.append(richLink(link[1], link[2]));
    else node.append(document.createTextNode(part));
  }
  return node;
}
export function richText(text) {
  const root = el('div', { class: 'rich' });
  let list = null, quote = null, table = null;
  const reset = () => { list = null; quote = null; table = null; };
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trimEnd();
    // טבלה: שורות שמתחילות ומסתיימות ב־|
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;                       // שורת המפריד שמתחת לכותרת
      const cells = line.trim().slice(1, -1).split('|').map(c => c.trim());
      if (!table) { list = null; quote = null; table = el('tbody', {}); root.append(el('div', { class: 'rich-table' }, el('table', {}, table))); table.append(el('tr', {}, cells.map(c => richInline(el('th', { scope: 'col' }), c)))); }
      else table.append(el('tr', {}, cells.map(c => richInline(el('td', {}), c))));
      continue;
    }
    table = null;
    // ציטוט / טיוטה: שורות שמתחילות ב־>
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      if (!quote) { list = null; quote = el('blockquote', {}); quote.dataset.text = ''; root.append(quote); }
      quote.dataset.text += `${quote.dataset.text ? '\n' : ''}${q[1]}`;
      if (q[1].trim()) quote.append(richInline(el('p', {}), q[1]));
      continue;
    }
    quote = null;
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { reset(); root.append(el('hr', {})); continue; }
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      const tag = /^\s*\d+[.)]\s+/.test(line) ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag, {}); root.append(list); }
      list.append(richInline(el('li', {}), bullet[1]));
      continue;
    }
    list = null;
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) root.append(richInline(el(heading[1].length <= 2 ? 'h3' : 'h4', {}), heading[2]));
    else if (line.trim()) root.append(richInline(el('p', {}), line));
  }
  return root;
}

// ===== גלילה נוחה =====
/**
 * מתאים את הגובה של אזור נגלל (טבלה רחבה, רשימה, הודעה) לגובה המסך, כך שפס הגלילה האופקי שלו תמיד נראה
 * ואין צורך לגלול את הדף עד סוף הטבלה כדי לזוז ימינה ושמאלה. מתעדכן לבד כשהחלון, המסך או מה שמעליו משתנים.
 * כשמעל האזור יש הרבה תוכן (מסך קטן), הוא מקבל את מלוא גובה המסך, וגלילה אחת של הדף מביאה אותו כולו לתצוגה.
 */
export function fitViewport(node, { min = 240, bottom = 10, exact = false } = {}) {
  let queued = false;
  let attached = false;
  const born = Date.now();
  const apply = () => {
    queued = false;
    // מסך שעוד נבנה (מחכה לנתונים) עדיין לא בעמוד: ממתינים (שינוי הגודל של העמוד כשהוא נכנס יקרא שוב).
    // רק צומת שכבר היה בעמוד ויצא ממנו (עברו למסך אחר) מנתק את המעקב.
    if (!node.isConnected) { if (attached || Date.now() - born > 60_000) { observer.disconnect(); removeEventListener('resize', schedule); } return; }
    attached = true;
    if (getComputedStyle(node).display === 'none') return;
    const bar = document.querySelector('.topbar');
    const sticky = bar && getComputedStyle(bar).display !== 'none' && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
    const top = node.getBoundingClientRect().top + scrollY;
    const full = innerHeight - sticky - bottom * 2;
    const below = innerHeight - top - bottom;
    const height = Math.max(min, below >= Math.max(min, full * 0.42) ? below : full);
    node.style.maxHeight = `${Math.round(height)}px`;
    if (exact) node.style.height = `${Math.round(height)}px`;
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(apply); } };
  const observer = new ResizeObserver(schedule);
  observer.observe(document.body);
  const main = document.getElementById('main');
  if (main) observer.observe(main);
  addEventListener('resize', schedule);
  requestAnimationFrame(() => requestAnimationFrame(apply));
  return apply;
}

/**
 * בורר טווח עם שתי ידיות (למשל אחוזי נוכחות בין 40 ל־70). אפשר לגרור כל קצה או להקליד מספר.
 * @returns {HTMLElement & { from: number, to: number, set: (from: number, to: number) => void }}
 */
export function rangeSlider({ min = 0, max = 100, step = 1, from = min, to = max, unit = '%', label = 'טווח', onChange } = {}) {
  const lo = el('input', { type: 'range', min, max, step, value: from, class: 'range-thumb', 'aria-label': `${label}: מ־` });
  const hi = el('input', { type: 'range', min, max, step, value: to, class: 'range-thumb', 'aria-label': `${label}: עד` });
  const nLo = el('input', { type: 'number', class: 'input range-num', min, max, step, value: from, inputmode: 'numeric', 'aria-label': `${label}: מ־` });
  const nHi = el('input', { type: 'number', class: 'input range-num', min, max, step, value: to, inputmode: 'numeric', 'aria-label': `${label}: עד` });
  const fill = el('span', { class: 'range-fill' });
  const track = el('span', { class: 'range-track' }, fill, lo, hi);
  const root = el('span', { class: 'range-slider', role: 'group', 'aria-label': label }, nLo, el('span', { class: 'range-unit' }, unit), track, nHi, el('span', { class: 'range-unit' }, unit));
  const clamp = v => Math.min(max, Math.max(min, Number.isFinite(Number(v)) ? Number(v) : min));
  const paint = () => {
    const a = (clamp(lo.value) - min) / (max - min) * 100, b = (clamp(hi.value) - min) / (max - min) * 100;
    fill.style.insetInlineStart = `${a}%`; fill.style.insetInlineEnd = `${100 - b}%`;
  };
  const commit = (changed, notify = true) => {
    let a = clamp(lo.value), b = clamp(hi.value);
    if (a > b) { if (changed === 'lo') b = a; else a = b; }
    lo.value = a; hi.value = b; nLo.value = a; nHi.value = b;
    paint();
    if (notify) onChange?.(a, b);
  };
  lo.addEventListener('input', () => commit('lo'));
  hi.addEventListener('input', () => commit('hi'));
  nLo.addEventListener('change', () => { lo.value = clamp(nLo.value); commit('lo'); });
  nHi.addEventListener('change', () => { hi.value = clamp(nHi.value); commit('hi'); });
  Object.defineProperties(root, { from: { get: () => clamp(lo.value) }, to: { get: () => clamp(hi.value) } });
  root.set = (a, b) => { lo.value = a; hi.value = b; commit(null, false); };
  commit(null, false);
  return root;
}

// ===== בחירה מרובה =====
/** שורת "בחר הכל / נקה בחירה" עם מונה. onAll(true|false) */
export function selectionBar({ count, total, onAll, extra = [] }) {
  return el('div', { class: 'selection-bar', role: 'group', 'aria-label': 'בחירת תלמידים' },
    el('span', { class: 'selection-count', 'aria-live': 'polite' }, count ? `נבחרו ${count} מתוך ${total}` : `${total} ברשימה`),
    button('בחר הכל', () => onAll(true), { variant: 'quiet', size: 'sm' }),
    button('נקה בחירה', () => onAll(false), { variant: 'quiet', size: 'sm' }), extra);
}

/** A dropdown that opened partly outside the screen (a phone, a button near the edge) moves back inside, 8px from the edge */
export function fitMenu(list) {
  if (!list || list.hidden) return;
  list.style.transform = ''; list.style.maxWidth = 'calc(100vw - 16px)';
  const r = list.getBoundingClientRect(), w = document.documentElement.clientWidth;
  let dx = 0;
  if (r.right > w - 8) dx = w - 8 - r.right;
  if (r.left + dx < 8) dx = 8 - r.left;
  if (dx) list.style.transform = `translateX(${Math.round(dx)}px)`;
}

/** תפריט נפתח קטן (למשל פעולות AI). items: [[label, onClick, iconName]] */
export function menuButton(label, items, { iconName, variant = 'secondary', className = '' } = {}) {
  const id = nextId('menu');
  const list = el('div', { class: 'menu-list', id, role: 'menu', hidden: true });
  const trigger = el('button', { type: 'button', class: `btn btn-${variant} ${className}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': id },
    iconName ? icon(iconName) : null, el('span', { class: 'btn-label' }, label), icon('chevronDown', { size: 16 }));
  const close = () => { list.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  for (const [text, onClick, ic] of items) {
    list.append(el('button', { type: 'button', class: 'menu-item', role: 'menuitem', onclick: () => { close(); onClick(); } }, ic ? icon(ic, { size: 16 }) : null, text));
  }
  trigger.addEventListener('click', () => {
    const open = list.hidden;
    list.hidden = !open; trigger.setAttribute('aria-expanded', String(open));
    if (open) { fitMenu(list); list.querySelector('.menu-item')?.focus(); }
  });
  const wrap = el('div', { class: 'menu' }, trigger, list);
  wrap.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !list.hidden) { e.stopPropagation(); close(); trigger.focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items2 = [...list.querySelectorAll('.menu-item')];
      const i = items2.indexOf(document.activeElement);
      if (i >= 0) { e.preventDefault(); items2[(i + (e.key === 'ArrowDown' ? 1 : -1) + items2.length) % items2.length].focus(); }
    }
  });
  document.addEventListener('click', e => { if (!wrap.contains(e.target)) close(); });
  return wrap;
}

/** קריאת קובץ כ־data URL (להעלאת מסמך או צירוף למייל) */
export const fileToDataUrl = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('לא הצלחנו לקרוא את הקובץ'));
  r.readAsDataURL(file);
});
export const fileSize = n => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const newKey = () => crypto.randomUUID();

/**
 * כפתור קיפול לחלק העליון של מסך נתונים (כמו במסך הרישום): מסתיר את הסינון והכלים שסומנו class="foldable",
 * כדי שהטבלה תקבל את כל המסך. נשמר לכל משתמש ולכל מסך. פתוח כברירת מחדל.
 */
export function foldButton(key, page) {
  const folded = () => !!loadPref(key, false);
  page.classList.toggle('top-folded', folded());
  const b = el('button', { class: 'icon-btn fold-btn fold-top', type: 'button', 'aria-pressed': String(folded()), 'aria-label': 'קיפול הסינון והכלים שלמעלה',
    title: 'קיפול / פתיחה של הסינון והכלים שלמעלה', onclick: () => { const f = !folded(); savePref(key, f); b.setAttribute('aria-pressed', String(f)); page.classList.toggle('top-folded', f); } }, icon('chevronDown'));
  return b;
}
