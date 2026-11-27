// סבב 9: אפליקציית האנדרואיד (התיקייה android/).
// טאבלט של רושם נעול באפליקציה (מצב קיוסק, כ"בעלים של המכשיר"). האפליקציה מדווחת לשרת כל דקה ומקבלת בתשובה
// אם מנהל שחרר אותה. מנהל משחרר או נועל ממסך הטאבלטים. בלי חיבור, הטאבלט משתחרר רק בקוד השחרור המקומי (PIN).
// קובץ ההתקנה הבסיסי (APK) וקוד ה־QR להתקנה בטאבלט חדש נמצאים ב־dist/apk ונבנים בסקריפט android/tools/publish-apk.mjs.
// סבב 10: עדכון מרחוק. מנהל מעלה APK חדש במסך הטאבלטים, הוא נשמר במסד (android_releases), והטאבלטים מתקינים אותו לבד.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pbkdf2Sync, randomBytes, createPublicKey, createHash, verify as verifySignature } from 'node:crypto';
import { audit, getSetting } from './store.mjs';
import { can } from './permissions.mjs';
import { apkInfo } from './apk-info.mjs';
import { qrSvg } from './qr.mjs';
import { loginStates, registrarsKey, verifyText, screenOffMinutes, legacyApp, dropDeviceLogins, phoneIdleSetting, bindPhoneSession } from './tablet-signin.mjs';
import { sharedWifi } from './shared-wifi.mjs';
import { PHONE_PACKAGE, assetLinks } from './app-signing.mjs';
import { createThrottle, RATES, waitText } from './throttle.mjs';
import { disabledFeatures } from './features.mjs';
import { meshForReport, RULE_COLS, codesAllowed, phoneTrusted, integrityValid, INTEGRITY_DAYS } from './mesh.mjs';

// round 22 (the user, 23.11): Play Integrity for the phone app (android/README.md, "גרסת הטלפון"; PlayIntegrity.kt). The phone
// asks Google for a token with nonce = base64url, with "=" padding, of SHA-256("rishum-integrity|<deviceId>|<ts>"), and signs
// "rishum-integrity|<deviceId>|<ts>|<nonce>" with its local key; the server decodes the token with Google (only when configured).
export { PHONE_PACKAGE };
export const integrityNonce = (deviceId, ts) => createHash('sha256').update(`rishum-integrity|${deviceId}|${ts}`).digest('base64').replace(/\+/g, '-').replace(/\//g, '_');
export const integrityText = (deviceId, ts, nonce) => `rishum-integrity|${deviceId}|${ts}|${nonce}`;
const INTEGRITY_SKEW_MS = 10 * 60_000;

const DEFAULT_DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'apk');
const distDir = () => process.env.RISHUM_APK_DIR || DEFAULT_DIST;
const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const MAX_RELEASE_MINUTES = 7 * 24 * 60;
const MAX_APK_BYTES = 16_000_000;
export const PIN_ITERATIONS = 120_000;
export const APP_PACKAGE = 'org.kvutza.rishum';
/** an uploaded APK arrives as base64 inside JSON, so this route gets the large body limit (src/server.mjs) */
export const ANDROID_BIG_BODY = ['POST /api/devices/android/releases'];

/** 'released' while the admin's release time has not passed, otherwise 'locked' (also when nothing was ever set) */
export const kioskState = (row, at) => (row?.kiosk_released_until && new Date(row.kiosk_released_until) > at ? 'released' : 'locked');

/** Only known fields, with bounded types: the report comes from a device, not from a signed-in user */
export function cleanNativeInfo(info) {
  const i = info && typeof info === 'object' ? info : {};
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
  const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
  const bool = v => (typeof v === 'boolean' ? v : null);
  return {
    app: str(i.app, 20), versionCode: int(i.versionCode, 0, 1e9), model: str(i.model, 60), sdk: int(i.sdk, 0, 100),
    deviceOwner: bool(i.deviceOwner), kiosk: bool(i.kiosk), locked: bool(i.locked), pending: int(i.pending, 0, 1e6),
    battery: int(i.battery, 0, 100), charging: bool(i.charging), online: bool(i.online),
    // round 10: the last update attempt ("installing 3", "failed 3: checksum") and the Wi-Fi network the tablet is on
    update: str(i.update, 80), wifi: str(i.wifi, 40),
    // round 12: adb left open on a locked tablet (the QA hook), shown on the tablets screen
    adb: bool(i.adb),
    // round 22: which app this is (the Play version reports 'phone'), and the Bluetooth mesh (docs/mesh-protocol.md): Bluetooth
    // on or off, the members it saw lately (device ids), items it delivered for others today, items it holds for others now
    kind: i.kind === 'phone' || i.kind === 'tablet' ? i.kind : null,
    bluetooth: bool(i.bluetooth),
    meshPeers: Array.isArray(i.meshPeers) ? i.meshPeers.filter(x => typeof x === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x)).slice(0, 20) : null,
    meshRelayedToday: int(i.meshRelayedToday, 0, 1e6), meshHeld: int(i.meshHeld, 0, 1e6),
  };
}

// ===== round 11: the app's own report key (Android Keystore) =====
// The report is { deviceId, ts, payload: "<the report as JSON text>", signature }: the app signs `rishum-native|<deviceId>|<ts>|<payload>`
// (SHA256withECDSA, DER). The page binds the app's public key to the device once, signed with the device key.
const NATIVE_SKEW_MS = 24 * 60 * 60_000;      // a wrong tablet clock must not cut it off from updates and releases
export const nativeText = (deviceId, ts, payload) => `rishum-native|${deviceId}|${ts}|${payload}`;

