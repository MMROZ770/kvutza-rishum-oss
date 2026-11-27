// Round 22: the Google Play reviewer account (docs/decisions.md, "חריג יחיד: חשבון הבודקים").
//
// In production nobody signs in with a password, except one account that the admin marks in the database (by its id, not by its
// name) as the account of Google's reviewers. It signs in with a username and a password through "Reviewer sign-in" on the
// sign-in page, only while the admin keeps it on, and it reads its test group and nothing else:
// - loadPrincipal (src/store.mjs) gives it a fixed read-only principal, whatever role, exceptions or scope were saved for it;
//   can() and canAccessStudent() (src/permissions.mjs) look at that principal first.
// - guardReviewer() below lets it call only an allowlist: the reads of the dashboard, the students list, the student card and the
//   attendance of its group (and what those screens load), and signing in and out. Every other route, reads included, is refused
//   before it runs, so a route added later shows it nothing. The screens, the internal assistant and the MCP connection all call
//   the same routes, so all of them pass here.
// - It is never on the tablets' personal-code list (codeEligible in src/tablet-signin.mjs).
// The setting play_reviewer = { enabled, userId, groupId, passwordAt }: no migration. The password is only a hash, in
// users.password_hash (the same scrypt as every password, src/security.mjs), typed by the admin in the users screen; on purpose
// it has no AI or MCP tool, so it never passes through an AI (src/play-reviewer-routes.mjs).
import { REVIEWER_ONLY } from './permissions.mjs';

export const REVIEWER_KEY = 'play_reviewer';
export const REVIEWER_MIN_PASSWORD = 16;
export { REVIEWER_ONLY };

const fail = (status, message) => Object.assign(new Error(message), { status, reason: 'read-only' });
const refuse = (status, message) => Object.assign(new Error(message), { status });

// Google's reviewers do not read Hebrew: everything this account can be told is in English and in Hebrew
export const REVIEWER_TEXT = Object.freeze({
  readOnly: 'This review account is read-only: nothing can be changed. · חשבון הבודקים לקריאה בלבד: אי אפשר לשנות נתונים.',
  noAi: 'The review account has no AI assistant and no AI connections. · לחשבון הבודקים אין עוזר AI ואין חיבורי AI.',
  off: 'Reviewer sign-in is turned off. · כניסת הבודקים כבויה.',
  passwordOnly: 'This account signs in only through "Reviewer sign-in". · החשבון הזה נכנס רק דרך "כניסת בודקים".',
  notHere: 'This part of the system is not open to the review account. · החלק הזה של המערכת לא פתוח לחשבון הבודקים.',
});

const parse = v => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return null; } };
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** the setting, cleaned: { enabled, userId, groupId, passwordAt } */
export function cleanReviewer(raw) {
  const v = parse(raw);
  return { enabled: v?.enabled === true, userId: text(v?.userId), groupId: text(v?.groupId), passwordAt: text(v?.passwordAt) };
}
export async function reviewerConfig(db) {
  return cleanReviewer((await db.query('SELECT value FROM settings WHERE key = $1', [REVIEWER_KEY])).rows[0]?.value ?? null);
}
/** the sign-in page offers "Reviewer sign-in" only while the account is on */
export const reviewerOn = async db => { const c = await reviewerConfig(db); return c.enabled && !!c.userId; };

/** whether userId is the reviewer account, by the setting (raw, as read from the database) */
export const isReviewerOf = (raw, userId) => !!userId && cleanReviewer(raw).userId === String(userId);

/**
 * The fixed principal of the reviewer account (src/store.mjs loadPrincipal): read-only, its test group only. Nothing saved for the
 * user (role, exceptions, groups, classes, "all students", students allowed one by one) counts. While the account is off: null,
 * so no session of that user works at all (a phone or a browser still signed in is signed out at its next request).
 * @param {{ id: string, display_name: string, email?: string|null, phone?: string|null, has_password?: boolean }} u
 */
export function reviewerPrincipal(u, raw) {
  const { groupId, enabled } = cleanReviewer(raw);
  if (!enabled) return null;
  return { id: u.id, name: u.display_name, role: 'readonly', email: u.email ?? null, phone: u.phone ?? null, overrides: new Map(),
    scopes: { groups: new Set(groupId ? [groupId] : []), classes: new Set() }, studentOverrides: new Map(), scopeAll: false,
    mustChangePassword: false, canChangePassword: false, hasPassword: !!u.has_password, addRoles: [], grantPermissions: [], reviewer: true };
}

/**
 * Called by every sign-in (checkSigninMethod in src/tablet-signin.mjs).
 * @returns {Promise<string|null>} null: not the reviewer account, the usual policy applies. '': the reviewer account may sign in this
 *   way now. Otherwise: why it may not (a password only, and only while the admin keeps it on).
 */
export async function reviewerSigninProblem(db, userId, method) {
  if (!userId) return null;
  const cfg = await reviewerConfig(db);
  if (cfg.userId !== String(userId)) return null;
  if (!cfg.enabled) return REVIEWER_TEXT.off;
  return method === 'password' ? '' : REVIEWER_TEXT.passwordOnly;
}

// ===== the guard on the routes: an allowlist =====

/** what the reviewer account may still call with POST: signing in and out, the session's keep-alive, marks (checked by the
 *  signature of the device that made them, not by the cookie), and the advanced filter of the students list (it only counts) */
