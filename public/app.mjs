// הפעלה, כניסה, מבנה האתר (תפריט צד) וניתוב בין מסכים.
import { el, api, icon, button, field, input, toast, dialog, todayIso, hebrewDate, ROLES, initPrefs, loadPref, savePref, clearDataCache, setUnauthorizedHandler,
  applyDisplay, displaySettings, saveDisplay, DISPLAY_DEFAULTS, savePrefAsDefault, canSetPrefDefaults , showUncounted } from './ui.mjs';
import { kvGet, kvSet, kvDel, getDevice, queueCounts, syncNow, resetLocalMarks, takeNewRejections } from './offline.mjs';
import { updateStatusNote, rejectCode, noteEnabled, setNoteEnabled, clearStatusNote, noteChosen } from './status-note.mjs';
import { ctx } from './ctx.mjs';
import { smsReach } from './phones.mjs';
import { startRouter, onRoute, where, go, href, nav, scrollFor } from './nav.mjs';
import { watchTables } from './tables.mjs';
import { startStudentMenu } from './student-menu.mjs';
import { NAV, canNav, navShown, navOpen, navItems, navPath, inNav } from './site-map.mjs';
import { startPersonal } from './personal.mjs';
import { appInfo, inApp, appDevice, appUser, listenToApp, appCanWifi, appOpenWifi, appCanDisplay, appOpenDisplay, appAccount, appSigninState, appLock, appProvision, appBindKey, appKeyBound,
  appMesh, appIsPhone, meshKeys, meshOfferToApp, meshReceiptsFromApp } from './native.mjs';
import { startTracking } from './tracking.mjs';
import { startPortal } from './portal.mjs';
import { setWanted as liveWanted, liveState, onLiveState } from './live.mjs';   // round 16: the real connection to the server             // round 12: the parents' portal in the student card

const app = document.getElementById('app');

// ===== הפעלה =====
async function boot() {
  const updateCheck = registerServiceWorker();
  watchTables(document.body);          // every data table: sort by a header click, drag a header edge to resize
  startStudentMenu();                 // action menu on any student name (right click / long press / hover) and Ctrl+K search
  navigator.storage?.persist?.().catch(() => {});
  window.addEventListener('online', () => { trySync(0); renderConn(); checkSession(); provisionTablet(true); });
  window.addEventListener('offline', () => { netDown = true; startProbe(); renderConn(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { trySync(0); checkSession(); } });
  setInterval(() => trySync(0), 15_000);
  // round 16: the live channel decides "connected"; the moment it is back, whatever waits is sent
  onLiveState(s => { if (s === 'online') { netDown = false; stopProbe(); trySync(0); } renderConn(); });
  if (appInfo()?.deviceOwner) liveWanted(true);
  // the Android app sees the connection drop and return at once (also while the screen is off), and asks to send right away
  listenToApp({
    network: online => { if (online) { netDown = false; stopProbe(); trySync(0); } else { netDown = true; startProbe(); } renderConn(); },
    sync: () => trySync(0),
    // round 11: a registrar saved on this tablet unlocked in the app's "who is registering" screen: his details (as the server
    // sent them last) become the signed-in user, also offline. The queue of marks stays; each mark keeps who signed it.
    // me: null when the app has no copy yet (just added): the page reloads and asks the server with his cookie
    useAccount: async me => { if (me?.id) await kvSet('me', me); else await kvDel('me'); location.href = '/register'; },
    // "another registrar" in the app's screen: to the sign-in page, without wiping the saved registrars' offline lists
    showLogin: async () => { await kvDel('me'); location.href = '/'; },
    // the app fetched a registrar's student list in the background (with his own connection), to open it offline
    storeRoster: async (userId, roster) => { if (userId && roster?.students) await kvSet(`roster:${userId}`, roster); },
    // a registrar who left the tablet: his saved list goes too (round 12)
    dropRoster: async userId => { if (userId) await kvDel(`roster:${userId}`); },
    // the app asks for a fresh list of the registrars (after a report that changed something)
    provision: () => provisionTablet(true),
    // the server has no report key for this tablet (or another one): bind the app's key, signed with the device key
    bindKey: () => bindTabletKey(),
    // the phone app (1.7.0): the server bound this session to the phone, which has an idle time of its own: take it now
    refreshMe: () => refreshMe(),
    // round 22, the Bluetooth mesh (docs/mesh-protocol.md): the app asks for this device's waiting marks (encrypted to the
    // server), and brings back the server's signed receipts; a mark leaves the queue only after its receipt checked out
    meshRefresh: () => meshOfferToApp({ force: true }),
    meshReceipts: json => meshReceiptsFromApp(json).then(r => { if (r?.deleted.length || r?.rejected.length) { renderConn(); announceRejections(); ctx.onMarksChanged?.(); } return r; }),
  });
  if (appMesh()) meshKeys({ refresh: true }).then(() => meshOfferToApp({ force: true }));
  setInterval(() => checkSession(), 60_000);
  ctx.signedOut = signedOut;

  ctx.device = await getDevice();
  if (!ctx.device) ctx.device = await autoEnroll();   // round 15: a freshly installed managed tablet enrolls itself with the install code
  appDevice(ctx.device);
  if (inApp() && !appKeyBound()) bindTabletKey();   // round 11: the app's reports are signed with its own key
  provisionTablet(true);                       // round 11: the tablet's registrars, also before anyone signs in
  setInterval(() => provisionTablet(), 5 * 60_000);
  ctx.refreshConn = renderConn;
  ctx.statusNoteDefault = statusNoteDefault;
  ctx.trySync = trySync;
  setUnauthorizedHandler(signedOut);
  // מי שכבר נכנס במכשיר הזה: האפליקציה נפתחת מיד מהפרטים השמורים, והחיבור נבדק מול השרת ברקע.
  let cached = await kvGet('me').catch(() => null);
  // whether nobody is in is known (the server said 401, or the saved user was dropped here), or not (a server that is slow or does
  // not answer): only a known "nobody" is told to the Android app (appUser(null) below)
  let unknown = false, dropped = false;
  // round 16: a session that already ended on this device (its time ran out, or an idle hour passed) does not show the inside
  // first and then the sign-in page: the server is asked first, as for a device with nobody saved
  if (cached && sessionEnded(cached)) { await kvDel('me'); cached = null; dropped = true; }
  // 24.11: the Android app signed him out (lockDown) before this page could forget him: the same (appSaysNobodyIn)
  if (cached && appSaysNobodyIn()) { await kvDel('me'); cached = null; dropped = true; }
  if (cached) {
    ctx.me = cached;
    verifyMe(cached);
  } else {
    // round 13: a server that does not answer (a slow or broken network) shows the sign-in page after a few seconds instead of
    // holding the opening until "could not open"; if the answer still comes and someone is signed in, the page reloads.
    const meRequest = api('GET', mePath());
    try {
      const slow = Symbol('slow');
      const me = await Promise.race([meRequest, new Promise(resolve => setTimeout(() => resolve(slow), 6000))]);
      if (me === slow) {
        ctx.me = null;
        unknown = true;
        // the review (24.11): the late answer tells the Android app who is in before the reload, so the reload keeps him (its
        // signinState().signedIn follows what the page told it: appSaysNobodyIn); before, a slow network looped here
        // a late 401 is a "nobody is in" that says so: the app hears it too
        meRequest.then(async late => { await kvSet('me', late); rememberSession(late); appAccount(late); appUser(late); location.reload(); },
          error => { if (error?.status === 401) appUser(null); });
      } else {
        ctx.me = me;
        await kvSet('me', ctx.me);
        rememberSession(me);
        appAccount(ctx.me);
        await checkDevice(ctx.me);
      }
    } catch (error) {
      ctx.me = null;
      if (error.status === 401) { await kvDel('roster'); await resetLocalMarks(); await clearDataCache(); } else unknown = true;
    }
  }
  trySync(0);
  // a slow or silent server is not "nobody is in": the app's code screen must not cover a sign-in still on its way (the review)
  if (ctx.me || !unknown || dropped) appUser(ctx.me);
  // round 16: a new version that is already on its way opens before the sign-in page (not an old sign-in page, then a new one)
  if (!ctx.me) { await settleUpdate(updateCheck); return renderLogin(); }
  if (ctx.me.mustChangePassword) return renderForcedPassword();
  await initPrefs(ctx.me.id);
  applyDisplay();
  applyFeatures();
  addEventListener('resize', () => applyDisplay());
  startRouter();
  renderShell();
  startPersonal();                    // the reminders bell, and ctx.remindButton / ctx.savedViews for the screens
  startTracking();                    // tracking lists: ctx.trackBadge / ctx.openTracking / ctx.trackingSelection / ctx.trackingTile
  startPortal();                      // round 12: ctx.portalPanel (the parents' portal in the student card)
  onRoute(route);
  await route();
  ctx.booted = true;
  if (inApp() && appIsPhone() && !ctx.device) enrollPhone();   // round 22: the phone app: after the first sign-in the phone is approved
  personalCodePrompt();                // round 16: allowed a personal code and has none: offer to choose one
  // אחרי שהמסך הראשון מוצג: שאר המסכים נטענים ברקע, כדי שמעבר אליהם יהיה מיידי
  (window.requestIdleCallback ?? (fn => setTimeout(fn, 800)))(() => {
    for (const [key, loadScreen] of Object.entries(SCREENS)) if (!PERMS[key] || canNav(PERMS[key])) loadScreen().catch(() => {});
  });
}

/**
 * Round 16 (the user): whoever may sign in with a personal code and has none is offered to choose one, after signing in on any
 * device: a bar at the top of the screen, and a notification where notifications are allowed. "בפעם אחרת" puts it off for at least
 * 30 days (on the server, for every device); X closes it until the next sign-in. Each user changes his code himself later.
 */
function personalCodePrompt() {
  const pc = ctx.me?.personalCode;
  if (!pc?.prompt || appInfo()?.deviceOwner) return;
  const key = `pcode:closed:${ctx.me.sessionId}`;
  try { if (sessionStorage.getItem(key)) return; } catch { /* private mode */ }
  const bar = el('div', { class: 'notice notice-info pcode-bar', role: 'status' }, icon('key'),
    el('span', {}, 'אפשר לקבוע לך קוד אישי: עם הקוד נכנסים בכל טאבלט של הישיבה בבחירת השם, גם בלי רשת.'),
    button('קביעת קוד אישי', async () => {
      const { tabletCodeSection } = await import('./tablet-code.mjs');
      const d = dialog({ title: 'הקוד האישי שלי', body: tabletCodeSection({ user: ctx.me, self: true }), actions: [button('סגירה', async () => {
        d.close();
        try { const me = await api('GET', mePath()); if (me.personalCode?.set) { bar.remove(); ctx.me.personalCode = me.personalCode; } } catch { /* offline: the bar stays */ }
      }, { variant: 'primary' })] });
    }, { variant: 'primary', size: 'sm' }),
    button('בפעם אחרת', async () => { bar.remove(); api('POST', '/api/personal-code/later').catch(() => {}); }, { variant: 'quiet', size: 'sm' }),
    el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'סגירה', title: 'סגירה', onclick: () => { bar.remove(); try { sessionStorage.setItem(key, '1'); } catch { /* private mode */ } } }, icon('x', { size: 16 })));
  document.querySelector('main')?.prepend(bar);
  // a notification as well, where the user already allowed them (never asks for the permission here)
  if ('Notification' in window && Notification.permission === 'granted') {
    navigator.serviceWorker?.ready.then(reg => reg.showNotification('קוד אישי לטאבלטים', { body: 'אפשר לקבוע לך קוד אישי לכניסה בטאבלטים של הישיבה. פתחו את מערכת הרישום כדי לקבוע.', tag: 'personal-code', icon: '/icon-192.png' })).catch(() => {});
  }
}

