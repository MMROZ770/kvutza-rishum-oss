// קליטת רישומי נוכחות חתומים מהטאבלטים.
// הרשומה מתקבלת גם אחרי יציאה מהחשבון: היא מאומתת לפי חתימת המכשיר ולפי החיבור שהיה פעיל ברגע הרישום.
import { verifyEventSignature } from './security.mjs';
import { loadPrincipal, loadScheduleConfig, getSetting, audit } from './store.mjs';
import { canAccessStudent, canMarkAt, registrationWindow, windowFor } from './permissions.mjs';
import { slotsBetween } from './schedule.mjs';
import { recordFault, FAULT_TEXT } from './faults.mjs';
import { cacheFor } from './cache.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = new Set(['present', 'late', 'absent', 'clear']);
const MAX_FUTURE_MS = 5 * 60_000;      // רישום "מהעתיד" מעל 5 דקות = שעון שגוי
const SESSION_SKEW_MS = 2 * 60_000;
const LATE_ARRIVAL_MS = 10 * 60_000;     // רשומה שהגיעה יותר מ־10 דקות אחרי שליחה מוצלחת מאותו מכשיר
// round 22: a mark that came through the Bluetooth mesh is checked against the registration window at its signed time,
// with this much clock skew allowed either way (src/mesh.mjs, docs/mesh-protocol.md)
export const MESH_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * @param {import('./db.mjs').Db} db
 * @param {any[]} events
 * @param {Date} [now]
 * @param {{ mesh?: { relayId: string } }} [opts] mesh: the marks came through the Bluetooth mesh, delivered by relayId
 *   (always taken late: the window by the signed time, no "arrived after the device synced", and the device that signed
 *   them is not marked as synced)
 * @returns {Promise<{ id: string, result: 'applied'|'duplicate'|'rejected', reason?: string }[]>}
 */
export async function ingestEvents(db, events, now = new Date(), opts = {}) {
  if (!Array.isArray(events) || events.length > 500) throw Object.assign(new Error('bad batch'), { status: 400 });
  // לוח הסדרים וחלון הרישום מגיעים מהמטמון שבזיכרון השרת (מתעדכן בכל שינוי), במקום חמש שאילתות בכל שליחה
  const base = await cacheFor(db).base();
  const config = base.config;
  const windowSetting = base.settings.get('registration_window') ?? { mode: 'after_end', minutes: 10 };
  const windowRules = base.settings.get('registration_window_rules') ?? [];
  const principals = new Map();
  const results = [];
  const mesh = opts.mesh ?? null;
  const rulesFrom = await conflictRulesFrom(db);
  for (const event of events) {
    results.push(await ingestOne(db, event, now, { config, windowSetting, windowRules, principals, mesh, rulesFrom }));
  }
  // זמן השליחה המוצלחת האחרונה מכל מכשיר, לזיהוי שעון שהוזז אחורה. round 22: not for marks another device delivered through
  // the mesh (the device that signed them sent nothing; its own older marks may still come directly, and must not look late).
  if (mesh) return results;
  const devices = [...new Set(events.filter((e, i) => results[i].result !== 'rejected').map(e => e.deviceId))];
  for (const deviceId of devices) await db.query('UPDATE devices SET last_seen_at = $2, last_sync_at = $2 WHERE id = $1', [deviceId, now]);
  return results;
}

async function ingestOne(db, e, now, ctx) {
  const id = String(e?.id ?? '');
  try {
    return await ingestChecked(db, e, id, now, ctx);
  } catch (error) {
    // רשומה פגומה אחת לא מפילה את כל האצווה
    console.error('ingest failed', id, error.message);
    return { id, result: 'rejected', reason: 'server-error' };
  }
}

const validDate = d => ISO_DATE.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;

/** round 22: when the conflict rules start (the migration wrote the deploy time); null = never (the old rule only) */
async function conflictRulesFrom(db) {
  const v = await getSetting(db, 'conflict_rules_from', null);
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
}

