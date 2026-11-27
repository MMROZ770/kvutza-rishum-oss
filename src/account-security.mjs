// אבטחת החשבון: מפתחות גישה (טביעת אצבע בטלפון, מפתח גישה במחשב, זיהוי פנים), חיבורים פעילים ויציאה מרחוק,
// והכלים של המנהל: מי מחובר, ניתוק מכל המכשירים, הסרת מפתחות, ושינוי שם של משתמש.
import { randomBytes } from 'node:crypto';
import { audit } from './store.mjs';
import { newId } from './security.mjs';
import { can } from './permissions.mjs';
import { disabledFeatures } from './features.mjs';
import { RATES, RULES } from './throttle.mjs';
import { verifyRegistration, verifyAssertion, relyingParty, b64url } from './webauthn.mjs';

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const needMe = me => { if (!me) throw fail(401, 'לא מחובר'); };
const CHALLENGE_MS = 5 * 60_000;
const MAX_PASSKEYS = 20;
const cleanName = (v, max = 60) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** שם קריא למכשיר ולדפדפן, מתוך User-Agent: "Chrome · Windows", "Safari · iPhone" */
export function deviceLabel(ua) {
  const s = String(ua ?? '');
  if (!s) return 'דפדפן לא ידוע';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? (/Mobile/.test(s) ? 'טלפון Android' : 'טאבלט Android')
    : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : 'מכשיר';
  const browser = /SamsungBrowser/.test(s) ? 'Samsung Internet' : /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\/|FxiOS/.test(s) ? 'Firefox'
    : /CriOS|Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /node|undici/i.test(s) ? 'תוכנה' : 'דפדפן';
  return `${browser} · ${os}`;
}

const METHOD_LABEL = { password: 'סיסמה', code: 'קוד חד־פעמי', passkey: 'מפתח גישה' };

/**
 * ניתוק חיבורים מרחוק. חיבור שלא קשור לטאבלט מסתיים מיד. חיבור של טאבלט מסומן "נותק", והטאבלט יוצא מהחשבון ברגע שהוא
 * פונה לשרת (מיד אם הוא מחובר; אם אין לו אינטרנט, כשיתחבר). רישומים שנחתמו בו עד אז נשארים תקפים, אלא אם גם הטאבלט בוטל.
 * חיבורי Claude / ChatGPT (MCP) לא נכללים, אלא אם ביקשו במפורש (includeConnectors).
 */
