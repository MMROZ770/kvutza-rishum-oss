// Round 22: the Bluetooth mesh, the server side (docs/mesh-protocol.md, docs/plans/phone-and-mesh.md).
// Devices that are members of the mesh carry each other's marks, encrypted to the server, until one of them reaches the
// internet and delivers them here (POST /api/mesh/relay). Every item gets a receipt signed by the server; a device deletes
// an item only after it checked that signature. Members: a managed tablet approved for the registrars (its app key bound),
// or a phone whose app key was bound while a user was signed in on it. A phone nobody signed in to may only carry items
// members signed to the server (POST /api/mesh/carry); it learns when to search from GET /api/mesh/keys (the search windows).
import { recordFault } from './faults.mjs';
import { verifyEventSignature } from './security.mjs';
import { ingestEvents } from './marks.mjs';
import { cacheFor } from './cache.mjs';
import { RULES, RATES, onceEvery, createThrottle, waitText } from './throttle.mjs';
import { localDate, zonedTime, slotsBetween, addDays } from './schedule.mjs';
import { serverMeshKeys, relayText, carryText, carryId, verifyDeviceSig, openItem, itemHash, makeReceipt, makeCert, markTime } from './mesh-crypto.mjs';

export const MESH_CERT_DAYS = 7;
const RELAY_SKEW_MS = 24 * 60 * 60_000;          // as the app's reports: a wrong clock must not cut a device off
const MAX_ITEMS = 500;
// the carry: a smaller envelope (a phone nobody signed in to sends often, and every request counts)
const MAX_CARRY_ITEMS = 100;
const MAX_CARRY_PAYLOAD = 400_000;
const KEY_COORD = /^[A-Za-z0-9_-]{43}$/;             // a P-256 coordinate: 32 bytes, base64url
const UUID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const B64URL = /^[A-Za-z0-9_-]{1,40000}$/;
const DER_B64 = /^[A-Za-z0-9+/]{80,100}={0,2}$/;      // an ECDSA P-256 DER signature is 70-72 bytes
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (status, message, code, extra) => Object.assign(new Error(message), { status, ...(code ? { code } : {}), ...(extra ? { extra } : {}) });

export const deviceKind = d => (d?.kind === 'phone' ? 'phone' : 'tablet');

/** is this device row a member of the mesh now (see MEMBER_SQL for the same rule in SQL) */
export function meshMember(d) {
  if (!d || d.revoked_at || !d.native_key?.x) return false;
  if (d.kind === 'phone') return !!d.mesh_approved_at && d.mesh_key === d.native_key.x && d.mesh_user_active === true;
  return d.native_info?.deviceOwner === true && !!d.registrars_approved && d.registrars_key === d.native_key.x;
}
/** the same rule in SQL, for a query over devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id */
export const MEMBER_SQL = `(d.revoked_at IS NULL AND d.native_key IS NOT NULL AND CASE WHEN d.kind = 'phone'
  THEN d.mesh_approved_at IS NOT NULL AND d.mesh_key = d.native_key->>'x' AND COALESCE(mu.is_active AND mu.deleted_at IS NULL, false)
  ELSE COALESCE(d.native_info->>'deviceOwner', '') = 'true' AND d.registrars_approved AND d.registrars_key = d.native_key->>'x' END)`;

/**
 * The columns of a device row that the membership and personal-code rules need, for a query over
 * devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id
 */
export const RULE_COLS = `d.native_key, d.native_info, d.registrars_approved, d.registrars_key, d.kind, d.mesh_key, d.mesh_approved_at, d.mesh_user_id,
  COALESCE(mu.is_active AND mu.deleted_at IS NULL, false) AS mesh_user_active, d.trusted_key, d.integrity_ok, d.integrity_at, d.integrity_key`;

/** devices by id, with what the membership rule needs */
export async function loadMeshDevices(db, ids) {
  const list = [...new Set(ids.filter(id => typeof id === 'string' && ID.test(id)))];
  if (!list.length) return new Map();
  const rows = (await db.query(`SELECT d.id, d.label, d.revoked_at, d.public_key, ${RULE_COLS}
    FROM devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id WHERE d.id = ANY($1)`, [list])).rows;
  return new Map(rows.map(r => [r.id, r]));
}

