// גישה לנתונים: משתמשים, חיבורים, מכשירים, הגדרות ורשימת התלמידים לרישום.
import { newId, sha256 } from './security.mjs';
import { slotsBetween, addDays } from './schedule.mjs';
import { canAccessStudent, can } from './permissions.mjs';
import { fullFirstName } from './names.mjs';
import { isReviewerOf, reviewerPrincipal, REVIEWER_KEY } from './play-reviewer.mjs';
// round 23: the reminder's server facts are src/declarations.mjs's (reminderFactsFor); read through the namespace, so the roster works
// the same before that module exports them (the import is a cycle; neither module uses the other at load time)
import * as declarationsModule from './declarations.mjs';

export const SESSION_DAYS = 30;

export async function audit(q, { userId = null, deviceId = null, action, entity = null, entityId = null, before = null, after = null }) {
  await q.query(
    'INSERT INTO audit_log (user_id, device_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [userId, deviceId, action, entity, entityId, before && JSON.stringify(before), after && JSON.stringify(after)],
  );
}

export async function getSetting(db, key, fallback) {
  const r = await db.query('SELECT value FROM settings WHERE key = $1', [key]);
  return r.rows[0]?.value ?? fallback;
}

export async function loadPrincipal(db, userId) {
  const u = (await db.query(`SELECT id, display_name, role, is_active, email, phone, scope_all, must_change_password, can_change_password, password_hash IS NOT NULL AS has_password,
    add_roles, grant_permissions, (SELECT value FROM settings WHERE key = $2) AS play_reviewer FROM users WHERE id = $1 AND deleted_at IS NULL`, [userId, REVIEWER_KEY])).rows[0];
  if (!u || !u.is_active) return null;
  // round 22: the Google Play reviewer account reads its test group only, whatever was saved for it; while it is off, nothing (src/play-reviewer.mjs)
  if (isReviewerOf(u.play_reviewer, u.id)) return reviewerPrincipal(u, u.play_reviewer);
  const overrides = new Map((await db.query('SELECT permission, granted FROM user_permission_overrides WHERE user_id = $1', [userId])).rows.map(r => [r.permission, r.granted]));
  const scopes = { groups: new Set(), classes: new Set() };
  for (const r of (await db.query('SELECT scope_kind, scope_id FROM user_scopes WHERE user_id = $1', [userId])).rows) {
    (r.scope_kind === 'group' ? scopes.groups : scopes.classes).add(r.scope_id);
  }
  const studentOverrides = new Map((await db.query('SELECT student_id, allowed FROM user_student_overrides WHERE user_id = $1', [userId])).rows.map(r => [r.student_id, r.allowed]));
  return { id: u.id, name: u.display_name, role: u.role, email: u.email, phone: u.phone, overrides, scopes, studentOverrides,
    scopeAll: u.scope_all, mustChangePassword: u.must_change_password, canChangePassword: u.can_change_password, hasPassword: u.has_password,
    addRoles: u.add_roles ?? null, grantPermissions: u.grant_permissions ?? null };
}