// ===== round 22: the conflict rules (docs/decisions.md, "עבודה בלי רשת וסנכרון") =====
const PRECEDENCE = { present: 3, late: 2, absent: 1 };
/** who wrote a value: 'staff' (any role but registrar, or an import) or 'registrar'; null when unknown (old data) */
export const writerRank = (role, userId = null) => (role === 'registrar' ? 'registrar' : role ? 'staff' : String(userId ?? '').startsWith('import:') ? 'staff' : null);

/**
 * Should an incoming mark replace the cell's current value?
 * - The rules hold only for a mark signed from the moment they started (rulesFrom). Before it: the old rule, the latest time wins.
 * - Two marks of the same device are never concurrent (one device marks one after the other): the latest time wins.
 * - The device saw the current value (its baseVersion is the cell's version): its mark comes after it and replaces it.
 * - Concurrent: the mark carries the version its device saw (null = an empty cell) and the cell changed since; a mark without
 *   a version (an older page) is concurrent when it was signed before the current value was written.
 * - Concurrent: staff over registrar; then present over late over absent; otherwise the latest time wins, as before.
 * current: { status, marked_at, event_id, written_at, writer, writer_role, writer_device } or undefined;
 * incoming: { id, deviceId, status ('cleared' for a clear), markedAt: Date, rank: 'staff'|'registrar', baseVersion: string|null|undefined }
 * @returns {{ apply: boolean, reason: string|null }}
 */
export function decideCell(current, incoming, rulesFrom) {
  if (!current) return { apply: true, reason: null };
  const currentAt = new Date(current.marked_at).getTime();
  const at = incoming.markedAt.getTime();
  const latest = () => {
    const newer = at > currentAt || (at === currentAt && incoming.id > current.event_id);
    if (!newer) return { apply: false, reason: 'older-than-current' };
    const conflict = current.status !== incoming.status && current.status !== 'cleared' && incoming.status !== 'cleared' && Math.abs(currentAt - at) < 10 * 60_000;
    return { apply: true, reason: conflict ? `conflict-replaced:${current.status}` : null };
  };
  if (!rulesFrom || at < rulesFrom.getTime()) return latest();
  // one device marks one after the other: two of its own marks are never concurrent, whatever order they arrive in (the mesh)
  if (current.writer_device && incoming.deviceId && current.writer_device === incoming.deviceId) return latest();
  const hasBase = incoming.baseVersion !== undefined;
  if (hasBase && incoming.baseVersion === current.event_id) return { apply: true, reason: null };
  const writtenAt = current.written_at ? new Date(current.written_at).getTime() : currentAt;
  if (!hasBase && at >= writtenAt) return latest();
  const theirs = writerRank(current.writer_role, current.writer);
  if (incoming.rank && theirs && incoming.rank !== theirs) {
    return incoming.rank === 'staff' ? { apply: true, reason: `concurrent-won:staff:${current.status}` } : { apply: false, reason: `concurrent-kept:staff:${current.status}` };
  }
  const p = PRECEDENCE[incoming.status], q = PRECEDENCE[current.status];
  if (p && q && p !== q) {
    return p > q ? { apply: true, reason: `concurrent-won:status:${current.status}` } : { apply: false, reason: `concurrent-kept:status:${current.status}` };
  }
  return latest();
}

