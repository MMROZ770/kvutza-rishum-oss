// סבב 11: כניסת רושמים בטאבלטים בקוד רושם, ומדיניות הכניסה לפי תפקיד.
//
// קוד רושם: לכל רושם חשבון פרטי וקוד של 4 עד 6 ספרות (users.tablet_pin, רק גיבוב PBKDF2). המנהל קובע ומוחק אותו,
// והמשתמש עצמו יכול להחליף. בלי קוד הרושם לא מופיע בטאבלטים.
//
// הטאבלטים: טאבלט מנוהל (בעלים של המכשיר) מבקש את רשימת הרושמים בבקשה חתומה במפתח שלו (POST /api/tablet/provision).
// הוא מקבל לכל רושם את גיבוב הקוד וחיבור קבוע (קשור לטאבלט הזה, נשמר רק אצלו). במסך "מי רושם עכשיו?" של האפליקציה
// בוחרים שם ומקלידים קוד, גם בלי אינטרנט, וכל רישום נחתם בחיבור של הרושם עצמו (אותו כלל של רישום אופליין).
// בכל דיווח של הטאבלט (POST /api/devices/native) השרת אומר על כל רושם אם הוא עדיין בתוקף: רושם שהושבת, שהקוד שלו נמחק,
// שנותק מכל המכשירים או שהטאבלט בוטל, יוצא מהטאבלט. בבקשת הרשימה הבאה הוא מקבל חיבור חדש אם עדיין יש לו קוד.
//
// מדיניות (הגדרה signin_policy, לכל תפקיד שנקבע לו כלל): online = באילו דרכים נכנסים ברשת (password / code / passkey),
// נאכף בשרת בכל כניסה; idleMinutes = חזרה למסך "מי רושם עכשיו?" אחרי חוסר שימוש בטאבלט.
import { canManageUser } from './user-domain.mjs';
import { reviewerSigninProblem } from './play-reviewer.mjs';
import { webcrypto, pbkdf2Sync, pbkdf2, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const pbkdf2Async = promisify(pbkdf2);
import { audit, getSetting, createSession, loadPrincipal } from './store.mjs';
import { can } from './permissions.mjs';
import { newId } from './security.mjs';
import { RULE_COLS, codesAllowed } from './mesh.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const HE_NAMES = new Intl.Collator('he');

/**
 * round 22: every account a device holds leaves it now (its logins revoked, their sessions revoked): a tablet whose approval
 * was cancelled, a phone that is no longer trusted. The device hears it in its next report (each login "revoked").
 */
export async function dropDeviceLogins(q, deviceId, at, by = null) {
  const rows = (await q.query('UPDATE tablet_logins SET revoked_at = $2, revoked_by = $3 WHERE device_id = $1 AND revoked_at IS NULL RETURNING session_id', [deviceId, at, by])).rows;
  if (rows.length) await q.query('UPDATE sessions SET revoked_at = COALESCE(revoked_at, $2), revoked_by = COALESCE(revoked_by, $3) WHERE id = ANY($1) AND ended_at IS NULL', [rows.map(r => r.session_id), at, by]);
  return rows.length;
}
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (permission && !can(me, permission)) throw fail(403, 'אין הרשאה'); };

// round 16 (the user): on the site one signs in only with a one-time code or a passkey. The personal code (formerly the registrar
// code) works only offline-capable, on the yeshiva's managed tablets. 'regcode' is gone; a stored rule that still lists it drops it.
export const ONLINE_METHODS = ['password', 'code', 'passkey'];
export const REGCODE_HOURS = 12;            // a site sign-in with the registrar code lasts half a day: the device may be someone else's
const DEFAULT_RULE = Object.freeze({ online: [...ONLINE_METHODS], idleMinutes: 0 });
const METHOD_TEXT = { password: 'סיסמה', code: 'קוד חד־פעמי', passkey: 'מפתח גישה' };
export const CODE_ITERATIONS = 120_000;
/** round 16: the tablets' screen timeout in minutes (default 15; 0 leaves Android's own setting) */
export const screenOffMinutes = v => { const m = Number(v?.minutes ?? 15); return Number.isInteger(m) && m >= 0 && m <= 240 ? m : 15; };
/**
 * The phone app (the user, 24.11): minutes without a touch before a phone that holds the personal codes goes back to its code
 * screen (the setting phone_idle; default 12 hours; 0 = only on "יציאה"). It replaces the role's idleMinutes for every account
 * on a phone (kind 'phone'), in the list (provision) and in each report (loginStates). Tablets and the site keep the role's rule.
 * The user's decision (24.11): "גם מי שנכנס באפליקציה בקוד חד פעמי או מפתח גישה מקבל 12 שעות". Every session of the phone app
 * goes by it, also one from the site's sign-in (a one-time code, a passkey), once the app vouched for it (bindPhoneSession), with
 * or without the list: the server (principalFor) and the page (/api/me idleMinutes) go by it instead of the site's idle hour. The
 * phone hears it for the device as well (phoneIdleMinutes in the list and in each report), for the app's own check (1.7.0).
 */
