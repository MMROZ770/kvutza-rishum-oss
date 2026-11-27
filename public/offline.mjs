// שכבת האופליין: מפתח המכשיר, תור הרישומים (Outbox) והסנכרון.
// הקובץ רץ גם בדף וגם ב־Service Worker, ולכן לא נוגע ב־window או ב־document.
import { REMINDER_DAYS, nyDate, windowStart, isIsoDate, addDays as addDaysIso } from './shared/reminder-rule.mjs';

const DB_NAME = 'rishum';
const DB_VERSION = 2;
// חייב להיות זהה ל־SIGNED_FIELDS בשרת (src/security.mjs)
const SIGNED_FIELDS = ['id', 'deviceId', 'userId', 'sessionId', 'studentId', 'sederId', 'date', 'status', 'lateMinutes', 'deviceTime', 'clockOffsetMs'];

let dbPromise;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      // יוצרים כל מה שחסר, בלי להניח מה הייתה הגרסה הקודמת. שום מאגר קיים לא נמחק.
      const d = req.result;
      const has = name => d.objectStoreNames.contains(name);
      if (!has('kv')) d.createObjectStore('kv');
      if (!has('outbox')) d.createObjectStore('outbox', { keyPath: 'id' }).createIndex('state', 'state');
      // המצב הנוכחי שהמכשיר מכיר לכל תלמיד+סדר+תאריך. זה מה שהמסך מציג,
      // והוא לא תלוי בשאלה אם הרישום כבר נשלח ונמחק מהתור.
      if (!has('marks')) d.createObjectStore('marks', { keyPath: 'key' }).createIndex('slot', 'slot');
    };
    req.onsuccess = () => {
      const d = req.result;
      // גרסה חדשה של האפליקציה נפתחה בלשונית אחרת: משחררים את המאגר כדי שהיא תוכל לשדרג אותו.
      // (המידע עצמו נשמר; רק החיבור לקובץ נסגר.)
      d.onversionchange = () => { d.close(); dbPromise = null; if (typeof location !== 'undefined' && typeof document !== 'undefined') location.reload(); };
      resolve(d);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    // לשונית ישנה מחזיקה את המאגר ולא משחררת אותו: לא מחכים לנצח.
    req.onblocked = () => { dbPromise = null; reject(Object.assign(new Error('blocked'), { code: 'DB_BLOCKED' })); };
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    let result;
    Promise.resolve(fn(t.objectStore(store))).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const req2p = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export const kvGet = key => tx('kv', 'readonly', s => req2p(s.get(key)));
export const kvSet = (key, value) => tx('kv', 'readwrite', s => { s.put(value, key); });
export const kvDel = key => tx('kv', 'readwrite', s => { s.delete(key); });

// ===== מפתח המכשיר =====
// המפתח הפרטי נוצר כ"לא ניתן לייצוא": הדפדפן משתמש בו לחתימה, אבל אי אפשר להוציא אותו מהמכשיר.
export async function createDeviceKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { privateKey: pair.privateKey, publicJwk };
}
export const getDevice = () => kvGet('device');               // { deviceId, label, privateKey }
export const saveDevice = device => kvSet('device', device);

async function signValues(privateKey, values) {
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(JSON.stringify(values)));
  let bin = '';
  for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
  return btoa(bin);
}
/** the mark's signature: the eleven fields, exactly as always (a server of an older version still accepts it) */
const sign = (privateKey, event) => signValues(privateKey, SIGNED_FIELDS.map(f => event[f] ?? null));
/** round 22: the cell version the device saw gets a signature of its own (src/security.mjs, versionPayload) */
const signVersion = (privateKey, event) => signValues(privateKey, ['rishum-mark-version', 1, ...SIGNED_FIELDS.map(f => event[f] ?? null), event.baseVersion ?? null]);

// ===== תור הרישומים =====
/**
 * שומר רישום במכשיר מיד, לפני כל ניסיון שליחה.
 * @param {{ userId: string, sessionId: string, studentId: string, sederId: string, date: string, status: 'present'|'late'|'absent'|'clear' }} mark
 */