async function ingestChecked(db, e, id, now, ctx) {
  if (!UUID.test(id) || !STATUSES.has(e.status) || !validDate(e.date) || typeof e.studentId !== 'string' || typeof e.sederId !== 'string') {
    return { id, result: 'rejected', reason: 'malformed' };
  }
  // round 22: the cell version the device saw: a version id, or null for an empty cell (signed with the mark, src/security.mjs)
  if (Object.hasOwn(e, 'baseVersion') && e.baseVersion !== null && !UUID.test(String(e.baseVersion))) return { id, result: 'rejected', reason: 'malformed' };
  if (e.lateMinutes != null && (e.status !== 'late' || !Number.isInteger(e.lateMinutes) || e.lateMinutes < 0 || e.lateMinutes > 600)) {
    return { id, result: 'rejected', reason: 'malformed' };
  }
  const deviceTime = new Date(e.deviceTime);
  const offset = Number.isFinite(e.clockOffsetMs) && Math.abs(e.clockOffsetMs) < 7 * 86_400_000 ? e.clockOffsetMs : NaN;
  let markedAt = new Date(deviceTime.getTime() + offset);
  if (Number.isNaN(markedAt.getTime()) || Math.abs(markedAt.getTime() - now.getTime()) > 400 * 86_400_000) {
    return { id, result: 'rejected', reason: 'malformed' };
  }
  if ((await db.query('SELECT 1 FROM attendance_events WHERE id = $1', [id])).rows.length) return { id, result: 'duplicate' };

  const device = (await db.query('SELECT * FROM devices WHERE id = $1', [e.deviceId])).rows[0];
  if (!device) return reject(db, e, markedAt, 'unknown-device');
  // רישום שנחתם לפני ביטול המכשיר מתקבל (רישום אופליין אמיתי לפני גניבה); אחרי הביטול נדחה.
  if (device.revoked_at && new Date(device.revoked_at) <= markedAt) return reject(db, e, markedAt, 'device-revoked');
  if (!(await verifyEventSignature(device.public_key, e))) return reject(db, e, markedAt, 'bad-signature');

  const session = (await db.query('SELECT * FROM sessions WHERE id = $1', [e.sessionId])).rows[0];
  const sessionEnd = session && new Date(session.ended_at ?? session.expires_at);
  if (!session || session.user_id !== e.userId
      || markedAt < new Date(new Date(session.created_at).getTime() - SESSION_SKEW_MS)
      || markedAt > new Date(sessionEnd.getTime() + SESSION_SKEW_MS)) {
    return reject(db, e, markedAt, 'session-not-valid-at-mark-time');
  }
  // החיבור חייב להיות שייך למכשיר שחתם, כך שחתימה ממכשיר אחד לא "משאילה" חיבור של מכשיר אחר.
  if (session.device_id !== e.deviceId) return reject(db, e, markedAt, 'session-not-bound-to-device');

  if (!ctx.principals.has(e.userId)) ctx.principals.set(e.userId, await loadPrincipal(db, e.userId));
  const principal = ctx.principals.get(e.userId);
  const student = (await db.query('SELECT id, group_id FROM students WHERE id = $1', [e.studentId])).rows[0];
  if (!principal || !student) return reject(db, e, markedAt, 'unknown-user-or-student');

  // מכאן: רשומה אמיתית מתלמיד ומכשיר מוכרים. הכל מוכרע אוטומטית, בלי תור לבדיקת אדם:
  //  - סדר שלא מתקיים, תלמיד מחוץ להיקף או רישום מחוץ לחלון: נדחה, ומתועד ברשימת התקלות.
  //  - שעון טאבלט לא אמין (מקדים, או רשומה שהגיעה הרבה אחרי שליחה מאוחרת ממנה): קובעת שעת ההגעה לשרת.
  //    אם באותה שעה עדיין מותר לרשום, הרישום מתקבל; אחרת הוא נדחה.
  const slot = slotsBetween(ctx.config, e.date, e.date).find(s => s.sederId === e.sederId);
  if (!slot) return autoReject(db, e, markedAt, 'no-such-seder-that-day', now, ctx);
  if (!canAccessStudent(principal, { id: student.id, groupId: student.group_id })) return autoReject(db, e, markedAt, 'student-out-of-scope', now, ctx);
  let suspect = null;
  if (markedAt.getTime() - now.getTime() > MAX_FUTURE_MS) suspect = 'clock-ahead';
  // round 22: a mark that came through the mesh is always taken late: its device did not hold it back, others carried it
  else if (!ctx.mesh && device.last_sync_at && new Date(device.last_sync_at).getTime() > markedAt.getTime() + LATE_ARRIVAL_MS) suspect = 'arrived-after-device-synced';
  // round 12: a device cannot sign a mark from before it existed (enrolling a new browser key must not open past days)
  else if (device.enrolled_at && markedAt.getTime() < new Date(device.enrolled_at).getTime() - SESSION_SKEW_MS) suspect = 'before-device-enrolled';
  const strict = registrationWindow(slot, windowFor(ctx.windowRules, ctx.windowSetting, e.sederId, student.group_id));
  // round 22: through the mesh the window is checked at the signed time, with the clock skew allowed either way
  const window = ctx.mesh ? { opens: new Date(strict.opens.getTime() - MESH_CLOCK_SKEW_MS), closes: new Date(strict.closes.getTime() + MESH_CLOCK_SKEW_MS) } : strict;
  const claimedAt = markedAt;
  if (suspect) markedAt = now;
  if (!canMarkAt(principal, markedAt, window)) return autoReject(db, e, claimedAt, suspect ?? 'outside-registration-window', now, ctx);
  if (suspect) {
    await recordFault(db, { kind: 'attendance', severity: 'info', summary: `${FAULT_TEXT[suspect]} הרישום התקבל לפי שעת השרת.`,
      details: { reason: suspect, eventId: id, sederId: e.sederId, date: e.date, claimedAt }, userId: e.userId, deviceId: e.deviceId, studentId: e.studentId });
  }

  return db.tx(async q => {
    // נעילה לפי תלמיד+סדר+תאריך: כל הרשומות לאותו תא מעובדות אחת אחרי השנייה, גם כשאין עדיין שורה.
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${e.studentId}|${e.sederId}|${e.date}`]);
    if ((await q.query('SELECT 1 FROM attendance_events WHERE id = $1', [id])).rows.length) return { id, result: 'duplicate' };
    // the current value, who wrote it and when. The cell's version is its event id: every write gives the cell a new one.
    const current = (await q.query(`SELECT m.status, m.marked_at, m.event_id, x.received_at AS written_at, x.user_id AS writer, u.role AS writer_role, x.device_id AS writer_device
      FROM attendance_marks m LEFT JOIN attendance_events x ON x.id = m.event_id LEFT JOIN users u ON u.id = x.user_id
      WHERE m.student_id = $1 AND m.seder_id = $2 AND m.on_date = $3`, [e.studentId, e.sederId, e.date])).rows[0];
    const status = e.status === 'clear' ? 'cleared' : e.status;   // ניקוי נשמר כמצב, כדי שרשומה ישנה לא תחזיר את הסימון
    // הכרעה דטרמיניסטית: השעה המאוחרת קובעת; בשעה זהה, מזהה הרשומה הגבוה. round 22: and the conflict rules (decideCell)
    const verdict = decideCell(current, { id, deviceId: e.deviceId, status, markedAt, rank: writerRank(principal.role),
      baseVersion: Object.hasOwn(e, 'baseVersion') ? e.baseVersion ?? null : undefined }, ctx.rulesFrom);
    const reason = verdict.reason;                       // נשמר ביומן בלבד
    if (verdict.apply) {
      await q.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (student_id, seder_id, on_date) DO UPDATE SET status = EXCLUDED.status, marked_at = EXCLUDED.marked_at, event_id = EXCLUDED.event_id, late_minutes = EXCLUDED.late_minutes`,
        [e.studentId, e.sederId, e.date, status, markedAt, id, status === 'late' ? (e.lateMinutes ?? null) : null]);
    }
    await insertEvent(q, e, markedAt, 'applied', reason ?? (suspect ? `server-time:${suspect}` : null), now, ctx);
    return { id, result: 'applied', ...(reason ? { reason } : {}) };
  });
}