export const PHONE_IDLE_DEFAULT = 12 * 60;
export const PHONE_IDLE_MAX = 24 * 60;
export const phoneIdleMinutes = v => { const m = Number(v?.minutes ?? PHONE_IDLE_DEFAULT); return Number.isInteger(m) && m >= 0 && m <= PHONE_IDLE_MAX ? m : PHONE_IDLE_DEFAULT; };
export const phoneIdleSetting = async db => phoneIdleMinutes(await getSetting(db, 'phone_idle', null));

/**
 * Round 15, the sign-in policy: a person's session on the site (a one-time code, a passkey) ends after 65 minutes without activity
 * (the browser signs out after 60; src/server.mjs, principalFor).
 */
export const SITE_IDLE_SERVER_MS = 65 * 60_000;
const KEY_HASH = /^[0-9a-f]{64}$/;

/**
 * The phone app (the user, 24.11): the session in this phone's WebView, by sha256 of its cookie (sessions.key_hash, hex), from a
 * report the phone's own app key signed (src/android.mjs; the caller checks the signature, the device is a phone and not revoked).
 * Only a holder of the cookie knows that hash (the server never hands it out), so another session cannot be bound by it, nor by its
 * public id; and never by the device id a sign-in sends, which is not signed. The session must still be open and not past the
 * site's idle time; one bound to another phone stays with it. true: bound to this phone (now or before).
 */
export async function bindPhoneSession(db, deviceId, keyHash, at = new Date()) {
  if (typeof keyHash !== 'string' || !KEY_HASH.test(keyHash)) return false;
  const r = await db.query(`UPDATE sessions SET phone_device_id = $2 WHERE key_hash = $1 AND ended_at IS NULL AND revoked_at IS NULL AND expires_at > $3
      AND (last_seen_at IS NULL OR last_seen_at > $4) AND (phone_device_id IS NULL OR phone_device_id = $2) RETURNING id`,
    [keyHash, deviceId, at, new Date(at.getTime() - SITE_IDLE_SERVER_MS)]);
  return r.rows.length > 0;
}

/**
 * The idle minutes of a session the phone's app vouched for (phone_idle; 0 = no end by idle time), while its device is a phone
 * and not revoked; null for any other session (the site's idle hour).
 */
export async function boundPhoneIdle(db, session) {
  if (!session?.phone_device_id) return null;
  const d = (await db.query('SELECT kind, revoked_at FROM devices WHERE id = $1', [session.phone_device_id])).rows[0];
  return d && d.kind === 'phone' && !d.revoked_at ? phoneIdleSetting(db) : null;
}
const TABLET_SESSION_DAYS = 3650;
const PROVISION_SKEW_MS = 10 * 60_000;

// ===== the policy =====

/** The rule for one role, filled with defaults and checked */
export function cleanRule(r) {
  const online = [...new Set((Array.isArray(r?.online) ? r.online : DEFAULT_RULE.online).filter(m => ONLINE_METHODS.includes(m)))];
  const idle = Number(r?.idleMinutes);
  return { online: online.length ? online : [...DEFAULT_RULE.online], idleMinutes: Number.isInteger(idle) && idle >= 0 && idle <= 24 * 60 ? idle : 0 };
}

/** { roles: { registrar: {...}, ... } }: only the roles an admin set a rule for */
export async function signinPolicy(db) {
  const raw = await getSetting(db, 'signin_policy', null);
  const roles = {};
  for (const [role, rule] of Object.entries(raw?.roles ?? {})) roles[role] = cleanRule(rule);
  return { roles };
}
export const ruleFor = (policy, role) => policy.roles[role] ?? { ...DEFAULT_RULE, online: [...DEFAULT_RULE.online] };

/**
 * Round 15, the user's rule: in production nobody signs in with a password. Everybody signs in with a one-time code (SMS, e-mail or
 * WhatsApp) or a passkey; a registrar with a one-time code or his registrar code. A role with a rule set by the admin keeps it,
 * without the password. The demo and the tests keep passwords, for the invented demo users.
 */
export const PRODUCTION_DEFAULTS = Object.freeze({ registrar: Object.freeze(['code', 'passkey']), '*': Object.freeze(['code', 'passkey']) });
export const productionRule = (policy, role) => {
  const set = policy.roles[role];
  const online = (set ? set.online : [...(PRODUCTION_DEFAULTS[role] ?? PRODUCTION_DEFAULTS['*'])]).filter(m => m !== 'password');
  return { online: online.length ? online : ['code'], idleMinutes: set?.idleMinutes ?? 0 };
};

/** Called by every sign-in (src/server.mjs login()): a method the user's role may not use is refused here */
export async function checkSigninMethod(db, user, method, { production = false } = {}) {
  // round 22: the Google Play reviewer account (src/play-reviewer.mjs): a password, also in production, and only while it is on
  const reviewer = await reviewerSigninProblem(db, user?.id, method);
  if (reviewer === '') return;
  if (reviewer) {
    await audit(db, { userId: user.id, action: 'auth.reviewer_refused', entity: 'auth', entityId: 'play-reviewer', after: { method } }).catch(() => {});
    throw fail(403, reviewer);
  }
  const policy = await signinPolicy(db);
  const rule = production ? productionRule(policy, user.role) : policy.roles[user.role];
  if (!rule || rule.online.includes(method)) return;
  if (method === 'password' && production) throw fail(403, 'הכניסה בסיסמה בוטלה. נכנסים בקוד חד־פעמי ב־SMS, במייל או בוואטסאפ.');
  throw fail(403, `לחשבון הזה הכניסה היא רק ב${rule.online.map(m => METHOD_TEXT[m]).join(' או ב')}.`);
}