// ===== the personal codes on a phone (round 22, the user's decision of 23.11) =====
/** a Play Integrity verdict counts this long; the phone asks again every day it is online */
export const INTEGRITY_DAYS = 7;
/** Play Integrity vouched for this phone lately, for the key it has now */
export const integrityValid = (d, at = new Date()) => d?.integrity_ok === true && !!d.integrity_key && d.integrity_key === d.native_key?.x
  && !!d.integrity_at && at.getTime() - new Date(d.integrity_at).getTime() < INTEGRITY_DAYS * 86_400_000;
/** a devices manager marked this phone trusted, for the key it has now */
export const phoneTrusted = d => !!d?.trusted_key && d.trusted_key === d.native_key?.x;
/**
 * May this device hold the personal codes (POST /api/tablet/provision, the registrars in its report)?
 * A tablet: managed, approved for the registrars for its current key (as before). A phone: a member of the mesh (approved
 * after a sign-in on it), and Play Integrity vouched for it or a devices manager marked it trusted.
 */
export function codesAllowed(d, at = new Date()) {
  if (!d || d.revoked_at || !d.native_key?.x) return false;
  if (d.kind === 'phone') return meshMember(d) && (phoneTrusted(d) || integrityValid(d, at));
  return d.native_info?.deviceOwner === true && !!d.registrars_approved && d.registrars_key === d.native_key.x;
}

/**
 * What a signed report from the app gets back about the mesh: the server's public keys and their kid, and, for a member,
 * a fresh membership certificate. null when the report is not signed or the server has no keys.
 */
export function meshForReport({ cipher, row, signed, at }) {
  const keys = serverMeshKeys(cipher);
  if (!keys || !signed) return null;
  const member = meshMember(row);
  return { ...keys.publicInfo, member, certDays: MESH_CERT_DAYS,
    cert: member ? makeCert(keys, { deviceId: row.id, kind: deviceKind(row), key: row.native_key }, at, MESH_CERT_DAYS) : null };
}

/** today's mesh counts per device: items it delivered for others, and its own items another device delivered */
export async function meshStats(db, ids, at = new Date()) {
  const list = [...new Set(ids)];
  const out = new Map(list.map(id => [id, { relayedToday: 0, viaOthersToday: 0 }]));
  if (!list.length) return out;
  const since = zonedTime(localDate(at), '00:00');
  for (const r of (await db.query(`SELECT via_device_id AS id, count(*)::int AS n FROM attendance_events
      WHERE via_device_id = ANY($1) AND received_at >= $2 GROUP BY via_device_id`, [list, since])).rows) out.get(r.id).relayedToday = r.n;
  for (const r of (await db.query(`SELECT device_id AS id, count(*)::int AS n FROM attendance_events
      WHERE device_id = ANY($1) AND via_device_id IS NOT NULL AND received_at >= $2 GROUP BY device_id`, [list, since])).rows) out.get(r.id).viaOthersToday = r.n;
  return out;
}

/**
 * The columns the tablets screen, tablets_status (MCP) and tablets_overview (the assistant) show about the mesh and the
 * personal codes on phones, for a query over devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id. No key leaves here.
 */
export const LIST_COLS = `d.kind, ${MEMBER_SQL} AS mesh_member, mu.display_name AS mesh_user_name,
  (d.trusted_key IS NOT NULL AND d.trusted_key = d.native_key->>'x') AS phone_trusted, d.trusted_at,
  d.integrity_ok, d.integrity_at, (d.integrity_key IS NOT NULL AND d.integrity_key = d.native_key->>'x') AS integrity_same_key, d.integrity_verdict`;

/**
 * Rows of LIST_COLS (and id, label, revoked_at, native_info, registrars_approved, native_key_bound) get: kind, mesh_peers (the
 * labels of the members it saw), relayed_today (by the server's count), via_others_today, integrity_valid and codes_allowed.
 */