/** round 11: the app's report key bound to this device (at most every half minute) */
let lastBind = 0;
async function bindTabletKey() {
  if (!inApp() || !navigator.onLine || Date.now() - lastBind < 30_000) return;
  const device = await getDevice().catch(() => null);
  if (!device?.deviceId) return;              // not registered yet: the app asks again right after the registration
  lastBind = Date.now();
  await appBindKey(device);
}

/** round 11: in the Android app on a managed tablet, the list of registrars (signed with the tablet's key; the app sends it) */
let lastProvision = 0;
async function provisionTablet(now = false) {
  if (!inApp() || !navigator.onLine || (!now && Date.now() - lastProvision < 4 * 60_000) || Date.now() - lastProvision < 15_000) return;
  const device = await getDevice().catch(() => null);
  if (!device?.deviceId) return;
  lastProvision = Date.now();
  await appProvision(device);
}

const mePath = () => (ctx.device?.deviceId ? `/api/me?device=${encodeURIComponent(ctx.device.deviceId)}` : '/api/me');
/**
 * מכשיר שבוטל על ידי מנהל (או שנמחק): מוחקים את המפתח השמור, כדי שמסך הרישום יציע לרשום את המכשיר מחדש
 * במקום להמשיך לחתום רישומים שהשרת ידחה.
 */
async function checkDevice(me) {
  if (!ctx.device || !['revoked', 'unknown'].includes(me.deviceState)) return;
  ctx.deviceGone = me.deviceState;
  ctx.device = null;
  await kvDel('device');
  appDevice(null);
  if (ctx.booted && where().segments[0] === 'register') route();
}

/**
 * The phone app (the user, 24.11): the app's signed report bound this session to the phone, so the server keeps it by the phone's
 * setting ("חזרה למסך הקוד בטלפון"; /api/me idleMinutes, null = never by idle time) instead of the site's hour. The page takes the
 * new time at once (the idle watch reads ctx.me.idleMinutes at every check) and keeps it for the next start.
 */
async function refreshMe() {
  if (!ctx.me || !navigator.onLine) return;
  try {
    const fresh = await api('GET', mePath());
    if (fresh.id !== ctx.me.id || fresh.sessionId !== ctx.me.sessionId) return;
    ctx.me.idleMinutes = fresh.idleMinutes;
    await kvSet('me', fresh);
    rememberSession(fresh);
    if (ctx.booted) startIdleWatch();
  } catch { /* offline: the next start asks again (verifyMe) */ }
}

async function verifyMe(cached) {
  try {
    const fresh = await api('GET', mePath());
    await kvSet('me', fresh);
    rememberSession(fresh);
    appAccount(fresh);                       // the Android app keeps it, to switch back to this registrar offline
    const same = fresh.id === cached.id && fresh.role === cached.role && fresh.name === cached.name && fresh.sessionId === cached.sessionId
      && JSON.stringify(fresh.permissions) === JSON.stringify(cached.permissions) && !!fresh.mustChangePassword === !!cached.mustChangePassword;
    if (!same) location.reload();
    else { Object.assign(ctx.me, fresh); await checkDevice(fresh); }
  } catch (error) {
    if (error.status === 401) signedOut();   // בלי אינטרנט: ממשיכים עם מה ששמור במכשיר
  }
}

/**
 * האם החיבור עדיין בתוקף. מכשיר שנותק מרחוק ("יציאה מכל המכשירים") יוצא כאן ברגע שהוא מחובר לאינטרנט:
 * מיד כשהחיבור חוזר, כשהמסך חוזר לפניו, ופעם בדקה. בלי אינטרנט לא קורה כלום, והרישום ממשיך לעבוד כרגיל.
 */
let lastSessionCheck = 0;
async function checkSession() {
  if (!ctx.me || signingOut || document.hidden || !navigator.onLine || Date.now() - lastSessionCheck < 20_000) return;
  lastSessionCheck = Date.now();
  try {
    const res = await fetch('/api/session/check', { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) signedOut();
  } catch { /* אין חיבור כרגע */ }
}

/** החיבור כבר לא בתוקף: מוחקים את מה ששמור במכשיר וחוזרים למסך הכניסה. תור הרישומים נשאר ויישלח. */
let signingOut = false;
async function signedOut() {
  if (signingOut) return;
  signingOut = true;
  appUser(null);
  try { localStorage.removeItem('session:until'); } catch { /* private mode */ }
  await kvDel('me'); await kvDel('roster'); if (ctx.me?.id) await kvDel(`roster:${ctx.me.id}`);
  await resetLocalMarks(); await clearDataCache();
  location.href = '/';
}

/**
 * גרסה חדשה של המערכת: ה־Service Worker מוריד אותה ברקע ומחליף את הישנה.
 * בזמן הפתיחה או כשהלשונית ברקע: מרעננים מיד. באמצע עבודה: לא מפריעים, והגרסה החדשה נכנסת במעבר הבא בין מסכים.
 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;                       // התקנה ראשונה במכשיר
    if (!ctx.booted || document.hidden) { reloadOnce(); return; }
    ctx.newVersion = true;
    toast('גרסה חדשה של המערכת מוכנה.', { duration: 20_000, action: { label: 'רענון', onClick: () => location.reload() } });
  });
  return navigator.serviceWorker.register('/sw.js', { type: 'module', updateViaCache: 'none' }).then(reg => {
    // שליחה תקופתית ברקע (באפליקציה שהותקנה במסך הבית, באנדרואיד): גם אם הדפדפן נסגר והחיבור חזר מאוחר יותר
    navigator.permissions?.query({ name: 'periodic-background-sync' }).then(p => { if (p.state === 'granted') reg.periodicSync?.register('marks', { minInterval: 15 * 60_000 }).catch(() => {}); }).catch(() => {});
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    setInterval(check, 20 * 60_000);
    return reg;
  }).catch(() => null);
}

/** round 16: reload into a new version, but never twice within 15 seconds (a broken update must not loop) */
function reloadOnce() {
  let last = 0;
  try { last = Number(sessionStorage.getItem('sw:reloadedAt')) || 0; } catch { /* private mode */ }
  if (Date.now() - last < 15_000) return;
  try { sessionStorage.setItem('sw:reloadedAt', String(Date.now())); } catch { /* private mode */ }
  location.reload();
}

/**
 * Round 16: before the sign-in page, a moment for a new version that is already being installed (asked for at opening).
 * When it takes over, the controllerchange handler reloads into it. At most about 3 seconds, and only with a connection.
 */
async function settleUpdate(updateCheck) {
  if (!navigator.onLine || !updateCheck) return;
  const reg = await Promise.race([updateCheck, new Promise(resolve => setTimeout(() => resolve(null), 800))]);
  if (!reg) return;
  await Promise.race([reg.update().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1200))]);
  if (!reg.installing && !reg.waiting) return;
  await new Promise(resolve => setTimeout(resolve, 2000));
}

/**
 * Round 23 (25.11.2026, the manager's decision): the times below are kept by this device's own clock, and a tablet or a phone may
 * start with it wrong (1970, after a restart before the network sets it). A session's end kept then (30 days after 1970) made the
 * next start without a connection drop the saved user: the sign-in page instead of the register screen. So a time is kept only when
 * the device's date agrees with the server's (/api/me today, a day either way), and a kept time from before 2025 or further ahead
 * than the longest session (a managed tablet's ten years) is not believed: the server decides once there is a connection.
 */
const SANE_FROM = Date.UTC(2025, 0, 1);
const LONGEST_SESSION_MS = 3651 * 86_400_000;
const believable = (t, ahead) => t >= SANE_FROM && t <= Date.now() + ahead;
const clockAgrees = me => !me?.today || Math.abs(Date.parse(`${todayIso()}T12:00:00Z`) - Date.parse(`${me.today}T12:00:00Z`)) <= 86_400_000;

/** round 16: how long the session still has, kept as a time on this device's own clock (the server sends a span) */
function rememberSession(me) {
  try {
    if (Number.isFinite(me?.expiresInMs) && clockAgrees(me)) localStorage.setItem('session:until', String(Date.now() + me.expiresInMs));
    else localStorage.removeItem('session:until');
  } catch { /* private mode */ }
}

/** round 16: did the saved session end on this device already: its time ran out, or an idle hour passed (not on a managed tablet) */
function sessionEnded(me) {
  try {
    const until = Number(localStorage.getItem('session:until')) || 0;
    if (until && believable(until, LONGEST_SESSION_MS) && Date.now() > until) return true;
    const last = Number(localStorage.getItem('activity:last')) || 0;
    if (me?.idleMinutes && last && believable(last, 86_400_000) && Date.now() - last > me.idleMinutes * 60_000 && !appInfo()?.deviceOwner) return true;
  } catch { /* private mode */ }
  return false;
}