export async function recordMark(mark) {
  const device = await getDevice();
  if (!device) throw new Error('המכשיר לא רשום');
  const event = {
    id: crypto.randomUUID(),
    deviceId: device.deviceId,
    userId: mark.userId,
    sessionId: mark.sessionId,
    studentId: mark.studentId,
    sederId: mark.sederId,
    date: mark.date,
    status: mark.status,
    lateMinutes: mark.status === 'late' && Number.isInteger(mark.lateMinutes) ? mark.lateMinutes : null,
    deviceTime: new Date().toISOString(),
    clockOffsetMs: (await kvGet('clockOffsetMs')) ?? 0,
  };
  // round 22: the version of the cell the device showed when the mark was made (null: an empty cell). A cell shown from an older
  // copy without a version sends none, and the server decides as for an older page (src/marks.mjs, decideCell).
  const seen = await tx('marks', 'readonly', s => req2p(s.get(`${mark.studentId}|${mark.sederId}|${mark.date}`)));
  if (!seen || seen.v) event.baseVersion = seen?.v ?? null;
  event.signature = await sign(device.privateKey, event);
  if (Object.hasOwn(event, 'baseVersion')) event.versionSignature = await signVersion(device.privateKey, event);
  const at = new Date(Date.parse(event.deviceTime) + event.clockOffsetMs).toISOString();
  const d = await db();
  await new Promise((resolve, reject) => {
    const t = d.transaction(['outbox', 'marks'], 'readwrite');
    t.objectStore('outbox').put({ ...event, state: 'pending' });
    t.objectStore('marks').put(localMarkRow(event.studentId, event.sederId, event.date, event.status, at, event.lateMinutes, event.id));
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
  // round 23: who marked in which seder and group, for the reminder to a registrar who did not sign. The mark is already saved:
  // nothing here may fail it or hold the next tap, so it is not waited for.
  noteActivity(event, at).catch(() => { /* the reminder's data only */ });
  return event;
}

/** v: the cell's version (the server's event id of the value shown; for a mark made here, its own id) */
const localMarkRow = (studentId, sederId, date, status, at, lateMinutes = null, v = null) =>
  ({ key: `${studentId}|${sederId}|${date}`, slot: `${date}|${sederId}`, studentId, status: status === 'clear' ? 'cleared' : status, at, lateMinutes: status === 'late' ? lateMinutes : null, v });

/** המצב הנוכחי לסדר מסוים: Map של studentId -> { status: 'present'|'late'|'absent', lateMinutes, at } */
export async function localMarksFor(date, sederId) {
  const rows = await tx('marks', 'readonly', s => req2p(s.index('slot').getAll(`${date}|${sederId}`)));
  return new Map(rows.filter(r => r.status !== 'cleared').map(r => [r.studentId, { status: r.status, lateMinutes: r.lateMinutes ?? null, at: r.at }]));
}

/**
 * מיזוג מצב מהשרת: נכנס רק אם הוא חדש יותר ממה שהמכשיר כבר יודע.
 * round 22: or when the server holds another version and the mark shown here already reached it (it is no longer waiting):
 * the server decided (the conflict rules may keep a staff correction over a later mark of this device).
 */
export async function mergeServerMarks(list) {
  const waiting = new Set((await allQueued()).filter(e => e.state === 'pending').map(e => e.id));
  await tx('marks', 'readwrite', async s => {
    for (const m of list) {
      const row = localMarkRow(m.studentId, m.sederId, m.date, m.status, m.markedAt, m.lateMinutes ?? null, m.v ?? null);
      const req = s.get(row.key);
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur || cur.at <= row.at || (row.v && cur.v && cur.v !== row.v && !waiting.has(cur.v))) s.put(row);
      };
    }
  });
}

/** אחרי יציאה מהחשבון: מוחקים את המצב, אבל משחזרים ממנו את מה שעוד בתור. */
export async function resetLocalMarks() {
  const queued = await allQueued();
  await tx('marks', 'readwrite', s => {
    s.clear();
    for (const e of queued.filter(e => e.state === 'pending' || e.state === 'sent')) {
      s.put(localMarkRow(e.studentId, e.sederId, e.date, e.status, new Date(Date.parse(e.deviceTime) + (e.clockOffsetMs ?? 0)).toISOString(), e.lateMinutes ?? null, e.id));
    }
  });
}

export const allQueued = () => tx('outbox', 'readonly', s => req2p(s.getAll()));

export async function queueCounts() {
  const all = await allQueued();
  const counts = { pending: 0, sent: 0, rejected: 0 };
  for (const e of all) counts[e.state] = (counts[e.state] ?? 0) + 1;
  return counts;
}