/**
 * APK 1.6.2: a revoked device's last report before its app deletes the local data: { waiting } (the updates it never sent; null when
 * the number is not a whole number). Only from the device's own app key, in a signed report within the clock skew; otherwise null.
 */
export function revokedWipe(row, deviceId, body, at) {
  if (!row?.native_key || typeof body?.payload !== 'string' || body.payload.length > 100_000) return null;
  const ts = Number(body.ts);
  if (!Number.isFinite(ts) || Math.abs(at.getTime() - ts) > NATIVE_SKEW_MS) return null;
  if (!verifyNative(row.native_key, nativeText(deviceId, ts, body.payload), body.signature)) return null;
  let report;
  try { report = JSON.parse(body.payload); } catch { return null; }
  if (!report?.wipe || typeof report.wipe !== 'object') return null;
  const n = Number(report.wipe.waiting);
  // APK 1.7.0: incomplete: true, the wipe ended unfinished after its last try (some of the data may still be on the device)
  return { waiting: Number.isInteger(n) && n >= 0 ? Math.min(n, 1_000_000) : null, incomplete: report.wipe.incomplete === true };
}
export const nativeKeyText = (deviceId, ts, key) => `rishum-native-key|${deviceId}|${ts}|${key.x}|${key.y}`;
const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;
export function verifyNative(jwk, text, signature) {
  try {
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
    return verifySignature('sha256', Buffer.from(text, 'utf8'), { key, dsaEncoding: 'der' }, Buffer.from(String(signature ?? ''), 'base64'));
  } catch { return false; }
}

/** round 22 (app 1.6.1): the last Wi-Fi passwords shown on the tablets: when, which network, who, on which tablet (never the password) */
export async function wifiReveals(db, limit = 50) {
  const rows = (await db.query(`SELECT w.revealed_at, w.user_id, w.device_id, w.name, w.ssid, d.label AS device, u.display_name AS user_name
    FROM wifi_reveals w LEFT JOIN devices d ON d.id = w.device_id LEFT JOIN users u ON u.id = w.user_id
    ORDER BY w.revealed_at DESC LIMIT $1`, [limit])).rows;
  return rows.map(r => ({ at: new Date(r.revealed_at).toISOString(), ssid: r.ssid, user: r.user_name ?? r.name ?? null, userId: r.user_id ?? null, device: r.device ?? r.device_id }));
}

export const hashPin = (pin, salt, iterations = PIN_ITERATIONS) => pbkdf2Sync(String(pin), salt, iterations, 32, 'sha256').toString('hex');

async function readDist(name) {
  try { return await readFile(path.join(distDir(), name)); } catch { return null; }
}

/** The version in dist/apk (built into the code that is deployed): release.json, checked */
async function fileRelease() {
  try {
    const r = JSON.parse((await readDist('release.json'))?.toString('utf8') ?? 'null');
    return r && Number.isInteger(r.versionCode) && /^[0-9a-f]{64}$/.test(r.apkSha256 ?? '') ? r : null;
  } catch { return null; }
}

const fromRow = r => ({ versionCode: r.version_code, versionName: r.version_name, apkSha256: r.apk_sha256, url: `/android/rishum.apk?v=${r.version_code}` });
const fromFile = f => ({ versionCode: f.versionCode, versionName: f.versionName ?? null, apkSha256: f.apkSha256, url: `/android/rishum.apk?v=${f.versionCode}` });
const newest = list => list.filter(Boolean).sort((a, b) => b.versionCode - a.versionCode)[0] ?? null;