export async function withMeshFields(db, rows, at = new Date()) {
  const stats = await meshStats(db, rows.map(r => r.id), at);
  const labels = new Map(rows.map(r => [r.id, r.label]));
  const unknown = [...new Set(rows.flatMap(r => (Array.isArray(r.native_info?.meshPeers) ? r.native_info.meshPeers : [])).filter(id => !labels.has(id)))];
  if (unknown.length) for (const r of (await db.query('SELECT id, label FROM devices WHERE id = ANY($1)', [unknown])).rows) labels.set(r.id, r.label);
  return rows.map(r => {
    const integrity = r.integrity_ok === true && !!r.integrity_same_key && !!r.integrity_at && at.getTime() - new Date(r.integrity_at).getTime() < INTEGRITY_DAYS * 86_400_000;
    const phone = r.kind === 'phone';
    return { ...r, kind: deviceKind(r), mesh_member: !!r.mesh_member, phone_trusted: !!r.phone_trusted, integrity_valid: integrity,
      // the same rule as codesAllowed: a phone that is a member, trusted or vouched for; a tablet approved for the registrars (a member)
      codes_allowed: !r.revoked_at && (phone ? !!r.mesh_member && (!!r.phone_trusted || integrity) : !!r.mesh_member),
      mesh_peers: (Array.isArray(r.native_info?.meshPeers) ? r.native_info.meshPeers : []).map(id => labels.get(id) ?? id),
      relayed_today: stats.get(r.id)?.relayedToday ?? 0, via_others_today: stats.get(r.id)?.viaOthersToday ?? 0 };
  });
}

// ===== a phone nobody signed in to (the carry) =====
/** how the marks log and the student's card name such a phone, where a device's label would be */
export const CARRY_LABEL = 'טלפון שלא נכנסו בו';
/** an attendance_events.via_device_id written by POST /api/mesh/carry (carryId in src/mesh-crypto.mjs) */
export const isCarryId = id => typeof id === 'string' && /^c-[A-Za-z0-9_-]{12}$/.test(id);
/** the name of the device that delivered a mark: its label; a phone nobody signed in to; or the id itself */
export const viaName = (viaId, label) => label ?? (isCarryId(viaId) ? CARRY_LABEL : viaId ?? null);

// ===== the search windows (when the phones look for each other over Bluetooth) =====
export const SEARCH_BEFORE_MIN = 15;
export const SEARCH_AFTER_MIN = 60;
export const SEARCH_DAYS = 7;

/**
 * From 15 minutes before each seder until an hour after it, by the schedule (src/schedule.mjs: a seder cancelled for the whole
 * yeshiva is not there, a vacation day has none, an added seder or a changed time is), merged where they touch, for the next 7
 * days. Only times: no seder, no name. Windows that ended are left out; the one going on now is the first.
 */
export function searchWindows(config, at = new Date(), { days = SEARCH_DAYS, before = SEARCH_BEFORE_MIN, after = SEARCH_AFTER_MIN } = {}) {
  const now = at.getTime();
  const until = now + days * 86_400_000;
  // from yesterday: a window of last night's seder may still be open after midnight
  const spans = slotsBetween(config, addDays(localDate(at), -1), localDate(new Date(until)))
    .filter(s => !s.allCancelled)
    .map(s => [s.startsAt.getTime() - before * 60_000, Math.max(s.endsAt.getTime(), s.startsAt.getTime()) + after * 60_000])
    .filter(([from, to]) => to > now && from < until)
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [from, to] of spans) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return { windows: merged.map(([from, to]) => ({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })), windowsUntil: new Date(until).toISOString() };
}

/** how long one computation of the windows is reused (the route is public: computing them costs tens of milliseconds) */
export const SEARCH_MEMO_MS = 60_000;
const searchMemo = new WeakMap();      // db -> { config, at, value }
/**
 * The search windows now, from the schedule in the server's cache. Kept for the schedule it was computed from (the cache gives
 * a new config object whenever the schedule, or anything in its tables, changed) and for a minute at most: a change shows at
 * once, and a flood of requests costs a lookup each. null when the schedule cannot be read.
 */
