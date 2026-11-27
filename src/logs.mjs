// יומנים למנהל: פעולות, כניסות, תקלות, משלוחי הודעות, ומצב המערכת.
import { can } from './permissions.mjs';
import { getSetting, displayNames, audit } from './store.mjs';
import { hebrewDate } from './schedule.mjs';
import { toBin } from './recycle-bin.mjs';
import { TEST_FREE } from './test-groups.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const PAGE = 60;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

const MARK_LABEL = { present: 'נוכח', late: 'איחור', absent: 'חסר', clear: 'בלי רישום', cleared: 'בלי רישום' };
const REASON_LABEL = { home: 'נסיעה הביתה', family_event: 'אירוע משפחתי', medical: 'רפואי', shlichus: 'שליחות', ohel: 'נסיעה לאוהל', military: 'צבא', other: 'אחר' };
const FIELD_LABEL = { last_name: 'שם משפחה', first_name: 'שם פרטי לתצוגה', first_name_full: 'שם פרטי מלא', nickname: 'כינוי', first_name_en: 'שם פרטי באנגלית', last_name_en: 'שם משפחה באנגלית', phone: 'פלאפון', phone_alt: 'פלאפון נוסף',
  email: 'מייל', birth_date: 'תאריך לידה לועזי', birth_hebrew: 'תאריך לידה עברי', kvutza_year: 'שנת קבוצה', dorm_id: 'פנימייה', dorm_room: 'חדר', group_id: 'קבוצה', yeshiva_id: 'ישיבה', father_name: 'שם האב', dorm_unit: 'פנימייה',
  mother_name: 'שם האם', father_phone: 'טלפון האב', mother_phone: 'טלפון האם', parents_phone_alt: 'טלפון נוסף של ההורים', father_email: 'מייל האב', mother_email: 'מייל האם', father_occupation: 'עיסוק האב', mother_occupation: 'עיסוק האם',
  address: 'כתובת', city: 'עיר', country: 'מדינה', postal_code: 'מיקוד', acceptance_terms: 'תנאי קבלה' };
/** פעולות שאדמין יכול לבטל מתוך היומן */
const UNDOABLE = new Set(['attendance.edit', 'approval.create', 'approval.cancel', 'approval.restore', 'approval.update', 'student.update', 'note.create', 'document.delete']);
const STUDENT_COLUMNS = new Set(['last_name', 'first_name', 'first_name_full', 'nickname', 'first_name_en', 'last_name_en', 'phone', 'phone_alt', 'email', 'birth_date', 'birth_hebrew', 'kvutza_year', 'dorm_id', 'dorm_room', 'group_id', 'yeshiva_id', 'father_name', 'dorm_unit', 'acceptance_terms']);

