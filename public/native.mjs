// אפליקציית האנדרואיד (android/ במאגר) עוטפת את האתר ומוסיפה את מה שאתר לא יכול: התראה קבועה, מספר על סמל האפליקציה,
// זיהוי מיידי של ניתוק וחזרה של האינטרנט, ווידג'טים ונעילת הטאבלט (קיוסק).
// window.RishumNative קיים רק בתוך האפליקציה. בכל מקום אחר הפונקציות כאן לא עושות כלום.
// הכיוון ההפוך: האפליקציה קוראת ל־window.rishumApp.network(online) ול־window.rishumApp.sync().

const bridge = () => (typeof window !== 'undefined' && window.RishumNative) || null;
const call = (name, ...args) => { try { const b = bridge(); return b && typeof b[name] === 'function' ? b[name](...args) : undefined; } catch { return undefined; } };

/** האם האתר רץ בתוך אפליקציית האנדרואיד */
export const inApp = () => !!bridge();

/** פרטי האפליקציה: { app, versionCode, kiosk, locked, deviceOwner } או null */
export function appInfo() {
  try { return JSON.parse(call('info') ?? 'null'); } catch { return null; }
}

/** מצב התור והחיבור, לנוסח של ההתראה הקבועה (status-note.mjs) ולמספר על סמל האפליקציה */
export const appStatus = state => call('setStatus', JSON.stringify(state));

/** המכשיר הרשום (המפתח עצמו לא יוצא מהדפדפן). האפליקציה צריכה את המספר כדי לשאול את השרת אם הטאבלט שוחרר. */
export const appDevice = device => call('setDevice', device?.deviceId ?? '', device?.label ?? '');

/** מי מחובר (בלי פרטים רגישים): האפליקציה מפעילה את ההתראה רק למי שרושם נוכחות, ואת ווידג'ט לוח הבקרה רק לצוות */
export const appUser = me => call('setUser', JSON.stringify(me ? { name: me.name, role: me.role, canMark: (me.permissions ?? []).includes('attendance.mark'),
  staff: (me.permissions ?? []).includes('students.view_full') } : null));

/** כפתור ה־Wi‑Fi של האפליקציה (סבב 10): בטאבלט נעול, בחירת רשת והקלדת הסיסמה בלי קוד השחרור. בטלפון: חלונית ה־Wi‑Fi של המערכת. */
export const appCanWifi = () => { try { return typeof bridge()?.openWifi === 'function'; } catch { return false; } };
export const appOpenWifi = () => call('openWifi');

/** round 13: brightness and rotation on a managed (locked) tablet, whose quick settings are closed */
export const appCanDisplay = () => { try { return typeof bridge()?.openDisplay === 'function' && !!appInfo()?.deviceOwner; } catch { return false; } };
export const appOpenDisplay = () => call('openDisplay');

// סבב 11: רושמים בטאבלט. לכל רושם שיש לו קוד רושם, כל טאבלט מנוהל מחזיק חיבור קבוע (קשור לטאבלט). במסך "מי רושם עכשיו?"
// של האפליקציה בוחרים שם ומקלידים את הקוד, גם בלי אינטרנט, והאתר מתחלף למשתמש שלו (rishumApp.useAccount).
/**
 * בקשת רשימת הרושמים מהשרת. הדף חותם אותה במפתח של הטאבלט (שנמצא רק בדפדפן ואי אפשר להוציא אותו), והאפליקציה
 * שולחת אותה בעצמה ושומרת את החיבורים אצלה: מפתחות החיבור של הרושמים לא עוברים בדף. device: { deviceId, privateKey }
 */
export async function appProvision(device) {
  try {
    if (!device?.privateKey || !device.deviceId || typeof bridge()?.provision !== 'function') return false;
    const ts = Date.now();
    call('provision', JSON.stringify({ deviceId: device.deviceId, ts, signature: await signText(device.privateKey, `rishum-provision|${device.deviceId}|${ts}`) }));
    return true;
  } catch { return false; }
}

/** a text signed with the device key (ECDSA P-256, SHA-256), base64 */
async function signText(privateKey, text) {
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(text));
  let bin = '';
  for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** has the server accepted a signed report from the app (its report key is bound to this device) */
export const appKeyBound = () => call('nativeKeyBound') === true;

/**
 * The app's report key (in the tablet's Keystore) bound to this device: the page signs the app's public key with the device
 * key, so from now on the server accepts only reports the app signed (nobody else can report for the tablet or read the answer).
 */