export async function revokeSessions(q, { userId, ids = null, except = null, by, includeConnectors = false }) {
  const rows = (await q.query(`UPDATE sessions SET revoked_at = now(), revoked_by = $4, ended_at = CASE WHEN device_id IS NULL THEN now() ELSE ended_at END
    WHERE user_id = $1 AND ended_at IS NULL AND revoked_at IS NULL AND expires_at > now() AND ($2::text[] IS NULL OR id = ANY($2)) AND id IS DISTINCT FROM $3
      AND ($5 OR NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.session_id = sessions.id))
    RETURNING id, device_id`, [userId, ids, except, by, includeConnectors])).rows;
  let connectors = 0;
  if (includeConnectors) connectors = (await q.query('UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [userId])).rows.length;
  return { sessions: rows.length, devices: [...new Set(rows.map(r => r.device_id).filter(Boolean))], connectors };
}

/** tablets: the manager's view (/api/users/security) also gets each tablet's id and app version; a user's own list does not */
async function sessionsOf(db, userId, currentId = null, { tablets = false } = {}) {
  const rows = (await db.query(`SELECT s.id, s.device_id, s.created_at, s.last_seen_at, s.user_agent, s.ip, s.method, s.revoked_at, d.label AS device_label, d.revoked_at AS device_revoked, p.name AS passkey_name,
      d.native_info->>'app' AS device_app, d.native_info->>'versionCode' AS device_version_code
    FROM sessions s LEFT JOIN devices d ON d.id = s.device_id LEFT JOIN passkeys p ON p.id = s.passkey_id
    WHERE s.user_id = $1 AND s.ended_at IS NULL AND s.expires_at > now() AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.session_id = s.id)
    ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC LIMIT 100`, [userId])).rows;
  return rows.map(r => ({ id: r.id, current: r.id === currentId, browser: deviceLabel(r.user_agent), tablet: r.device_label ?? null, tabletRevoked: !!r.device_revoked,
    // APK 1.6.2: the tablet's app (none: a browser), for what "also revoke the tablets" does with its data (public/revoke-text.mjs).
    // Only in the manager's view (devices.manage decides who may revoke them there), not in a user's own list of sessions.
    ...(tablets ? { tabletId: r.device_id ?? null, tabletApp: r.device_label && (r.device_app || r.device_version_code) ? { app: r.device_app ?? null, versionCode: Number(r.device_version_code) || 0 } : null } : {}),
    method: r.method, methodLabel: METHOD_LABEL[r.method] ?? null, passkey: r.passkey_name ?? null, createdAt: r.created_at, lastSeenAt: r.last_seen_at ?? r.created_at, ip: r.ip ?? null,
    pendingSignout: !!r.revoked_at }));
}

async function passkeysOf(db, userId) {
  return (await db.query('SELECT id, name, created_at, last_used_at, backed_up, transports FROM passkeys WHERE user_id = $1 ORDER BY created_at', [userId])).rows
    .map(p => ({ id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at, synced: p.backed_up, transports: p.transports }));
}

/**
 * @param {{ db: any, now: () => Date, allowedOrigins: Set<string>, guard: ReturnType<import('./auth-guard.mjs').authGuard>,
 *           login: (user: any, http: any, deviceId: any, meta: any) => Promise<any> }} options
 */
export function accountSecurity({ db, now, allowedOrigins, guard, login }) {
  const passkeysOn = async () => !(await disabledFeatures(db)).includes('passkeys');
  const ipOf = ip => ip || 'unknown';

  async function newChallenge(purpose, userId = null) {
    const id = newId(12);
    const challenge = b64url(randomBytes(32));
    await db.query('INSERT INTO webauthn_challenges (id, challenge, purpose, user_id, expires_at) VALUES ($1,$2,$3,$4,$5)', [id, challenge, purpose, userId, new Date(now().getTime() + CHALLENGE_MS)]);
    db.query("DELETE FROM webauthn_challenges WHERE expires_at < now() - interval '1 hour'").catch(() => {});
    return { id, challenge };
  }
  /** אתגר חד־פעמי: נתפס באופן אטומי, כך שאותה תשובה לא מתקבלת פעמיים */
  async function takeChallenge(id, purpose, userId = null) {
    const row = (await db.query(`UPDATE webauthn_challenges SET used_at = $3 WHERE id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > $3 AND user_id IS NOT DISTINCT FROM $4 RETURNING challenge`,
      [String(id ?? '').slice(0, 40), purpose, now(), userId])).rows[0];
    if (!row) throw fail(400, 'הבקשה ישנה מדי. נסה שוב.', { reason: 'passkey-challenge' });
    return row.challenge;
  }
  async function targetUser(me, id) {
    const u = (await db.query('SELECT id, display_name, username, role FROM users WHERE id = $1 AND deleted_at IS NULL', [String(id ?? '')])).rows[0];
    if (!u) throw fail(404, 'המשתמש לא נמצא');
    if (u.role === 'admin' && me.role !== 'admin') throw fail(403, 'רק אדמין יכול לנהל את האבטחה של אדמין');
    return u;
  }
  const needAdmin = me => { needMe(me); if (!can(me, 'users.manage')) throw fail(403, 'אין הרשאה'); };

  const routes = {
    // ===== מפתחות גישה: רישום וניהול (החשבון שלי) =====
    'GET /api/passkeys': async ({ me }) => {
      needMe(me);
      return { enabled: await passkeysOn(), passkeys: await passkeysOf(db, me.id) };
    },
    'POST /api/passkeys/register/options': async ({ me, req }) => {
      needMe(me);
      if (!(await passkeysOn())) throw fail(403, 'כניסה עם מפתח גישה כבויה במערכת');
      await guard.rate('passkey-register', `pkreg:${me.id}`, RATES.passkeyRegister, { userId: me.id });
      const user = (await db.query('SELECT display_name, username, email, phone, webauthn_handle FROM users WHERE id = $1', [me.id])).rows[0];
      let handle = user.webauthn_handle;
      if (!handle) {
        handle = b64url(randomBytes(16));
        handle = (await db.query('UPDATE users SET webauthn_handle = COALESCE(webauthn_handle, $2) WHERE id = $1 RETURNING webauthn_handle', [me.id, handle])).rows[0].webauthn_handle;
      }
      const existing = (await db.query('SELECT credential_id, transports FROM passkeys WHERE user_id = $1', [me.id])).rows;
      if (existing.length >= MAX_PASSKEYS) throw fail(400, `אפשר עד ${MAX_PASSKEYS} מפתחות גישה לחשבון. הסר מפתח ישן קודם.`);
      const { rpId } = relyingParty(allowedOrigins, req);
      const c = await newChallenge('register', me.id);
      return { challengeId: c.id, suggestedName: deviceLabel(req.headers['user-agent']), publicKey: {
        challenge: c.challenge, rp: { id: rpId, name: 'מערכת הרישום' },
        user: { id: handle, name: user.username || user.email || user.phone || user.display_name, displayName: user.display_name },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
        timeout: 120_000, attestation: 'none',
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        excludeCredentials: existing.map(x => ({ type: 'public-key', id: x.credential_id, ...(x.transports?.length ? { transports: x.transports } : {}) })),
        hints: ['client-device'],
      } };
    },
    'POST /api/passkeys/register/verify': async ({ me, body, req }) => {
      needMe(me);
      if (!(await passkeysOn())) throw fail(403, 'כניסה עם מפתח גישה כבויה במערכת');
      const challenge = await takeChallenge(body.challengeId, 'register', me.id);
      const { rpId, origins } = relyingParty(allowedOrigins, req);
      const v = verifyRegistration({ credential: body.credential, challenge, rpId, origins });
      const name = cleanName(body.name) || deviceLabel(req.headers['user-agent']);
      const id = newId(9);
      const added = await db.query(`INSERT INTO passkeys (id, user_id, credential_id, public_key, alg, sign_count, transports, name, aaguid, backed_up, created_ua)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (credential_id) DO NOTHING RETURNING id`,
      [id, me.id, v.credentialId, JSON.stringify(v.publicKey), v.alg, v.signCount, v.transports, name, v.aaguid ?? null, v.backedUp, String(req.headers['user-agent'] ?? '').slice(0, 300) || null]);
      if (!added.rows.length) throw fail(409, 'המפתח הזה כבר רשום');
      await audit(db, { userId: me.id, action: 'auth.passkey_add', entity: 'passkey', entityId: id, after: { name, synced: v.backedUp } });
      return { ok: true, id, name };
    },
    'POST /api/passkeys/rename': async ({ me, body }) => {
      needMe(me);
      const name = cleanName(body.name);
      if (!name) throw fail(400, 'צריך לתת שם למפתח');
      const r = await db.query('UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2 RETURNING id', [String(body.id ?? ''), me.id, name]);
      if (!r.rows.length) throw fail(404, 'המפתח לא נמצא');
      return { ok: true };
    },
    // הסרה: המשתמש את המפתחות שלו, ומנהל משתמשים גם של אחרים
    'POST /api/passkeys/remove': async ({ me, body }) => {
      needMe(me);
      const p = (await db.query('SELECT id, user_id, name FROM passkeys WHERE id = $1', [String(body.id ?? '')])).rows[0];
      if (!p) throw fail(404, 'המפתח לא נמצא');
      if (p.user_id !== me.id) { needAdmin(me); await targetUser(me, p.user_id); }
      await db.query('DELETE FROM passkeys WHERE id = $1', [p.id]);
      await audit(db, { userId: me.id, action: 'auth.passkey_remove', entity: 'passkey', entityId: p.id, after: { name: p.name, user: p.user_id } });
      return { ok: true };
    },

    // ===== כניסה עם מפתח גישה (פתוח, לפני כניסה) =====
    'POST /api/passkeys/login/options': async ({ req, ip }) => {
      if (!(await passkeysOn())) throw fail(403, 'כניסה עם מפתח גישה כבויה במערכת');
      await guard.rate('passkey', `pkopt:${ipOf(ip)}`, RATES.passkeyOptions, { ip });
      await guard.gate('passkey', [`pkip:${ipOf(ip)}`], { ip });
      const { rpId } = relyingParty(allowedOrigins, req);
      const c = await newChallenge('login');
      return { challengeId: c.id, publicKey: { challenge: c.challenge, rpId, timeout: 120_000, userVerification: 'required', allowCredentials: [] } };
    },
    'POST /api/passkeys/login/verify': async ({ body, req, res, ip }) => {
      if (!(await passkeysOn())) throw fail(403, 'כניסה עם מפתח גישה כבויה במערכת');
      const ipKey = `pkip:${ipOf(ip)}`;
      await guard.gate('passkey', [ipKey], { ip });
      const credentialId = String(body.credential?.id ?? body.credential?.rawId ?? '').slice(0, 1400);
      const failed = async (status, message, { userId = null, reason }) => {
        await guard.failed('passkey', [[ipKey, RULES.passkeyIp]], { ip, userId, reason, method: 'passkey' });
        return fail(status, message, { reason });
      };
      let challenge;
      try { challenge = await takeChallenge(body.challengeId, 'login'); } catch (error) { throw await failed(400, error.message, { reason: 'passkey-challenge' }); }
      const row = credentialId ? (await db.query(`SELECT p.id AS passkey_id, p.public_key, p.alg, p.sign_count, p.name AS passkey_name, u.*
        FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = $1`, [credentialId])).rows[0] : null;
      if (!row) throw await failed(401, 'מפתח הגישה הזה לא מוכר במערכת (אולי הוסר). אפשר להיכנס בקוד חד־פעמי, ולהוסיף מפתח חדש בחשבון שלי.', { reason: 'passkey-unknown' });
      if (!row.is_active || row.deleted_at) throw await failed(401, 'החשבון הזה לא פעיל. פנה למנהל המערכת.', { userId: row.id, reason: 'inactive' });
      const { rpId, origins } = relyingParty(allowedOrigins, req);
      let v;
      try { v = verifyAssertion({ credential: body.credential, challenge, rpId, origins, stored: { publicKey: row.public_key, alg: row.alg, signCount: Number(row.sign_count) } }); }
      catch (error) { throw await failed(401, error.message, { userId: row.id, reason: error.reason ?? 'passkey-invalid' }); }
      if (v.userHandle && row.webauthn_handle && v.userHandle !== row.webauthn_handle) throw await failed(401, 'המפתח לא שייך לחשבון הזה', { userId: row.id, reason: 'passkey-handle' });
      await db.query('UPDATE passkeys SET sign_count = $2, last_used_at = $3, backed_up = $4 WHERE id = $1', [row.passkey_id, v.signCount, now(), v.backedUp]);
      guard.success(ipKey);
      return login(row, { req, res, ip }, body.deviceId, { method: 'passkey', passkeyId: row.passkey_id, passkeyName: row.passkey_name });
    },

    // ===== החיבורים שלי =====
    // בדיקה קלה שהחיבור עדיין בתוקף: מכשיר שנותק מרחוק מקבל כאן 401 ויוצא מהחשבון ברגע שהוא מחובר לאינטרנט
    'GET /api/session/check': async ({ me }) => { needMe(me); return { ok: true }; },
    'GET /api/sessions': async ({ me }) => {
      needMe(me);
      return { sessions: await sessionsOf(db, me.id, me.session?.id) };
    },
    'POST /api/sessions/end': async ({ me, body }) => {
      needMe(me);
      const id = String(body.id ?? '');
      if (id === me.session?.id) throw fail(400, 'זה החיבור הנוכחי. ליציאה ממנו משתמשים בכפתור "יציאה".');
      const r = await revokeSessions(db, { userId: me.id, ids: [id], by: me.id });
      if (!r.sessions) throw fail(404, 'החיבור לא נמצא או שכבר הסתיים');
      await audit(db, { userId: me.id, action: 'auth.session_revoke', entity: 'session', entityId: id, after: { self: true } });
      return { ok: true };
    },
    'POST /api/sessions/end-others': async ({ me }) => {
      needMe(me);
      const r = await revokeSessions(db, { userId: me.id, except: me.session?.id, by: me.id });
      await audit(db, { userId: me.id, action: 'auth.signout_all', entity: 'user', entityId: me.id, after: { self: true, sessions: r.sessions } });
      return { ok: true, ended: r.sessions };
    },

    // ===== המנהל: אבטחה של משתמש אחר =====
    'GET /api/users/security': async ({ me, url }) => {
      needAdmin(me);
      const u = await targetUser(me, url.searchParams.get('id'));
      const connectors = (await db.query('SELECT id, client_name, created_at, last_used_at FROM mcp_tokens WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC', [u.id])).rows
        .map(c => ({ id: c.id, client: c.client_name, createdAt: c.created_at, lastUsedAt: c.last_used_at }));
      return { user: { id: u.id, name: u.display_name, username: u.username, role: u.role }, sessions: await sessionsOf(db, u.id, me.session?.id, { tablets: can(me, 'devices.manage') }), passkeys: await passkeysOf(db, u.id), connectors,
        canRevokeDevices: can(me, 'devices.manage') };
    },
    /** ניתוק משתמש: חיבור אחד (sessionId) או כולם. revokeDevices: גם ביטול הטאבלטים שהוא מחובר בהם (רישומים שנחתמו בהם מעכשיו יידחו) */
    'POST /api/users/signout': async ({ me, body }) => {
      needAdmin(me);
      const u = await targetUser(me, body.id);
      const revokeDevices = body.revokeDevices === true;
      if (revokeDevices && !can(me, 'devices.manage')) throw fail(403, 'ביטול טאבלטים דורש הרשאת ניהול טאבלטים');
      const one = body.sessionId ? [String(body.sessionId)] : null;
      if (one && one[0] === me.session?.id) throw fail(400, 'זה החיבור שלך עכשיו. ליציאה ממנו משתמשים בכפתור "יציאה".');
      const result = await db.tx(async q => {
        const r = await revokeSessions(q, { userId: u.id, ids: one, except: u.id === me.id ? me.session?.id : null, by: me.id, includeConnectors: !one && body.includeConnectors === true });
        let devices = [];
        if (revokeDevices && r.devices.length) {
          devices = (await q.query('UPDATE devices SET revoked_at = now() WHERE id = ANY($1) AND revoked_at IS NULL RETURNING id, label', [r.devices])).rows;
          for (const d of devices) await audit(q, { userId: me.id, action: 'device.revoke', entity: 'device', entityId: d.id, after: { reason: 'signout', user: u.id } });
        }
        await audit(q, { userId: me.id, action: one ? 'auth.session_revoke' : 'auth.signout_all', entity: 'user', entityId: u.id,
          after: { user: u.display_name, sessions: r.sessions, devices: devices.map(d => d.label), connectors: r.connectors } });
        return { ended: r.sessions, devicesRevoked: devices.length, connectors: r.connectors };
      });
      if (one && !result.ended) throw fail(404, 'החיבור לא נמצא או שכבר הסתיים');
      return { ok: true, ...result };
    },
    /** שינוי שם לתצוגה ושם משתמש. השם החדש מופיע בכל מקום מיד (השמות נקראים מטבלת המשתמשים, לא נשמרים בהעתק). */
    'POST /api/users/rename': async ({ me, body }) => {
      needAdmin(me);
      const u = await targetUser(me, body.id);
      const name = body.displayName === undefined ? u.display_name : cleanName(body.displayName, 80);
      if (!name) throw fail(400, 'צריך למלא שם');
      let username = u.username;
      if (body.username !== undefined) {
        username = String(body.username ?? '').trim().replace(/\s+/g, ' ') || null;
        if (username && (username.length < 2 || username.length > 40 || username.includes('@') || !/^[\p{L}\p{N}._ -]+$/u.test(username))) throw fail(400, 'שם המשתמש יכול לכלול אותיות בעברית או באנגלית, ספרות, נקודה, מקף או רווח (2 עד 40 תווים, בלי @)');
        if (username) {
          const taken = (await db.query('SELECT display_name FROM users WHERE deleted_at IS NULL AND lower(username) = lower($1) AND id <> $2', [username, u.id])).rows[0];
          if (taken) throw fail(409, `שם המשתמש כבר תפוס (${taken.display_name})`);
        }
      }
      if (name === u.display_name && username === u.username) return { ok: true, unchanged: true };
      await db.tx(async q => {
        await q.query('UPDATE users SET display_name = $2, username = $3 WHERE id = $1', [u.id, name, username]);
        await audit(q, { userId: me.id, action: 'user.rename', entity: 'user', entityId: u.id, before: { name: u.display_name, username: u.username }, after: { name, username } });
      });
      return { ok: true, name, username };
    },
  };
  return { routes };
}