// round 11 (bot-selfreg): what the self-registration writes next to the phone fields of a student.update (not fields: not listed)
const NOT_FIELDS = new Set(['source', 'contact', 'evantName', 'match', 'label', 'aiConfidence', 'aiReason', 'aiModel', 'sharedWith', 'manual', 'undo']);
/** תיאור קריא של פעולה מהיומן: מה בדיוק השתנה, ממה למה */
function describe(r, { sedarim }) {
  const b = r.before ?? {}, a = r.after ?? {};
  const mark = (status, minutes) => (status ? `${MARK_LABEL[status] ?? status}${status === 'late' && minutes != null ? ` (${minutes} דק׳)` : ''}` : 'בלי רישום');
  const range = x => `${x.startsOn ? hebrewDate(x.startsOn) : ''}${x.startSeder ? ` · ${sedarim.get(x.startSeder) ?? ''}` : ''} עד ${x.endsOn ? hebrewDate(x.endsOn) : ''}${x.endSeder ? ` · ${sedarim.get(x.endSeder) ?? ''}` : ''}`;
  switch (r.action) {
    case 'attendance.edit': return `${sedarim.get(a.sederId) ?? 'סדר'} · ${a.date ? hebrewDate(a.date) : ''}: ${mark(r.before?.status, r.before?.late_minutes)} ← ${mark(a.status, a.lateMinutes)}`;
    case 'approval.create': return `${REASON_LABEL[a.reason] ?? ''} · ${range(a)} · ${a.studentIds?.length ?? 0} תלמידים`;
    case 'approval.update': return `${REASON_LABEL[b.reason] ?? ''}, ${range(b)} ← ${REASON_LABEL[a.reason] ?? ''}, ${range(a)}${(b.studentIds?.length ?? 0) !== (a.studentIds?.length ?? 0) ? ` · תלמידים: ${b.studentIds?.length ?? 0} ← ${a.studentIds?.length ?? 0}` : ''}`;
    case 'student.update': case 'family.update': return Object.keys(a).filter(k => !NOT_FIELDS.has(k)).map(k => `${FIELD_LABEL[k] ?? k}: ${b[k] == null || b[k] === '' ? 'ריק' : `"${b[k]}"`} ← ${a[k] == null || a[k] === '' ? 'ריק' : `"${a[k]}"`}`).join(' · ');
    case 'attendance.restore': return `${a.date ? hebrewDate(a.date) : ''}: רישום שנדחה שוחזר (${a.reason ?? ''})`;
    case 'declaration.sign': return `${a.seder ?? ''} · ${a.date ? hebrewDate(a.date) : ''}: ${a.registrar ?? ''} (${a.marks ?? 0} רישומים)`;
    case 'student.status': return `${{ active: 'פעיל', suspended: 'מושהה', trial: 'ניסיון', left: 'עזב' }[a.status] ?? a.status}, מ־${a.startsOn ? hebrewDate(a.startsOn) : ''}${a.endsOn ? ` עד ${hebrewDate(a.endsOn)}` : ''}`;
    case 'note.create': return a.visibility === 'external' ? 'הערה חיצונית' : 'הערה פנימית';
    case 'note.classify': case 'document.classify': return `${b.visibility === 'internal' ? 'פנימי' : 'חיצוני'} ← ${a.visibility === 'internal' ? 'פנימי' : 'חיצוני'}${a.title ? ` · ${a.title}` : ''}`;
    case 'document.upload': case 'document.delete': case 'document.update': return a.title ?? '';
    case 'settings.save': return `שונו: ${Object.keys(a).join(', ')}`;
    case 'mail.send': return `${a.subject ?? ''} · אל ${(a.to ?? []).join(', ')}`;
    case 'audit.undo': return `בוטלה פעולה מהיומן (${a.undid ?? ''})`;
    // round 11 (bot-selfreg): "התאמה של AI" (with the model's reasoning) or "התאמה לפי השם", for a number from self-registration in Evant
    case 'evant.selfreg.match': return `${a.label ?? ''}: "${a.evantName ?? ''}"${a.confidence != null ? ` (${Math.round(a.confidence * 100)}%)` : ''}${a.reason ? ` · ${a.reason}` : ''}${a.sharedWith?.length ? ' · מספר משותף עם תלמיד אחר' : ''}`;
    default: return '';
  }
}