/**
 * The Android app (1.7.0) says nobody is in (signinState().signedIn === false): its lockDown signed him out while this page was
 * still loading (after Android ended the app's process, say), so the app reloaded the page instead of its showLogin, and the saved
 * user was never deleted. Then that user is not shown, not even offline behind the code screen: the server is asked, as on a device
 * with nobody saved. An older app, a phone without a list, and a browser do not say it.
 */
const appSaysNobodyIn = () => appSigninState()?.signedIn === false;

/**
 * התראת המצב פעילה כברירת מחדל בטאבלט ובנייד של מי שרושם נוכחות (אם הדפדפן כבר מאפשר התראות).
 * מי שכיבה אותה בעצמו לא מקבל אותה שוב. אם עוד לא ניתנה הרשאה, מסך הרישום מציע להפעיל בלחיצה אחת.
 */
async function statusNoteDefault() {
  try {
    if (!('Notification' in window) || !navigator.serviceWorker || !ctx.can?.('attendance.mark')) return 'none';
    if (!matchMedia('(pointer: coarse)').matches) return 'none';
    if (await noteChosen()) return (await noteEnabled()) && Notification.permission === 'granted' ? 'on' : 'off';
    if (Notification.permission === 'granted') { await setNoteEnabled(true); renderConn(); return 'on'; }
    return Notification.permission === 'default' ? 'ask' : 'off';
  } catch { return 'none'; }
}