/**
 * received_at: the server's time of arrival, on the same clock as the rest of the ingest (the conflict rules compare a mark's
 * signed time with it). round 22: a mark that came through the mesh keeps the device that delivered it (when another device
 * did) and how long after its signed time it arrived.
 */
async function insertEvent(q, e, markedAt, outcome, reason, now = new Date(), ctx = {}) {
  const via = ctx.mesh?.relayId && ctx.mesh.relayId !== e.deviceId ? ctx.mesh.relayId : null;
  const signedAt = new Date(e.deviceTime).getTime() + (Number.isFinite(e.clockOffsetMs) ? e.clockOffsetMs : 0);
  const delay = ctx.mesh && Number.isFinite(signedAt) ? Math.max(0, now.getTime() - signedAt) : null;
  const r = await q.query(`INSERT INTO attendance_events
    (id, student_id, seder_id, on_date, status, marked_at, device_time, clock_offset_ms, user_id, session_id, device_id, signature, outcome, outcome_reason, late_minutes, received_at, via_device_id, via_delay_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [e.id, e.studentId, e.sederId, e.date, e.status, markedAt, new Date(e.deviceTime), e.clockOffsetMs ?? 0, e.userId, e.sessionId ?? null, e.deviceId ?? null, e.signature ?? null, outcome, reason, e.status === 'late' ? (e.lateMinutes ?? null) : null,
      now, via, delay]);
  return r.rows.length > 0;
}

/** רשומה חתומה ותקינה שהכללים לא מאפשרים לקבל: נשמרת ביומן הנוכחות כ"נדחתה" (כדי שהטאבלט יידע), ומתועדת ברשימת התקלות. */
async function autoReject(db, e, markedAt, reason, now = new Date(), ctx = {}) {
  const inserted = await insertEvent(db, e, markedAt, 'rejected', reason, now, ctx);
  if (!inserted) return { id: String(e.id), result: 'duplicate' };
  const text = FAULT_TEXT[reason] ?? 'רישום שלא התקבל.';
  await recordFault(db, { kind: 'attendance', severity: 'warn', summary: text.includes('לא התקבל') ? text : `${text} הרישום לא התקבל, כי חלון הרישום כבר נסגר.`,
    details: { reason, eventId: e.id, sederId: e.sederId, date: e.date, status: e.status, markedAt }, userId: e.userId, deviceId: e.deviceId, studentId: e.studentId });
  return { id: String(e.id), result: 'rejected', reason };
}

async function reject(db, e, markedAt, reason) {
  // רשומה שנדחתה לא נכנסת ליומן הנוכחות (אולי היא מזויפת), אבל נרשמת ביומן הפעולות וברשימת התקלות.
  await recordFault(db, { kind: 'attendance', severity: 'error', summary: FAULT_TEXT[reason] ?? 'רישום שלא התקבל.',
    details: { reason, eventId: String(e.id), sederId: e.sederId, date: e.date }, userId: typeof e.userId === 'string' ? e.userId : null,
    deviceId: typeof e.deviceId === 'string' ? e.deviceId : null });
  await audit(db, { userId: e.userId ?? null, deviceId: e.deviceId ?? null, action: 'attendance.rejected', entity: 'attendance_event', entityId: String(e.id), after: { reason, studentId: e.studentId, date: e.date, sederId: e.sederId, markedAt } });
  return { id: String(e.id), result: 'rejected', reason };
}

/** הטאבלט שואל: אילו מהרשומות ששלחתי באמת שמורות? רק אחרי אישור כזה הוא מוחק אותן מהמכשיר. */
export async function confirmStored(db, ids) {
  const clean = (Array.isArray(ids) ? ids : []).filter(x => UUID.test(String(x))).slice(0, 1000);
  if (!clean.length) return [];
  const rows = (await db.query('SELECT id, outcome, outcome_reason FROM attendance_events WHERE id = ANY($1::uuid[])', [clean])).rows;
  return rows.map(r => ({ id: r.id, outcome: r.outcome, reason: r.outcome_reason }));
}