// ===== the registrar code =====

export const hashCode = (code, salt, iterations = CODE_ITERATIONS) => pbkdf2Sync(String(code), salt, iterations, 32, 'sha256').toString('hex');

/** 4 to 12 digits (round 16; it was 4 to 6), and not an obvious one (all the same digit, or a straight run up or down) */
export const CODE_RE = /^\d{4,12}$/;
export function codeProblem(code) {
  const c = String(code ?? '');
  if (!CODE_RE.test(c)) return 'קוד אישי הוא 4 עד 12 ספרות';
  if (/^(\d)\1+$/.test(c)) return 'הקוד פשוט מדי (כל הספרות זהות)';
  const run = (step) => [...c].every((d, i) => i === 0 || (Number(d) - Number(c[i - 1]) + 10) % 10 === (step + 10) % 10);
  if (run(1) || run(-1)) return 'הקוד פשוט מדי (ספרות עוקבות)';
  return null;
}

/** verifies a signature made with the tablet's device key (the same key that signs every mark) */
export async function verifyText(publicJwk, text, signature) {
  try {
    const key = await webcrypto.subtle.importKey('jwk', publicJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(String(signature ?? ''), 'base64'), new TextEncoder().encode(text));
  } catch { return false; }
}
export const provisionText = (deviceId, ts) => `rishum-provision|${deviceId}|${ts}`;

const DUMMY_CODE = Object.freeze({ salt: '00000000000000000000000000000000', iterations: CODE_ITERATIONS, hash: '0'.repeat(64) });
// round 12: a registrar code is only for a plain registrar. An account that manages users, devices or settings never gets
// one: its 4-6 digits would open an admin on every tablet and from any device.
const ADMIN_POWERS = ['users.manage', 'devices.manage', 'settings.manage'];
/**
 * Round 16 (the user): a personal code for every role, 4 to 12 digits, by one setting per user ("אפשר כניסה באמצעות קוד אישי",
 * users.personal_code_allowed). It is switched on for everyone by the setting personal_code_all, after the admin turned it off for
 * whoever must not have it; until then the round 12 rule holds (a plain registrar only).
 */
export const allCodes = async db => (await getSetting(db, 'personal_code_all', false)) === true;
/**
 * Round 22: the app before 1.6.0 (versionCode 33) was built for a list of plain registrars only. With "a personal code for
 * everyone" on, such a tablet still gets only the plain registrars (with the user's own setting), and every other account is
 * listed only on tablets that run 1.6.0 or later. So the switch can be on before every tablet has the new app.
 */
export const ALL_ROLES_APP = 33;
export const legacyApp = info => !(Number(info?.versionCode) >= ALL_ROLES_APP);
export async function codeEligible(db, userId, { legacy = false } = {}) {
  const p = await loadPrincipal(db, userId);
  if (!p || p.reviewer) return false;          // round 22: the Google Play reviewer account is never on the tablets' list
  const all = await allCodes(db);
  const allowed = async () => (await db.query('SELECT 1 FROM users WHERE id = $1 AND is_active AND deleted_at IS NULL AND personal_code_allowed', [userId])).rows.length > 0;
  if (all && !legacy) return allowed();
  return p.role === 'registrar' && can(p, 'attendance.mark') && !ADMIN_POWERS.some(x => can(p, x)) && (!all || await allowed());
}
/**
 * The registrar code typed on the site: the user is a registrar with a code, and the code matches. A missing user costs the
 * same time (a dummy hash), so the answer does not tell which names exist. The hash runs off the event loop.
 */
export async function registrarCodeMatches(db, user, code) {
  const pin = user?.tablet_pin ? (typeof user.tablet_pin === 'string' ? JSON.parse(user.tablet_pin) : user.tablet_pin) : DUMMY_CODE;
  const typed = String(code ?? '');
  const got = await pbkdf2Async(CODE_RE.test(typed) ? typed : 'x', pin.salt, pin.iterations ?? CODE_ITERATIONS, 32, 'sha256');
  const want = Buffer.from(String(pin.hash ?? ''), 'hex');
  const same = got.length === want.length && timingSafeEqual(got, want);
  if (!same || !user?.tablet_pin || !user.is_active || user.deleted_at) return false;
  return codeEligible(db, user.id);
}

/** who appears on the tablets: active, with a personal code, and allowed one (round 16: any role; before the switch, plain registrars) */
async function tabletRegistrars(db, legacy = false) {
  const rows = (await db.query('SELECT id, display_name, role, tablet_pin, tablet_pin_at FROM users WHERE is_active AND deleted_at IS NULL AND tablet_pin IS NOT NULL ORDER BY display_name')).rows;
  const out = [];
  for (const r of rows) if (await codeEligible(db, r.id, { legacy })) out.push(r);
  return out;
}

/**
 * The state of the registrars a tablet holds (from its report, without a cookie: identified by the device and the random
 * login ids it holds). A login that is no longer valid ends its session now: this is the moment the tablet hears it.
 */