export async function searchWindowsFor(db, at = new Date()) {
  try {
    const { config } = await cacheFor(db).base();
    const memo = searchMemo.get(db);
    const age = memo ? at.getTime() - memo.at : -1;
    if (memo && memo.config === config && age >= 0 && age < SEARCH_MEMO_MS) return memo.value;
    const value = searchWindows(config, at);
    searchMemo.set(db, { config, at: at.getTime(), value });
    return value;
  } catch (error) {
    console.error('mesh search windows', error.message);
    return { windows: null, windowsUntil: null };
  }
}

/** the outer fields of an item, checked; null when it cannot even be named */
function cleanItem(item) {
  if (!item || typeof item !== 'object') return null;
  const ok = UUID.test(String(item.id ?? '')) && ID.test(String(item.deviceId ?? '')) && typeof item.kid === 'string' && item.kid.length <= 40
    && typeof item.at === 'string' && item.at.length <= 40 && B64URL.test(String(item.epk?.x ?? '')) && B64URL.test(String(item.epk?.y ?? ''))
    && B64URL.test(String(item.iv ?? '')) && B64URL.test(String(item.ct ?? ''));
  return ok ? { v: 1, kid: item.kid, id: item.id, deviceId: item.deviceId, at: item.at, epk: { x: item.epk.x, y: item.epk.y }, iv: item.iv, ct: item.ct } : null;
}

const PERMANENT = new Set(['malformed', 'session-not-valid-at-mark-time', 'session-not-bound-to-device', 'unknown-user-or-student', 'no-such-seder-that-day',
  'student-out-of-scope', 'outside-registration-window', 'clock-ahead', 'before-device-enrolled', 'arrived-after-device-synced']);

/**
 * Items another device carried, delivered: nothing is written until every item was opened and every device that signed one is
 * known to be a member (else 403 E_MESH_ORIGIN, the body lists what to drop); each item's original signature is checked; then
 * the same path as POST /api/marks, taken late by the signed time. A signed receipt for every item it can name.
 * via: who delivered them (a relay's device id, or carryId for a phone nobody signed in to). onRefused / onBadSignature: how
 * the faults list hears of it (the relay and the carry differ: anyone can send a carry, so its faults are bounded).
 */
async function deliver(db, keys, raw, at, { via, onRefused, onBadSignature }) {
  const items = raw.map(cleanItem);
  const origins = await loadMeshDevices(db, items.filter(Boolean).map(i => i.deviceId));
  const refused = [];
  for (const item of items) {
    if (!item) continue;
    const o = origins.get(item.deviceId);
    if (!meshMember(o)) refused.push({ id: item.id, deviceId: item.deviceId, reason: !o ? 'unknown-device' : o.revoked_at ? 'device-revoked' : 'device-not-approved' });
  }
  if (refused.length) {
    await onRefused(refused);
    throw fail(403, 'אחד המכשירים שרשמו אינו מאושר ברשת. שום פריט לא התקבל.', 'E_MESH_ORIGIN', { refused });
  }
  const receipts = [];
  const copy = (item, reason) => receipts.push(makeReceipt(keys, { id: item.id, deviceId: item.deviceId, result: 'rejected', reason, h: itemHash(item) }, at));
  const opened = [];
  for (const item of items) {
    if (!item) continue;
    let event;
    try { event = openItem(keys, item); } catch { copy(item, 'undecryptable'); continue; }
    if (!event || typeof event !== 'object' || event.id !== item.id || event.deviceId !== item.deviceId || markTime(event) !== item.at) { copy(item, 'mismatch'); continue; }
    opened.push({ item, event });
  }
  // already here: the stored outcome (a different device under the same id is not the same mark)
  const stored = new Map(opened.length ? (await db.query('SELECT id::text AS id, device_id, outcome, outcome_reason FROM attendance_events WHERE id = ANY($1::uuid[])',
    [opened.map(o => o.item.id)])).rows.map(r => [r.id, r]) : []);
  const fresh = [];
  for (const o of opened) {
    const s = stored.get(o.item.id.toLowerCase());
    if (s) {
      if (s.device_id !== o.item.deviceId) copy(o.item, 'id-conflict');
      else receipts.push(makeReceipt(keys, { id: o.item.id, deviceId: o.item.deviceId, result: s.outcome === 'applied' ? 'duplicate' : 'rejected', reason: s.outcome === 'applied' ? null : s.outcome_reason }, at));
      continue;
    }
    if (!(await verifyEventSignature(origins.get(o.item.deviceId).public_key, o.event))) {
      await onBadSignature(o.item);
      copy(o.item, 'bad-signature');
      continue;
    }
    fresh.push(o);
  }

  // the same path as POST /api/marks, taken late by the signed time
  const results = fresh.length ? await ingestEvents(db, fresh.map(o => o.event), at, { mesh: { relayId: via } }) : [];
  fresh.forEach((o, i) => {
    const r = results[i];
    if (r.result === 'applied') receipts.push(makeReceipt(keys, { id: o.item.id, deviceId: o.item.deviceId, result: 'accepted' }, at));
    else if (r.result === 'duplicate') receipts.push(makeReceipt(keys, { id: o.item.id, deviceId: o.item.deviceId, result: 'duplicate' }, at));
    else if (PERMANENT.has(r.reason)) receipts.push(makeReceipt(keys, { id: o.item.id, deviceId: o.item.deviceId, result: 'rejected', reason: r.reason }, at));
    else if (r.reason !== 'server-error') copy(o.item, r.reason);
    // server-error: no receipt, the item is sent again later
  });
  const count = k => receipts.filter(r => r.result === k).length;
  return { serverTime: at.toISOString(), kid: keys.kid, receipts, counts: { accepted: count('accepted'), duplicate: count('duplicate'), rejected: count('rejected'), skipped: items.filter(i => !i).length } };
}