// ===== חיבורים =====
/** meta: מאיזה דפדפן (userAgent), מאיזו כתובת (ip), ואיך נכנסו (method: password / code / passkey) — לרשימת "החיבורים שלי" */
export async function createSession(db, userId, deviceId = null, meta = {}) {
  const id = newId(9);
  const key = newId(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.query('INSERT INTO sessions (id, key_hash, user_id, device_id, expires_at, user_agent, ip, method, passkey_id, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())',
    [id, sha256(key), userId, deviceId, expires, meta.userAgent ? String(meta.userAgent).slice(0, 300) : null, meta.ip ? String(meta.ip).slice(0, 64) : null, meta.method ?? null, meta.passkeyId ?? null]);
  return { id, key, expires };
}

/** חיבור בתוקף: לא הסתיים, לא פג, ולא נותק מרחוק */
export async function sessionByKey(db, key) {
  if (!key) return null;
  const r = await db.query('SELECT * FROM sessions WHERE key_hash = $1 AND ended_at IS NULL AND revoked_at IS NULL AND expires_at > now()', [sha256(key)]);
  return r.rows[0] ?? null;
}

/**
 * מכשיר שנותק מרחוק פנה לשרת: זה הרגע שבו הוא יוצא מהחשבון. מכאן החיבור מסתיים, ורישומים שנחתמו בו אחרי הרגע הזה יידחו.
 * רישומים שנחתמו לפני כן (למשל בטאבלט שהיה בלי אינטרנט) נשארים תקפים.
 */
export async function endRevokedSession(db, key) {
  if (!key) return null;
  const r = await db.query('UPDATE sessions SET ended_at = now() WHERE key_hash = $1 AND revoked_at IS NOT NULL AND ended_at IS NULL RETURNING id, user_id, device_id, revoked_by', [sha256(key)]);
  return r.rows[0] ?? null;
}

/** סיום חיבור. השורה נשארת, כדי שרישומי אופליין שנעשו לפני היציאה עדיין יאומתו. */
export async function endSession(db, sessionId) {
  await db.query('UPDATE sessions SET ended_at = now() WHERE id = $1 AND ended_at IS NULL', [sessionId]);
}

// ===== הגדרות הסדרים =====
/** round 23: the seder time rules (migration 055), in list order; dates and times as text. The same in src/cache.mjs (loadBase). */
export const SEDER_RULES_SQL = `SELECT id::int AS id, seder_id, sort_order, weekdays, rosh_chodesh, from_date::text AS from_date, until_date::text AS until_date,
  season, starts_at::text AS starts_at, ends_at::text AS ends_at, is_active, note FROM seder_rules ORDER BY sort_order, id`;

export async function loadScheduleConfig(db) {
  const [sedarim, schedules, overrides, vacations, rules] = await Promise.all([
    db.query('SELECT * FROM sedarim ORDER BY sort_order'),
    db.query('SELECT * FROM seder_schedules'),
    db.query('SELECT * FROM seder_day_overrides'),
    db.query('SELECT * FROM vacations'),
    db.query(SEDER_RULES_SQL),
  ]);
  return { sedarim: sedarim.rows, schedules: schedules.rows, overrides: overrides.rows, vacations: vacations.rows, rules: rules.rows };
}

/** השם המלא: משפחה ושם פרטי מלא (מה שנקבע לתלמיד, ואם לא נקבע: השם לתצוגה עם הקיצורים פתוחים, מ"מ -> מנחם מענדל) */
export const fullNameOf = s => `${s.last_name} ${s.first_name_full || fullFirstName(s.first_name)}`.trim();

/** שם לתצוגה: משפחה, פרטי; בכפילות מוסיפים כינוי או (ב"ר ...). */
export function displayNames(students) {
  const counts = new Map();
  for (const s of students) {
    const k = `${s.last_name}|${s.first_name}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return new Map(students.map(s => {
    let name = `${s.last_name} ${s.first_name}`;
    if (counts.get(`${s.last_name}|${s.first_name}`) > 1) {
      if (s.nickname) name += ` (${s.nickname})`;
      else if (s.father_name) name += ` (ב"ר ${s.father_name})`;
    }
    return [s.id, name];
  }));
}

/**
 * מה שהטאבלט צריך כדי לעבוד אופליין: רק השדות שרושם רשאי לראות.
 * round 23: the regular roster (no range) also carries declarationReminder: { unsigned, shown } of the last 8 days, the user's own
 * facts for the reminder to a registrar who did not sign (public/reminder-data.mjs). They come from reminderFactsFor(db, userId,
 * today) in src/declarations.mjs; while that module does not export it, the field is left out, and a device that sees no field
 * sends the server no "reminder shown" (public/offline.mjs, flushReminderShown). options.reminderFactsFor: for the tests (null = none).
 * @param {import('./db.mjs').Db} db
 */