// ===== שליחת התור =====
// רישום נשלח כמעט מיד אחרי הלחיצה (40 אלפיות שנייה, כדי לאגד לחיצות רצופות לבקשה אחת).
// האישור שהרשומות שמורות בשרת, שאחריו הן נמחקות מהמכשיר, נעשה שנייה וחצי אחרי הלחיצה האחרונה, פעם אחת.
let syncTimer = null;
let syncAgain = false;
let confirmTimer = null;
let syncError = null;
let connBatch = 0;
// The browser's own "online" flag is not reliable (a computer with Wi-Fi off often still reports online), so the state
// shown to the user follows what actually happened: a send that failed on the network means offline. While offline, a
// tiny request checks the connection every two seconds, and the queue is sent the moment it answers.
let netDown = false;
let probeTimer = null;
const timedFetch = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(10_000) });
function stopProbe() { clearInterval(probeTimer); probeTimer = null; }
function startProbe() {
  if (probeTimer) return;
  probeTimer = setInterval(async () => {
    try {
      const r = await fetch('/api/time', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
      if (!r.ok) return;
      stopProbe(); netDown = false; renderConn(); trySync(0); checkSession();
    } catch { /* still offline */ }
  }, 2000);
}
/** The user's own feature choices, applied on top of what the admin left enabled */
function applyFeatures() {
  ctx.userFeatures = loadPref('features', {}) ?? {};
  showUncounted(ctx.feature('uncounted_marks'));
}
function trySync(delay = 40) {
  if (syncTimer) { syncAgain = true; return; }
  syncTimer = setTimeout(async () => {
    let ok = true;
    // round 15: everything waiting goes in one request (the server takes up to 500)
    try { await syncNow(timedFetch, { confirm: false, batchSize: 500, onProgress: () => renderConn() }); syncError = null; netDown = false; stopProbe(); }
    catch (error) { ok = false; syncError = error.status ? `S${error.status}` : null; netDown = !error.status; if (netDown) startProbe(); }       // בלי קוד: אין חיבור (לא תקלה)
    syncTimer = null;
    renderConn();
    announceRejections();
    meshOfferToApp();                    // round 22: the app carries what still waits over Bluetooth (nothing without the app)
    const c = await queueCounts().catch(() => ({}));
    if ((syncAgain || !ok) && (c.pending ?? 0)) { syncAgain = false; trySync(ok ? 0 : 4000); return; }
    syncAgain = false;
    if (ok && (c.sent ?? 0)) {
      clearTimeout(confirmTimer);
      confirmTimer = setTimeout(async () => { try { await syncNow(); } catch { /* ננסה שוב בסנכרון הבא */ } renderConn(); announceRejections(); }, 1500);
    }
  }, delay);
}

const REJECT_TEXT = {
  'outside-registration-window': 'חלון הרישום של הסדר כבר נסגר',
  'no-such-seder-that-day': 'הסדר לא מתקיים ביום הזה',
  'student-out-of-scope': 'התלמיד אינו בקבוצות שלך',
  'clock-ahead': 'שעון המכשיר לא מכוון, וחלון הרישום נסגר',
  'arrived-after-device-synced': 'הרישום הגיע אחרי שחלון הרישום נסגר',
  'device-revoked': 'המכשיר הזה בוטל על ידי מנהל',
  'unknown-device': 'המכשיר הזה אינו רשום במערכת',
  'session-not-valid-at-mark-time': 'החיבור לחשבון לא היה פעיל בזמן הרישום',
  'session-not-bound-to-device': 'צריך להתחבר מחדש במכשיר הזה',
};

/** רישומים שהשרת לא קיבל: מודיעים לרושם פעם אחת, בשפה ברורה. הסימון במסך כבר בוטל. */
async function announceRejections() {
  const fresh = await takeNewRejections().catch(() => []);
  if (!fresh.length) return;
  const roster = ctx.me?.id ? await kvGet(`roster:${ctx.me.id}`).catch(() => null) : null;
  const nameOf = id => roster?.students?.find(s => s.id === id)?.name ?? 'תלמיד';
  const why = `${REJECT_TEXT[fresh[0].serverReason] ?? 'השרת לא אישר את הרישום'} (קוד שגיאה ${rejectCode(fresh[0].serverReason)})`;
  // מכשיר שהשרת לא מכיר (למשל אחרי שבוטל): מציעים לרשום אותו מחדש, למי שמורשה
  const unknownDevice = ['unknown-device', 'device-revoked'].includes(fresh[0].serverReason);
  toast(fresh.length === 1 ? `הרישום של ${nameOf(fresh[0].studentId)} לא התקבל: ${why}.` : `${fresh.length} רישומים לא התקבלו: ${why}.`, { kind: 'error', duration: 15_000,
    ...(unknownDevice && (ctx.can('devices.manage') || (ctx.can('attendance.mark') && ctx.feature('self_enroll'))) ? { action: { label: 'רישום המכשיר מחדש', onClick: async () => { await kvDel('device'); location.href = '/register'; } } } : {}) });
  ctx.onMarksChanged?.();
}

async function renderConn() {
  const c = await queueCounts().catch(() => ({ pending: 0, sent: 0, rejected: 0 }));
  const pending = c.pending ?? 0;
  const waiting = pending + (c.sent ?? 0);
  // round 16: connected only when the server itself answers (the live channel), not because there is Wi-Fi. The channel is open on a
  // managed tablet always, elsewhere while updates wait to be sent; without it, the browser's own state and the last send decide.
  const wanted = !!appInfo()?.deviceOwner || waiting > 0;
  liveWanted(wanted);
  const ls = liveState();
  const online = ls === 'unknown' ? navigator.onLine && !netDown : ls === 'online';
  const connecting = ls === 'connecting';
  // round 22: the Android app (its code screen, its notification) and the device's notification hear every change, also where the
  // page has no indicator: the sign-in page behind the tablet's code screen used to send nothing, and the app kept "connected".
  // While the channel has not decided yet (connecting, or wanted and not open yet, as a new page waits for the old one's turn) and
  // the device does not say it is offline, they keep what they show (null), so neither "offline" nor a Wi-Fi-only "connected"
  // flashes; the channel decides within 8 seconds. (A send that failed before the network came back is not a reason either.)
  const undecided = (connecting || (wanted && ls === 'unknown')) && navigator.onLine !== false;
  reportStatus(undecided ? null : online);
  const target = document.getElementById('conn');
  if (!target) return;
  // רשומה שכבר התקבלה בשרת ורק מחכה לאישור הסופי לא מוצגת כ"שולח": מבחינת הרושם היא נשלחה
  // גודל המנה: הכי הרבה שהמתינו מאז שהתור היה ריק, כדי להראות "X מתוך Y סונכרנו" עם פס ירוק
  connBatch = pending ? Math.max(connBatch, pending) : 0;
  const done = connBatch - pending;
  const pct = connBatch ? Math.round((done / connBatch) * 100) : 0;
  target.className = `conn ${syncError ? 'off' : online ? (pending ? 'busy' : '') : connecting ? 'busy' : 'off'}`;
  // round 16 (the user): no count of waiting marks; "מסנכרן… 87% הושלמו" with a bar, and "עדכונים" (not only marks wait now)
  const offText = waiting ? 'אופליין · יש עדכונים שממתינים לשליחה' : 'אופליין · אין עדכונים שממתינים לשליחה';
  // במסך קטן מאוד (טלפון קטן): רק הסמל ונוסח קצר; הנוסח המלא בריחוף ולקורא מסך
  const short = syncError ? '!' : online ? (pending ? `${pct}%` : '') : connecting ? '…' : '';
  target.title = syncError ? `שגיאה בשליחה · קוד ${syncError} · ${waiting} שמורים במכשיר` : online ? (pending ? `מסנכרן… ${pct}% הושלמו` : 'מחובר · הכל מעודכן') : connecting ? 'מתחבר…' : offText;
  // round 22: how many wait to be sent, as a number on the icon, at every width (in portrait and on a phone the pill is only the
  // icon, and offline it looked the same with or without updates waiting). Online, what the server already has does not count.
  const count = online && !syncError ? pending : waiting;
  const badge = count ? el('span', { class: 'conn-badge', 'aria-hidden': 'true' }, count > 99 ? '99+' : String(count)) : null;
  target.replaceChildren(el('span', { class: badge ? 'conn-ic has-badge' : 'conn-ic' }, icon(online && !syncError ? 'wifi' : 'wifiOff', { size: 16 }), badge), el('span', { class: 'conn-short', 'aria-hidden': 'true' }, short),
    el('span', { class: 'conn-text' }, syncError ? el('span', {}, `שגיאה בשליחה · קוד ${syncError} · ${waiting} שמורים במכשיר`)
      : online ? (pending ? el('span', { class: 'sync-progress' }, `מסנכרן… ${pct}% הושלמו`,
        el('span', { class: 'sync-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) },
          el('span', { style: { width: `${pct}%` } }))) : 'מחובר · הכל מעודכן')
      : connecting ? 'מתחבר…' : offText));
}
ctx.renderConn = renderConn;
/** the connection and the queue to the Android app's notification and code screen, or to the device's notification (status-note.mjs) */
function reportStatus(online) {
  if (inApp()) updateStatusNote(null, { online, error: syncError });
  else navigator.serviceWorker?.ready.then(reg => updateStatusNote(reg, { online, error: syncError })).catch(() => {});
}

// ===== כניסה =====
function authFrame(...content) {
  app.replaceChildren(el('main', { class: 'auth', id: 'main' }, el('div', { class: 'auth-card' },
    el('div', { class: 'auth-brand' }, el('img', { src: '/logo-160.png', alt: '' }),
      el('h1', {}, 'מערכת הרישום'), el('p', { class: 'muted', style: { margin: 0 } }, 'הישיבה המרכזית תומכי תמימים ליובאוויטש 770')),
    ...content)));
}

/** אפשרויות הכניסה מהשרת (וואטסאפ, מפתחות גישה, מפתח Turnstile). נטען פעם אחת למסך הכניסה. */
let loginOptions = null;
const getLoginOptions = () => (loginOptions ??= api('GET', '/api/login/options').catch(error => { loginOptions = null; throw error; }));
/** בדיקת "אני לא רובוט" בטופס, כשהשרת ביקש (Cloudflare Turnstile). בלי מפתח: null, והכניסה עובדת בלעדיה. */
async function mountBotCheck(host, action) {
  const o = await getLoginOptions().catch(() => null);
  // round 15: our own invisible check (no third-party script); it starts at once and is usually done before the address is typed
  if (o?.altcha && action !== 'login-password') return (await import('./altcha-client.mjs')).altchaCheck();
  if (!o?.botSiteKey || !host.isConnected) return null;
  return (await import('./security.mjs')).botCheck(host, { siteKey: o.botSiteKey, action });
}
/** אסימון מהבדיקה (אם יש בדיקה). שגיאה מוצגת בתוך הטופס. */
async function botToken(bot, errorEl) {
  if (!bot) return undefined;
  try { return await bot.token(); } catch (err) { errorEl.textContent = err.message; return null; }
}

/**
 * Round 16 (the user): one field, "טלפון או מייל", and "קבלת קוד אימות". What was typed decides where the code goes: an address with @
 * to that mailbox, anything else by SMS to that number. A passkey is offered beside it. The page opens offline too; asking for a
 * code then says the device is not connected. On a managed tablet "כניסה עם קוד אישי" goes back to the tablet's code screen.
 * The demo keeps the password form, for its invented users.
 */
const OFFLINE_TEXT = 'המכשיר לא מחובר לרשת. נא לחבר ולנסות שוב.';
function renderLogin(message) {
  const target = input({ type: 'text', inputmode: 'email', autocomplete: 'username webauthn', dir: 'ltr', autocapitalize: 'none', spellcheck: 'false', placeholder: '929-555-0100 או name@example.com', 'aria-label': 'טלפון או מייל' });
  const code = input({ inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, dir: 'ltr', 'aria-label': 'הקוד שקיבלת' });
  const info = el('p', { class: 'notice notice-info', hidden: true, role: 'status' });
  const error = el('p', { class: 'field-error', role: 'alert' }, message ?? '');
  const botHost = el('div', { class: 'bot-host', hidden: true });
  // round 15: a trap field, off screen; a person never fills it (src/server.mjs answers as usual and sends nothing)
  const trap = el('input', { type: 'text', name: 'hp_x7', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', class: 'hp-trap' });
  // whatsappOn (round 22): the switch "קודי אימות גם בוואטסאפ" is on: a phone gets the code by SMS and WhatsApp together, no choice
  let bot = null, sentTo = null, whatsappOn = false;
  const who = () => { const v = target.value.trim(); return v.includes('@') ? { email: v } : { phone: v }; };
  const offlineError = err => (!navigator.onLine || err?.offline ? OFFLINE_TEXT : err.message);
  const verify = button('כניסה', async () => {
    error.textContent = '';
    if (!navigator.onLine) { error.textContent = OFFLINE_TEXT; return; }
    try {
      await api('POST', '/api/login/code/verify', { ...sentTo, code: code.value.trim(), deviceId: ctx.device?.deviceId });
      location.reload();
    } catch (err) { error.textContent = offlineError(err); }
  }, { variant: 'primary', size: 'lg' });
  code.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); verify.click(); } });
  const step2 = el('div', { hidden: true, style: { display: 'grid', gap: '12px' } }, field('הקוד שקיבלת', code), verify,
    el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, button('לשלוח שוב', () => request(), { variant: 'quiet', size: 'sm' })));
  // how the code went to a phone: the server says (via); an older server: by the switch and the number (SMS reaches Israel and the US)
  const viaText = (via, phone) => {
    const list = Array.isArray(via) ? via : whatsappOn ? (smsReach(phone) ? ['sms', 'whatsapp'] : ['whatsapp']) : ['sms'];
    return list.includes('whatsapp') ? (list.includes('sms') ? 'ב־SMS ובוואטסאפ' : 'בוואטסאפ') : 'ב־SMS';
  };
  async function request() {
    error.textContent = '';
    const to = who();
    if (!target.value.trim()) { error.textContent = 'צריך להקליד מספר טלפון או כתובת מייל.'; target.focus(); return; }
    if (!navigator.onLine) { error.textContent = OFFLINE_TEXT; return; }
    const channel = to.email ? 'email' : 'sms';
    const token = await botToken(bot, error);
    if (token === null) return;
    try {
      const r = await api('POST', '/api/login/code/request', { ...to, channel, purpose: 'login', botToken: token, hp_x7: trap.value }).finally(() => bot?.reset());
      sentTo = to;
      const said = to.email ? 'אם כתובת המייל רשומה אצלנו, נשלח אליה קוד. הקוד תקף ל־30 דקות.'
        : `אם מספר הטלפון רשום אצלנו, נשלח אליו קוד ${viaText(r.via, to.phone)}. הקוד תקף ל־30 דקות.`;
      info.textContent = r.demoCode ? `${said} קוד ההדגמה: ${r.demoCode}` : said;
      info.hidden = false; step2.hidden = false;
      code.value = ''; code.focus();
    } catch (err) { error.textContent = offlineError(err); }
  }
  const send = button('קבלת קוד אימות', () => request(), { variant: 'primary', size: 'lg', busyLabel: 'רק רגע…' });
  target.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); send.click(); } });
  // a passkey (fingerprint, face or a key on this computer); shown when the browser supports it and the admin did not turn it off
  const pkBtn = button('כניסה עם מפתח גישה', async () => {
    error.textContent = '';
    if (!navigator.onLine) { error.textContent = OFFLINE_TEXT; return; }
    try {
      const sec = await import('./security.mjs');
      if (await sec.passkeySignIn({ deviceId: ctx.device?.deviceId })) location.reload();
    } catch (err) { error.textContent = offlineError(err); }
  }, { variant: 'secondary', size: 'lg', iconName: 'fingerprint' });
  pkBtn.classList.add('btn-passkey');
  pkBtn.hidden = true;
  // round 16: on a managed tablet, back to the tablet's own screen with the personal codes (it works offline). Round 22: also in the
  // app on a phone, whose code screen is there only once it holds a list of people (signinState().count); a browser has neither.
  const tabletBtn = appInfo()?.deviceOwner || Number(appSigninState()?.count ?? 0) > 0 ? button('כניסה עם קוד אישי', () => appLock(), { variant: 'secondary', size: 'lg', iconName: 'users' }) : null;
  // the demo only: the password form for its invented users
  const email = input({ type: 'text', autocomplete: 'username', dir: 'auto', autocapitalize: 'none', spellcheck: 'false' });
  const password = input({ type: 'password', autocomplete: 'current-password', dir: 'ltr' });
  const pwForm = el('form', { class: 'form-stack', style: { display: 'grid', gap: '12px' }, novalidate: true, hidden: true },
    el('div', { class: 'divider' }, 'או בשם משתמש וסיסמה'), field('שם משתמש, מייל או טלפון', email), field('סיסמה', password),
    button('כניסה בסיסמה', null, { variant: 'secondary', type: 'submit' }), button('שכחתי סיסמה', () => renderCodeLogin('email', true), { variant: 'quiet' }));
  pwForm.addEventListener('submit', async e => {
    e.preventDefault();
    error.textContent = '';
    try {
      await api('POST', '/api/login/password', { email: email.value, password: password.value, deviceId: ctx.device?.deviceId, botToken: await botToken(bot, error) ?? undefined });
      location.reload();
    } catch (err) { error.textContent = offlineError(err); }
  });
  // round 22: "Reviewer sign-in" for Google Play's reviewers, only while the admin keeps that account on (public/reviewer-signin.mjs)
  const reviewerHost = el('div', { class: 'reviewer-host', hidden: true });
  authFrame(field('טלפון או מייל', target, { hint: 'הקוד יישלח לטלפון או למייל שהקלדת, אם הם רשומים אצלנו.' }), trap, botHost, send, info, step2, error,
    el('div', { class: 'divider' }, 'או'), pkBtn, tabletBtn, pwForm, reviewerHost);
  target.focus();
  getLoginOptions().then(async o => {
    whatsappOn = !!o.whatsapp;
    pwForm.hidden = !o.password;
    mountBotCheck(botHost, 'request-code').then(b => { bot = b; }, () => {});
    if (o.reviewer) import('./reviewer-signin.mjs').then(m => m.mountReviewerSignin(reviewerHost, { deviceId: ctx.device?.deviceId, altcha: !!o.altcha })).catch(() => {});
    if (!o.passkeys) return;
    const sec = await import('./security.mjs');
    if (!sec.passkeysSupported() || !target.isConnected) return;
    pkBtn.hidden = false;
    sec.startConditional({ deviceId: ctx.device?.deviceId, onSignedIn: () => location.reload(), onError: err => { if (target.isConnected) error.textContent = offlineError(err); } });
  }, () => {});
}