export async function appBindKey(device) {
  try {
    if (!device?.privateKey || !device.deviceId || typeof bridge()?.nativeKey !== 'function') return false;
    const key = JSON.parse(call('nativeKey') ?? 'null');
    if (!key?.x || !key?.y) return false;
    const ts = Date.now();
    const signature = await signText(device.privateKey, `rishum-native-key|${device.deviceId}|${ts}|${key.x}|${key.y}`);
    // round 22: the phone app (info().kind 'phone'): binding while someone is signed in approves the phone in the mesh
    const kind = appInfo()?.kind === 'phone' ? 'phone' : undefined;
    const res = await fetch('/api/devices/native-key', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: device.deviceId, ts, key: { x: key.x, y: key.y }, signature, ...(kind ? { kind } : {}) }) });
    if (!res.ok) return false;
    call('keyBound');
    return true;
  } catch { return false; }
}
/** פרטי המשתמש המחובר כמו שהשרת החזיר (‎/api/me): האפליקציה שומרת אותם לכל רושם, כדי להחליף אליו בלי אינטרנט */
export const appAccount = me => call('setAccount', JSON.stringify(me ?? null));
/** האם המשתמש הנוכחי הוא רושם של הטאבלט ({ saved: true }): אז "יציאה" מחזירה למסך "מי רושם עכשיו?" במקום לנתק */
export function appSigninState() {
  try { return JSON.parse(call('signinState') ?? 'null'); } catch { return null; }
}
/** חזרה למסך "מי רושם עכשיו?" של האפליקציה. הרושם נשאר בטאבלט ומחובר. */
export const appLock = () => call('lock');

// ===== round 22: the Bluetooth mesh (docs/mesh-protocol.md, "the page bridge") =====
// Only when the app has the mesh (RishumNative.meshOffer). In a browser, and in an older app, none of this does anything.
/** the phone app (the Play version) says so in info(): { kind: 'phone' } */
export const appIsPhone = () => appInfo()?.kind === 'phone';
/** does the app carry marks over Bluetooth */
export const appMesh = () => { try { return typeof bridge()?.meshOffer === 'function'; } catch { return false; } };

/** the server's public mesh keys (GET /api/mesh/keys), kept on the device for offline use; fetched again when online and asked */
export async function meshKeys({ refresh = false } = {}) {
  const { kvGet, kvSet } = await import('./offline.mjs');
  let keys = await kvGet('meshKeys').catch(() => null);
  if ((refresh || !keys) && typeof navigator !== 'undefined' && navigator.onLine) {
    try {
      const res = await fetch('/api/mesh/keys', { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) { const fresh = await res.json(); if (fresh?.kid && fresh.encKey && fresh.signKey) { keys = fresh; await kvSet('meshKeys', fresh); } }
    } catch { /* offline: the kept keys */ }
  }
  return keys ?? null;
}

let offering = null;
let lastOffer = '';
/**
 * hands the app this device's waiting marks, encrypted to the server (RishumNative.meshOffer(json)). The same set is not handed
 * again (every send attempt asks), unless the app asked (force: meshRefresh, after receipts).
 */
export function meshOfferToApp({ force = false } = {}) {
  if (!appMesh()) return Promise.resolve(false);
  offering ??= (async () => {
    try {
      const keys = await meshKeys();
      if (!keys) return false;
      const { meshExport } = await import('./offline.mjs');
      const offer = await meshExport(keys);
      if (!offer) return false;
      const same = `${offer.kid}|${offer.deviceId}|${offer.items.map(i => i.id).join(',')}`;
      if (!force && same === lastOffer) return true;
      lastOffer = same;
      call('meshOffer', JSON.stringify(offer));
      return true;
    } catch { return false; } finally { offering = null; }
  })();
  return offering;
}

/**
 * The app brings receipts (a JSON array, or { receipts: [...] }): checked with the server's key, then the marks they settle leave
 * the queue. The app hears which (RishumNative.meshApplied(json)) and gets the new list of waiting marks.
 */
export async function meshReceiptsFromApp(json) {
  if (!appMesh()) return null;
  try {
    const parsed = typeof json === 'string' ? JSON.parse(json) : json;
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.receipts) ? parsed.receipts : [];
    const { meshApplyReceipts } = await import('./offline.mjs');
    let keys = await meshKeys();
    let result = await meshApplyReceipts(list, keys);
    // receipts under a key this device does not know yet (the server's key changed): fetch the keys once and try again
    if (result.unknown && list.some(r => r?.kid && r.kid !== keys?.kid)) {
      keys = await meshKeys({ refresh: true });
      const again = await meshApplyReceipts(list, keys);
      result = { ...again, deleted: [...new Set([...result.deleted, ...again.deleted])], rejected: [...new Set([...result.rejected, ...again.rejected])] };
    }
    call('meshApplied', JSON.stringify(result));
    await meshOfferToApp({ force: true });
    return result;
  } catch { return null; }
}