export async function loginStates(db, deviceId, ids, at = new Date(), legacy = false) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(Boolean).slice(0, 200);
  if (!list.length) return [];
  const rows = (await db.query(`SELECT t.id, t.device_id, t.user_id, t.revoked_at, s.id AS session_id, s.ended_at, s.revoked_at AS session_revoked, s.expires_at,
      u.display_name, u.role, u.is_active, u.deleted_at, u.tablet_pin IS NOT NULL AS has_code, u.tablet_pin_at, d.revoked_at AS device_revoked, d.kind AS device_kind
    FROM tablet_logins t JOIN sessions s ON s.id = t.session_id JOIN users u ON u.id = t.user_id JOIN devices d ON d.id = t.device_id
    WHERE t.id = ANY($1)`, [list])).rows;
  const policy = await signinPolicy(db);
  // the phone app: every account on a phone gets the phone's idle time, not its role's (the setting phone_idle)
  const phoneIdle = rows.some(r => r.device_id === deviceId && r.device_kind === 'phone') ? await phoneIdleSetting(db) : null;
  const byId = new Map(rows.map(r => [r.id, r]));
  const out = [];
  const ending = [];
  for (const id of list) {
    const r = byId.get(id);
    if (!r || r.device_id !== deviceId) { out.push({ id, state: 'unknown' }); continue; }
    if (r.revoked_at || r.ended_at || r.session_revoked || new Date(r.expires_at) <= at || !r.is_active || r.deleted_at || !r.has_code || r.device_revoked
        || !(await codeEligible(db, r.user_id, { legacy }))) {
      if (r.session_revoked && !r.ended_at) ending.push(r.session_id);
      out.push({ id, state: 'revoked' });
      continue;
    }
    out.push({ id, state: 'ok', name: r.display_name, codeAt: r.tablet_pin_at, idleMinutes: r.device_kind === 'phone' ? phoneIdle : ruleFor(policy, r.role).idleMinutes });
  }
  if (ending.length) await db.query('UPDATE sessions SET ended_at = $2 WHERE id = ANY($1) AND revoked_at IS NOT NULL AND ended_at IS NULL', [ending, at]);
  return out;
}

/**
 * A short fingerprint of who should be on the tablets (who has a code, since when, in which role). It is in every answer to
 * the tablet's report: when it changes, the app asks for the list at once instead of waiting for the next round.
 */
export async function registrarsKey(db, legacy = false) {
  const rows = (await db.query('SELECT id, role, tablet_pin_at, personal_code_allowed FROM users WHERE tablet_pin IS NOT NULL AND is_active AND deleted_at IS NULL ORDER BY id')).rows;
  const all = (await allCodes(db)) && !legacy;
  return createHash('sha256').update(`${all ? 'all' : 'registrars'}|` + rows.map(r => `${r.id}:${r.role}:${new Date(r.tablet_pin_at ?? 0).getTime()}:${r.personal_code_allowed ? 1 : 0}`).join(',')).digest('hex').slice(0, 16);
}

/**
 * @param {{ db: any, now?: () => Date, cookieName?: string }} options
 */