function renderCodeLogin(channel, reset = false) {
  import('./security.mjs').then(m => m.stopConditional()).catch(() => {});
  const sms = channel === 'sms';
  const target = input(sms ? { type: 'tel', autocomplete: 'tel', dir: 'ltr', placeholder: '929 555 0100' } : { type: 'email', autocomplete: 'username', dir: 'ltr' });
  const code = input({ inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, dir: 'ltr' });
  const newPassword = input({ type: 'password', autocomplete: 'new-password', minlength: 8, dir: 'ltr' });
  const info = el('p', { class: 'notice notice-info', hidden: true, role: 'status' });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const botHost = el('div', { class: 'bot-host', hidden: true });
  // round 15: a trap field, off screen; a person never fills it (src/server.mjs answers as usual and sends nothing)
  const trap = el('input', { type: 'text', name: 'hp_x7', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', class: 'hp-trap' });
  let bot = null;
  const who = () => (sms ? { phone: target.value } : { email: target.value });
  const step2 = el('div', { hidden: true, style: { display: 'grid', gap: '12px' } },
    field('הקוד שקיבלת', code), reset ? field('סיסמה חדשה', newPassword, { hint: 'לפחות 8 תווים' }) : null,
    button(reset ? 'שמירת סיסמה וכניסה' : 'כניסה', async () => {
      error.textContent = '';
      try {
        await api('POST', '/api/login/code/verify', { ...who(), code: code.value, deviceId: ctx.device?.deviceId, ...(reset ? { newPassword: newPassword.value } : {}) });
        location.reload();
      } catch (err) { error.textContent = err.message; }
    }, { variant: 'primary', size: 'lg' }));
  const send = button('שליחת קוד', async () => {
    error.textContent = '';
    const token = await botToken(bot, error);
    if (token === null) return;
    try {
      const r = await api('POST', '/api/login/code/request', { ...who(), channel, purpose: reset ? 'reset' : 'login', botToken: token, hp_x7: trap.value }).finally(() => bot?.reset());
      info.textContent = r.demoCode ? `קוד ההדגמה: ${r.demoCode}` : sms ? 'אם המספר רשום, נשלח אליו קוד ב־SMS. הקוד תקף ל־30 דקות.' : 'אם המייל רשום, נשלח אליו קוד. הקוד תקף ל־30 דקות.';
      info.hidden = false; step2.hidden = false; code.focus();
    } catch (err) { error.textContent = err.message; }
  }, { variant: 'secondary', busyLabel: 'רק רגע…' });
  authFrame(el('h2', { style: { margin: 0, fontSize: '1.1rem' } }, reset ? 'איפוס סיסמה' : sms ? 'כניסה עם קוד ב־SMS' : 'כניסה עם קוד במייל'),
    field(sms ? 'מספר טלפון' : 'מייל', target), trap, botHost, send, info, step2, error,
    button('חזרה', () => renderLogin(), { variant: 'quiet' }));
  mountBotCheck(botHost, 'request-code').then(b => { bot = b; }, () => {});
  target.focus();
}

/** שדות לבחירת סיסמה חדשה (פעמיים), עם בדיקה. */
function newPasswordFields() {
  const a = input({ type: 'password', autocomplete: 'new-password', minlength: 8, dir: 'ltr' });
  const b = input({ type: 'password', autocomplete: 'new-password', minlength: 8, dir: 'ltr' });
  return { a, b, check: () => (a.value.length < 8 ? 'הסיסמה צריכה לכלול לפחות 8 תווים.' : a.value !== b.value ? 'שתי הסיסמאות לא זהות.' : null) };
}

/** כניסה ראשונה עם סיסמה שקבע המנהל: לפני כל דבר אחר בוחרים סיסמה חדשה. */
function renderForcedPassword() {
  const f = newPasswordFields();
  const error = el('p', { class: 'field-error', role: 'alert' });
  const form = el('form', { style: { display: 'grid', gap: '12px' }, novalidate: true },
    el('h2', { style: { margin: 0, fontSize: '1.1rem' } }, 'בחירת סיסמה חדשה'),
    el('p', { class: 'muted', style: { margin: 0 } }, `שלום ${ctx.me.name}. הסיסמה שקיבלת היא זמנית. לפני שממשיכים צריך לבחור סיסמה משלך.`),
    field('סיסמה חדשה', f.a, { hint: 'לפחות 8 תווים', required: true }), field('שוב, לאימות', f.b, { required: true }), error,
    button('שמירה וכניסה', null, { variant: 'primary', type: 'submit', size: 'lg' }));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    error.textContent = f.check() ?? '';
    if (error.textContent) return;
    try { await api('POST', '/api/password/change', { next: f.a.value }); await kvDel('me'); location.reload(); }
    catch (err) { error.textContent = err.message; }
  });
  authFrame(form, button('יציאה', logout, { variant: 'quiet' }));
  f.a.focus();
}

/**
 * "החשבון שלי": the user's details, this month's AI assistant use, bot-request channels, the personal tablet code,
 * passkeys and connected devices.
 * No password section, for anyone: nobody has a password (docs/decisions.md, "כניסה וקוד אישי"). The one exception,
 * the Google Play reviewer account, gets its password only from the admin in the users screen.
 */