let syncing = null;
/**
 * שולח את התור לשרת. רשומה נמחקת מהמכשיר רק אחרי שני שלבים:
 * (1) השרת קיבל אותה, (2) קריאה נפרדת אישרה שהיא שמורה אצלו.
 * רשומה שהשרת דחה (למשל כי חלון הרישום נסגר) מבוטלת גם בתצוגה המקומית, והרושם מקבל על כך הודעה.
 * אין "המתנה לבדיקה": השרת מכריע מיד, והחריגה מתועדת ברשימת התקלות.
 */
export function syncNow(fetchImpl = fetch, { confirm = true, batchSize = 200, onProgress = null } = {}) {
  syncing ??= (async () => {
    try {
      let all = await allQueued();
      const pending = all.filter(e => e.state === 'pending');
      // onProgress: after every batch, so the screen and the notification can show "X of Y synced" while a long queue goes out
      for (let i = 0; i < pending.length; i += batchSize) {
        const batch = pending.slice(i, i + batchSize);
        const started = Date.now();
        const res = await fetchImpl('/api/marks', {
          method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ events: batch.map(({ state, ...e }) => e) }),
        });
        if (!res.ok) throw Object.assign(new Error(`sync failed ${res.status}`), { status: res.status });
        const { results, serverTime } = await res.json();
        await updateClockOffset(serverTime, started, Date.now());
        const byId = new Map(results.map(r => [r.id, r]));
        const rejectedNow = batch.filter(e => byId.get(e.id)?.result === 'rejected');
        await tx('outbox', 'readwrite', s => {
          for (const e of batch) {
            const r = byId.get(e.id);
            if (!r) continue;
            s.put({ ...e, state: r.result === 'rejected' ? 'rejected' : 'sent', serverResult: r.result, serverReason: r.reason ?? null,
              ...(r.result === 'rejected' ? { rejectedAt: Date.now() } : {}) });
          }
        });
        await undoLocalMarks(rejectedNow);
        try { await onProgress?.({ done: Math.min(i + batchSize, pending.length), total: pending.length }); } catch { /* display only */ }
      }
      // round 23: the reminders shown here go to the server with the marks, once it knows them (never waited for: marks first)
      flushReminderShown(fetchImpl).catch(() => {});
      // השלב השני (אישור שהרשומות שמורות בשרת, ורק אז מחיקה מהמכשיר) יכול לחכות רגע:
      // בזמן רישום רצוף הוא נעשה פעם אחת בסוף, במקום אחרי כל לחיצה.
      if (!confirm) return true;
      all = await allQueued();
      const sent = all.filter(e => e.state === 'sent').map(e => e.id);
      for (let i = 0; i < sent.length; i += 500) {
        const res = await fetchImpl('/api/marks/confirm', {
          method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ ids: sent.slice(i, i + 500) }),
        });
        if (!res.ok) throw Object.assign(new Error(`confirm failed ${res.status}`), { status: res.status });
        const { stored } = await res.json();
        const found = new Map(stored.map(x => [x.id, x]));
        const chunk = sent.slice(i, i + 500);
        const byId = new Map(all.map(e => [e.id, e]));
        const rejectedLater = chunk.filter(id => found.get(id) && found.get(id).outcome !== 'applied').map(id => byId.get(id));
        await tx('outbox', 'readwrite', s => {
          for (const id of chunk) {
            const row = found.get(id);
            if (!row) s.put({ ...byId.get(id), state: 'pending' });            // השרת לא מוצא אותה: שולחים שוב
            else if (row.outcome === 'applied') s.delete(id);                 // נשמרה ונקבעה: אפשר למחוק מהמכשיר
            else s.put({ ...byId.get(id), state: 'rejected', serverReason: row.reason, rejectedAt: Date.now() });
          }
        });
        await undoLocalMarks(rejectedLater);
      }
      // רשומות שנדחו נשמרות יממה (כדי שהרושם יראה את ההודעה), ואז נמחקות
      const stale = (await allQueued()).filter(e => e.state === 'rejected' && Date.now() - (e.rejectedAt ?? 0) > 86_400_000).map(e => e.id);
      if (stale.length) await tx('outbox', 'readwrite', s => { for (const id of stale) s.delete(id); });
      await kvSet('lastSyncAt', new Date().toISOString());
      return true;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** רישום שנדחה: מבטלים את הסימון המקומי, אלא אם כבר נרשם אחריו משהו חדש יותר לאותו תלמיד וסדר. */