export function tabletSigninRoutes({ db, now = () => new Date(), cookieName = 'rishum' }) {
  /** a changed or removed code ends the user's site sessions opened with the old code (not the caller's own) */
  async function endCodeSessions(q, userId, me, at) {
    await q.query("UPDATE sessions SET revoked_at = $2, revoked_by = $3 WHERE user_id = $1 AND method = 'regcode' AND ended_at IS NULL AND revoked_at IS NULL AND id <> $4",
      [userId, at, me.id, me.session?.id ?? '']);
  }

  async function setCode(me, userId, code, current) {
    const user = (await db.query('SELECT id, display_name, tablet_pin FROM users WHERE id = $1 AND deleted_at IS NULL', [userId])).rows[0];
    if (!user) throw fail(404, 'המשתמש לא נמצא');
    const at = now();
    // his own code: the current one first (someone who found the tablet open cannot take over his name)
    if (user.id === me.id && user.tablet_pin) {
      const pin = typeof user.tablet_pin === 'string' ? JSON.parse(user.tablet_pin) : user.tablet_pin;
      const typed = String(current ?? '');
      const got = await pbkdf2Async(CODE_RE.test(typed) ? typed : 'x', pin.salt, pin.iterations ?? CODE_ITERATIONS, 32, 'sha256');
      const want = Buffer.from(String(pin.hash ?? ''), 'hex');
      if (!(got.length === want.length && timingSafeEqual(got, want))) throw fail(403, 'הקוד הנוכחי שגוי');
    }
    if (code == null || code === '') {
      await db.tx(async q => {
        await q.query('UPDATE users SET tablet_pin = NULL, tablet_pin_at = NULL WHERE id = $1', [user.id]);
        // he leaves every tablet now (each tablet hears it in its next report)
        const rows = (await q.query('UPDATE tablet_logins SET revoked_at = $2, revoked_by = $3 WHERE user_id = $1 AND revoked_at IS NULL RETURNING session_id', [user.id, at, me.id])).rows;
        if (rows.length) await q.query('UPDATE sessions SET revoked_at = COALESCE(revoked_at, $2), revoked_by = COALESCE(revoked_by, $3) WHERE id = ANY($1) AND ended_at IS NULL', [rows.map(r => r.session_id), at, me.id]);
        await endCodeSessions(q, user.id, me, at);
        await audit(q, { userId: me.id, action: 'user.tablet_code_removed', entity: 'user', entityId: user.id, after: { tablets: rows.length } });
      });
      return { set: false };
    }
    const problem = codeProblem(code);
    if (problem) throw fail(400, problem);
    if (!(await codeEligible(db, user.id))) throw fail(400, (await allCodes(db)) ? 'למשתמש הזה לא מותרת כניסה באמצעות קוד אישי (בהגדרות המשתמש)' : 'הכניסה באמצעות קוד אישי עדיין לא הופעלה לכל התפקידים (ניהול והגדרות ← טאבלטים). בינתיים היא פתוחה לרושמים.');
    const salt = randomBytes(16).toString('hex');
    await db.tx(async q => {
      await q.query('UPDATE users SET tablet_pin = $2, tablet_pin_at = $3 WHERE id = $1', [user.id, JSON.stringify({ salt, iterations: CODE_ITERATIONS, hash: hashCode(code, salt) }), at]);
      await endCodeSessions(q, user.id, me, at);
      await audit(q, { userId: me.id, action: 'user.tablet_code_set', entity: 'user', entityId: user.id, after: { self: user.id === me.id } });
    });
    return { set: true, at };
  }

  return {
    // המדיניות: כל משתמש מקבל את הכלל של התפקיד שלו; מי שמנהל הגדרות מקבל הכל
    'GET /api/signin-policy': async ({ me }) => {
      need(me);
      const policy = await signinPolicy(db);
      return { mine: ruleFor(policy, me.role), ...(can(me, 'settings.manage') ? { policy, defaults: DEFAULT_RULE, methods: ONLINE_METHODS,
        screenOffMinutes: screenOffMinutes(await getSetting(db, 'tablet_screen_off', null)), phoneIdleMinutes: await phoneIdleSetting(db), allCodes: await allCodes(db) } : {}) };
    },

    // קביעת הכלל לתפקיד (או מחיקתו: rule: null). מנהל לא יכול להגביל את התפקיד שלו עצמו, כדי שלא יינעל בחוץ.
    // שדה שלא נשלח (online או idleMinutes) נשאר כמו שהיה: "שמירה" במסך, שלא מציג את idleMinutes, לא מאפסת אותו.
    'POST /api/signin-policy': async ({ me, body }) => {
      need(me, 'settings.manage');
      const role = String(body.role ?? '');
      if (!/^[a-z_]{2,30}$/.test(role)) throw fail(400, 'תפקיד לא תקין');
      if (role === me.role && body.rule) throw fail(400, 'אי אפשר להגביל את דרכי הכניסה של התפקיד שלך עצמך');
      const current = (await getSetting(db, 'signin_policy', null)) ?? { roles: {} };
      const roles = { ...(current.roles ?? {}) };
      if (body.rule) {
        const was = roles[role] ? cleanRule(roles[role]) : null;
        roles[role] = cleanRule({ online: body.rule.online ?? was?.online, idleMinutes: body.rule.idleMinutes ?? was?.idleMinutes });
      } else delete roles[role];
      await db.tx(async q => {
        await q.query("INSERT INTO settings (key, value) VALUES ('signin_policy', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ roles })]);
        await audit(q, { userId: me.id, action: 'settings.signin_policy', entity: 'settings', entityId: role, after: roles[role] ?? null });
      });
      return { ok: true, policy: { roles } };
    },

    // round 16: the tablets' screen timeout (minutes without a touch; 0 = Android's own), and the switch that gives every allowed
    // user a personal code (personal_code_all). Both reach the tablets in their next report.
    // The phone app (24.11): phoneIdleMinutes, back to the code screen on a phone after so long without a touch (0 = only on
    // "יציאה"); a phone hears it in its next report (loginStates), with no new app.
    'POST /api/tablet/settings': async ({ me, body }) => {
      need(me, 'settings.manage');
      const out = {};
      await db.tx(async q => {
        if (body.screenOffMinutes !== undefined) {
          const m = Number(body.screenOffMinutes);
          if (!Number.isInteger(m) || m < 0 || m > 240) throw fail(400, 'זמן הכיבוי הוא 0 עד 240 דקות');
          await q.query("INSERT INTO settings (key, value) VALUES ('tablet_screen_off', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ minutes: m })]);
          out.screenOffMinutes = m;
        }
        if (body.phoneIdleMinutes !== undefined) {
          const m = body.phoneIdleMinutes === null || body.phoneIdleMinutes === '' ? NaN : Number(body.phoneIdleMinutes);
          if (!Number.isInteger(m) || m < 0 || m > PHONE_IDLE_MAX) throw fail(400, 'הזמן לחזרה למסך הקוד בטלפון הוא 0 עד 1440 דקות (0 = רק ב"יציאה")');
          await q.query("INSERT INTO settings (key, value) VALUES ('phone_idle', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ minutes: m })]);
          out.phoneIdleMinutes = m;
        }
        if (body.allCodes !== undefined) {
          await q.query("INSERT INTO settings (key, value) VALUES ('personal_code_all', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(body.allCodes === true)]);
          out.allCodes = body.allCodes === true;
        }
        await audit(q, { userId: me.id, action: 'settings.tablet', entity: 'settings', entityId: 'tablet', after: out });
      });
      return { ok: true, ...out };
    },

    // קוד הרושם של משתמש: האם נקבע ומתי (המשתמש עצמו, או מנהל משתמשים)
    'GET /api/tablet-code': async ({ me, url }) => {
      need(me);
      const id = String(url?.searchParams.get('id') || me.id);
      if (id !== me.id && !(await canManageUser(db, me, id))) throw fail(403, 'אין הרשאה');
      const row = (await db.query('SELECT tablet_pin IS NOT NULL AS set, tablet_pin_at, personal_code_allowed FROM users WHERE id = $1', [id])).rows[0];
      if (!row) throw fail(404, 'המשתמש לא נמצא');
      // round 16: whether he may have a personal code, and whether the caller may switch that
      return { set: row.set, at: row.tablet_pin_at ?? null, allowed: row.personal_code_allowed, eligible: await codeEligible(db, id), all: await allCodes(db),
        canAllow: id !== me.id ? true : can(me, 'users.manage') };
    },

    // קביעה, החלפה או מחיקה (code: null) של קוד הרושם. מנהל משתמשים לכל משתמש; כל משתמש לעצמו (אם הוא רושם נוכחות).
    'POST /api/tablet-code': async ({ me, body }) => {
      need(me);
      const id = String(body.id || me.id);
      // למשתמש אחר: מי שרשאי לנהל אותו (מנהל משתמשים, או משגיח לרושמים שלו). לעצמו: רק רושם, ואם כבר יש לו קוד, עם הקוד הנוכחי.
      if (id !== me.id) { if (!(await canManageUser(db, me, id))) throw fail(403, 'אין הרשאה'); }
      else if (body.code != null && body.code !== '' && !(await codeEligible(db, me.id))) throw fail(403, (await allCodes(db)) ? 'לחשבון שלך לא מותרת כניסה באמצעות קוד אישי' : 'הכניסה באמצעות קוד אישי עדיין לא הופעלה לכל התפקידים. בינתיים היא פתוחה לרושמים.');
      return setCode(me, id, body.code == null ? null : String(body.code).trim(), body.current);
    },

    // round 16: "אפשר כניסה באמצעות קוד אישי" for one user (whoever may manage him; an admin also for himself). Off: he leaves every
    // tablet at its next report and his name is no longer listed there; his code is kept for when it is switched on again.
    'POST /api/personal-code/allowed': async ({ me, body }) => {
      need(me);
      const id = String(body.id ?? '');
      if (!(await canManageUser(db, me, id)) || (id === me.id && !can(me, 'users.manage'))) throw fail(403, 'אין הרשאה');
      const allowed = body.allowed !== false;
      const at = now();
      await db.tx(async q => {
        const row = (await q.query('UPDATE users SET personal_code_allowed = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id', [id, allowed])).rows[0];
        if (!row) throw fail(404, 'המשתמש לא נמצא');
        if (!allowed) {
          const rows = (await q.query('UPDATE tablet_logins SET revoked_at = $2, revoked_by = $3 WHERE user_id = $1 AND revoked_at IS NULL RETURNING session_id', [id, at, me.id])).rows;
          if (rows.length) await q.query('UPDATE sessions SET revoked_at = COALESCE(revoked_at, $2), revoked_by = COALESCE(revoked_by, $3) WHERE id = ANY($1) AND ended_at IS NULL', [rows.map(r => r.session_id), at, me.id]);
        }
        await audit(q, { userId: me.id, action: allowed ? 'user.personal_code_allowed' : 'user.personal_code_disallowed', entity: 'user', entityId: id });
      });
      return { allowed };
    },

    // round 16: the prompt to choose a personal code, put off: it comes back at a sign-in 30 days from now (if there is still no code)
    'POST /api/personal-code/later': async ({ me }) => {
      need(me);
      const after = new Date(now().getTime() + 30 * 86_400_000);
      await db.query('UPDATE users SET personal_code_prompt_after = $2 WHERE id = $1', [me.id, after]);
      return { after };
    },

    // רשימת הרושמים לטאבלט מנוהל. הבקשה חתומה במפתח של הטאבלט (בלי עוגיה: גם כשאף אחד לא מחובר בו).
    // have: הרושמים שהטאבלט כבר מחזיק (מזהים). מי שחסר לו מקבל חיבור חדש (המפתח שלו נשלח רק עכשיו, פעם אחת).
    'POST /api/tablet/provision': async ({ body }) => {
      const deviceId = String(body.deviceId ?? '').slice(0, 40);
      const ts = Number(body.ts);
      const at = now();
      if (!deviceId || !Number.isFinite(ts) || Math.abs(at.getTime() - ts) > PROVISION_SKEW_MS) throw fail(400, 'בקשה לא תקינה (שעון הטאבלט?)');
      const device = (await db.query(`SELECT d.id, d.label, d.public_key, d.revoked_at, d.provision_ts, ${RULE_COLS}
        FROM devices d LEFT JOIN users mu ON mu.id = d.mesh_user_id WHERE d.id = $1`, [deviceId])).rows[0];
      if (!device || device.revoked_at) throw fail(403, 'הטאבלט לא רשום או שבוטל');
      if (!(await verifyText(device.public_key, provisionText(deviceId, ts), body.signature))) throw fail(403, 'חתימה שגויה');
      // "managed" comes from the app's report, signed by its own key (src/android.mjs), so nobody else can claim it for this tablet
      if (!device.native_key) throw fail(403, 'האפליקציה בטאבלט צריכה להתעדכן (דיווח חתום)');
      if (device.kind === 'phone') {
        // round 22 (the user, 23.11): a phone of the Play app gets the list too, when it was approved after a sign-in on it and
        // either Play Integrity vouched for it or a devices manager marked it trusted (src/mesh.mjs, codesAllowed)
        if (!codesAllowed(device, at)) throw fail(403, 'הטלפון עוד לא מקבל קוד אישי: צריך אימות Play Integrity, או שמנהל יסמן אותו "מכשיר מהימן" במסך הטאבלטים.');
      } else {
        if (device.native_info?.deviceOwner !== true) throw fail(403, 'רק טאבלט מנוהל של האפליקציה מקבל את רשימת הרושמים');
        // and a devices manager enrolled or approved it, so a registrar who enrolled his own browser cannot collect everyone's sessions
        // round 12: the approval is for the report key the tablet had when a manager approved it (a new key needs a new approval)
        if (!device.registrars_approved || device.registrars_key !== device.native_key.x) throw fail(403, 'הטאבלט עוד לא אושר לרושמים. מנהל מאשר אותו במסך הטאבלטים.');
      }
      // a request is used once: an older or repeated one (copied on the way) is refused
      if (device.provision_ts != null && ts <= Number(device.provision_ts)) throw fail(409, 'בקשה ישנה');
      await db.query('UPDATE devices SET provision_ts = $2 WHERE id = $1 AND (provision_ts IS NULL OR provision_ts < $2)', [deviceId, ts]);
      const have = new Set((Array.isArray(body.have) ? body.have : []).map(String));
      const policy = await signinPolicy(db);
      // the phone app (24.11): on a phone every account goes back to the code screen by the phone's setting, not by its role's rule
      const phoneIdle = device.kind === 'phone' ? await phoneIdleSetting(db) : null;
      const legacy = legacyApp(device.native_info);
      const registrars = await tabletRegistrars(db, legacy);
      const wanted = new Set(registrars.map(r => r.id));
      const rows = (await db.query(`SELECT t.id, t.user_id, t.session_id, s.ended_at, s.revoked_at AS session_revoked, s.expires_at
        FROM tablet_logins t JOIN sessions s ON s.id = t.session_id WHERE t.device_id = $1 AND t.revoked_at IS NULL`, [deviceId])).rows;
      const valid = r => !r.ended_at && !r.session_revoked && new Date(r.expires_at) > at;
      const accounts = [];
      const removed = [];
      await db.tx(async q => {
        // rows the tablet no longer needs, or lost (not in "have"), or whose session ended: closed
        for (const r of rows) {
          if (wanted.has(r.user_id) && valid(r) && have.has(r.id)) continue;
          await q.query('UPDATE tablet_logins SET revoked_at = $2 WHERE id = $1', [r.id, at]);
          await q.query('UPDATE sessions SET ended_at = COALESCE(ended_at, $2) WHERE id = $1', [r.session_id, at]);
          if (have.has(r.id)) removed.push(r.id);
        }
        for (const id of have) if (!rows.some(r => r.id === id)) removed.push(id);
        for (const u of registrars) {
          const rule = ruleFor(policy, u.role);
          const kept = rows.find(r => r.user_id === u.id && valid(r) && have.has(r.id));
          const base = { userId: u.id, name: u.display_name, code: u.tablet_pin, codeAt: u.tablet_pin_at, idleMinutes: phoneIdle ?? rule.idleMinutes };
          if (kept) { accounts.push({ loginId: kept.id, sessionId: kept.session_id, ...base }); continue; }
          const session = await createSession(q, u.id, deviceId, { userAgent: `rishum tablet ${device.label}`.slice(0, 120), method: 'tablet-code' });
          await q.query('UPDATE sessions SET expires_at = $2 WHERE id = $1', [session.id, new Date(at.getTime() + TABLET_SESSION_DAYS * 86_400_000)]);
          const id = `tl-${newId(16)}`;
          await q.query('INSERT INTO tablet_logins (id, device_id, user_id, session_id, created_at) VALUES ($1,$2,$3,$4,$5)', [id, deviceId, u.id, session.id, at]);
          accounts.push({ loginId: id, sessionId: session.id, sessionKey: session.key, ...base });
        }
        const added = accounts.filter(a => a.sessionKey).length;
        if (added || removed.length) await audit(q, { deviceId, action: 'tablet.registrars_synced', entity: 'device', entityId: deviceId, after: { added, removed: removed.length, total: accounts.length } });
      });
      // round 22: by the full name in Hebrew alphabetical order, as in the users' settings (the app shows the list in this order)
      accounts.sort((x, y) => HE_NAMES.compare(x.name ?? '', y.name ?? '') || String(x.userId).localeCompare(String(y.userId)));
      // the phone app (24.11): the phone's setting once more for the device itself (app 1.7.0: Signin.apply), for whoever is in
      // through the site (a one-time code, a passkey), who is not an account of the list
      return { serverTime: at.toISOString(), cookieName, registrars: await registrarsKey(db, legacy), accounts, removed, ...(phoneIdle != null ? { phoneIdleMinutes: phoneIdle } : {}) };
    },

    // אישור טאבלט לרושמים (מסך הטאבלטים): טאבלט שרשם מי שאינו מנהל מכשירים לא מקבל את רשימת הרושמים עד שמאשרים אותו.
    // ביטול האישור מוציא ממנו את כל הרושמים (החיבורים שלו בטאבלט מסתיימים בדיווח הבא שלו).
    'POST /api/tablet/approve': async ({ me, body }) => {
      need(me, 'devices.manage');
      const deviceId = String(body.deviceId ?? '');
      const approved = body.approved !== false;
      const device = (await db.query('SELECT id, label, revoked_at, registrars_approved, native_key, kind FROM devices WHERE id = $1', [deviceId])).rows[0];
      if (!device) throw fail(404, 'הטאבלט לא נמצא');
      if (device.revoked_at) throw fail(400, 'הטאבלט בוטל');
      if (approved && device.kind === 'phone') throw fail(400, 'טלפון לא מקבל את רשימת הרושמים. רק טאבלט מנוהל של הישיבה.');
      if (approved && !device.native_key) throw fail(400, 'הטאבלט עוד לא שלח דיווח חתום (האפליקציה צריכה להתעדכן). אפשר לאשר אחרי שיופיע "חתום" במסך הטאבלטים.');
      const at = now();
      let removed = 0;
      await db.tx(async q => {
        // the approval is tied to the tablet's report key now (round 12)
        await q.query('UPDATE devices SET registrars_approved = $2, registrars_key = $3 WHERE id = $1', [deviceId, approved, approved ? device.native_key.x : null]);
        if (!approved) removed = await dropDeviceLogins(q, deviceId, at, me.id);
        if (approved !== device.registrars_approved || removed) {
          await audit(q, { userId: me.id, action: approved ? 'device.registrars_approved' : 'device.registrars_unapproved', entity: 'device', entityId: deviceId, after: { label: device.label, removed } });
        }
      });
      return { approved, removed };
    },

    // round 22 (the user, 23.11): "a trusted device", for a phone of the Play app: it gets the personal codes without Play
    // Integrity. The same permission as approving a tablet. The mark is for the phone's key now (a reinstall needs it again).
    // Off: every account leaves the phone (its logins end), and its next report says there is no list.
    'POST /api/devices/trusted': async ({ me, body }) => {
      need(me, 'devices.manage');
      const deviceId = String(body.deviceId ?? '');
      const trusted = body.trusted !== false;
      const device = (await db.query('SELECT id, label, revoked_at, native_key, kind, trusted_key FROM devices WHERE id = $1', [deviceId])).rows[0];
      if (!device) throw fail(404, 'הטלפון לא נמצא');
      if (device.revoked_at) throw fail(400, 'הטלפון בוטל');
      if (device.kind !== 'phone') throw fail(400, 'הסימון "מכשיר מהימן" הוא לטלפון. טאבלט מאשרים ב"אישור לרושמים".');
      if (trusted && !device.native_key?.x) throw fail(400, 'הטלפון עוד לא שלח דיווח חתום. אפשר לסמן אחרי שמישהו נכנס בו.');
      const at = now();
      let removed = 0;
      const was = !!device.trusted_key && device.trusted_key === device.native_key?.x;
      await db.tx(async q => {
        await q.query('UPDATE devices SET trusted_key = $2, trusted_by = $3, trusted_at = $4 WHERE id = $1', [deviceId, trusted ? device.native_key.x : null, me.id, at]);
        if (!trusted) removed = await dropDeviceLogins(q, deviceId, at, me.id);
        if (trusted !== was || removed) await audit(q, { userId: me.id, deviceId, action: trusted ? 'device.trusted' : 'device.untrusted', entity: 'device', entityId: deviceId, after: { label: device.label, removed } });
      });
      return { trusted, removed };
    },

    // הרושמים שהטאבלט מחזיק (מסך הטאבלטים)
    'GET /api/tablet/logins': async ({ me, url }) => {
      need(me, 'devices.manage');
      const deviceId = String(url?.searchParams.get('deviceId') ?? '');
      const rows = deviceId ? (await db.query(`SELECT t.id, t.user_id, u.display_name, t.created_at, s.last_seen_at
        FROM tablet_logins t JOIN users u ON u.id = t.user_id JOIN sessions s ON s.id = t.session_id
        WHERE t.device_id = $1 AND t.revoked_at IS NULL AND s.ended_at IS NULL ORDER BY u.display_name`, [deviceId])).rows : [];
      return { logins: rows.map(r => ({ id: r.id, userId: r.user_id, name: r.display_name, createdAt: r.created_at, lastSeenAt: r.last_seen_at ?? null })) };
    },
  };
}