/** playIntegrity: { packageName, decode(token) -> tokenPayloadExternal } (src/integrations/play-integrity.mjs), or null when not configured */
export function androidRoutes({ db, now = () => new Date(), cipher = null, playIntegrity = null }) {
  const limits = createThrottle();          // round 22: the Play Integrity route's own limits, apart from the sign-in throttle
  const tooMany = retryAfter => Object.assign(fail(429, `יותר מדי בקשות. אפשר לנסות שוב ${waitText(retryAfter)}.`), { retryAfter, code: 'E_INTEGRITY_RATE' });
  const wifi = cipher ? sharedWifi({ db, cipher }) : null;      // round 21: Wi-Fi networks shared between the managed tablets
  // the latest APK read from the database stays in memory: a dozen tablets download the same file within a few minutes
  let apkCache = null;
  const apkBytes = async code => {
    if (apkCache?.code === code) return apkCache.raw;
    const row = (await db.query('SELECT apk FROM android_releases WHERE version_code = $1 AND withdrawn_at IS NULL', [code])).rows[0];
    if (!row) return null;
    apkCache = { code, raw: Buffer.from(row.apk) };
    return apkCache.raw;
  };

  /**
   * The version this device should run: the newest of dist/apk and the published uploads that are meant for it
   * (an upload for selected tablets only reaches them). deviceId null: the version for every tablet (a new tablet's QR install).
   */
  async function latestFor(deviceId) {
    const row = (await db.query(`SELECT version_code, version_name, apk_sha256 FROM android_releases
      WHERE withdrawn_at IS NULL AND (target_devices IS NULL OR $1::text = ANY(target_devices)) ORDER BY version_code DESC LIMIT 1`, [deviceId])).rows[0];
    const file = await fileRelease();
    return newest([row && fromRow(row), file && fromFile(file)]);
  }

  /** The signing certificate every new version must carry: that of the versions already published */
  async function expectedCert() {
    const row = (await db.query('SELECT cert_sha256 FROM android_releases ORDER BY version_code DESC LIMIT 1')).rows[0];
    if (row) return row.cert_sha256;
    const file = await fileRelease();
    return file?.signatureChecksum ? Buffer.from(file.signatureChecksum, 'base64url').toString('hex') : null;
  }

  async function releaseList() {
    return (await db.query(`SELECT r.version_code, r.version_name, r.apk_sha256, r.size_bytes, r.notes, r.target_devices, r.withdrawn_at, r.uploaded_at,
        u.display_name AS uploaded_by_name FROM android_releases r LEFT JOIN users u ON u.id = r.uploaded_by ORDER BY r.version_code DESC`)).rows
      .map(r => ({ versionCode: r.version_code, versionName: r.version_name, apkSha256: r.apk_sha256, sizeBytes: r.size_bytes, notes: r.notes ?? null,
        targetDevices: r.target_devices ?? null, withdrawnAt: r.withdrawn_at ?? null, uploadedAt: r.uploaded_at, uploadedByName: r.uploaded_by_name ?? null }));
  }

  async function knownDevices(ids) {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 500);
    if (!list.length) throw fail(400, 'צריך לבחור לפחות טאבלט אחד');
    const found = (await db.query('SELECT id FROM devices WHERE id = ANY($1) AND revoked_at IS NULL', [list])).rows.map(r => r.id);
    if (found.length !== list.length) throw fail(400, 'אחד הטאבלטים שנבחרו לא נמצא או בוטל');
    return found;
  }

  /**
   * round 22 (app 1.6.1): a tablet's log of Wi-Fi passwords shown under "פרטים" (after a staff member's or a registrar's personal
   * code): up to 50 entries a report, { id (UUID), ssid, userId, loginId, name, at }. Each is kept once by its id in
   * wifi_reveals, with a line in the audit log (device.wifi_reveal); only these fields are read, so a password is never kept.
   * Only from a managed tablet approved for the registrars (the caller checks), so nobody can write reveals in another's name.
   * @returns {Promise<string[]>} the ids taken, kept now or before (the tablet deletes only those)
   */
  const REVEAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  async function keepWifiReveals(deviceId, list, at) {
    const taken = [];
    for (const raw of list.slice(0, 200)) {
      if (!raw || typeof raw !== 'object' || !REVEAL_ID.test(String(raw.id ?? ''))) continue;
      const ssid = typeof raw.ssid === 'string' ? raw.ssid.slice(0, 64) : null;
      const when = Date.parse(raw.at ?? '');
      if (!ssid || !Number.isFinite(when)) continue;
      const userId = typeof raw.userId === 'string' && /^[A-Za-z0-9_:-]{1,60}$/.test(raw.userId) ? raw.userId : null;
      const loginId = typeof raw.loginId === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(raw.loginId) ? raw.loginId : null;
      const name = typeof raw.name === 'string' ? raw.name.replace(/[\u0000-\u001f<>]/g, '').slice(0, 80) : null;
      taken.push(raw.id);
      const added = (await db.query(`INSERT INTO wifi_reveals (id, device_id, user_id, login_id, name, ssid, revealed_at, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (id) DO NOTHING RETURNING id`, [String(raw.id).toLowerCase(), deviceId, userId, loginId, name, ssid, new Date(when), at])).rows.length;
      if (added) await audit(db, { userId, deviceId, action: 'device.wifi_reveal', entity: 'device', entityId: deviceId, after: { id: String(raw.id).toLowerCase(), ssid, at: new Date(when).toISOString() } });
    }
    return taken;
  }

  // round 15: the install code. A tablet is installed only by us (adb, then device owner), so the installer hands the app a code
  // made here; on its first start the page enrolls the tablet with it, approved for the registrars, without anybody signing in
  // there and without a manager's approval. Only the hash is kept; a code lasts two days and serves up to 20 tablets.
  const INSTALL_KEY = 'tablet_install_codes';
  const sha = t => createHash('sha256').update(String(t)).digest('hex');
  async function installCodes() { const v = await getSetting(db, INSTALL_KEY, []); return (Array.isArray(v) ? v : []).filter(c => Date.parse(c.expires) > now().getTime()); }

  async function makeInstallCode(me) {
    const code = randomBytes(24).toString('base64url');
    const expires = new Date(now().getTime() + 48 * 3_600_000).toISOString();
    const list = [...(await installCodes()), { hash: sha(code), by: me.id, expires, uses: 0, max: 20 }].slice(-10);
    await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [INSTALL_KEY, JSON.stringify(list)]);
    await audit(db, { userId: me.id, action: 'device.install_code', entity: 'settings', entityId: INSTALL_KEY, after: { expires } });
    return { code, expires };
  }

  return {
    'POST /api/devices/install-code': async ({ me }) => {
      need(me, 'devices.manage');
      return makeInstallCode(me);
    },

    // round 15: the QR code for a new tablet carries a fresh install code (admin extras "installToken"), so a tablet set up by QR
    // enrolls itself too. Made on request, for a devices manager only.
    'GET /android/provision-qr.svg': async ({ me }) => {
      need(me, 'devices.manage');
      const file = await fileRelease();
      if (!file?.provisioning) throw fail(404, 'עוד לא פורסמה גרסה של האפליקציה');
      const { code } = await makeInstallCode(me);
      const key = 'android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE';
      const payload = { ...file.provisioning, [key]: { ...(file.provisioning[key] ?? {}), installToken: code } };
      return { raw: Buffer.from(qrSvg(JSON.stringify(payload), { ecl: 'L' })), type: 'image/svg+xml', inline: true, cache: 'no-store' };
    },

    // no cookie: the app's page on a freshly installed tablet. The tablet's page key signs its marks as before; the app's own
    // report key is bound at once, and the tablet is approved for the registrars (it gets the release code and the registrars).
    'POST /api/devices/auto-enroll': async ({ body }) => {
      const at = now();
      const list = await installCodes();
      const hit = list.find(c => c.hash === sha(body.code ?? '') && (c.uses ?? 0) < (c.max ?? 20));
      if (!hit) throw fail(403, 'קוד ההתקנה לא תקין או שפג תוקפו');
      const jwk = body.publicKey;
      if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !B64URL_32.test(String(jwk.x ?? '')) || !B64URL_32.test(String(jwk.y ?? '')) || jwk.d) throw fail(400, 'מפתח לא תקין');
      const nk = body.nativeKey && typeof body.nativeKey === 'object' ? { kty: 'EC', crv: 'P-256', x: String(body.nativeKey.x ?? ''), y: String(body.nativeKey.y ?? '') } : null;
      if (!nk || !B64URL_32.test(nk.x) || !B64URL_32.test(nk.y)) throw fail(400, 'מפתח האפליקציה לא תקין');
      try { createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }); createPublicKey({ key: nk, format: 'jwk' }); } catch { throw fail(400, 'מפתח לא תקין'); }
      // round 16: the name chosen when the tablet was installed (the setup tool), if it is free; otherwise the next "טאבלט רושמים N"
      const taken = new Set((await db.query("SELECT label FROM devices WHERE revoked_at IS NULL")).rows.map(r => r.label));
      let n = 1; while (taken.has(`טאבלט רושמים ${n}`)) n++;
      const id = randomBytes(7).toString('base64url').slice(0, 9);
      const wanted = String(body.label ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40);
      const label = wanted && !taken.has(wanted) ? wanted : `טאבלט רושמים ${n}`;
      await db.tx(async q => {
        await q.query(`INSERT INTO devices (id, label, public_key, enrolled_by, enrolled_at, native_key, native_key_at, registrars_approved, registrars_key)
          VALUES ($1,$2,$3,$4,$5,$6,$5,true,$7)`, [id, label, JSON.stringify({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }), hit.by, at, JSON.stringify(nk), nk.x]);
        const fresh = list.map(c => (c.hash === hit.hash ? { ...c, uses: (c.uses ?? 0) + 1 } : c));   // read before the transaction (one connection in the demo)
        await q.query('UPDATE settings SET value = $2 WHERE key = $1', [INSTALL_KEY, JSON.stringify(fresh)]);
        await audit(q, { userId: hit.by, deviceId: id, action: 'device.auto_enroll', entity: 'device', entityId: id, after: { label, model: String(body.model ?? '').slice(0, 60) || undefined } });
      });
      return { deviceId: id, label };
    },

    // הדיווח של האפליקציה. בלי עוגיה (גם טאבלט שאף אחד לא מחובר בו צריך לדעת אם שוחרר): מזוהה לפי מספר המכשיר.
    // סבב 11: חתום במפתח של האפליקציה (Keystore). מרגע שהמפתח נקשר לטאבלט, דיווח לא חתום לא משנה כלום ולא מקבל תשובה.
    'POST /api/devices/native': async ({ body }) => {
      const at = now();
      const id = String(body.deviceId ?? '').slice(0, 40);
      const row = id ? (await db.query(`SELECT d.id, d.label, d.revoked_at, d.kiosk_released_until, ${RULE_COLS}
        FROM devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id WHERE d.id = $1`, [id])).rows[0] : null;
      if (!row) return { known: false, kiosk: 'locked', serverTime: at.toISOString() };
      if (row.revoked_at) {
        // APK 1.6.2 (HANDOFF 4.2): an app that hears "revoked" deletes what it keeps (its personal codes list, the Wi-Fi passwords it
        // knows, the page's data). Before that it reports once more, signed with its own key, how many updates were never sent
        // (payload.wipe.waiting): kept in the audit log, so the loss is on record. Nothing else changes for a revoked device.
        // APK 1.7.0: a wipe that ended unfinished (after its last try) says so in one more signed report: device.wipe_incomplete
        const wiped = revokedWipe(row, id, body, at);
        if (wiped) await audit(db, { deviceId: id, action: wiped.incomplete ? 'device.wipe_incomplete' : 'device.wipe', entity: 'device', entityId: id, after: { label: row.label, waiting: wiped.waiting, ...(row.kind === 'phone' ? { kind: 'phone' } : {}) } });
        return { known: true, revoked: true, kiosk: 'locked', serverTime: at.toISOString(), ...(wiped ? { wipeLogged: true } : {}) };
      }
      let report = body;
      let signed = false;
      if (typeof body.payload === 'string' && body.payload.length <= 100_000) {
        const ts = Number(body.ts);
        signed = !!row.native_key && Number.isFinite(ts) && Math.abs(at.getTime() - ts) <= NATIVE_SKEW_MS && verifyNative(row.native_key, nativeText(id, ts, body.payload), body.signature);
        try { report = JSON.parse(body.payload) ?? {}; } catch { report = {}; signed = false; }
      }
      // the app's key is bound to this tablet: only its signed reports count. The app asks the page to bind its key again.
      if (row.native_key && !signed) return { known: true, signed: false, needKey: true, serverTime: at.toISOString() };
      const info = cleanNativeInfo(report.info);
      await db.query('UPDATE devices SET native_info = $2, native_seen_at = $3 WHERE id = $1', [id, JSON.stringify(info), at]);
      const legacy = legacyApp(info);           // round 22: the app before 1.6.0 holds plain registrars only (src/tablet-signin.mjs)
      // round 12: the hash of the release code goes only to a tablet a manager approved, in a report its own app key signed
      // (a registrar who enrolled his own browser must not get it: a 6-8 digit code falls to an offline search)
      // round 22: a phone is never approved as a tablet (it gets no release code, no Wi-Fi networks and no self-update)
      const phone = row.kind === 'phone';
      const approved = signed && !phone && row.registrars_approved && row.registrars_key === row.native_key?.x;
      // round 22 (the user, 23.11): who may hold the personal codes: an approved tablet, or a phone approved after a sign-in that
      // Play Integrity vouched for or a manager marked trusted (src/mesh.mjs). A phone that may not: every account leaves it now.
      const codes = phone ? signed && codesAllowed({ ...row, native_info: info }, at) : approved;
      if (phone && signed && !codes) await dropDeviceLogins(db, id, at);
      // the user (24.11): the session in this phone's WebView (sha256 of its cookie, inside the payload its own key signed) goes by
      // "חזרה למסך הקוד בטלפון" from now on, not by the site's idle hour; only a phone's signed report (src/tablet-signin.mjs)
      const sessionBound = phone && signed && report.session !== undefined ? await bindPhoneSession(db, id, report.session, at) : undefined;
      return { known: true, signed, needKey: !row.native_key, label: row.label, kiosk: kioskState(row, at), releasedUntil: row.kiosk_released_until ?? null,
        // round 22: the Bluetooth mesh: the server's public keys (kid, signKey, encKey) and, for a member, its certificate (src/mesh.mjs)
        mesh: meshForReport({ cipher, row: { ...row, native_info: info }, signed, at }),
        // round 22: for a phone: integrity 'needed' (the server checks Play Integrity and has no good verdict for this key: the
        // phone sends one, POST /api/devices/integrity), 'ok', or 'off' (not configured: only "trusted device" opens the codes);
        // and why the personal codes are open or not
        ...(phone ? { integrity: !playIntegrity ? 'off' : integrityValid(row, at) ? 'ok' : 'needed',
          phone: { codes, trusted: phoneTrusted(row), integrityValid: integrityValid(row, at), integrityAt: row.integrity_at ?? null },
          // 24.11: "חזרה למסך הקוד בטלפון" for the device itself (app 1.7.0: Signin.onStates), for whoever is in through the site;
          // each account of the list carries it as its idleMinutes (loginStates). sessionBound: the session it sent is bound now
          phoneIdleMinutes: await phoneIdleSetting(db), ...(sessionBound !== undefined ? { sessionBound } : {}) } : {}),
        pin: approved ? await getSetting(db, 'kiosk_pin', null) : null, latest: phone ? null : await latestFor(id),
        // round 11: the registrars this tablet holds, still valid or not, and the fingerprint of who should be there (src/tablet-signin.mjs);
        // an approval changes it too, so the tablet asks for the list at once
        logins: await loginStates(db, id, report.logins, at, legacy), registrars: codes ? await registrarsKey(db, legacy) : 'not-approved', serverTime: at.toISOString(),
        // round 16: minutes without a touch before the screen goes off (the setting tablet_screen_off; 0 = Android's own)
        screenOffMinutes: screenOffMinutes(await getSetting(db, 'tablet_screen_off', null)),
        // round 21: the Wi-Fi networks the managed tablets share (src/shared-wifi.mjs): only to an approved tablet, in a signed report
        wifi: approved && wifi ? await wifi.exchange(id, report.wifi, at) : null,
        // round 22 (app 1.6.1): the tablet's log of Wi-Fi passwords shown under "פרטים"; kept in the audit log without any password.
        // wifiRevealsReceived: the ids taken (kept now or before); the tablet deletes an entry only when its id is here
        // only from a managed tablet approved for the registrars (a phone or a browser cannot write reveals in anybody's name)
        ...(approved && info.deviceOwner === true && Array.isArray(report.wifiReveals) ? { wifiRevealsReceived: await keepWifiReveals(id, report.wifiReveals, at) } : {}) };
    },

    // round 21: the shared Wi-Fi networks on the tablets screen (names only, never a password), and their removal.
    // round 22: and the last times a password was shown on a tablet (who, which network, when, on which tablet)
    'GET /api/devices/wifi': async ({ me }) => {
      need(me, 'devices.manage');
      return { networks: wifi ? await wifi.list() : [], reveals: await wifiReveals(db) };
    },
    'POST /api/devices/wifi/delete': async ({ me, body }) => {
      need(me, 'devices.manage');
      if (!wifi) throw fail(503, 'אין מפתח הצפנה בשרת');
      return wifi.remove(me, body?.ssid);
    },

    // סבב 11: קישור מפתח הדיווח של האפליקציה לטאבלט. הדף חותם במפתח המכשיר (שאי אפשר להוציא מהדפדפן) את המפתח הציבורי
    // של האפליקציה. מפתח חדש מחליף את הקודם (האפליקציה הותקנה מחדש).
    // round 22: the phone app (kind 'phone'): binding its key while a user is signed in on the phone approves the phone in the
    // Bluetooth mesh, for that key and that user ("after the first sign-in the phone is approved"). Without a signed-in user the
    // key is bound as before, and the phone is not a member until someone signs in on it.
    'POST /api/devices/native-key': async ({ body, me }) => {
      const at = now();
      const id = String(body.deviceId ?? '').slice(0, 40);
      const ts = Number(body.ts);
      const key = body.key && typeof body.key === 'object' ? { kty: 'EC', crv: 'P-256', x: String(body.key.x ?? ''), y: String(body.key.y ?? '') } : null;
      if (!id || !key || !B64URL_32.test(key.x) || !B64URL_32.test(key.y) || !Number.isFinite(ts) || Math.abs(at.getTime() - ts) > 10 * 60_000) throw fail(400, 'בקשה לא תקינה');
      try { createPublicKey({ key, format: 'jwk' }); } catch { throw fail(400, 'מפתח לא תקין'); }
      const row = (await db.query('SELECT id, public_key, revoked_at, native_key, enrolled_by, kind, mesh_user_id, mesh_key FROM devices WHERE id = $1', [id])).rows[0];
      if (!row || row.revoked_at) throw fail(403, 'הטאבלט לא רשום או שבוטל');
      if (!(await verifyText(row.public_key, nativeKeyText(id, ts, key), body.signature))) throw fail(403, 'חתימה שגויה');
      // only a device enrolled as a phone (POST /api/devices/enroll, kind 'phone'): binding never turns a tablet or a browser
      // into a phone; and a phone is approved only while self-enrollment is on (as its enrollment)
      const phone = body.kind === 'phone' && row.kind === 'phone';
      const open = phone && !(await disabledFeatures(db)).includes('self_enroll');
      // the phone belongs to the signed-in user: the session is bound to it, or he enrolled it
      const owner = open && me && (me.session?.device_id === id || row.enrolled_by === me.id) ? me : null;
      const same = row.native_key?.x === key.x && row.native_key?.y === key.y;
      const approve = !!owner && !(row.mesh_key === key.x && row.mesh_user_id === owner.id);
      if (same && !approve) return { bound: true, changed: false, ...(phone ? { mesh: row.mesh_key === key.x } : {}) };
      if (!same) await db.query('UPDATE devices SET native_key = $2, native_key_at = $3 WHERE id = $1', [id, JSON.stringify(key), at]);
      if (approve) await db.query('UPDATE devices SET mesh_user_id = $2, mesh_key = $3, mesh_approved_at = $4 WHERE id = $1', [id, owner.id, key.x, at]);
      if (!same) await audit(db, { deviceId: id, action: 'device.native_key', entity: 'device', entityId: id, after: { replaced: !!row.native_key, ...(phone ? { kind: 'phone' } : {}) } });
      if (approve) await audit(db, { userId: owner.id, deviceId: id, action: 'device.mesh_approved', entity: 'device', entityId: id, after: { kind: 'phone' } });
      return { bound: true, changed: !same, ...(phone ? { mesh: approve || row.mesh_key === key.x } : {}) };
    },

    // round 22 (the user, 23.11): Play Integrity for a phone of the Play app. Body: { deviceId, ts, nonce, token, signature }:
    // nonce = integrityNonce(deviceId, ts), the token requested with it, and the request signed with the local key over
    // integrityText(deviceId, ts, nonce) (SHA256withECDSA, DER, base64). Google decodes the token; the verdict is kept for the
    // device and its key. A good verdict (MEETS_DEVICE_INTEGRITY, the app recognized by Play, this nonce, a fresh time) opens the
    // personal codes on the phone for INTEGRITY_DAYS. Without the server's settings (PLAY_INTEGRITY_SERVICE_ACCOUNT) only a
    // manager's "trusted device" mark opens them.
    'POST /api/devices/integrity': async ({ body, ip }) => {
      // not configured: a known state (the report says integrity: 'off'), not a server fault
      if (!playIntegrity) throw Object.assign(fail(409, 'אימות Play Integrity לא הוגדר בשרת'), { code: 'E_INTEGRITY_OFF' });
      // limits of its own (not the sign-in throttle): by IP before the request is verified, by the phone after
      const byIp = limits.rate(`integrity-ip:${ip}`, RATES.integrityIp);
      if (!byIp.ok) throw tooMany(byIp.retryAfter);
      const at = now();
      const id = String(body.deviceId ?? '').slice(0, 40);
      const ts = Number(body.ts);
      const token = typeof body.token === 'string' && body.token.length <= 20_000 ? body.token : null;
      const nonce = typeof body.nonce === 'string' ? body.nonce : '';
      if (!id || !token || !Number.isFinite(ts) || Math.abs(at.getTime() - ts) > INTEGRITY_SKEW_MS || nonce !== integrityNonce(id, ts)) throw fail(400, 'בקשה לא תקינה');
      const row = (await db.query('SELECT id, label, revoked_at, native_key, kind, integrity_ok FROM devices WHERE id = $1', [id])).rows[0];
      if (!row || row.revoked_at || row.kind !== 'phone' || !row.native_key?.x) throw fail(403, 'הטלפון לא רשום, בוטל, או שעוד לא נקשר בו מפתח');
      if (!verifyNative(row.native_key, integrityText(id, ts, nonce), body.signature)) throw fail(403, 'חתימה שגויה');
      const byDevice = limits.rate(`integrity-dev:${id}`, RATES.integrityDevice);
      if (!byDevice.ok) throw tooMany(byDevice.retryAfter);
      let payload;
      try { payload = await playIntegrity.decode(token); } catch (error) {
        throw Object.assign(fail(502, 'Google לא אישר את בדיקת Play Integrity כרגע. ננסה שוב מאוחר יותר.'), { code: 'E_INTEGRITY_GOOGLE', cause: error });
      }
      const req = payload?.requestDetails ?? {};
      const device = Array.isArray(payload?.deviceIntegrity?.deviceRecognitionVerdict) ? payload.deviceIntegrity.deviceRecognitionVerdict.map(String).slice(0, 10) : [];
      const app = String(payload?.appIntegrity?.appRecognitionVerdict ?? 'UNEVALUATED').slice(0, 40);
      const problems = [];
      if (req.requestPackageName !== playIntegrity.packageName) problems.push('package');
      if (req.nonce !== nonce && req.requestHash !== nonce) problems.push('nonce');
      if (!Number.isFinite(Number(req.timestampMillis)) || Math.abs(Number(req.timestampMillis) - at.getTime()) > INTEGRITY_SKEW_MS) problems.push('stale');
      if (!device.includes('MEETS_DEVICE_INTEGRITY')) problems.push('device');
      if (app !== 'PLAY_RECOGNIZED') problems.push('app');
      const ok = !problems.length;
      const verdict = { device, app, licensing: payload?.accountDetails?.appLicensingVerdict ? String(payload.accountDetails.appLicensingVerdict).slice(0, 40) : null, problems };
      await db.query('UPDATE devices SET integrity_ok = $2, integrity_at = $3, integrity_key = $4, integrity_verdict = $5 WHERE id = $1', [id, ok, at, row.native_key.x, JSON.stringify(verdict)]);
      if (ok !== row.integrity_ok) await audit(db, { deviceId: id, action: ok ? 'device.integrity_ok' : 'device.integrity_failed', entity: 'device', entityId: id, after: { label: row.label, ...verdict } });
      return { ok, verdict, validUntil: ok ? new Date(at.getTime() + INTEGRITY_DAYS * 86_400_000).toISOString() : null };
    },

    // שחרור הנעילה לזמן מוגבל (minutes > 0), או נעילה מחדש מיד (minutes = 0)
    'POST /api/devices/kiosk': async ({ me, body }) => {
      need(me, 'devices.manage');
      const id = String(body.deviceId ?? '');
      const row = (await db.query('SELECT id, label, revoked_at FROM devices WHERE id = $1', [id])).rows[0];
      if (!row) throw fail(404, 'המכשיר לא נמצא');
      if (row.revoked_at) throw fail(400, 'המכשיר בוטל');
      const minutes = Math.round(Number(body.minutes));
      if (!Number.isFinite(minutes) || minutes < 0) throw fail(400, 'משך לא תקין');
      const until = minutes ? new Date(now().getTime() + Math.min(minutes, MAX_RELEASE_MINUTES) * 60_000) : null;
      await db.query('UPDATE devices SET kiosk_released_until = $2, kiosk_changed_by = $3 WHERE id = $1', [id, until, me.id]);
      await audit(db, { userId: me.id, action: until ? 'device.kiosk_release' : 'device.kiosk_lock', entity: 'device', entityId: id, after: { label: row.label, until } });
      return { kiosk: until ? 'released' : 'locked', releasedUntil: until };
    },

    // קוד השחרור המקומי: 6 עד 8 ספרות. נשמר רק כגיבוב, והטאבלטים מקבלים את הגיבוב כדי לבדוק אותו גם בלי חיבור.
    'POST /api/devices/kiosk-pin': async ({ me, body }) => {
      need(me, 'devices.manage');
      const pin = body.pin == null ? '' : String(body.pin).trim();
      if (!pin) {
        await db.query("DELETE FROM settings WHERE key = 'kiosk_pin'");
        await audit(db, { userId: me.id, action: 'device.kiosk_pin', entity: 'settings', entityId: 'kiosk_pin', after: { set: false } });
        return { pinSet: false };
      }
      if (!/^\d{6,8}$/.test(pin)) throw fail(400, 'קוד השחרור צריך להיות 6 עד 8 ספרות');
      const salt = randomBytes(16).toString('hex');
      const value = { salt, iterations: PIN_ITERATIONS, hash: hashPin(pin, salt) };
      await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['kiosk_pin', JSON.stringify(value)]);
      await audit(db, { userId: me.id, action: 'device.kiosk_pin', entity: 'settings', entityId: 'kiosk_pin', after: { set: true } });
      return { pinSet: true };
    },

    // למסך הטאבלטים: קוד שחרור, הגרסה שכל הטאבלטים מקבלים, הגרסאות שהועלו, וקוד ה־QR
    'GET /api/devices/android': async ({ me }) => {
      need(me, 'devices.manage');
      const file = await fileRelease();
      const latest = await latestFor(null);
      return { pinSet: !!(await getSetting(db, 'kiosk_pin', null)),
        release: latest && { versionName: latest.versionName, versionCode: latest.versionCode, apkSha256: latest.apkSha256 },
        file: file && { versionName: file.versionName, versionCode: file.versionCode, builtAt: file.builtAt ?? null },
        releases: await releaseList(), apk: !!latest, qr: !!(await readDist('provision-qr.png')) };
    },

    // גרסה חדשה: מנהל מעלה קובץ APK. dryRun: רק בודקים ומחזירים מה יש בקובץ (לתצוגה לפני הפרסום).
    // target: ריק = כל הטאבלטים; רשימת מזהי מכשירים = רק להם (ניסיון), ואחר כך "הפצה לכולם".
    'POST /api/devices/android/releases': async ({ me, body }) => {
      need(me, 'devices.manage');
      const m = /^(?:data:[a-z0-9.+/-]*;base64,)?([A-Za-z0-9+/=\s]+)$/i.exec(String(body.dataUrl ?? body.base64 ?? ''));
      if (!m) throw fail(400, 'לא צורף קובץ');
      const raw = Buffer.from(m[1], 'base64');
      if (!raw.length) throw fail(400, 'לא צורף קובץ');
      if (raw.length > MAX_APK_BYTES) throw fail(413, 'הקובץ גדול מדי (עד 16MB)');
      const info = apkInfo(raw);
      if (info.packageName !== APP_PACKAGE) throw fail(400, info.packageName === `${APP_PACKAGE}.debug`
        ? 'זו גרסת בדיקה (debug). צריך את גרסת ה־release החתומה (app-tablet-release.apk).'
        : info.packageName === PHONE_PACKAGE ? 'זו גרסת הטלפון (Google Play). לטאבלטים מעלים את app-tablet-release.apk.' : `זו לא אפליקציית הרישום (${info.packageName})`);
      const cert = await expectedCert();
      if (cert && cert !== info.certSha256) throw fail(400, 'הקובץ חתום במפתח אחר. הטאבלטים יסרבו להתקין אותו: צריך לחתום במפתח החתימה של ההתקנה.');
      const top = Math.max((await fileRelease())?.versionCode ?? 0,
        Number((await db.query('SELECT max(version_code) AS v FROM android_releases')).rows[0]?.v ?? 0));
      if (info.versionCode <= top) throw fail(400, `מספר הגרסה (versionCode ${info.versionCode}) צריך להיות גבוה מהגרסה האחרונה (${top}). בונים עם ‎-PversionCode=${top + 1}.`);
      const target = body.target == null ? null : await knownDevices(body.target);
      const notes = String(body.notes ?? '').trim().slice(0, 1000) || null;
      const summary = { versionCode: info.versionCode, versionName: info.versionName, sizeBytes: info.sizeBytes, apkSha256: info.apkSha256, previous: top || null };
      if (body.dryRun) return { ok: true, dryRun: true, ...summary };
      await db.tx(async q => {
        await q.query(`INSERT INTO android_releases (version_code, version_name, apk, apk_sha256, size_bytes, cert_sha256, notes, target_devices, uploaded_by, uploaded_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [info.versionCode, info.versionName, raw, info.apkSha256, info.sizeBytes, info.certSha256, notes, target, me.id, now()]);
        await audit(q, { userId: me.id, action: 'android.release_upload', entity: 'android_release', entityId: String(info.versionCode),
          after: { versionName: info.versionName, sizeBytes: info.sizeBytes, apkSha256: info.apkSha256, target: target ? target.length : 'all' } });
      });
      return { ok: true, ...summary, target };
    },

    // שינוי בהפצה של גרסה שהועלתה: all = לכל הטאבלטים · target = רק לאלה · withdraw = עצירה · resume = חידוש
    'POST /api/devices/android/release-state': async ({ me, body }) => {
      need(me, 'devices.manage');
      const code = Number(body.versionCode);
      const row = Number.isInteger(code) ? (await db.query('SELECT version_code, version_name, target_devices, withdrawn_at FROM android_releases WHERE version_code = $1', [code])).rows[0] : null;
      if (!row) throw fail(404, 'הגרסה לא נמצאה');
      const action = String(body.action ?? '');
      let set;
      if (action === 'all') set = { target: null, withdrawn: null };
      else if (action === 'target') set = { target: await knownDevices(body.devices), withdrawn: row.withdrawn_at };
      else if (action === 'withdraw') set = { target: row.target_devices, withdrawn: now() };
      else if (action === 'resume') set = { target: row.target_devices, withdrawn: null };
      else throw fail(400, 'פעולה לא מוכרת');
      await db.query('UPDATE android_releases SET target_devices = $2, withdrawn_at = $3, changed_by = $4, changed_at = $5 WHERE version_code = $1',
        [code, set.target, set.withdrawn, me.id, now()]);
      if (set.withdrawn) apkCache = null;
      await audit(db, { userId: me.id, action: `android.release_${action}`, entity: 'android_release', entityId: String(code),
        after: { versionName: row.version_name, target: set.target ? set.target.length : 'all', withdrawn: !!set.withdrawn } });
      return { ok: true, versionCode: code, targetDevices: set.target, withdrawnAt: set.withdrawn };
    },

    // קובץ ההתקנה: פתוח לכולם (אשף ההתקנה של טאבלט חדש מוריד אותו לפני שיש בו משתמש, והטאבלטים מורידים עדכון בלי עוגיה).
    // ?v=N: גרסה מסוימת (כך מוריד טאבלט עדכון). בלי v: הגרסה האחרונה שמיועדת לכל הטאבלטים.
    'GET /android/rishum.apk': async ({ url }) => {
      const asked = Number(url?.searchParams.get('v'));
      const file = await fileRelease();
      let code = Number.isInteger(asked) && asked > 0 ? asked : (await latestFor(null))?.versionCode;
      if (!code) throw fail(404, 'קובץ ההתקנה עוד לא פורסם');
      const raw = file?.versionCode === code ? await readDist('rishum.apk') : await apkBytes(code);
      if (!raw) throw fail(404, 'הגרסה הזו לא נמצאה');
      return { raw, type: 'application/vnd.android.package-archive', filename: 'rishum.apk', cache: asked ? 'public, max-age=86400, immutable' : 'public, max-age=60' };
    },
    // round 22: Digital Asset Links: the phone app may use the site's passkeys (src/app-signing.mjs). Public, as Google reads it.
    'GET /.well-known/assetlinks.json': async () => assetLinks(),
    // round 16: the setup tool for Windows (a .cmd that runs a PowerShell window: install, device owner, name, install code), for managers
    'GET /android/tablet-setup.zip': async ({ me }) => {
      need(me, 'devices.manage');
      const raw = await readDist('tablet-setup.zip');
      if (!raw) throw fail(404, 'כלי ההתקנה לא נמצא');
      return { raw, type: 'application/zip', filename: 'הכנת-טאבלט.zip', cache: 'private, max-age=300' };
    },
    'GET /android/provision-qr.png': async ({ me }) => {
      need(me, 'devices.manage');
      const raw = await readDist('provision-qr.png');
      if (!raw) throw fail(404, 'קוד ה־QR עוד לא נוצר');
      return { raw, type: 'image/png', inline: true, cache: 'private, max-age=300' };
    },
  };
}