async function undoLocalMarks(events) {
  if (!events.length) return;
  await tx('marks', 'readwrite', s => {
    for (const e of events) {
      const key = `${e.studentId}|${e.sederId}|${e.date}`;
      const at = new Date(Date.parse(e.deviceTime) + (e.clockOffsetMs ?? 0)).toISOString();
      const req = s.get(key);
      req.onsuccess = () => { if (req.result && req.result.at <= at) s.delete(key); };
    }
  });
}

/** רישומים שנדחו ועוד לא הוצגה עליהם הודעה לרושם. הקריאה מסמנת אותם כ"הוצגו". */
export async function takeNewRejections() {
  const fresh = (await allQueued()).filter(e => e.state === 'rejected' && !e.notified);
  if (fresh.length) await tx('outbox', 'readwrite', s => { for (const e of fresh) s.put({ ...e, notified: true }); });
  return fresh;
}

async function updateClockOffset(serverTime, started, ended) {
  const server = Date.parse(serverTime);
  if (!Number.isFinite(server) || ended - started > 10_000) return; // תשובה איטית מדי לא מדויקת
  await kvSet('clockOffsetMs', Math.round(server - (started + ended) / 2));
}

// ===== round 22: the Bluetooth mesh (docs/mesh-protocol.md) =====
// The page hands the Android app its waiting marks, each one encrypted to the server (ECDH P-256 + AES-GCM): a device that
// carries them sees only the id, the device, the time and the size. The app hands back the server's signed receipts; a mark
// leaves the queue only after its receipt's signature checked out with the server's public key. Without the app, nothing here runs.
const ENC = new TextEncoder();
const ITEM_KEY_INFO = 'rishum-mesh-item-key|1';
const MESH_MAX_ITEMS = 2000;
const b64u = bytes => { let s = ''; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const fromB64u = text => { const t = String(text).replace(/-/g, '+').replace(/_/g, '/'); const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4)); return Uint8Array.from(bin, c => c.charCodeAt(0)); };
const markTimeOf = e => new Date(Date.parse(e.deviceTime) + (Number.isFinite(e.clockOffsetMs) ? e.clockOffsetMs : 0)).toISOString();
const itemAad = i => ['rishum-mesh-item', 1, i.kid, i.id, i.deviceId, i.at].join('|');
const receiptText = r => ['rishum-mesh-receipt', 1, r.kid, r.id, r.deviceId, r.result, r.reason ?? '', r.h ?? '', r.at].join('|');
/** names one encrypted copy (a receipt with h applies to that copy only) */
export async function meshItemHash(i) {
  const text = ['rishum-mesh-item-copy', 1, i.kid, i.id, i.deviceId, i.at, i.epk?.x, i.epk?.y, i.iv, i.ct].join('|');
  return b64u(await crypto.subtle.digest('SHA-256', ENC.encode(text)));
}
const validKeys = k => !!(k && typeof k.kid === 'string' && k.encKey?.x && k.encKey?.y && k.signKey?.x && k.signKey?.y);

/** one signed mark, encrypted to the server's encryption key (the server opens it in src/mesh-crypto.mjs, openItem) */
async function sealForServer(keys, event) {
  const server = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: keys.encKey.x, y: keys.encKey.y }, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const epk = await crypto.subtle.exportKey('jwk', eph.publicKey);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: server }, eph.privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: ENC.encode(ITEM_KEY_INFO) }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const item = { v: 1, kid: keys.kid, id: event.id, deviceId: event.deviceId, at: markTimeOf(event), epk: { x: epk.x, y: epk.y }, iv: b64u(iv) };
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ENC.encode(itemAad(item)) }, aes, ENC.encode(JSON.stringify(event)));
  return { ...item, ct: b64u(ct) };
}

/**
 * This device's waiting marks, encrypted to the server, for the app to carry: { v: 1, kid, deviceId, items }. An item is
 * encrypted once and kept (kv "meshItems"), so the same mark is always the same copy; a new server key encrypts them again.
 * keys: { kid, encKey, signKey } (GET /api/mesh/keys). null when the device is not registered or the keys are missing.
 */
