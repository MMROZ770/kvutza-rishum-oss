// סבב 16: מצב החיבור האמיתי לשרת, מהערוץ החי (GET /api/live, src/live.mjs). השרת שולח סימן חיים כל 3 שניות:
//  - סימן הגיע: "מחובר" (online).
//  - 5 שניות בלי סימן: "מתחבר…" (connecting), כדי שהמצב לא יקפוץ על כל הפרעה קטנה.
//  - 8 שניות בלי סימן, או שהדפדפן יודע שאין רשת: "אופליין" (offline).
// לשונית אחת במכשיר מחזיקה את הערוץ (Web Locks) ומשתפת את המצב ואת השינויים שנדחפו עם שאר הלשוניות (BroadcastChannel).
// בטאבלט מנוהל הערוץ פתוח תמיד; בטלפון ובמחשב רק כשיש עדכונים שממתינים לשליחה (כדי לא לרוקן סוללה): setWanted.

const CONNECTING_MS = 5000;
const OFFLINE_MS = 8000;
const RETRY_MS = 4000;

let state = 'unknown';          // 'online' | 'connecting' | 'offline' | 'unknown' (the channel is not open)
let wanted = false, holding = false, source = null, lastBeat = 0, watchdog = null, releaseLock = null;
// round 22: since when the channel waits for its first beat (opened, or the network came back), and when it last tried to connect
let waitingSince = 0, triedAt = 0;
const listeners = new Set();
const pushed = new Set();
const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('rishum-live') : null;

function setState(next) {
  if (next === state) return;
  state = next;
  for (const fn of listeners) { try { fn(state); } catch { /* a listener failed */ } }
  if (holding) bc?.postMessage({ type: 'state', state });
}
function alive() { lastBeat = Date.now(); setState('online'); }

function connect() {
  source?.close();
  triedAt = Date.now();
  source = new EventSource('/api/live');
  source.addEventListener('hello', alive);
  source.addEventListener('beat', alive);
  source.addEventListener('change', e => { alive(); let data = null; try { data = JSON.parse(e.data); } catch { /* bad */ } deliverPush(data); bc?.postMessage({ type: 'change', data }); });
  source.onerror = () => { if (navigator.onLine === false) setState('offline'); };
}
function open() {
  if (source) return;
  lastBeat = 0;
  waitingSince = Date.now();
  setState(navigator.onLine === false ? 'offline' : 'connecting');
  connect();
  watchdog = setInterval(tick, 1000);
}
/**
 * Every second. Round 22: a channel that never answered (a server that does not respond while the Wi-Fi is up) became "offline"
 * only if the browser closed it, so it could stay "connecting" for ever; now 8 seconds without a first beat are "offline" too.
 * A channel the browser gave up on (an error answer while the server restarted) or one silent for too long (a connection left
 * hanging after the network changed) is opened again every few seconds, so "connected" comes back as soon as the server answers.
 */
function tick() {
  if (navigator.onLine === false) return setState('offline');
  const now = Date.now();
  const quiet = now - Math.max(lastBeat, waitingSince);
  if (quiet > OFFLINE_MS) setState('offline');
  else if (state === 'online' && quiet > CONNECTING_MS) setState('connecting');
  if ((quiet > OFFLINE_MS || source?.readyState === EventSource.CLOSED) && now - triedAt > RETRY_MS) connect();
}
function close() {
  source?.close(); source = null;
  clearInterval(watchdog); watchdog = null;
  setState('unknown');
}
function deliverPush(data) { for (const fn of pushed) { try { fn(data); } catch { /* a listener failed */ } } }

/** take the channel for this device (one tab), or follow the tab that holds it */
function take() {
  if (holding || releaseLock) return;
  if (!navigator.locks?.request) { holding = true; open(); return; }
  navigator.locks.request('rishum-live', lock => new Promise(resolve => {
    if (!wanted) { resolve(); return; }
    holding = true; releaseLock = () => { holding = false; releaseLock = null; close(); resolve(); };
    open();
  })).catch(() => { holding = true; open(); });
}

bc?.addEventListener('message', e => {
  const m = e.data;
  if (holding) { if (m?.type === 'ask') bc.postMessage({ type: 'state', state }); return; }
  if (m?.type === 'state') { state = m.state; for (const fn of listeners) { try { fn(state); } catch { /* */ } } }
  else if (m?.type === 'change') deliverPush(m.data);
});
addEventListener('offline', () => { if (source) setState('offline'); });
// the network is back: a fresh wait of 8 seconds for the server, on a new connection (the old one may be closed or hanging)
addEventListener('online', () => { if (source && state === 'offline') { waitingSince = Date.now(); setState('connecting'); connect(); } });

/** the channel is open while wanted (a managed tablet always; elsewhere while updates wait to be sent) */
export function setWanted(on) {
  if (on === wanted) return;
  wanted = on;
  if (on) { take(); if (!holding) bc?.postMessage({ type: 'ask' }); }
  else if (releaseLock) releaseLock();
  else if (holding) { holding = false; close(); }
}
/** 'online' | 'connecting' | 'offline' | 'unknown' (no channel open here or in another tab) */
export const liveState = () => state;
export const onLiveState = fn => { listeners.add(fn); return () => listeners.delete(fn); };
/** changes the server pushed (phase 4a fills these in) */
export const onPushed = fn => { pushed.add(fn); return () => pushed.delete(fn); };