async function openAccount() {
  const aiLine = el('dd', {}, '…');
  const facts = el('dl', { class: 'facts' }, el('dt', {}, 'שם'), el('dd', {}, ctx.me.name), el('dt', {}, 'תפקיד'), el('dd', {}, ROLES[ctx.me.role] ?? ''),
    ctx.can('ai.use') ? [el('dt', {}, 'עוזר AI החודש'), aiLine] : null);
  // round 22: no section "בקשות מהבוט" (the students' requests through the bot are gone, and so are the channels to get them on)
  // מפתחות גישה (טביעת אצבע) ומכשירים מחוברים: public/security.mjs
  const secHost = el('div', { class: 'sec-host' });
  const d = dialog({ title: 'החשבון שלי', size: 'md', body: el('div', { style: { display: 'grid', gap: '16px' } }, facts, secHost),
    actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  import('./security.mjs').then(async m => {
    // the personal code for the tablets (round 16: anyone allowed one; before the admin's switch, a registrar)
    const code = (ctx.me.personalCode?.allowed ?? ctx.me.role === 'registrar') ? (await import('./tablet-code.mjs')).tabletCodeSection({ user: ctx.me, self: true }) : null;
    secHost.replaceChildren(...[code, m.passkeysSection(), m.sessionsSection()].filter(Boolean));
  }).catch(() => secHost.remove());
  if (ctx.can('ai.use')) {
    const historyLink = () => (ctx.feature('ai_history') ? [' · ', el('a', { href: '/ai-history', onclick: e => { e.preventDefault(); d.close(); go('/ai-history'); } }, 'השיחות שלי')] : []);
    api('GET', '/api/ai/status').then(s => { aiLine.replaceChildren(s.mine ? `${s.mine.answers} תשובות · כ־$${s.mine.cost.toFixed(2)} (הערכה)` : '—', ...historyLink()); }).catch(() => { aiLine.textContent = '—'; });
  }
}

async function logout() {
  // round 11: a registrar of this tablet (Android app): back to the app's "who is registering now?" screen. He stays on the
  // tablet and signed in; the next registrar picks his own name. (To take him off the tablets: delete his registrar code.)
  if (appSigninState()?.saved) { appLock(); return; }
  await api('POST', '/api/logout', {}).catch(() => {});
  // the Android app hears it now (its code screen), as from signedOut: the start of the next page cannot tell it when the server
  // is slow or does not answer (a slow server is not "nobody is in" there)
  appUser(null);
  await kvDel('me'); await kvDel('roster'); if (ctx.me?.id) await kvDel(`roster:${ctx.me.id}`);
  await resetLocalMarks(); await clearDataCache(); // התור נשאר ויישלח גם אחרי היציאה
  location.href = '/';
}

// ===== מבנה האתר =====
// The screens of the menu, their order and who may open each: public/site-map.mjs (the general search reads the same list).
const staffMode = () => ctx.can('students.view_full');

function renderShell() {
  startIdleWatch();
  const initials = ctx.me.name.split(/\s+/).map(w => w[0]).slice(0, 2).join('');
  const conn = el('div', { id: 'conn', class: 'conn', role: 'status', 'aria-live': 'polite' });
  // inside the Android app the connection indicator is also the Wi-Fi button (a locked tablet has no other way to a network)
  if (appCanWifi()) {
    conn.classList.add('conn-tap');
    Object.assign(conn, { tabIndex: 0, title: 'חיבור לרשת Wi‑Fi' });
    conn.addEventListener('click', () => appOpenWifi());
    conn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); appOpenWifi(); } });
  }
  const main = el('main', { id: 'main', tabindex: '-1' });
  ctx.main = main;
  const titleEl = el('span', { class: 'topbar-title' });
  // התאריך העברי בסרגל העליון: בטאבלט ובטלפון התפריט הצדדי (שבו מופיע התאריך) סגור. מתעדכן כשהיום מתחלף.
  const dateEl = el('span', { class: 'topbar-date' });
  // 4.14 (the 1.7.0 phone test, 360px) and its review: where the bar has no room for both, the date gives way first, then the title.
  //  1. The date loses its weekday ("ט״ו כסלו"); if that does not fit either, it is not shown (a registrar then has it on the register
  //     screen, under "שלום": .topbar.no-date in app.css). It is never cut.
  //  2. Only then a title that does not fit is cut at a word, not inside one: "רישום", not "רישו…" (the whole title is the tooltip),
  //     and a word that fits is never left out. A first word that does not fit alone is cut with "…" if three letters of it show;
  //     a sliver of it is not shown.
  // Each step is measured with the title and the date at their whole width (.topbar-title-fit, .topbar-date-fit: they do not shrink),
  // and "fits" is the bar's buttons not pushed off its end: exact to the fraction of a pixel, where a "…" would already show.
  // Fitted again whenever the bar or its buttons change size, the title changes, or the day does.
  let fullTitle = '';
  function fitTitle() {
    const bar = titleEl.parentElement, end = bar?.querySelector('.topbar-end');
    titleEl.classList.remove('topbar-title-none');
    titleEl.removeAttribute('title');
    titleEl.textContent = fullTitle;
    if (dateEl.dataset.short && dateEl.textContent === dateEl.dataset.short) dateEl.textContent = dateEl.dataset.full;
    delete dateEl.dataset.short;
    dateEl.classList.remove('topbar-date-none');
    bar?.classList.remove('no-date');
    if (!titleEl.isConnected || !end) return;
    titleEl.classList.add('topbar-title-fit');
    dateEl.classList.add('topbar-date-fit');
    const fits = () => end.getBoundingClientRect().left >= bar.getBoundingClientRect().left + parseFloat(getComputedStyle(bar).paddingLeft) - 0.01;
    if (fits()) return;
    // 1. the date: its short form, else not shown
    if (getComputedStyle(dateEl).display !== 'none') {
      const full = dateEl.textContent, at = full.indexOf(', ');
      if (at > 0) { Object.assign(dateEl.dataset, { full, short: full.slice(at + 2) }); dateEl.textContent = dateEl.dataset.short; if (fits()) return; }
      dateEl.classList.add('topbar-date-none');
      bar.classList.add('no-date');
      if (fits()) return;
    }
    // 2. the title: the longest run of its first words that fits
    if (getComputedStyle(titleEl).display === 'none') return;
    const words = fullTitle.split(/\s+/).filter(Boolean);
    titleEl.title = fullTitle;
    for (let n = words.length - 1; n >= 1; n--) {
      titleEl.textContent = words.slice(0, n).join(' ').replace(/[\s,:·–-]+$/, '');
      if (fits()) return;
    }
    // a first word that does not fit alone: cut with "…" in the room there is, or not shown when that is a sliver
    titleEl.classList.remove('topbar-title-fit');
    titleEl.textContent = fullTitle;
    if (titleEl.clientWidth < 34) titleEl.classList.add('topbar-title-none');
  }
  ctx.titleWatch?.disconnect();
  let fitQueued = false;
  ctx.titleWatch = new ResizeObserver(() => { if (!fitQueued) { fitQueued = true; requestAnimationFrame(() => { fitQueued = false; fitTitle(); }); } });
  ctx.setTitle = t => { fullTitle = t; document.title = `${t} · מערכת הרישום`; fitTitle(); };
  const backdrop = el('div', { class: 'drawer-backdrop', onclick: () => toggleDrawer(false) });
  let sidebar = null;
  if (staffMode()) {
    sidebar = el('nav', { class: 'sidebar', id: 'sidebar', 'aria-label': 'ניווט ראשי' },
      el('button', { class: 'icon-btn sidebar-fold', type: 'button', 'aria-label': 'קיפול התפריט', title: 'קיפול / פתיחה של התפריט', onclick: () => setFolded(!folded) }, icon('chevronRight')),
      el('span', { class: 'bh', 'aria-hidden': 'true' }, 'ב״ה'),
      el('div', { class: 'brand-block' }, el('img', { src: '/logo-160.png', alt: '' }),
        el('div', { class: 'brand-name' }, 'מערכת הרישום'), el('div', { class: 'brand-sub' }, hebrewDate(todayIso(), { weekday: true }))),
      el('div', { class: 'nav-group' }, navItems().map(([key, label, ic]) =>
        el('a', { class: 'nav-link', href: navPath(key), 'data-key': key, title: label, onclick: () => toggleDrawer(false) }, icon(ic), el('span', {}, label)))),
      el('div', { class: 'sidebar-foot' },
        el('button', { type: 'button', class: 'user-chip user-chip-btn', title: 'החשבון שלי: פרטים, שימוש ב־AI ומכשירים מחוברים', 'aria-label': `החשבון שלי: ${ctx.me.name}`, onclick: () => { toggleDrawer(false); openAccount(); } },
          el('span', { class: 'avatar-sm', 'aria-hidden': 'true' }, initials),
          el('div', {}, el('div', { class: 'who-name' }, ctx.me.name), el('div', { class: 'who-role' }, ROLES[ctx.me.role] ?? ''))),
        staffMode() && !ctx.me.reviewer ? el('button', { class: 'nav-link', style: { border: 0, background: 'none', width: '100%', cursor: 'pointer' }, title: 'גיליונות Google שנוצרו מהמערכת או ששותפו איתך',
          onclick: async () => { toggleDrawer(false); (await import('./export.mjs')).openSheetsList(); } }, icon('table'), el('span', {}, 'גיליונות Google')) : null,
        el('button', { class: 'nav-link', style: { border: 0, background: 'none', width: '100%', cursor: 'pointer' }, onclick: logout }, icon('logout'), el('span', {}, 'יציאה'))));
  }
  const aiButton = ctx.can('ai.use') && staffMode()
    ? el('button', { class: 'btn btn-ai', type: 'button', 'aria-label': 'עוזר AI', title: 'עוזר AI', onclick: () => openAssistant() }, icon('sparkles'), el('span', { class: 'btn-label' }, 'עוזר AI')) : null;
  const displayBtn = () => el('button', { class: 'icon-btn display-btn', type: 'button', 'aria-label': 'הגדרות תצוגה: שוליים, תפריט וסרגל עליון', title: 'הגדרות תצוגה: שוליים, תפריט וסרגל עליון', onclick: () => openDisplay() }, icon('monitor'));
  const drawDate = () => {
    const today = todayIso();
    if (dateEl.dataset.day === today) return;
    dateEl.dataset.day = today;
    delete dateEl.dataset.short;
    dateEl.textContent = hebrewDate(today, { weekday: true, style: 'short' });
    dateEl.title = hebrewDate(today, { weekday: true });
    fitTitle();
  };
  drawDate();
  clearInterval(ctx.dateTimer);
  ctx.dateTimer = setInterval(drawDate, 60_000);
  // 25.11 (the search, stage 1): the general search in the middle of the top bar, where the eye looks first, instead of the third
  // icon among the buttons at its end. Where the bar has room (a computer, a tablet on its side), a field to click: "חיפוש: תלמיד, מסך
  // או פעולה" and Ctrl+K; where it has none (a phone), its icon, first after the title. Ctrl+K opens it from anywhere (.topbar-mid).
  const searchMid = staffMode() ? el('div', { class: 'topbar-mid' }, el('button', { class: 'icon-btn topbar-search', type: 'button', 'aria-label': 'חיפוש: תלמיד, מסך או פעולה (Ctrl+K)', 'aria-keyshortcuts': 'Control+K',
    title: 'חיפוש: תלמיד, מסך או פעולה (Ctrl+K)', onclick: () => ctx.openSearch?.() }, icon('search'), el('span', { class: 'ts-label', 'aria-hidden': 'true' }, 'חיפוש: תלמיד, מסך או פעולה'),
    el('kbd', { class: 'ts-kbd', 'aria-hidden': 'true' }, /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? '⌘K' : 'Ctrl+K'))) : null;
  const topbar = el('header', { class: appCanWifi() || appCanDisplay() ? 'topbar topbar-app' : 'topbar' },
    sidebar ? el('button', { class: 'icon-btn menu-btn', 'aria-label': 'פתיחת התפריט', 'aria-controls': 'sidebar', 'aria-expanded': 'false', onclick: () => toggleDrawer(true) }, icon('menu')) : null,
    titleEl, dateEl, searchMid,
    el('div', { class: 'topbar-end' }, conn,
      // round 13: brightness and rotation of a locked tablet (the app's own window; quick settings are closed in the kiosk)
      // Wi-Fi as its own button too (the connection pill also opens it, but that is not obvious), next to brightness and rotation
      appCanWifi() ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'חיבור לרשת Wi‑Fi', title: 'חיבור לרשת Wi‑Fi', onclick: () => appOpenWifi() }, icon('wifi')) : null,
      appCanDisplay() ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'בהירות וסיבוב המסך', title: 'בהירות וסיבוב המסך', onclick: () => appOpenDisplay() }, icon('sun')) : null,
      aiButton, staffMode() ? displayBtn() : null,
      // round 15: the register screen (the registrar's home) one tap away from anywhere, beside meetings and exams
      sidebar || !ctx.can('attendance.mark') ? null : el('a', { class: 'icon-btn', href: '/register', title: 'רישום נוכחות', 'aria-label': 'רישום נוכחות' }, icon('check')),
      sidebar || !ctx.can('attendance.mark') ? null : el('a', { class: 'icon-btn', href: '/events', title: 'אסיפות ומבחנים', 'aria-label': 'אסיפות ומבחנים' }, icon('calendar')),
      sidebar ? null : el('a', { class: 'btn btn-quiet', href: '/help', title: 'הדרכה' }, icon('info'), el('span', { class: 'btn-label' }, 'הדרכה')),
      sidebar ? null : el('button', { type: 'button', class: 'btn btn-quiet topbar-me', title: 'החשבון שלי', 'aria-label': `החשבון שלי: ${ctx.me.name}`, onclick: () => openAccount() }, icon('user'), el('span', { class: 'btn-label' }, ctx.me.name)),
      sidebar ? null : button('יציאה', logout, { variant: 'quiet', iconName: 'logout' })));
  const progress = el('div', { class: 'nav-progress', 'aria-hidden': 'true' });
  ctx.busy = on => progress.classList.toggle('on', !!on);
  // כשהסרגל העליון מוסתר: שלושה כפתורים קטנים צפים בפינה (תפריט, עוזר, תצוגה), כדי שתמיד אפשר לחזור
  const floatCtl = staffMode() ? el('div', { class: 'float-ctl', role: 'toolbar', 'aria-label': 'פעולות מהירות' },
    sidebar ? el('button', { class: 'icon-btn float-menu', type: 'button', 'aria-label': 'פתיחת התפריט', title: 'תפריט', onclick: () => toggleDrawer(true) }, icon('menu')) : null,
    aiButton ? el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'עוזר AI', title: 'עוזר AI', onclick: () => openAssistant() }, icon('sparkles')) : null,
    displayBtn()) : null;
  const layout = el('div', { class: `layout${sidebar ? '' : ' no-sidebar'}` }, sidebar, backdrop,
    el('div', { class: 'main-col' }, topbar, floatCtl, main, el('footer', { class: 'footer' }, 'הישיבה המרכזית תומכי תמימים ליובאוויטש 770')));
  app.replaceChildren(progress, el('a', { class: 'skip', href: '#main', onclick: e => { e.preventDefault(); main.focus(); } }, 'דילוג לתוכן'), layout);
  renderConn();
  // the title is fitted again when the bar's width changes (the window, the side menu) or its buttons' (the connection pill, the bell)
  for (const node of [topbar, topbar.querySelector('.topbar-end')]) ctx.titleWatch.observe(node);
  document.fonts?.ready.then(() => fitTitle()).catch(() => {});      // measured again in the Hebrew font, once it is in

  // קיפול התפריט הצדדי לפס צר של סמלים (במחשב ובטאבלט), כדי לפנות מקום למסך עצמו. נשמר לכל משתמש.
  let folded = !!loadPref('sidebarFolded', false);
  function setFolded(on) {
    folded = on;
    layout.classList.toggle('sidebar-folded', on);
    sidebar?.querySelector('.sidebar-fold')?.setAttribute('aria-pressed', String(on));
    savePref('sidebarFolded', on);
  }
  if (sidebar && folded) { layout.classList.add('sidebar-folded'); sidebar.querySelector('.sidebar-fold').setAttribute('aria-pressed', 'true'); }
  ctx.setSidebarFolded = setFolded;

  /** הגדרות התצוגה: כל שינוי מוחל מיד על המסך שמאחור, ונשמר למשתמש */
  function openDisplay() {
    const s = displaySettings();
    const seg = (label, options, current, onPick) => {
      const group = el('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(([value, text]) =>
        el('button', { type: 'button', 'aria-pressed': String(value === current), onclick: e => { for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); onPick(value); } }, text)));
      return el('div', { class: 'display-row' }, el('span', { class: 'display-label' }, label), group);
    };
    const slide = (label, key, min, max) => {
      const out = el('output', { class: 'muted num' }, `${s[key]}px`);
      const range = el('input', { type: 'range', min, max, step: 2, value: s[key], 'aria-label': label, oninput: e => { out.textContent = `${e.target.value}px`; saveDisplay({ [key]: Number(e.target.value) }); } });
      return el('div', { class: 'display-row' }, el('span', { class: 'display-label' }, label), el('span', { class: 'display-range' }, range, out));
    };
    const sideMode = s.hideSidebar ? 'hidden' : folded ? 'icons' : 'full';
    const body = el('div', { class: 'display-form' },
      sidebar ? seg('תפריט צד', [['full', 'מלא'], ['icons', 'סמלים בלבד'], ['hidden', 'מוסתר']], sideMode, v => { saveDisplay({ hideSidebar: v === 'hidden' }); if (v !== 'hidden') setFolded(v === 'icons'); }) : null,
      seg('סרגל עליון', [[false, 'מוצג'], [true, 'מוסתר']], s.hideTopbar, v => saveDisplay({ hideTopbar: v })),
      seg('רוחב התוכן', [[true, 'כל רוחב המסך'], [false, 'ממורכז']], s.fullWidth, v => saveDisplay({ fullWidth: v })),
      slide('שוליים בצדדים', 'side', 0, 48), slide('שוליים למעלה ולמטה', 'top', 0, 40), slide('רווח בין חלקי המסך', 'gap', 6, 26),
      el('div', { class: 'display-row' }, el('span', { class: 'display-label' }, 'יכולות'), button('היכולות שלי', () => { d.close(); openFeatures(); }, { size: 'sm', iconName: 'settings' })),
      'Notification' in window && 'serviceWorker' in navigator && ctx.can('attendance.mark') ? el('div', { class: 'display-row' }, el('span', { class: 'display-label' }, 'התראת מצב במכשיר'), statusNoteSwitch()) : null,
      el('p', { class: 'muted', style: { margin: 0 } }, 'ההגדרות נשמרות לחשבון שלך וחלות על כל המסכים. כשהסרגל העליון מוסתר, נשארים בפינת המסך כפתורים קטנים לתפריט ולהגדרות האלה.'));
    const d = dialog({ title: 'הגדרות תצוגה', size: 'sm', body, actions: [
      button('סגירה', () => d.close(), { variant: 'primary' }),
      button('חזרה לברירת המחדל', () => { saveDisplay({ ...DISPLAY_DEFAULTS, ...(loadPref('displayDefault', null) ?? {}) }); setFolded(false); d.close(); openDisplay(); }, { variant: 'quiet' }),
      canSetPrefDefaults() ? button('קבע כברירת מחדל לכולם', async () => {
        try { await savePrefAsDefault('display', displaySettings()); toast('נקבע כברירת מחדל לכל המשתמשים'); } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'quiet' }) : null].filter(Boolean) });
  }
  ctx.openDisplay = openDisplay;

  /** מתג להתראת המצב הקבועה: התראה שקטה בשורת ההתראות, עם סמל קטן בשורת השעון שמשתנה לפי המצב */
  function statusNoteSwitch() {
    const box = el('input', { type: 'checkbox', 'aria-label': 'התראת מצב קבועה במכשיר' });
    noteEnabled().then(on => { box.checked = on && Notification.permission === 'granted'; });
    box.addEventListener('change', async () => {
      const reg = await navigator.serviceWorker.ready;
      if (!box.checked) { await setNoteEnabled(false); await clearStatusNote(reg); toast('התראת המצב כובתה'); return; }
      const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') { box.checked = false; toast('הדפדפן לא מאפשר התראות לאתר הזה. אפשר לשנות בהגדרות האתר בדפדפן.', { kind: 'error', duration: 9000 }); return; }
      await setNoteEnabled(true); await kvSet('statusNoteState', {});
      await updateStatusNote(reg, { online: navigator.onLine });
      toast('התראת המצב הופעלה: שקטה, קבועה, ומתעדכנת לבד.');
    });
    return el('label', { class: 'check' }, box, 'הצגה בשורת ההתראות ובשורת השעון');
  }

  /** היכולות שהמשתמש בוחר לעצמו (מתוך מה שהאדמין השאיר פעיל). זמין גם ממסך הניהול (ctx.openFeatures). */
  ctx.openFeatures = () => openFeatures();
  async function openFeatures() {
    let data;
    try { data = await api('GET', '/api/features'); } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const mine = { ...(loadPref('features', {}) ?? {}) };
    data.features = data.features.filter(f => !f.adminOnly);
    const groups = [...new Set(data.features.map(f => f.group))];
    const row = f => {
      const box = el('input', { type: 'checkbox', checked: f.enabled && mine[f.key] !== false, disabled: !f.enabled, onchange: e => {
        if (e.target.checked) delete mine[f.key]; else mine[f.key] = false;
        savePref('features', mine); ctx.userFeatures = mine; applyFeatures();
      } });
      return el('label', { class: 'feature-row' }, box, el('span', {}, el('strong', {}, f.label), f.enabled ? null : el('span', { class: 'tag' }, 'כבוי לכל המערכת'), el('span', { class: 'field-hint' }, f.hint)));
    };
    const d = dialog({ title: 'היכולות שלי', size: 'md', body: el('div', { style: { display: 'grid', gap: '14px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, 'כל יכולת אפשר לכבות לעצמך. הבחירה נשמרת לחשבון שלך בלבד.'),
      groups.map(g => el('fieldset', { class: 'form-section' }, el('legend', {}, g), data.features.filter(f => f.group === g).map(row)))),
      actions: [button('סגירה', () => { d.close(); ctx.softReload?.(); }, { variant: 'primary' })] });
  }
  ctx.openFeatures = openFeatures;

  function toggleDrawer(open) {
    if (!sidebar) return;
    sidebar.classList.toggle('open', open);
    backdrop.classList.toggle('open', open);
    topbar.querySelector('.menu-btn')?.setAttribute('aria-expanded', String(open));
    if (open) sidebar.querySelector('.nav-link')?.focus();
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && sidebar?.classList.contains('open')) toggleDrawer(false); });
}