export async function meshExport(keys) {
  const device = await getDevice();
  if (!device?.deviceId || !validKeys(keys)) return null;
  const waiting = (await allQueued()).filter(e => e.state === 'pending' && e.deviceId === device.deviceId).slice(0, MESH_MAX_ITEMS);
  const cache = await kvGet('meshItems');
  const old = cache?.kid === keys.kid && cache?.deviceId === device.deviceId ? cache.items ?? {} : {};
  const items = {};
  for (const e of waiting) {
    const { state, serverResult, serverReason, rejectedAt, notified, ...event } = e;
    items[e.id] = old[e.id] ?? await sealForServer(keys, event);
  }
  await kvSet('meshItems', { kid: keys.kid, deviceId: device.deviceId, items });
  return { v: 1, kid: keys.kid, deviceId: device.deviceId, items: Object.values(items) };
}

/**
 * Receipts the app brought back (from the server, through any device). Each is checked with the server's signing key; only a
 * receipt that checks out, for this device's own mark (and, when it names a copy, for the copy this device made), counts:
 * accepted / duplicate: the mark is stored on the server and leaves the queue; rejected: as a mark the server refused.
 * @returns {{ deleted: string[], rejected: string[], invalid: number, unknown: number }}
 */
export async function meshApplyReceipts(receipts, keys) {
  const out = { deleted: [], rejected: [], invalid: 0, unknown: 0 };
  const device = await getDevice();
  if (!device?.deviceId || !validKeys(keys) || !Array.isArray(receipts)) return out;
  const verifyKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: keys.signKey.x, y: keys.signKey.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const byId = new Map((await allQueued()).map(e => [e.id, e]));
  const cache = (await kvGet('meshItems'))?.items ?? {};
  const done = [], refused = [];
  for (const r of receipts.slice(0, 5000)) {
    if (!r || typeof r !== 'object' || r.deviceId !== device.deviceId) { out.unknown++; continue; }
    if (r.kid !== keys.kid) { out.unknown++; continue; }
    let ok = false;
    try { ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, fromB64u(r.sig ?? ''), ENC.encode(receiptText(r))); } catch { ok = false; }
    if (!ok) { out.invalid++; continue; }
    const e = byId.get(r.id);
    if (!e || e.state === 'rejected') continue;
    if (r.h && (!cache[r.id] || (await meshItemHash(cache[r.id])) !== r.h)) continue;   // about another copy, not ours
    if (r.result === 'accepted' || r.result === 'duplicate') done.push(r.id);
    else if (r.result === 'rejected') refused.push({ e, reason: r.reason ?? 'rejected' });
  }
  if (done.length || refused.length) {
    await tx('outbox', 'readwrite', s => {
      for (const id of done) s.delete(id);
      for (const { e, reason } of refused) s.put({ ...e, state: 'rejected', serverResult: 'rejected', serverReason: reason, rejectedAt: Date.now() });
    });
    await undoLocalMarks(refused.map(x => x.e));
    const items = { ...cache };
    for (const id of [...done, ...refused.map(x => x.e.id)]) delete items[id];
    const meta = await kvGet('meshItems');
    if (meta) await kvSet('meshItems', { ...meta, items });
  }
  out.deleted = done;
  out.rejected = refused.map(x => x.e.id);
  return out;
}

// ===== round 23: the facts behind the reminder to a registrar who did not sign (public/reminder-data.mjs) =====
// Kept in kv, 8 days by the New York date (public/shared/reminder-rule.mjs). Nothing is wiped when another user signs in on the
// device: every record carries its user, and public/reminder-data.mjs gives a user's facts only to that user, while he is signed in.
//   regActivity:<userId>:<date>  who marked in which seder and group on this device, also offline, one small value per user and
//                  day (a tap rewrites only its own): { userId, date, rows: { "<sederId>|<groupId>": { userId, date, sederId, groupId,
//                  marks, firstAt, lastAt, students: { studentId: { status, at } } } } }. marks: the students whose last mark here
//                  is present or late (one marked present by mistake and cleared does not count). Whether a declaration was
//                  required is not kept: the reminder works it out from the latest saved settings.
//   regSigned:     the declarations signed on this device, also offline, before any attempt to send them: { userId, date, sederId,
//                  groupId or null, clientKey, signedAt, deviceId }.
//   reminderShown: each time the reminder was shown: { id, userId, date, at, deviceId, sent }. It goes to the server
//                  (POST /api/declaration/reminders/shown) only once the server shows it knows the reminder: the signed-in user's
//                  last /api/roster held declarationReminder. So a server without the route never gets a request it would answer
//                  404 in a loop. What was never sent goes after 8 days, like the rest.
const ACTIVITY = 'regActivity:', SIGNED = 'regSigned', SHOWN = 'reminderShown';
const SHOWN_PATH = '/api/declaration/reminders/shown';
const activityKey = (userId, date) => `${ACTIVITY}${userId}:${date}`;
const serverNow = async () => Date.now() + ((await kvGet('clockOffsetMs').catch(() => 0)) ?? 0);
const keepFrom = (rows, from) => Object.fromEntries(Object.entries(rows ?? {}).filter(([, r]) => r && typeof r.date === 'string' && r.date >= from));
const counts = status => status === 'present' || status === 'late';