/**
 * The mesh's own limits, apart from the sign-in throttle (src/throttle.mjs keeps its keys in maps it may clear when they
 * grow): nothing a stranger sends here can touch a sign-in block or a personal-code block.
 * - The relay, before the envelope is verified: by IP only (a bad format, an unknown device, a bad signature count as failures
 *   there). After: by the verified device (requests a minute).
 * - The carry (no device row): every request by IP (a ceiling), its failures by IP under a key of its own (a flood of forged
 *   carries never blocks the members' relay from the same address), and by the phone's key once its signature checked out.
 */
export const meshLimits = capacity => createThrottle({ capacity });
const tooMany = retryAfter => Object.assign(new Error(`יותר מדי בקשות. אפשר לנסות שוב ${waitText(retryAfter)}.`), { status: 429, retryAfter, code: 'E_MESH_RATE' });

/** limits: the mesh's own throttle (createApp makes it with meshLimits, never the sign-in one) */
export function meshRoutes({ db, now = () => new Date(), cipher, limits = meshLimits() }) {
  const ipGate = ip => { const c = limits.check(`ip:${ip}`); if (!c.ok) throw tooMany(c.retryAfter); };
  const ipFailed = ip => limits.fail(`ip:${ip}`, RULES.meshForged);
  const carryGate = ip => {
    const c = limits.check(`cip:${ip}`);
    if (!c.ok) throw tooMany(c.retryAfter);
    const r = limits.rate(`cip:${ip}`, RATES.meshCarryIp);
    if (!r.ok) throw tooMany(r.retryAfter);
  };
  const carryFailed = ip => limits.fail(`cip:${ip}`, RULES.meshForged);
  return {
    // The server's public mesh keys (the page encrypts items with encKey and checks receipts with signKey), and the search
    // windows: when the phones look for each other over Bluetooth, by the schedule, without names. Public: a phone nobody signed
    // in to gets them too (the user's decision of 24.11).
    'GET /api/mesh/keys': async ({ ip }) => {
      const keys = serverMeshKeys(cipher);
      if (!keys) throw fail(503, 'אין מפתחות רשת בשרת', 'E_MESH_KEYS');
      // public: a generous ceiling by IP (every phone and tablet in the yeshiva leaves from one address)
      const r = limits.rate(`kip:${ip}`, RATES.meshKeysIp);
      if (!r.ok) throw tooMany(r.retryAfter);
      return { ...keys.publicInfo, ...(await searchWindowsFor(db, now())) };
    },

    // A member that reached the internet delivers what it carries: { deviceId, ts, payload: "<JSON text: { items }>", signature }
    // (its local key, as the app's reports). Every item is opened, its original signature checked, and the device that signed
    // it must be a member; then the same path as POST /api/marks. A relay or an originator that is not a member: 403, nothing
    // goes in (the body lists the items to drop, so the relay can send the rest again).
    'POST /api/mesh/relay': async ({ body, ip }) => {
      const keys = serverMeshKeys(cipher);
      if (!keys) throw fail(503, 'אין מפתחות רשת בשרת', 'E_MESH_KEYS');
      const at = now();
      ipGate(ip);
      // a body that is not an object (null, an array, a number): a bad request, not a server fault
      if (!isObject(body)) { ipFailed(ip); throw fail(400, 'בקשה לא תקינה', 'E_MESH_BAD'); }
      const relayId = String(body.deviceId ?? '');
      const ts = Number(body.ts);
      // the format first, without the database: an id, a payload, a fresh time and a DER signature
      if (!ID.test(relayId) || typeof body.payload !== 'string' || body.payload.length > 1_900_000 || !Number.isFinite(ts)
          || typeof body.signature !== 'string' || !DER_B64.test(body.signature)) {
        ipFailed(ip);
        throw fail(400, 'בקשה לא תקינה', 'E_MESH_BAD');
      }
      if (Math.abs(at.getTime() - ts) > RELAY_SKEW_MS) { ipFailed(ip); throw fail(403, 'בקשה ישנה (שעון המכשיר?)', 'E_MESH_SIGNATURE'); }
      const relay = (await loadMeshDevices(db, [relayId])).get(relayId);
      if (!relay?.native_key?.x || !verifyDeviceSig(relay.native_key, relayText(relayId, ts, body.payload), body.signature)) {
        ipFailed(ip);
        throw fail(403, relay ? 'חתימה שגויה' : 'המכשיר אינו רשום', 'E_MESH_SIGNATURE');
      }
      if (!meshMember(relay)) throw fail(403, 'המכשיר המעביר אינו מאושר ברשת', 'E_MESH_RELAY');
      // a verified member: its own rate (every tablet in the yeshiva leaves from one IP)
      const rate = limits.rate(`dev:${relayId}`, RATES.meshRelay);
      if (!rate.ok) throw tooMany(rate.retryAfter);
      let payload;
      try { payload = JSON.parse(body.payload); } catch { throw fail(400, 'בקשה לא תקינה', 'E_MESH_BAD'); }
      const raw = Array.isArray(payload?.items) ? payload.items : null;
      if (!raw || raw.length > MAX_ITEMS) throw fail(400, `עד ${MAX_ITEMS} פריטים בבקשה`, 'E_MESH_BAD');
      return deliver(db, keys, raw, at, {
        via: relayId,
        onRefused: async refused => {
          for (const deviceId of new Set(refused.map(r => r.deviceId))) {
            if (onceEvery(`mesh-refused:${relayId}:${deviceId}`, 60 * 60_000)) {
              await recordFault(db, { kind: 'attendance', severity: 'warn', summary: 'רישומים ממכשיר שאינו מאושר ברשת הבלוטוס הגיעו דרך מכשיר אחר. שום רישום מהמשלוח לא התקבל.',
                details: { reason: refused.find(r => r.deviceId === deviceId).reason, relay: relayId, items: refused.filter(r => r.deviceId === deviceId).length }, deviceId });
            }
          }
        },
        onBadSignature: item => recordFault(db, { kind: 'attendance', severity: 'error', summary: 'רישום עם חתימה לא תקינה הגיע דרך רשת הבלוטוס. הרישום לא התקבל.',
          details: { reason: 'bad-signature', eventId: item.id, relay: relayId }, deviceId: item.deviceId }),
      });
    },

    // A phone nobody signed in to (no device row, no certificate) delivers items members signed and encrypted to the server:
    // { key: { x, y }, ts, payload: "<JSON text: { items }>", signature } (its local key, DER, over carryText). It can only hand
    // over what a member signed: every item is checked exactly as in the relay. The mark keeps "c-…" (carryId) as the device that
    // delivered it, so the marks log says it came through a phone nobody signed in to. Up to 100 items a request.
    'POST /api/mesh/carry': async ({ body, ip }) => {
      const keys = serverMeshKeys(cipher);
      if (!keys) throw fail(503, 'אין מפתחות רשת בשרת', 'E_MESH_KEYS');
      const at = now();
      carryGate(ip);
      if (!isObject(body)) { carryFailed(ip); throw fail(400, 'בקשה לא תקינה', 'E_MESH_BAD'); }
      const key = isObject(body.key) ? { x: String(body.key.x ?? ''), y: String(body.key.y ?? '') } : null;
      const ts = Number(body.ts);
      // the format first, without the database (there is none to ask here anyway): a key, a payload, a fresh time and a DER signature
      if (!key || !KEY_COORD.test(key.x) || !KEY_COORD.test(key.y) || typeof body.payload !== 'string' || body.payload.length > MAX_CARRY_PAYLOAD
          || !Number.isFinite(ts) || typeof body.signature !== 'string' || !DER_B64.test(body.signature)) {
        carryFailed(ip);
        throw fail(400, 'בקשה לא תקינה', 'E_MESH_BAD');
      }
      if (Math.abs(at.getTime() - ts) > RELAY_SKEW_MS) { carryFailed(ip); throw fail(403, 'בקשה ישנה (שעון המכשיר?)', 'E_MESH_SIGNATURE'); }
      if (!verifyDeviceSig(key, carryText(key, ts, body.payload), body.signature)) { carryFailed(ip); throw fail(403, 'חתימה שגויה', 'E_MESH_SIGNATURE'); }
      const via = carryId(key);
      // its own rate, by its key: only the phone that holds the key can use it up
      const rate = limits.rate(`ckey:${via}`, RATES.meshCarryKey);
      if (!rate.ok) throw tooMany(rate.retryAfter);
      let payload;
      try { payload = JSON.parse(body.payload); } catch { throw fail(400, 'בקשה לא תקינה', 'E_MESH_BAD'); }
      const raw = Array.isArray(payload?.items) ? payload.items : null;
      if (!raw || raw.length > MAX_CARRY_ITEMS) throw fail(400, `עד ${MAX_CARRY_ITEMS} פריטים בבקשה`, 'E_MESH_BAD');
      const answer = await deliver(db, keys, raw, at, {
        via,
        // anyone can send a carry: one fault an hour for a device (and one for all the unknown ids), never one per request
        onRefused: async refused => {
          for (const deviceId of new Set(refused.map(r => r.deviceId))) {
            const reason = refused.find(r => r.deviceId === deviceId).reason;
            const known = reason !== 'unknown-device';
            if (onceEvery(`mesh-carry-refused:${known ? deviceId : '?'}`, 60 * 60_000)) {
              await recordFault(db, { kind: 'attendance', severity: 'warn', summary: 'רישומים ממכשיר שאינו מאושר ברשת הבלוטוס הגיעו דרך טלפון שלא נכנסו בו. שום רישום מהמשלוח לא התקבל.',
                details: { reason, via, items: refused.filter(r => r.deviceId === deviceId).length, ...(known ? {} : { deviceId }) }, ...(known ? { deviceId } : {}) });
            }
          }
        },
        onBadSignature: async item => {
          if (onceEvery(`mesh-carry-bad-signature:${item.deviceId}`, 60 * 60_000)) {
            await recordFault(db, { kind: 'attendance', severity: 'error', summary: 'רישום עם חתימה לא תקינה הגיע דרך רשת הבלוטוס, בטלפון שלא נכנסו בו. הרישום לא התקבל.',
              details: { reason: 'bad-signature', eventId: item.id, via }, deviceId: item.deviceId });
          }
        },
      });
      return { ...answer, via };
    },
  };
}