// ===== APK 1.7.0: the mesh's indicator on a phone (the app's RishumNative.meshState, android/.../mesh/MeshText.kt) =====
// Next to the connection pill: searching / connected to N / carrying N / Bluetooth off. A tap opens the app's details window, which
// asks for what is missing (the permission, Bluetooth, the alarms). Google wants the connection to show inside the app (the plan, 4.1).
// Only where the app has the mesh (RishumNative.meshState): in a browser and on a tablet nothing here runs.

/** the mesh's state from the app: { on, bluetooth, searching, until, nearby, connected, holding, origins, own, paused, lastSent, … } or null */
export function appMeshState() {
  try { const s = JSON.parse(call('meshState') ?? 'null'); return s?.on ? s : null; } catch { return null; }
}
/** the app's details window of the mesh */
export const appMeshOpen = () => call('meshOpen');

const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
const clock = ms => { try { return new Date(ms).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false }); } catch { return ''; } };

/**
 * What the indicator says, or null when there is nothing to show (not searching and nothing to say).
 * badge: the mark on the Bluetooth icon (a number, "!" or "‖"; searching has none: the icon in its colour is enough).
 * @returns {{ tone: ''|'busy'|'off', badge: string, text: string, title: string } | null}
 */
export function meshPill(s) {
  if (!s?.on || s.bluetooth === 'unsupported') return null;
  if (s.bluetooth === 'no-permission') return { tone: 'off', badge: '!', text: 'בלוטוס: אין הרשאה', title: 'רשת הבלוטוס: אין הרשאה למכשירים בקרבת מקום. הקשה לפרטים.' };
  if (s.paused) return { tone: 'off', badge: '‖', text: 'החיפוש הופסק', title: 'רשת הבלוטוס: החיפוש הופסק עד הסדר הבא. הקשה לפרטים.' };
  if (s.bluetooth === 'off') return (s.searching || s.until) ? { tone: 'off', badge: '!', text: 'הבלוטוס כבוי', title: 'הבלוטוס כבוי, ולכן לא נאספים רישומים ממכשירים בקרבת מקום. הקשה לפרטים.' } : null;
  if (s.connected > 0) {
    const t = s.connected === 1 ? 'מחובר למכשיר אחד' : `מחובר ל־${s.connected} מכשירים`;
    return { tone: '', badge: count(s.connected), text: t, title: `רשת הבלוטוס: ${t}, מעביר רישומים. הקשה לפרטים.` };
  }
  if (s.holding > 0) {
    const t = `נושא ${plural(s.holding, 'רישום אחד', 'רישומים')}`;
    return { tone: 'busy', badge: count(s.holding), text: t, title: `רשת הבלוטוס: ${t} ${s.origins > 1 ? `מ־${s.origins} מכשירים` : 'ממכשיר אחד'}. ${s.internet ? 'נשלחים לשרת.' : 'יישלחו כשיהיה חיבור.'} הקשה לפרטים.` };
  }
  if (s.searching) {
    const near = s.nearby > 0 ? ` · ${s.nearby === 1 ? 'מכשיר אחד' : `${s.nearby} מכשירים`} בקרבת מקום` : '';
    return { tone: 'busy', badge: '', text: `מחפש מכשירים${near}`, title: `רשת הבלוטוס: מחפש מכשירים בקרבת מקום${s.until ? ` עד ${clock(s.until)}` : ''}${near}. הקשה לפרטים.` };
  }
  return null;
}
const count = n => (n > 99 ? '99+' : String(n));

let meshPillTimer = null;
/**
 * Draws (or removes) the indicator right after the connection pill; the app pushes changes, and the page looks every few seconds.
 * The 1.7.0 phone test (Galaxy S24 at 360px, Jelly Star at 349px): a registrar's top bar was wider than the screen ("יציאה" cut in
 * half, or off it, and the screen's title gone). The indicator was the icon and "…" (54px). Now it is the icon in its colour, with
 * a number, "!" or "‖" on it as the connection pill's waiting count (32 to 41px); its words show where the connection pill's do.
 * Up to 420px the top bar has the separate Wi-Fi button hidden while it shows (.with-mesh, public/shell.css): the connection pill
 * opens the Wi-Fi panel too. So the bar is no wider than before 1.7.0. E2E: test/mesh-phone.e2e.test.mjs, 320 to 412px.
 */