export function logRoutes({ db, status = async () => ({}), routes = null }) {
  async function studentNames() {
    const rows = (await db.query('SELECT id, last_name, first_name, nickname, father_name FROM students')).rows;
    return displayNames(rows);
  }

  return {
    'GET /api/logs': async ({ me, url }) => {
      need(me, 'audit.view');
      const p = url.searchParams;
      const type = ['audit', 'logins', 'faults', 'messages', 'marks'].includes(p.get('type')) ? p.get('type') : 'audit';
      const q = (p.get('q') ?? '').trim().slice(0, 160);
      const from = ISO.test(p.get('from') ?? '') ? p.get('from') : null;
      const to = ISO.test(p.get('to') ?? '') ? p.get('to') : null;
      const page = Math.max(0, Math.min(500, Number(p.get('page')) || 0));
      const order = p.get('order') === 'oldest' ? 'ASC' : 'DESC';
      const like = `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
      const names = await studentNames();
      const range = (col, args) => {
        let sql = '';
        if (from) { args.push(from); sql += ` AND ${col} >= $${args.length}::date`; }
        if (to) { args.push(to); sql += ` AND ${col} < ($${args.length}::date + 1)`; }
        return sql;
      };
      const size = Math.max(10, Math.min(200, Number(p.get('size')) || PAGE));
      const paging = args => { args.push(size + 1, page * size); return ` LIMIT $${args.length - 1} OFFSET $${args.length}`; };
      const out = (rows, total = null) => ({ type, page, size, total, pages: total == null ? null : Math.max(1, Math.ceil(total / size)), hasMore: rows.length > size, rows: rows.slice(0, size) });

      if (type === 'audit' || type === 'logins') {
        const args = [];
        // כניסות: גם ניסיונות כושלים, חסימות (עם קוד שגיאה), מפתחות גישה וניתוקים מרחוק (auth.*)
        let where = type === 'logins' ? "(a.action IN ('user.login','user.logout','user.password_reset') OR a.action LIKE 'auth.%')"
          : "a.action NOT IN ('user.login','user.logout','auth.login_failed','auth.blocked','auth.bot_failed','auth.session_ended_remote')";
        where += range('a.at', args);
        if (q) {
          // גם לפי שם התלמיד שהפעולה נעשתה עליו
          const ids = [...names].filter(([, name]) => String(name).includes(q)).map(([id]) => id).slice(0, 300);
          args.push(like, ids);
          where += ` AND (a.action ILIKE $${args.length - 1} OR a.entity_id ILIKE $${args.length - 1} OR u.display_name ILIKE $${args.length - 1} OR u.email ILIKE $${args.length - 1} OR a.after::text ILIKE $${args.length - 1} OR a.entity_id = ANY($${args.length}))`;
        }
        const total = (await db.query(`SELECT count(*)::int AS n FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE ${where}`, args)).rows[0].n;
        const rows = (await db.query(`SELECT a.id, a.at, a.action, a.entity, a.entity_id, a.before, a.after, a.user_id, u.display_name AS user_name, u.role AS user_role, d.label AS device
          FROM audit_log a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN devices d ON d.id = a.device_id
          WHERE ${where} ORDER BY a.id ${order}${paging(args)}`, args)).rows;
        const sedarim = new Map((await db.query('SELECT id, name FROM sedarim')).rows.map(x => [x.id, x.name]));
        const ids = rows.map(r => String(r.id));
        const undone = new Set(ids.length ? (await db.query("SELECT entity_id FROM audit_log WHERE action = 'audit.undo' AND entity_id = ANY($1)", [ids])).rows.map(x => x.entity_id) : []);
        const admin = me.role === 'admin';
        // אישור: שמות התלמידים שעליהם הוא חל
        const approvalStudents = r => (r.entity === 'approval' ? (r.after?.studentIds ?? r.before?.studentIds ?? []).map(id => names.get(id)).filter(Boolean).slice(0, 6).join(', ') : null);
        return out(rows.map(r => ({ id: Number(r.id), at: r.at, action: r.action, entity: r.entity, entityId: r.entity_id,
          target: r.entity === 'student' ? names.get(r.entity_id) ?? r.entity_id : approvalStudents(r) || r.entity_id,
          // round 12: a change a parent or a student made in the parents' portal is written as user "portal:parent" / "portal:student"
          user: r.user_name ?? (String(r.user_id ?? '').startsWith('portal:') ? `האזור האישי (${{ parent: 'הורה', student: 'תלמיד' }[String(r.user_id).slice(7)] ?? 'הורה'})` : 'מערכת'), role: r.user_role, device: r.device, before: r.before, after: r.after,
          summary: describe(r, { sedarim }), undone: undone.has(String(r.id)), undoable: admin && !!routes && UNDOABLE.has(r.action) && !undone.has(String(r.id)) })), total);
      }
      if (type === 'faults') {
        const args = [];
        let where = 'true' + range('f.at', args);
        const sev = p.get('severity');
        if (['info', 'warn', 'error'].includes(sev)) { args.push(sev); where += ` AND f.severity = $${args.length}`; }
        if (q) { args.push(like); where += ` AND (f.summary ILIKE $${args.length} OR f.kind ILIKE $${args.length} OR u.display_name ILIKE $${args.length} OR f.details::text ILIKE $${args.length})`; }
        const rows = (await db.query(`SELECT f.*, u.display_name AS user_name, d.label AS device FROM faults f
          LEFT JOIN users u ON u.id = f.user_id LEFT JOIN devices d ON d.id = f.device_id WHERE ${where} ORDER BY f.id ${order}${paging(args)}`, args)).rows;
        return out(rows.map(r => ({ id: r.id, at: r.at, kind: r.kind, severity: r.severity, summary: r.summary, details: r.details, user: r.user_name, device: r.device,
          studentId: r.student_id, student: r.student_id ? names.get(r.student_id) ?? null : null })));
      }
      if (type === 'messages') {
        const args = [];
        let where = 'true' + range('m.created_at', args);
        const st = p.get('status');
        if (['sent', 'failed', 'uncertain', 'skipped', 'queued'].includes(st)) { args.push(st); where += ` AND r.status = $${args.length}`; }
        if (q) { args.push(like); where += ` AND (r.address ILIKE $${args.length} OR u.display_name ILIKE $${args.length} OR r.error ILIKE $${args.length})`; }
        const rows = (await db.query(`SELECT r.id, m.created_at, m.id AS message_id, m.kind, r.channel, r.audience, r.address, r.status, r.error, r.sent_at, r.student_id, u.display_name AS user_name
          FROM message_recipients r JOIN messages m ON m.id = r.message_id LEFT JOIN users u ON u.id = m.created_by
          WHERE ${where} ORDER BY r.id ${order}${paging(args)}`, args)).rows;
        return out(rows.map(r => ({ id: r.id, at: r.sent_at ?? r.created_at, messageId: r.message_id, kind: r.kind, channel: r.channel, audience: r.audience, address: r.address,
          status: r.status, error: r.error, studentId: r.student_id, student: names.get(r.student_id) ?? null, user: r.user_name })));
      }
      // marks: יומן הרישומים המלא, כולל שעת הלחיצה המדויקת
      const args = [];
      let where = 'true' + range('e.marked_at', args);
      const outcome = p.get('outcome');
      if (['applied', 'rejected'].includes(outcome)) { args.push(outcome); where += ` AND e.outcome = $${args.length}`; }
      if (q) { args.push(like); where += ` AND (u.display_name ILIKE $${args.length} OR s.last_name ILIKE $${args.length} OR s.first_name ILIKE $${args.length} OR e.outcome_reason ILIKE $${args.length})`; }
      // round 22: a mark that came through the Bluetooth mesh: the device that delivered it, and how long after its signed time
      const rows = (await db.query(`SELECT e.id, e.marked_at, e.received_at, e.on_date, e.status, e.late_minutes, e.outcome, e.outcome_reason, e.source, e.student_id, sd.name AS seder, u.display_name AS user_name, d.label AS device,
          (SELECT min(x.signed_at) FROM seder_declarations x WHERE x.seder_id = e.seder_id AND x.on_date = e.on_date AND x.user_id = e.user_id) AS signed_at,
          e.via_device_id, vd.label AS via_label, e.via_delay_ms
        FROM attendance_events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN devices d ON d.id = e.device_id LEFT JOIN sedarim sd ON sd.id = e.seder_id
        LEFT JOIN devices vd ON vd.id = e.via_device_id
        LEFT JOIN students s ON s.id = e.student_id WHERE ${where} ORDER BY e.marked_at ${order}${paging(args)}`, args)).rows;
      const rejectedIds = rows.filter(r => r.outcome === 'rejected').map(r => String(r.id));
      // כמה פעמים כל רישום שנדחה שוחזר (אפשר לשחזר שוב, למשל אחרי שמישהו שינה את המשבצת בינתיים)
      const restored = new Map(rejectedIds.length ? (await db.query("SELECT entity_id, count(*)::int AS n FROM audit_log WHERE action = 'attendance.restore' AND entity_id = ANY($1) GROUP BY entity_id", [rejectedIds])).rows.map(x => [x.entity_id, x.n]) : []);
      return out(rows.map(r => ({ id: r.id, at: r.marked_at, receivedAt: r.received_at, date: iso(r.on_date), dateHebrew: hebrewDate(iso(r.on_date)), status: r.status, lateMinutes: r.late_minutes,
        outcome: r.outcome, reason: r.outcome_reason, source: r.source ?? null, studentId: r.student_id, student: names.get(r.student_id) ?? null, seder: r.seder, user: r.user_name, device: r.device, restorable: me.role === 'admin' && r.outcome === 'rejected', restored: restored.get(String(r.id)) ?? 0, afterDeclaration: !!r.signed_at && new Date(r.marked_at) > new Date(r.signed_at),
        ...(r.via_device_id ? { via: r.via_label ?? r.via_device_id, viaDelayMs: r.via_delay_ms == null ? null : Number(r.via_delay_ms) } : {}) })));
    },

    // שחזור רישום שהשרת דחה (למשל חתימה פגומה או חלון שנסגר): אדמין מחליט שהוא נכון, והוא נרשם כתיקון של צוות.
    // הרישום המקורי נשאר ביומן כפי שהיה, והשחזור נרשם ביומן הפעולות.
    'POST /api/marks/restore': async ({ me, body, ip }) => {
      need(me, 'audit.view');
      if (me.role !== 'admin') throw fail(403, 'רק אדמין יכול לשחזר רישום שנדחה');
      if (!routes) throw fail(503, 'שחזור אינו זמין');
      const e = (await db.query("SELECT id, student_id, seder_id, on_date::text AS d, status, late_minutes, outcome, outcome_reason FROM attendance_events WHERE id = $1", [String(body.id ?? '')])).rows[0];
      if (!e) throw fail(404, 'הרישום לא נמצא');
      if (e.outcome !== 'rejected') throw fail(409, 'הרישום הזה לא נדחה');
      await routes['POST /api/attendance/set']({ me, ip, url: new URL('http://local/'), req: { headers: {} }, res: null,
        body: { studentId: e.student_id, sederId: e.seder_id, date: e.d, status: e.status, lateMinutes: e.status === 'late' ? e.late_minutes : null } });
      await audit(db, { userId: me.id, action: 'attendance.restore', entity: 'attendance_event', entityId: e.id, after: { studentId: e.student_id, sederId: e.seder_id, date: e.d, status: e.status, reason: e.outcome_reason } });
      return { ok: true };
    },

    // ביטול פעולה מתוך היומן (אדמין בלבד): מחזיר את המצב שהיה לפניה. הביטול עצמו נרשם ביומן, ואפשר לבטל כל פעולה פעם אחת.
    'POST /api/logs/undo': async ({ me, body, ip }) => {
      need(me, 'audit.view');
      if (me.role !== 'admin') throw fail(403, 'רק אדמין יכול לבטל פעולה מהיומן');
      if (!routes) throw fail(503, 'ביטול פעולות אינו זמין');
      const row = (await db.query('SELECT * FROM audit_log WHERE id = $1', [Number(body.id)])).rows[0];
      if (!row || !UNDOABLE.has(row.action)) throw fail(400, 'את הפעולה הזו אי אפשר לבטל מכאן');
      if ((await db.query("SELECT 1 FROM audit_log WHERE action = 'audit.undo' AND entity_id = $1", [String(row.id)])).rows.length) throw fail(409, 'הפעולה הזו כבר בוטלה');
      const b = row.before ?? {}, a = row.after ?? {};
      const call = (route, payload) => routes[route]({ me, body: payload, ip, url: new URL('http://local/'), req: { headers: {} }, res: null });
      if (row.action === 'attendance.edit') {
        const prev = row.before?.status && row.before.status !== 'cleared' ? row.before.status : 'clear';
        await call('POST /api/attendance/set', { studentId: row.entity_id, sederId: a.sederId, date: a.date, status: prev, lateMinutes: prev === 'late' ? row.before.late_minutes ?? null : null });
      } else if (row.action === 'approval.create' || row.action === 'approval.restore') await call('POST /api/approvals/cancel', { id: row.entity_id });
      else if (row.action === 'approval.cancel') await call('POST /api/approvals/restore', { id: row.entity_id });
      else if (row.action === 'approval.update') {
        await call('POST /api/approvals/update', { id: row.entity_id, studentIds: b.studentIds, reasons: [b.reason, ...(b.extraReasons ?? [])], startsOn: b.startsOn, startSeder: b.startSeder, endsOn: b.endsOn, endSeder: b.endSeder,
          recurrenceWeekdays: b.weekdays ?? [], recurrenceUntil: b.recurrenceUntil ?? null, noteParents: b.noteParents ?? '' });
      } else if (row.action === 'student.update') {
        const cols = Object.keys(b).filter(c => STUDENT_COLUMNS.has(c));
        if (!cols.length) throw fail(400, 'אין ביומן את הערכים הקודמים של הפעולה הזו');
        const now = (await db.query(`SELECT ${cols.join(', ')} FROM students WHERE id = $1`, [row.entity_id])).rows[0];
        if (!now) throw fail(404, 'התלמיד לא נמצא');
        await db.tx(async q => {
          await q.query(`UPDATE students SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [row.entity_id, ...cols.map(c => b[c])]);
          await audit(q, { userId: me.id, action: 'student.update', entity: 'student', entityId: row.entity_id, before: Object.fromEntries(cols.map(c => [c, now[c] instanceof Date ? iso(now[c]) : now[c]])), after: Object.fromEntries(cols.map(c => [c, b[c]])) });
        });
      } else if (row.action === 'note.create') {
        // ההערה עוברת לסל המחזור (אדמין יכול להחזיר אותה)
        await db.tx(async q => {
          const n = (await q.query('UPDATE student_notes SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING student_id, visibility, body_plain', [Number(row.entity_id)])).rows[0];
          if (n) await toBin(q, { kind: 'note', refId: row.entity_id, studentId: n.student_id, label: n.visibility === 'external' ? String(n.body_plain ?? '').slice(0, 80) : 'הערה פנימית', by: me.id });
        });
      } else if (row.action === 'document.delete') {
        await db.query('UPDATE documents SET deleted_at = NULL WHERE id = $1', [row.entity_id]);
        await db.query("UPDATE recycle_bin SET restored_at = now(), restored_by = $2 WHERE kind = 'document' AND ref_id = $1 AND restored_at IS NULL AND purged_at IS NULL", [row.entity_id, me.id]);
      }
      await audit(db, { userId: me.id, action: 'audit.undo', entity: 'audit', entityId: String(row.id), after: { undid: row.action, target: row.entity_id } });
      return { ok: true };
    },

    // מצב המערכת: חיבורים, נפחים ומספרים עיקריים
    'GET /api/system/status': async ({ me }) => {
      need(me, 'audit.view');
      const one = async sql => (await db.query(sql)).rows[0];
      const [students, users, devices, marksToday, faults, queue, size, sessions, lastMark] = await Promise.all([
        one(`SELECT count(*)::int AS n FROM students s WHERE s.deleted_at IS NULL AND (s.exit_on IS NULL OR s.exit_on > CURRENT_DATE) AND ${TEST_FREE}`),   // round 22: not a test group
        one('SELECT count(*)::int AS n FROM users WHERE is_active'),
        one('SELECT count(*)::int AS n FROM devices WHERE revoked_at IS NULL'),
        one("SELECT count(*)::int AS n FROM attendance_events WHERE received_at > now() - interval '24 hours'"),
        one("SELECT count(*) FILTER (WHERE severity = 'error')::int AS errors, count(*) FILTER (WHERE severity = 'warn')::int AS warns FROM faults WHERE at > now() - interval '7 days'"),
        one("SELECT count(*)::int AS n FROM message_recipients WHERE status IN ('queued','uncertain')"),
        one("SELECT pg_total_relation_size('student_photos')::bigint AS photos, pg_total_relation_size('documents')::bigint AS documents, pg_database_size(current_database())::bigint AS db").catch(() => ({})),
        one('SELECT count(*)::int AS n FROM sessions WHERE ended_at IS NULL AND expires_at > now()'),
        one('SELECT max(received_at) AS at FROM attendance_events'),
      ]);
      // הטבלאות הגדולות במסד המשותף (מערכת הרישום והאזור האישי), כדי לראות מה תופס את המקום
      const largest = (await db.query(`SELECT n.nspname AS schema, c.relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') ORDER BY 3 DESC LIMIT 12`).catch(() => ({ rows: [] }))).rows;
      return {
        counts: { students: students.n, users: users.n, devices: devices.n, marks24h: marksToday.n, sessions: sessions.n, queuedMessages: queue.n },
        faults7d: faults, lastMarkAt: lastMark.at,
        storage: { photos: Number(size.photos ?? 0), documents: Number(size.documents ?? 0), database: Number(size.db ?? 0),
          largest: largest.map(r => ({ name: `${r.schema}.${r.name}`, bytes: Number(r.bytes) })) },
        integrations: await status(),
        parentSmsEnabled: (await getSetting(db, 'parent_sms_enabled', false)) === true,
        version: process.env.HEROKU_SLUG_COMMIT?.slice(0, 7) ?? process.env.SOURCE_VERSION?.slice(0, 7) ?? 'מקומי',
        releasedAt: process.env.HEROKU_RELEASE_CREATED_AT ?? null,
      };
    },
  };
}