/** reads, changes and writes one kv value in one transaction: two tabs, or the page and the service worker, never lose a write */
function kvUpdate(key, change) {
  return tx('kv', 'readwrite', s => new Promise((resolve, reject) => {
    const r = s.get(key);
    r.onsuccess = () => { const next = change(r.result); s.put(next, key); resolve(next); };
    r.onerror = () => reject(r.error);
  }));
}

// the group of each student, from the marking user's saved list (read again every 5 minutes)
let rosterInfo = null;
async function groupOf(userId, studentId) {
  const fresh = rosterInfo && rosterInfo.userId === userId && Date.now() - rosterInfo.at < 300_000 && rosterInfo.groupOf.has(studentId);
  if (!fresh) {
    const roster = await kvGet(`roster:${userId}`).catch(() => null);
    rosterInfo = { userId, at: Date.now(), groupOf: new Map((roster?.students ?? []).map(s => [s.id, s.groupId ?? null])) };
  }
  return rosterInfo.groupOf.get(studentId) ?? null;
}

// the days that went past the 8 are dropped once a day, not on every tap
let prunedOn = null;
async function pruneActivity(today) {
  if (prunedOn === today) return;
  prunedOn = today;
  const from = windowStart(today);
  await tx('kv', 'readwrite', s => {
    const r = s.getAllKeys();
    r.onsuccess = () => {
      for (const key of r.result) {
        if (typeof key !== 'string' || !key.startsWith(ACTIVITY)) continue;
        const date = key.slice(key.lastIndexOf(':') + 1);
        if (!isIsoDate(date) || date < from) s.delete(key);
      }
    };
  });
}

/** a mark saved on this device: the "marked in this seder" record of its user (recordMark calls it without waiting) */
async function noteActivity(event, at) {
  if (!event.userId || !isIsoDate(event.date)) return;
  const today = nyDate(Date.now() + (Number.isFinite(event.clockOffsetMs) ? event.clockOffsetMs : 0));
  if (event.date < windowStart(today) || event.date > today) return;      // a correction of an older day: not the reminder's business
  const groupId = await groupOf(event.userId, event.studentId);
  const slot = `${event.sederId}|${groupId ?? ''}`;
  await kvUpdate(activityKey(event.userId, event.date), cur => {
    const day = cur && typeof cur === 'object' && cur.rows ? cur : { userId: event.userId, date: event.date, rows: {} };
    const row = day.rows[slot] ?? { userId: event.userId, date: event.date, sederId: event.sederId, groupId, marks: 0, firstAt: at, lastAt: at, students: {} };
    const was = row.students[event.studentId];
    if (!was || was.at <= at) row.students[event.studentId] = { status: event.status, at };
    row.marks = Object.values(row.students).filter(x => counts(x.status)).length;
    if (at < row.firstAt) row.firstAt = at;
    if (at > row.lastAt) row.lastAt = at;
    day.rows[slot] = row;
    return day;
  });
  await pruneActivity(today);
}

/**
 * A declaration saved on this device: call it when the declaration is saved, before trying to send it (also offline).
 * @param {string} userId  the user who signed (the signed-in user)
 * @param {{ sederId: string, date: string, groupId?: string|null, clientKey?: string, signedAt?: string }} declaration
 *   the declaration's own fields (the signature's image is not kept here)
 */
export async function recordSigned(userId, declaration) {
  const d = declaration ?? {};
  if (!userId || !isIsoDate(d.date) || !d.sederId) return null;
  const now = await serverNow();
  const device = await getDevice().catch(() => null);
  const row = { userId: String(userId), date: d.date, sederId: String(d.sederId), groupId: d.groupId ? String(d.groupId) : null,
    clientKey: d.clientKey ? String(d.clientKey) : crypto.randomUUID(), signedAt: d.signedAt ?? new Date(now).toISOString(), deviceId: device?.deviceId ?? null };
  const from = windowStart(nyDate(now));
  await kvUpdate(SIGNED, cur => { const rows = keepFrom(cur?.rows, from); if (row.date >= from) rows[row.clientKey] = row; return { v: 1, rows }; });
  return row;
}