export async function rosterFor(db, principal, today, range = {}, { reminderFactsFor = declarationsModule.reminderFactsFor } = {}) {
  // ברירת המחדל: הסדרים מאתמול עד שבוע קדימה, והרישומים של אתמול והיום. יום אחר (תיקון לאחור): range עם אותו תאריך בכל השדות.
  const { from = addDays(today, -1), to = addDays(today, 7), marksFrom = addDays(today, -1), marksTo = today } = range;
  const students = (await db.query(`
    SELECT s.id, s.last_name, s.first_name, s.first_name_full, s.nickname, s.father_name, s.photo_url, s.group_id, s.yeshiva_id, s.enrolled_on, s.exit_on,
           y.name AS yeshiva_name, g.name AS group_name, COALESCE(g.is_test, false) AS group_is_test,
           (SELECT extract(epoch FROM ph.updated_at)::bigint FROM student_photos ph WHERE ph.student_id = s.id) AS photo_v,
           (SELECT status FROM student_status_periods p WHERE p.student_id = s.id AND p.starts_on <= $1 ORDER BY starts_on DESC, id DESC LIMIT 1) AS status
    FROM students s
    LEFT JOIN yeshivot y ON y.id = s.yeshiva_id
    LEFT JOIN registration_groups g ON g.id = s.group_id
    WHERE s.deleted_at IS NULL
    ORDER BY s.last_name, s.first_name`, [today])).rows;
  const names = displayNames(students);
  const visible = students
    // round 22: a test group's students are not on the register screen nor on the tablets (src/test-groups.mjs)
    .filter(s => !s.group_is_test || principal?.reviewer)
    .filter(s => canAccessStudent(principal, { id: s.id, groupId: s.group_id }))
    .filter(s => (!s.exit_on || iso(s.exit_on) > today) && (!s.enrolled_on || iso(s.enrolled_on) <= addDays(today, 7)) && s.status !== 'left');
  const ids = visible.map(s => s.id);

  const config = await loadScheduleConfig(db);
  const defaultLate = Number(await getSetting(db, 'late_after_minutes', 15));
  const windowSetting = await getSetting(db, 'registration_window', { mode: 'after_end', minutes: 10 });
  const sederById = new Map(config.sedarim.map(s => [s.id, s]));
  const slots = slotsBetween(config, from, to).map(s => ({
    date: s.date, sederId: s.sederId, name: s.name, shortName: sederById.get(s.sederId)?.short_name ?? s.name, order: s.order,
    startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString(), cancelled: s.allCancelled,
    lateAfterMinutes: sederById.get(s.sederId)?.late_after_minutes ?? defaultLate,
  }));
  // round 15: a registrar does not learn who has an approval (approving is the mashgiach's decision). He marks everyone as usual;
  // a real mark of present beats an approval, and an absence never cancels one (src/attendance.mjs).
  const seesApprovals = can(principal, 'approvals.create') || can(principal, 'students.view_full');
  const approvals = ids.length && seesApprovals ? (await db.query(`
    SELECT a.id, a.starts_on, a.ends_on, a.recurrence_weekdays, a.recurrence_until,
           (SELECT sort_order FROM sedarim WHERE id = a.start_seder) AS start_order,
           (SELECT sort_order FROM sedarim WHERE id = a.end_seder) AS end_order,
           array_agg(x.student_id) AS student_ids
    FROM approvals a JOIN approval_students x ON x.approval_id = a.id
    WHERE a.cancelled_at IS NULL AND a.ends_on >= $1 AND a.starts_on <= $2 AND x.student_id = ANY($3)
    GROUP BY a.id`, [from, to, ids])).rows : [];
  const marks = ids.length ? (await db.query(
    'SELECT student_id, seder_id, on_date, status, marked_at, late_minutes, event_id FROM attendance_marks WHERE on_date >= $1 AND on_date <= $2 AND student_id = ANY($3)',
    [marksFrom, marksTo, ids])).rows : [];
  const lateRules = await getSetting(db, 'late_rules', []);
  const lateBySeder = groupId => Object.fromEntries((Array.isArray(lateRules) ? lateRules : []).filter(r => r.groupId === groupId).map(r => [r.sederId, r.minutes]));
  const groups = (await db.query('SELECT id, name, sort_order, late_after_minutes FROM registration_groups ORDER BY sort_order')).rows
    .map(g => ({ id: g.id, name: g.name, sort_order: g.sort_order, lateAfterMinutes: g.late_after_minutes, lateBySeder: lateBySeder(g.id) }));   // איחור לפי הקבוצה (המשגיח קובע); null = לפי הסדר
  const declarationReminder = Object.keys(range).length ? null : await reminderFor(reminderFactsFor, db, principal, today);
  return {
    today,
    ...(declarationReminder ? { declarationReminder } : {}),
    groups,
    students: visible.map(s => ({
      id: s.id, name: names.get(s.id), photoV: s.photo_v == null ? null : Number(s.photo_v), groupId: s.group_id, group: s.group_name,
      // round 15: a registrar does not learn who is suspended either; he sees every student the same way (the user: no sign of suspended or approved)
      yeshiva: s.yeshiva_name, suspended: seesApprovals && s.status === 'suspended', lastName: s.last_name, firstName: s.first_name, fullName: fullNameOf(s),
    })),
    slots,
    approvals: approvals.map(a => ({
      id: a.id, studentIds: a.student_ids, startsOn: iso(a.starts_on), endsOn: iso(a.ends_on),
      startOrder: a.start_order, endOrder: a.end_order, recurrenceWeekdays: a.recurrence_weekdays, recurrenceUntil: a.recurrence_until && iso(a.recurrence_until),
    })),
    // round 22: v, the cell's version (its event id): a mark made on top of it carries it, for the conflict rules (src/marks.mjs)
    marks: marks.map(m => ({ studentId: m.student_id, sederId: m.seder_id, date: iso(m.on_date), status: m.status, lateMinutes: m.late_minutes, markedAt: new Date(m.marked_at).toISOString(), v: String(m.event_id) })),
    registrationWindow: windowSetting,
    registrationWindowRules: await getSetting(db, 'registration_window_rules', []),
  };
}

/** the reminder's server facts for the roster, or null (no function yet, no user, or it failed: the roster never fails for it) */
async function reminderFor(reminderFactsFor, db, principal, today) {
  if (typeof reminderFactsFor !== 'function' || !principal?.id) return null;
  try {
    const r = await reminderFactsFor(db, principal.id, today);
    if (!r || typeof r !== 'object') return null;
    return { unsigned: Array.isArray(r.unsigned) ? r.unsigned : [], shown: Array.isArray(r.shown) ? r.shown : [], ...(Array.isArray(r.signed) ? { signed: r.signed } : {}) };
  } catch (err) {
    console.error('declarationReminder:', err?.message ?? err);
    return null;
  }
}

const iso = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