export const REVIEWER_POST = Object.freeze(new Set(['POST /api/logout', 'POST /api/session/ping',
  'POST /api/login/password', 'POST /api/login/code/request', 'POST /api/login/code/verify', 'POST /api/login/regcode', 'POST /api/login/bot-fault',
  'POST /api/passkeys/login/options', 'POST /api/passkeys/login/verify', 'POST /api/marks', 'POST /api/marks/confirm', 'POST /api/filters/match']));
/**
 * The reads it may call: what the dashboard, the students list, the student card and the attendance table load (recorded in a real
 * browser), all of them limited to its test group by canAccessStudent; its own account (who it is, its display preferences, its
 * sessions and passkeys); the clock, the live channel's heartbeat and the sign-in page. Every other read is refused.
 */
export const REVIEWER_GET = Object.freeze(new Set(['GET /api/me', 'GET /api/prefs', 'GET /api/time', 'GET /api/health', 'GET /api/live', 'GET /api/session/check',
  'GET /api/login/options', 'GET /api/altcha/challenge', 'GET /api/sessions', 'GET /api/passkeys',
  'GET /api/lookups', 'GET /api/dashboard', 'GET /api/dashboard/day', 'GET /api/students', 'GET /api/student', 'GET /api/student/photo', 'GET /api/attendance',
  'GET /api/events/student', 'GET /api/chavrutas']));

/**
 * What a read on the allowlist still carries that is not for the reviewer account, taken out of its answer after the route ran.
 * The student card: an approval shared with students of other groups names only its own group's students, and its internal note
 * (written for the staff) is not shown. Marks that came through the Bluetooth mesh do not name the devices (their names may carry
 * people's names), once the card has them.
 */
const REVIEWER_SCRUB = {
  'GET /api/student': async (db, me, out) => {
    if (!out || typeof out !== 'object' || out.raw) return out;
    const ids = [...new Set((Array.isArray(out.approvals) ? out.approvals : []).flatMap(a => a?.studentIds ?? []))];
    const mine = new Set(ids.length ? (await db.query('SELECT id FROM students WHERE id = ANY($1) AND group_id = ANY($2)', [ids, [...me.scopes.groups]])).rows.map(r => r.id) : []);
    return { ...out,
      ...(Array.isArray(out.approvals) ? { approvals: out.approvals.map(a => ({ ...a, studentIds: (a.studentIds ?? []).filter(x => mine.has(x)), noteInternal: null })) } : {}),
      ...(Array.isArray(out.relayed) ? { relayed: out.relayed.map(r => ({ ...r, device: null, via: null })) } : {}) };
  },
};
const NO_AI = /^[A-Z]+ \/api\/(ai|mcp|oauth)\b/;
/** why the reviewer account may not call this route, or null */
export function reviewerRefusal(key) {
  if (NO_AI.test(key)) return REVIEWER_TEXT.noAi;
  if (key.startsWith('GET ')) return REVIEWER_GET.has(key) ? null : REVIEWER_TEXT.notHere;
  return REVIEWER_POST.has(key) ? null : REVIEWER_TEXT.readOnly;
}

/**
 * The reviewer account's user in the users screen: its password is set only in its own section (16 characters and more, by the
 * admin), its username only by the admin, and it never resets its password by a code.
 */
async function protectReviewerUser(db, me, body, key) {
  const id = body?.id != null ? String(body.id) : null;
  if (!id) return;
  const cfg = await reviewerConfig(db);
  if (cfg.userId !== id) return;
  if (key === 'POST /api/users/save' && body.password) throw refuse(403, 'את הסיסמה של חשבון הבודקים קובע רק האדמין, בחלק "חשבון הבודקים של Google Play" במסך המשתמשים.');
  if (body.username !== undefined && me?.role !== 'admin') {
    const current = (await db.query('SELECT username FROM users WHERE id = $1', [id])).rows[0]?.username ?? '';
    const next = String(body.username ?? '').trim().replace(/\s+/g, ' ');
    if (current.toLowerCase() !== next.toLowerCase()) throw refuse(403, 'את שם המשתמש של חשבון הבודקים משנה רק האדמין.');
  }
  if (key === 'POST /api/users/save') body.canChangePassword = false;
}
const USER_ROUTES = new Set(['POST /api/users/save', 'POST /api/users/rename']);

/**
 * Wraps, in place, every route: the reviewer account is refused, before the route runs, anything that is not on the allowlist.
 * Called once, after all the routes were added (src/server.mjs), like guardReadOnly.
 */
export function guardReviewer(routes, db) {
  for (const key of Object.keys(routes)) {
    if (routes[key].__reviewerGuard) continue;
    const inner = routes[key];
    const users = USER_ROUTES.has(key);
    const scrub = REVIEWER_SCRUB[key];
    const wrapped = async ctx => {
      const reviewer = !!ctx?.me?.reviewer;
      if (reviewer) { const why = reviewerRefusal(key); if (why) throw fail(403, why); }
      if (users) await protectReviewerUser(db, ctx?.me, ctx?.body, key);
      const out = await inner(ctx);
      return reviewer && scrub ? scrub(db, ctx.me, out) : out;
    };
    wrapped.__reviewerGuard = true;
    routes[key] = wrapped;
  }
  return routes;
}