/** the reminder was shown to a user: kept here at once, and queued for the server (sent by flushReminderShown) */
export async function addReminderShown(userId, { date } = {}) {
  if (!userId) throw new Error('userId');
  const now = await serverNow();
  const today = nyDate(now);
  const device = await getDevice().catch(() => null);
  const row = { id: crypto.randomUUID(), userId: String(userId), date: isIsoDate(date) ? date : today, at: new Date(now).toISOString(), deviceId: device?.deviceId ?? null };
  const from = windowStart(today);
  await kvUpdate(SHOWN, cur => { const rows = keepFrom(cur?.rows, from); rows[row.id] = { ...row, sent: false }; return { v: 1, rows }; });
  return row;
}

/**
 * What this device knows of one user, within the 8 days: { today, now, activity, signed, shown } (activity without the students).
 * For public/reminder-data.mjs only: reminderFacts asks it for the signed-in registrar alone.
 */
export async function reminderRecordsOf(userId) {
  const now = await serverNow();
  const today = nyDate(now);
  const from = windowStart(today);
  const dates = Array.from({ length: REMINDER_DAYS }, (_, i) => addDaysIso(from, i)).filter(d => d <= today);
  const [days, signed, shown] = await Promise.all([
    tx('kv', 'readonly', s => Promise.all(dates.map(d => req2p(s.get(activityKey(userId, d)))))).catch(() => []),
    kvGet(SIGNED).catch(() => null), kvGet(SHOWN).catch(() => null)]);
  const activity = (days ?? []).flatMap(day => Object.values(day?.rows ?? {})).filter(r => r.userId === userId)
    .map(({ students, ...r }) => r);
  const mine = v => Object.values(keepFrom(v?.rows, from)).filter(r => r.userId === userId);
  return { today, now, activity, signed: mine(signed), shown: mine(shown) };
}

const withTimeout = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { status: 408 })), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
let flushingShown = null;
/**
 * Sends the signed-in user's reminders shown that the server does not have yet. The session's cookie is his, so another user's
 * wait for his own sign-in. Nothing is sent while the server does not know the reminder (his saved /api/roster has no
 * declarationReminder), and after a 404 nothing is tried for 6 hours. Never throws; returns how many the server took.
 */
export function flushReminderShown(fetchImpl = fetch) {
  flushingShown ??= (async () => {
    try {
      const waiting = Object.values((await kvGet(SHOWN))?.rows ?? {}).filter(r => r && !r.sent && !r.refused);
      if (!waiting.length) return 0;
      const me = await kvGet('me');
      const mine = waiting.filter(r => me?.id && r.userId === me.id).slice(0, 200);
      if (!mine.length) return 0;
      if (Date.now() < ((await kvGet('reminderShownRetryAt')) ?? 0)) return 0;
      const roster = await kvGet(`roster:${me.id}`);
      if (!roster || typeof roster !== 'object' || !Object.hasOwn(roster, 'declarationReminder')) return 0;
      const res = await withTimeout(fetchImpl(SHOWN_PATH, {
        method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ items: mine.map(({ sent, refused, ...r }) => r) }),
      }), 10_000);
      if (res.status === 404 || res.status === 405) { await kvSet('reminderShownRetryAt', Date.now() + 6 * 3_600_000); return 0; }
      if (res.status === 401 || res.status === 408 || res.status === 429 || res.status >= 500) return 0;
      // another 4xx: the server will not take them. They stay here (they were shown) and are not sent again.
      const refused = !res.ok;
      const ids = new Set(mine.map(r => r.id));
      await kvUpdate(SHOWN, cur => {
        const rows = { ...(cur?.rows ?? {}) };
        for (const id of ids) if (rows[id]) rows[id] = { ...rows[id], sent: !refused, refused };
        return { v: 1, rows };
      });
      return refused ? 0 : ids.size;
    } catch {
      return 0;                                    // no connection: the next sync tries again
    } finally {
      flushingShown = null;
    }
  })();
  return flushingShown;
}