/** פתיחת עוזר ה־AI מכל מקום במערכת. אפשר להעביר שאלה מוכנה והקשר (תלמידים שנבחרו, שרשור מייל). */
export async function openAssistant(options = {}) {
  const mod = await import('./assistant.mjs');
  return mod.openAssistant(options);
}
ctx.openAssistant = openAssistant;

// ===== ניתוב =====
const SCREENS = {
  dashboard: () => import('./screens/dashboard.mjs'),
  register: () => import('./register.mjs'),
  students: () => import('./screens/students.mjs'),
  student: () => import('./screens/student.mjs'),
  attendance: () => import('./screens/attendance.mjs'),
  approvals: () => import('./screens/approvals.mjs'),
  events: () => import('./screens/events.mjs'),            // אסיפות ומבחנים
  chavrutas: () => import('./screens/chavrutas.mjs'),      // round 10: chavrutas per seder
  smart: () => import('./screens/smart.mjs'),
  mail: () => import('./screens/mail.mjs'),
  sms: () => import('./screens/sms.mjs'),
  bot: () => import('./screens/bot.mjs'),               // round 11: the bot: channels, access, automatic messages, log, simulator
  calendar: () => import('./screens/calendar.mjs'),     // reminders, tasks, alert rules and the morning report
  'ai-history': () => import('./screens/ai-history.mjs'),   // round 10: the user's AI conversations (managers: everyone's)
  tracking: () => import('./screens/tracking.mjs'),     // tracking lists: members, alerts, Google sheets, history
  admissions: () => import('./screens/admissions.mjs'),   // round 12: applicants pipeline, applicant card, forms builder, matching, correspondence
  portal: () => import('./screens/portal.mjs'),         // round 12: the parents' portal: settings, messages, edits, notifications, blocks, log
  registrars: () => import('./screens/registrars.mjs'),
  'my-registrations': () => import('./screens/my-registrations.mjs'),   // round 16
  admin: () => import('./screens/admin.mjs'),
  help: () => import('./screens/help.mjs'),                 // חוברת ההדרכה, לכל המשתמשים
  oauth: () => import('./screens/connect.mjs'),          // מסך האישור לחיבור של Claude או ChatGPT (‎/oauth/authorize)
};
const PERMS = Object.fromEntries(NAV.map(([key, , , perm]) => [key, perm]));
let lastScreenKey = null;