export async function renderMeshPill(state = appMeshState(), doc = globalThis.document) {
  if (!doc?.getElementById) return;
  const conn = doc.getElementById('conn');
  let pill = doc.getElementById('conn-mesh');
  const p = meshPill(state);
  conn?.parentElement?.classList.toggle('with-mesh', !!p);
  if (!p || !conn) { pill?.remove(); return; }
  if (!pill) {
    pill = doc.createElement('div');
    pill.id = 'conn-mesh';
    pill.setAttribute('role', 'button');
    pill.tabIndex = 0;                     // its margin and cursor: public/shell.css
    pill.addEventListener('click', () => appMeshOpen());
    pill.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); appMeshOpen(); } });
  }
  if (pill.previousElementSibling !== conn) conn.insertAdjacentElement('afterend', pill);
  const { icon } = await import('./icons.mjs');
  pill.className = `conn conn-mesh${p.tone ? ` ${p.tone}` : ''}`;
  pill.title = p.title;
  pill.setAttribute('aria-label', p.title);
  const ic = doc.createElement('span'); ic.className = p.badge ? 'conn-ic has-badge' : 'conn-ic'; ic.append(icon('bluetooth', { size: 16 }));
  if (p.badge) { const b = doc.createElement('span'); b.className = 'conn-badge'; b.setAttribute('aria-hidden', 'true'); b.textContent = p.badge; ic.append(b); }
  const text = doc.createElement('span'); text.className = 'conn-text'; text.textContent = p.text;
  pill.replaceChildren(ic, text);
}

function startMeshPill() {
  if (meshPillTimer || typeof window === 'undefined' || typeof bridge()?.meshState !== 'function') return;
  const look = () => { if (!document.hidden) renderMeshPill().catch(() => {}); };
  meshPillTimer = setInterval(look, 5000);
  document.addEventListener('visibilitychange', look);
  setTimeout(look, 300);
}

/**
 * APK 1.6.2: the device's "back" in the Android app. What is open on top closes first, as a tap outside it or Esc would: the
 * general search, a dialog, the AI assistant, a student's actions card, the side menu. true: something closed (the app goes no
 * further). false: nothing was open, and the app goes back in the page's history (it leaves only from the first screen).
 * Before, "back" left the app with the side menu open, and with the search open it went back in the history behind it.
 */
export function closeTopLayer(doc = globalThis.document) {
  if (!doc?.querySelectorAll) return false;
  // each of these is added at the end of <body> when it opens (the side menu is part of the page, earlier): the last is on top
  const top = [...doc.querySelectorAll('.gs-overlay, dialog[open], aside.assistant:not([hidden]), .student-menu, .sidebar.open')].at(-1);
  if (!top) return false;
  const esc = target => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: false, cancelable: true }));
  if (top.matches('dialog[open]')) top.close();                        // its 'close' handler cleans up (ui.mjs dialog)
  else if (top.matches('.gs-overlay')) { top.click(); if (top.isConnected) top.remove(); }   // a tap on its background closes it
  else if (top.matches('.sidebar')) { const b = doc.querySelector('.drawer-backdrop.open'); if (b) b.click(); else esc(doc); }
  else if (top.matches('.student-menu')) {                              // it closes on a touch outside it
    try { doc.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); } catch { esc(doc); }
    if (top.isConnected) top.remove();
  } else esc(top);                                                      // the assistant closes on Esc inside it
  return true;
}

/** האפליקציה קוראת לפונקציות האלה: שינוי בחיבור, ובקשה לשלוח עכשיו (למשל מכפתור בהתראה), ו"חזרה" (גרסה 1.6.2) */
export function listenToApp(handlers) {
  if (typeof window === 'undefined') return;
  // APK 1.7.0: the phone's app pushes the mesh's state (meshState); the indicator next to the connection pill shows it
  window.rishumApp = { version: 1, back: () => closeTopLayer(), meshState: json => { try { renderMeshPill(typeof json === 'string' ? JSON.parse(json) : json).catch(() => {}); } catch { /* ignored */ } }, ...handlers };
  startMeshPill();
}

/**
 * הורדת קובץ שנבנה בדפדפן (אקסל, CSV). בתוך האפליקציה הקובץ נשמר בתיקיית ההורדות של המכשיר
 * (WebView לא יודע להוריד קישור blob:). מחזיר true אם האפליקציה טיפלה בהורדה.
 */
export async function appSaveBlob(blob, filename) {
  if (!inApp()) return false;
  // APK 1.7.0: the app's own script (android/app/src/main/assets/rishum-shim.js) hands it over in parts, and the app then offers to
  // open or share it (in a locked tablet: to print a PDF). An older app: in one piece, as before.
  try { if (typeof window.rishumFiles?.save === 'function') return await window.rishumFiles.save(blob, filename); } catch { /* the older way */ }
  if (typeof bridge().saveFile !== 'function') return false;
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return call('saveFile', filename, blob.type || 'application/octet-stream', base64) !== false;
}
