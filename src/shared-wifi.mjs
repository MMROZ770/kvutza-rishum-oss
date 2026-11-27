// Round 21 (the user: "טאבלטים מנוהלים יוכלו לשתף אחד עם השני בלוטוס ו/או דרך השרת סיסמאות שמורות של רשתות ... ויתחברו אוטומטית
// לרשת אם הסיסמה נכונה והחיבור תקין"): Wi-Fi networks shared between the managed tablets, through the server.
//
// - Android lets no app read the password of a network saved in Android's settings, so only networks typed into the app's own
//   Wi-Fi picker are shared, and only after the tablet joined them and the network reached the internet (validated).
// - The tablet sends them in its signed report (POST /api/devices/native, report.wifi.add), and says which shared networks it
//   is on now (report.wifi.ok). Only an approved managed tablet, in a report signed by its app key, sends or gets them.
// - The password is kept encrypted (the system's internal key); the list goes back in the answer to the same tablets, which add
//   the networks through the device owner and join them by themselves when in range. A network that does not work stays unused
//   (Android does not join it), and the tablet never removes a network it did not add from here.
// - On the tablets screen: the names, who added each one and when it last worked, and removal. A password is never shown.
// Round 16's phase 5 will pass the same list over Bluetooth, signed by the server.
import { audit } from './store.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const SECURITY = new Set(['open', 'owe', 'wep', 'psk', 'sae']);
const MAX_NETWORKS = 40;

/** a network as the tablet sends it, checked; null when it is not one we keep */
export function cleanNetwork(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const ssid = String(o.ssid ?? '');
  if (!ssid || Buffer.byteLength(ssid, 'utf8') > 32 || /[\u0000-\u001f]/.test(ssid)) return null;
  const security = String(o.sec ?? o.security ?? '').toLowerCase();
  if (!SECURITY.has(security)) return null;
  const password = o.password == null ? null : String(o.password);
  if (security === 'open' || security === 'owe') return { ssid, security, password: null, hidden: o.hidden === true };
  if (!password) return null;
  if ((security === 'psk' || security === 'sae') && (password.length < 8 || password.length > 63)) return null;
  if (security === 'wep' && !/^([0-9A-Fa-f]{10}|[0-9A-Fa-f]{26}|.{5}|.{13})$/.test(password)) return null;
  return { ssid, security, password, hidden: o.hidden === true };
}

export function sharedWifi({ db, cipher }) {
  /** the networks for a tablet (with the passwords), newest first */
  async function forTablet() {
    const rows = (await db.query('SELECT ssid, security, password_enc, hidden, updated_at FROM shared_wifi ORDER BY updated_at DESC LIMIT $1', [MAX_NETWORKS])).rows;
    return rows.map(r => ({ ssid: r.ssid, sec: r.security, password: r.password_enc ? cipher.decrypt(r.password_enc) : null, hidden: r.hidden, v: new Date(r.updated_at).getTime() }));
  }

  return {
    /**
     * One signed report of an approved managed tablet: what it adds and what it is on now; the answer is the shared list.
     * @param {{ add?: object[], ok?: string[] } | undefined} report
     */
    async exchange(deviceId, report, at) {
      const r = report && typeof report === 'object' ? report : {};
      for (const raw of (Array.isArray(r.add) ? r.add : []).slice(0, 10)) {
        const n = cleanNetwork(raw);
        if (!n) continue;
        const before = (await db.query('SELECT password_enc, security, hidden FROM shared_wifi WHERE ssid = $1', [n.ssid])).rows[0];
        const same = before && before.security === n.security && before.hidden === n.hidden && (before.password_enc ? cipher.decrypt(before.password_enc) : null) === n.password;
        if (same) {
          await db.query('UPDATE shared_wifi SET last_ok_at = $2, last_ok_device = $3 WHERE ssid = $1', [n.ssid, at, deviceId]);
          continue;
        }
        // a new network, or the same name with another password that works now: the tablet joined it and reached the internet
        await db.query(`INSERT INTO shared_wifi (ssid, security, password_enc, hidden, added_by_device, added_at, updated_at, last_ok_at, last_ok_device)
          VALUES ($1,$2,$3,$4,$5,$6,$6,$6,$5)
          ON CONFLICT (ssid) DO UPDATE SET security = EXCLUDED.security, password_enc = EXCLUDED.password_enc, hidden = EXCLUDED.hidden,
            added_by_device = EXCLUDED.added_by_device, updated_at = EXCLUDED.updated_at, last_ok_at = EXCLUDED.last_ok_at, last_ok_device = EXCLUDED.last_ok_device`,
          [n.ssid, n.security, n.password == null ? null : cipher.encrypt(n.password), n.hidden, deviceId, at]);
        await audit(db, { deviceId, action: before ? 'wifi.update' : 'wifi.share', entity: 'wifi', entityId: n.ssid.slice(0, 60), after: { security: n.security, hidden: n.hidden } });
      }
      const ok = (Array.isArray(r.ok) ? r.ok : []).map(String).filter(s => s && s.length <= 64).slice(0, 5);
      if (ok.length) await db.query('UPDATE shared_wifi SET last_ok_at = $2, last_ok_device = $3 WHERE ssid = ANY($1::text[])', [ok, at, deviceId]);
      return forTablet();
    },

    /** for the tablets screen and the AI tools: the names only, never a password */
    async list() {
      const rows = (await db.query(`SELECT w.ssid, w.security, w.hidden, w.added_at, w.updated_at, w.last_ok_at, a.label AS added_by, o.label AS last_ok_by
        FROM shared_wifi w LEFT JOIN devices a ON a.id = w.added_by_device LEFT JOIN devices o ON o.id = w.last_ok_device ORDER BY w.ssid`)).rows;
      return rows.map(r => ({ ssid: r.ssid, security: r.security, hidden: r.hidden, addedBy: r.added_by ?? null, addedAt: r.added_at, updatedAt: r.updated_at,
        lastOkAt: r.last_ok_at, lastOkBy: r.last_ok_by ?? null }));
    },

    /** removal: the tablets drop it in their next report (only the ones that got it from here) */
    async remove(me, ssid) {
      const name = String(ssid ?? '');
      const gone = (await db.query('DELETE FROM shared_wifi WHERE ssid = $1 RETURNING ssid', [name])).rows[0];
      if (!gone) throw fail(404, 'הרשת לא נמצאה ברשימה');
      await audit(db, { userId: me.id, action: 'wifi.remove', entity: 'wifi', entityId: name.slice(0, 60) });
      return { ok: true };
    },
  };
}