async function route() {
  if (ctx.newVersion) { location.reload(); return; }      // גרסה חדשה מחכה: נכנסת עכשיו, במעבר בין מסכים
  const { segments, params } = where();
  const fallback = staffMode() ? 'dashboard' : 'register';
  let screen = segments[0] === 'messages' ? 'sms' : segments[0];
  // a screen of the menu: the menu's own rule (navOpen); the student card: staff; any other (ai-history, oauth): not the reviewer
  if (!SCREENS[screen] || (inNav(screen) ? !navOpen(screen) : screen === 'student' ? !staffMode() : !navShown(screen))) screen = fallback;
  for (const a of document.querySelectorAll('.nav-link[data-key]')) {
    const active = a.dataset.key === screen || (screen === 'student' && a.dataset.key === 'students');
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // אותו מסך עם פרמטרים אחרים (אחורה / קדימה בדפדפן): המסך מעדכן את עצמו אם הוא יודע, אחרת מצויר מחדש
  ctx.aiContext = null;
  const key = `${screen}/${segments.slice(1).join('/')}`;
  // מאיפה נכנסו לכרטיס התלמיד: כפתור "חזרה" בכרטיס מחזיר לשם (טבלת הנוכחות, לוח הבקרה...), כולל הסינון והגלילה
  if (screen === 'student' && !(lastScreenKey ?? '').startsWith('student/') && nav.from && !nav.from.startsWith('/student/')) ctx.studentOrigin = nav.from;
  const restoreTo = nav.pop || nav.restore ? location.pathname + location.search : null;
  nav.restore = false;
  const turn = (ctx.routeTurn = (ctx.routeTurn ?? 0) + 1);
  ctx.busy?.(true);
  try {
    const mod = await SCREENS[screen]();
    if (key === lastScreenKey && mod.update && (await mod.update({ segments: segments.slice(1), params })) !== false) { /* עודכן במקום */ }
    else {
      lastScreenKey = key;
      await mod.render(segments.slice(1), params);
      ctx.main.querySelector('.page-title')?.focus({ preventScroll: true });
    }
    if (restoreTo) {
      const y = scrollFor(restoreTo);
      const put = () => { if (location.pathname + location.search === restoreTo) scrollTo(0, y); };
      requestAnimationFrame(put); setTimeout(put, 250); setTimeout(put, 700);     // המסך מצויר מעותק מקומי ואז מתעדכן: מנסים שוב
    } else if (!nav.pop) scrollTo(0, 0);
  } catch (error) {
    console.error(error);
    lastScreenKey = null;
    ctx.main.replaceChildren(el('div', { class: 'empty empty-error' }, icon('alert', { size: 36 }), el('h3', {}, 'המסך לא נטען'),
      el('p', {}, navigator.onLine ? 'נסה לרענן את הדף.' : 'כנראה שאין חיבור לאינטרנט. מסך הרישום עובד גם בלי חיבור.'),
      button('רענון', () => location.reload(), { variant: 'primary' })));
  } finally { if (turn === ctx.routeTurn) ctx.busy?.(false); }
  // קישור שפותח את העוזר עם שאלה מוכנה: ?ai=1&aiq=...
  // ?ai=1&aiconv=<id>: a conversation to open, e.g. an approval card that Claude / ChatGPT opened in the system (office Accept)
  if (params.get('ai') === '1' && ctx.can('ai.use')) openAssistant({ prompt: params.get('aiq') ?? '', fromUrl: true, conversationId: /^ai-[\w-]{4,40}$/.test(params.get('aiconv') ?? '') ? params.get('aiconv') : null });
}

// ===== התחלה, עם הגנה מתקיעה =====
const bootTimer = setTimeout(() => { if (document.querySelector('#app .boot-loading')) showBootProblem(new Error('timeout')); }, 12_000);
boot().then(() => clearTimeout(bootTimer), error => { clearTimeout(bootTimer); showBootProblem(error); });

function showBootProblem(error) {
  const blocked = error?.code === 'DB_BLOCKED';
  authFrame(el('h2', { style: { margin: 0 } }, blocked ? 'פתוחה לשונית ישנה של המערכת' : 'המערכת לא הצליחה להיפתח'),
    el('p', { style: { margin: 0 } }, blocked
      ? 'בלשונית אחרת פתוחה גרסה קודמת של מערכת הרישום, והיא מונעת את העדכון. סגור את הלשוניות האחרות של המערכת ולחץ "נסה שוב". הרישומים השמורים במכשיר לא נמחקים.'
      : 'נסה לרענן. אם זה חוזר, סגור את כל הלשוניות של המערכת ופתח מחדש. הרישומים השמורים במכשיר לא נמחקים.'),
    button('נסה שוב', () => location.reload(), { variant: 'primary' }));
}

export { toast, go, href };

/**
 * Registers this device on the server while someone is signed in: a device key here (it never leaves the browser), and the device
 * on the server (POST /api/devices/enroll). In the phone app (the Play version, info().kind 'phone') the device is a phone
 * (kind 'phone'), and the app's own key is bound right after, while the user is signed in: that approves the phone in the
 * Bluetooth mesh (src/android.mjs, native-key). Both the phone's own enrollment after the first sign-in and the manual
 * "רישום המכשיר" (public/register.mjs, ctx.enrollDevice) go through here, so a phone enrolled by hand ends in the same state.
 * replaceDeviceId: an earlier registration of this device, revoked and replaced (its name carries over). Throws the server's error.
 *
 * One enrollment at a time: a call while another is on its way waits for it, and once the device is registered (by either) it
 * returns that device, marked `already: true`, instead of enrolling again (nothing of this call is done, a replaceDeviceId
 * neither), so the phone's own enrollment and the manual button, in either order, never make two rows for one device. After a
 * registration, if the "רישום המכשיר" form is still on the screen (the register screen at /register, or at / as a registrar's
 * home), the screen is drawn again and the form gives way to the list, whoever started it; the caller only tells the user.
 */
let enrolling = null;
async function enrollDevice({ label, replaceDeviceId } = {}) {
  while (enrolling) await enrolling.catch(() => {});
  if (ctx.device) return { ...ctx.device, already: true };
  const run = (async () => {
    const phone = inApp() && appIsPhone();
    const { createDeviceKey, saveDevice } = await import('./offline.mjs');
    const key = await createDeviceKey();
    const r = await api('POST', '/api/devices/enroll', { label, publicKey: key.publicJwk, replaceDeviceId: replaceDeviceId || undefined, ...(phone ? { kind: 'phone' } : {}) });
    await saveDevice({ deviceId: r.deviceId, label: r.label, privateKey: key.privateKey });
    ctx.device = { deviceId: r.deviceId, label: r.label };
    ctx.deviceGone = null;
    appDevice(ctx.device);       // the Android app: the device's number (the tablet's kiosk release, the phone's reports)
    if (phone) { lastBind = 0; bindTabletKey().catch(() => {}); }
    if (ctx.booted && document.getElementById('device-enroll')) route();     // the form is shown (not after moving elsewhere)
    return ctx.device;
  })();
  enrolling = run;
  try { return await run; } finally { if (enrolling === run) enrolling = null; }
}
ctx.enrollDevice = enrollDevice;

/** the name a phone of the phone app gets: "טלפון: <the user> (<the model>)" */
const phoneLabel = () => {
  const model = appInfo()?.model;
  return `טלפון: ${ctx.me?.name ?? ''}${model ? ` (${model})` : ''}`.slice(0, 60);
};
ctx.phoneLabel = phoneLabel;

/** Round 22: the phone app registers the phone by itself after the first sign-in (no "רישום המכשיר"); offline, it tries next time */
async function enrollPhone() {
  try {
    if (!navigator.onLine || ctx.device) return;
    await enrollDevice({ label: phoneLabel() });
  } catch (error) { console.warn('phone enroll', error?.message); }
}

/**
 * Round 15: a tablet is installed only by us, and the installer hands the app an install code (adb, QaReceiver ENROLL). On the first
 * start, before anybody signs in, the page makes the tablet's signing key, sends it with the app's report key, and the server
 * enrolls the tablet approved for the registrars ("טאבלט רושמים N"). No "רישום המכשיר" and no manager's approval.
 */
async function autoEnroll() {
  try {
    const b = window.RishumNative;
    const code = typeof b?.installToken === 'function' ? b.installToken() : '';
    if (!code || !navigator.onLine) return null;
    const nativeKey = JSON.parse(b.nativeKey?.() ?? 'null');
    if (!nativeKey) return null;
    const { createDeviceKey, saveDevice } = await import('./offline.mjs');
    const key = await createDeviceKey();
    // round 16: the name given in the setup tool, if any
    const label = typeof b?.installLabel === 'function' ? b.installLabel() : '';
    const r = await api('POST', '/api/devices/auto-enroll', { code, publicKey: key.publicJwk, nativeKey, label, model: navigator.userAgent.match(/Android[^;)]*;\s*([^;)]+)/)?.[1] ?? '' });
    await saveDevice({ deviceId: r.deviceId, label: r.label, privateKey: key.privateKey });
    b.installDone?.();
    return { deviceId: r.deviceId, label: r.label };
  } catch (error) { console.warn('auto enroll', error?.message); return null; }
}

/**
 * Round 15, the sign-in policy: an hour with no scroll, tap, click or key (mouse moves alone do not count) signs the person out:
 * the content disappears at once and the sign-in screen comes back. The last activity is kept in localStorage, so activity in one
 * tab counts in all of them, and it is checked by the clock (a locked phone freezes timers). Every 5 minutes of activity at most,
 * a ping tells the server, which ends a session idle for 65 minutes by itself. Not on a managed tablet (the registrars' kiosk).
 * The phone app (1.7.0, the user, 24.11): a session the app bound to the phone has the phone's setting as its idleMinutes, also
 * once it changes during the visit (refreshMe; null = never by idle time). With a list, the sign-out tells the app (appUser(null)),
 * and it shows its code screen (Signin.onSignedOut); without one, the sign-in page as everywhere.
 */
let idleWatching = false;
function startIdleWatch() {
  if (idleWatching || !ctx.me?.idleMinutes || appInfo()?.deviceOwner) return;
  idleWatching = true;
  const limit = () => (Number(ctx.me?.idleMinutes) || 0) * 60_000;
  const KEY = 'activity:last';
  let last = Date.now(), wrote = 0, pinged = Date.now();
  const store = () => { wrote = Date.now(); try { localStorage.setItem(KEY, String(last)); } catch { /* private mode */ } };
  const latest = () => { try { return Math.max(last, Number(localStorage.getItem(KEY)) || 0); } catch { return last; } };
  store();
  const active = () => {
    last = Date.now();
    if (last - wrote > 5000) store();
    if (last - pinged > 5 * 60_000) { pinged = last; api('POST', '/api/session/ping').catch(() => {}); }
  };
  for (const ev of ['scroll', 'wheel', 'pointerdown', 'touchstart', 'keydown']) addEventListener(ev, active, { passive: true, capture: true });
  const check = () => {
    if (!limit()) return;
    // round 23: a last touch kept while the clock read a wrong date (1970 after a restart, then set by the network) is not an idle
    // time: the count starts again now
    if (!believable(latest(), 86_400_000)) { last = Date.now(); store(); return; }
    if (Date.now() - latest() < limit()) return;
    app.replaceChildren();
    api('POST', '/api/logout').catch(() => {}).finally(() => signedOut());
  };
  setInterval(check, 30_000);
  document.addEventListener('visibilitychange', check);
  addEventListener('focus', check);
}

