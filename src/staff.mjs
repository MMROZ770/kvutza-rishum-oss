// ממשקי הצוות: מסד התלמידים, כרטיס תלמיד, נוכחות, אישורים, משתמשים, מכשירים, הגדרות ובדיקת רישומים.
import { audit, getSetting, displayNames, fullNameOf, loadScheduleConfig } from './store.mjs';
import { allCodes } from './tablet-signin.mjs';
import { fullFirstName } from './names.mjs';
import { attendanceRules, calcLine, APPROVAL_MODES } from './attendance.mjs';
import { can, canAccessStudent, ROLE_DEFAULTS, PERMISSIONS, SCOPED_ROLES, ADD_ROLE_DEFAULTS, addableRoles, canGrant, roleFits } from './permissions.mjs';
import { inUserDomain, givesOnlyOwn } from './user-domain.mjs';
import { addDays, hebrewDate, localDate, fixDefaultSlot, heldWeekdays, SEASONS } from './schedule.mjs';
import { assertNoRuleConflicts } from './seder-rules.mjs';   // round 23: a weekly table that, with the rules, makes a seder start after it ends is not saved
import { percentLabel, colorFor } from './attendance.mjs';
import { cacheFor } from './cache.mjs';
import { intlPhone, validEmail } from './phones.mjs';
import { newId, hashPassword } from './security.mjs';
import { revokeSessions } from './account-security.mjs';
import { waPresenceMap, studentPresence } from './wa-presence.mjs';
import { randomUUID } from 'node:crypto';
import { toBin } from './recycle-bin.mjs';
import { LIST_COLS, withMeshFields } from './mesh.mjs';
import { showsTest, testsParam } from './test-groups.mjs';
import { parentSameAsStudent } from '../public/contact-checks.mjs';   // task 6.10: a parent's e-mail or phone that is the student's own
import { columnIdOf, isMainSeder } from '../public/shared/summary-columns.mjs';

// round 22: the late seders that also have an approval, only where there is one (like the minutes): { index: true }
const sparseApproved = s => (s.approved ? { approved: Object.fromEntries(s.approved.map((a, i) => [i, a]).filter(([, a]) => a)) } : {});
/** a report's student as the screens get it: the cells as one string (a character per seder), the late minutes only where there are */
const gridStudent = s => ({ ...s, cells: s.cells.map(c => c || ' ').join(''), minutes: Object.fromEntries(s.minutes.map((m, i) => [i, m]).filter(([, m]) => m != null)), ...sparseApproved(s) });
const fail = (status, message) => Object.assign(new Error(message), { status });
/** thrown inside POST /api/settings/save on a dry run, so the transaction rolls back after every check */
const SETTINGS_DRY_RUN = Symbol('settings.dry-run');
const need = (me, permission) => { if (!me) throw fail(401, 'לא מחובר'); if (!can(me, permission)) throw fail(403, 'אין הרשאה'); };
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = d => ISO.test(d ?? '') && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const STATUS_LABEL = { active: 'פעיל', suspended: 'מושהה', trial: 'ניסיון', left: 'עזב' };
const dropEmpty = obj => { for (const k of Object.keys(obj)) if (obj[k] == null || obj[k] === '' || (Array.isArray(obj[k]) && !obj[k].length)) delete obj[k]; return obj; };

/**
 * התלמידים שהמשתמש רשאי לראות, עם פרטי המשפחה. מגיע מהמטמון של השרת (cache.mjs).
 * round 22: without opts.tests the students of a test group are left out (src/test-groups.mjs): every list, summary and job.
 */
export function studentsInScope(db, me, opts = {}) {
  return cacheFor(db).students(me, opts);
}
/** round 22: the test groups among these students (in the user's scope), for the group filter: [{ id, name }] */
const testGroupsOf = rows => [...new Map(rows.filter(s => s.group_is_test).map(s => [s.group_id, s.group_name])).entries()].map(([id, name]) => ({ id, name }));
/** { testGroups } when the user has test groups to pick in a filter (not for the reviewer account, whose list is its test group) */
async function testGroupsFor(db, me) {
  if (me?.reviewer) return {};
  const list = testGroupsOf(await cacheFor(db).students(me, { tests: true }));
  return list.length ? { testGroups: list } : {};
}
/** one student by id, in the user's scope: test groups included (opening a card or acting on one student is not a list) */
export async function studentInScope(db, me, id) {
  const key = id == null ? null : String(id);
  return key ? (await cacheFor(db).students(me, { tests: true })).find(s => s.id === key) ?? null : null;
}

export function staffRoutes({ db, cipher, now = () => new Date() }) {
  return {
    // ===== מסד התלמידים =====
    'GET /api/students': async ({ me, url }) => {
      need(me, 'students.view_full');
      // round 22: a test group's students only when the group was picked in the filter (?tests=id), or for the reviewer account
      const picked = testsParam(url);
      const withTests = await studentsInScope(db, me, { tests: true });
      const rows = withTests.filter(s => !s.group_is_test || showsTest(me, s.group_id, picked));
      const testGroups = testGroupsOf(withTests);
      const names = displayNames(rows);
      // עם att=1: גם אחוז הנוכחות מתחילת השנה ורצף החיסורים, לסריקה מהירה של מי שנוכח מעט
      const att = new Map();
      let buckets = [];
      if (url.searchParams.get('att') === '1') {
        const report = await attendanceReport(db, me, { from: await getSetting(db, 'report_start', '2026-10-12'), to: localDate(), tests: picked });
        buckets = report.buckets;
        // "לא נכח היום באף סדר": סדרים של היום שכבר נרשמו, בלי אף נוכחות / איחור / אישור
        const today = localDate();
        const CAME = new Set(['P', 'L', 'R', 'p', 'l']);
        const todayIdx = report.slots.map((sl, i) => (sl.date === today ? i : -1)).filter(i => i >= 0);
        for (const r of report.students) {
          let came = false, counted = 0;
          for (const i of todayIdx) { const c = r.cells[i]; if (CAME.has(c)) { came = true; break; } if (c === 'A') counted++; }
          let streak = 0;
          for (let i = r.cells.length - 1; i >= 0; i--) { const c = r.cells[i]; if (c === 'A') streak++; else if (c === 'P' || c === 'L' || c === 'R') break; }
          att.set(r.id, { overall: r.overall, byBucket: r.byBucket, streak, absentToday: !came && counted > 0 });
        }
      }
      const presence = await waPresenceMap(db).catch(() => new Map());       // "בוואטסאפ" (src/wa-presence.mjs)
      return {
        buckets,
        // round 22: the test groups this user may pick in the group filter (their students are not in the list until picked)
        ...(testGroups.length && !me.reviewer ? { testGroups } : {}),
        // שדות ריקים לא נשלחים: רוב התלמידים חסרים חלק מהפרטים, והרשימה קטנה בשליש
        students: rows.map(s => dropEmpty({
          whatsapp: studentPresence(s, presence).student,
          photoV: s.photo_v == null ? null : Number(s.photo_v), dormId: s.dorm_id, dormRoom: s.dorm_room, dormName: s.dorm_name, birthHebrewManual: s.birth_hebrew,
          firstNameEn: s.first_name_en, lastNameEn: s.last_name_en, yeshivaId: s.yeshiva_id, att: att.get(s.id) ?? null, classIds: s.classIds,
          id: s.id, name: names.get(s.id), fullName: fullNameOf(s), lastName: s.last_name, firstName: s.first_name, firstNameFull: s.first_name_full, nickname: s.nickname, studentNo: s.student_no,
          group: s.group_name, groupId: s.group_id, yeshiva: s.yeshiva_name, kvutzaYear: s.kvutza_year,
          status: s.status ?? 'active', statusLabel: STATUS_LABEL[s.status ?? 'active'],
          phone: s.phone, phoneAlt: s.phone_alt, email: s.email, birthDate: iso(s.birth_date),
          birthHebrew: s.birth_date ? hebrewDate(iso(s.birth_date)) : null, dorm: s.dorm_unit, acceptance: s.acceptance_terms,
          father: s.f_father ?? s.father_name, mother: s.f_mother, fatherPhone: s.father_phone, motherPhone: s.mother_phone,
          parentsPhoneAlt: s.parents_phone_alt, fatherEmail: s.father_email, motherEmail: s.mother_email,
          city: s.city, enrolledOn: iso(s.enrolled_on), exitOn: iso(s.exit_on),
        })),
      };
    },

    'GET /api/student': async ({ me, url }) => {
      need(me, 'students.view_full');
      const id = url.searchParams.get('id');
      const s = await studentInScope(db, me, id);
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      const [periods, notes, approvals] = await Promise.all([
        db.query('SELECT id, status, starts_on, ends_on, pair_id, reason, created_by, created_at FROM student_status_periods WHERE student_id = $1 ORDER BY starts_on DESC, id DESC', [id]),
        db.query('SELECT id, visibility, body_plain, body_enc, author_id, created_at FROM student_notes WHERE student_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC', [id]),
        db.query(`SELECT a.*, (SELECT name FROM sedarim WHERE id = a.start_seder) AS start_name, (SELECT name FROM sedarim WHERE id = a.end_seder) AS end_name,
            (SELECT array_agg(y.student_id ORDER BY y.student_id) FROM approval_students y WHERE y.approval_id = a.id) AS student_ids
          FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE x.student_id = $1 ORDER BY a.starts_on DESC`, [id]),
      ]);
      const reportFrom = await getSetting(db, 'report_start', '2026-10-12');
      const report = await attendanceReport(db, me, { from: reportFrom, to: localDate(), studentIds: [id] });
      // round 22: marks that reached the server through the Bluetooth mesh: "registered on tablet X, came through Y after Z"
      const relayed = (await db.query(`SELECT e.on_date, e.seder_id, sd.name AS seder, e.status, e.late_minutes, d.label AS device, vd.label AS via, e.via_delay_ms
        FROM attendance_events e LEFT JOIN devices d ON d.id = e.device_id LEFT JOIN devices vd ON vd.id = e.via_device_id LEFT JOIN sedarim sd ON sd.id = e.seder_id
        WHERE e.student_id = $1 AND e.via_device_id IS NOT NULL AND e.outcome = 'applied' AND e.on_date >= $2 ORDER BY e.marked_at DESC LIMIT 30`, [id, reportFrom])).rows;
      return {
        relayed: relayed.map(r => ({ date: iso(r.on_date), dateHebrew: hebrewDate(iso(r.on_date)), sederId: r.seder_id, seder: r.seder, status: r.status, lateMinutes: r.late_minutes,
          device: r.device, via: r.via, delayMs: r.via_delay_ms == null ? null : Number(r.via_delay_ms) })),
        student: {
          id: s.id, studentNo: s.student_no, source: s.source, lastName: s.last_name, firstName: s.first_name, firstNameFull: s.first_name_full || fullFirstName(s.first_name), firstNameFullSet: !!s.first_name_full,
          fullName: fullNameOf(s), nickname: s.nickname, fatherName: s.father_name,
          group: s.group_name, groupId: s.group_id, yeshiva: s.yeshiva_name, yeshivaId: s.yeshiva_id, kvutzaYear: s.kvutza_year,
          phone: s.phone, phoneAlt: s.phone_alt, email: s.email, birthDate: iso(s.birth_date), birthHebrew: s.birth_date ? hebrewDate(iso(s.birth_date)) : null,
          dorm: s.dorm_unit, acceptance: s.acceptance_terms, enrolledOn: iso(s.enrolled_on), exitOn: iso(s.exit_on), photo: s.photo_url,
          photoV: s.photo_v == null ? null : Number(s.photo_v), dormId: s.dorm_id, dormRoom: s.dorm_room, dormName: s.dorm_name, birthHebrewManual: s.birth_hebrew,
          firstNameEn: s.first_name_en, lastNameEn: s.last_name_en, name: displayNames(await studentsInScope(db, me, s.group_is_test ? { tests: true } : {})).get(s.id),
          status: s.status ?? 'active',
          family: { father: s.f_father, mother: s.f_mother, fatherOccupation: s.father_occupation, motherOccupation: s.mother_occupation,
            fatherPhone: s.father_phone, motherPhone: s.mother_phone, parentsPhoneAlt: s.parents_phone_alt,
            fatherEmail: s.father_email, motherEmail: s.mother_email, address: s.address, city: s.city, country: s.country, postalCode: s.postal_code },
          // task 6.10: a parent's e-mail or phone that is the student's own (staff only: never in the portal or in /api/v1)
          contactWarnings: parentSameAsStudent({ email: s.email, phone: s.phone, phoneAlt: s.phone_alt },
            { fatherEmail: s.father_email, motherEmail: s.mother_email, fatherPhone: s.father_phone, motherPhone: s.mother_phone, parentsPhoneAlt: s.parents_phone_alt }),
        },
        statusHistory: periods.rows.map(p => ({ id: Number(p.id), status: p.status, label: STATUS_LABEL[p.status], startsOn: iso(p.starts_on), startsHebrew: hebrewDate(iso(p.starts_on)), endsOn: iso(p.ends_on), reason: p.reason, fromImport: p.created_by === 'import:daata' })),
        // הערות: רק מה שהמשתמש רשאי לקרוא (פנימיות / חיצוניות). כל אחת מההרשאות אפשר לשלול בנפרד.
        notes: notes.rows.filter(n => can(me, n.visibility === 'internal' ? 'notes.view_internal' : 'notes.view_external'))
          .map(n => ({ id: n.id, visibility: n.visibility, body: n.visibility === 'internal' ? safeDecrypt(cipher, n.body_enc) : n.body_plain, createdAt: n.created_at, mine: n.author_id === me.id })),
        approvals: approvals.rows.map(a => ({ id: a.id, reason: a.reason, reasons: [a.reason, ...(a.extra_reasons ?? [])], startsOn: iso(a.starts_on), startName: a.start_name, endsOn: iso(a.ends_on), endName: a.end_name,
          startSeder: a.start_seder, endSeder: a.end_seder, recurrence: a.recurrence_weekdays, recurrenceUntil: iso(a.recurrence_until), studentIds: a.student_ids,
          startsHebrew: hebrewDate(iso(a.starts_on)), endsHebrew: hebrewDate(iso(a.ends_on)), noteParents: a.note_parents,
          noteInternal: a.note_internal_enc ? safeDecrypt(cipher, a.note_internal_enc) : null, cancelled: !!a.cancelled_at })),
        attendance: report.students[0] ?? null,
        slots: report.slots, buckets: report.buckets, calcLine: report.calcLine,
        // "בוואטסאפ": לכל מספר של התלמיד ושל ההורים, אם הודעת וואטסאפ אליו נמסרה (ומתי)
        whatsapp: studentPresence(s, await waPresenceMap(db).catch(() => new Map())),
      };
    },

    'POST /api/student/update': async ({ me, body }) => {
      need(me, 'students.edit');
      const s = await studentInScope(db, me, body.id);
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      const map = { lastName: 'last_name', firstName: 'first_name', firstNameFull: 'first_name_full', nickname: 'nickname', fatherName: 'father_name', phone: 'phone', phoneAlt: 'phone_alt',
        email: 'email', dorm: 'dorm_unit', kvutzaYear: 'kvutza_year', acceptance: 'acceptance_terms', birthDate: 'birth_date', groupId: 'group_id', yeshivaId: 'yeshiva_id' };
      const changes = {};
      for (const [k, col] of Object.entries(map)) {
        if (!(k in (body.changes ?? {}))) continue;
        let v = body.changes[k];
        v = v === '' || v == null ? null : String(v).trim().slice(0, 300);
        if (k === 'birthDate' && v && !validDate(v)) throw fail(400, 'תאריך לידה לא תקין');
        if (k === 'acceptance' && v && !['none', 'required', 'signed'].includes(v)) throw fail(400, 'ערך לא תקין');
        if ((k === 'lastName' || k === 'firstName') && !v) throw fail(400, 'שם לא יכול להיות ריק');
        changes[col] = v;
      }
      if (!Object.keys(changes).length) return { ok: true };
      const cols = Object.keys(changes);
      const before = Object.fromEntries(cols.map(c => [c, s[c] instanceof Date ? iso(s[c]) : s[c]]));
      await db.tx(async q => {
        await q.query(`UPDATE students SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [s.id, ...cols.map(c => changes[c])]);
        await audit(q, { userId: me.id, action: 'student.update', entity: 'student', entityId: s.id, before, after: changes });
      });
      return { ok: true };
    },

    'POST /api/student/status': async ({ me, body }) => {
      need(me, 'students.edit');
      const s = await studentInScope(db, me, body.id);
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      if (!STATUS_LABEL[body.status]) throw fail(400, 'סטטוס לא תקין');
      if (!validDate(body.startsOn)) throw fail(400, 'תאריך לא תקין');
      // תאריך סיום (לא חובה): מהיום שאחריו חוזר הסטטוס שהיה בתוקף לפני השינוי. גם ההתחלה וגם הסיום יכולים להיות בעבר או בעתיד.
      const endsOn = body.endsOn ? String(body.endsOn) : null;
      if (endsOn && (!validDate(endsOn) || endsOn < body.startsOn)) throw fail(400, 'תאריך הסיום מוקדם מתאריך ההתחלה');
      if (endsOn && body.status === 'left') throw fail(400, 'ל"עזב" אין תאריך סיום. אם התלמיד חוזר, קובעים לו סטטוס פעיל מתאריך החזרה.');
      let periodId = null;
      await db.tx(async q => {
        const pair = endsOn ? newId(8) : null;
        let back = null;
        if (endsOn) {
          back = (await q.query('SELECT status FROM student_status_periods WHERE student_id = $1 AND starts_on <= $2 ORDER BY starts_on DESC, id DESC LIMIT 1', [s.id, addDays(endsOn, 1)])).rows[0]?.status ?? 'active';
          if (back === body.status || back === 'left') back = body.status === 'active' ? null : 'active';
        }
        periodId = Number((await q.query('INSERT INTO student_status_periods (student_id, status, starts_on, ends_on, pair_id, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [s.id, body.status, body.startsOn, endsOn, pair, String(body.reason ?? '').slice(0, 300) || null, me.id])).rows[0].id);
        if (back) await q.query('INSERT INTO student_status_periods (student_id, status, starts_on, pair_id, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
          [s.id, back, addDays(endsOn, 1), pair, `סיום תקופת "${STATUS_LABEL[body.status]}"`, me.id]);
        if (body.status === 'left') await q.query('UPDATE students SET exit_on = $2 WHERE id = $1', [s.id, body.startsOn]);
        await audit(q, { userId: me.id, action: 'student.status', entity: 'student', entityId: s.id, after: { status: body.status, startsOn: body.startsOn, ...(endsOn ? { endsOn } : {}) } });
      });
      return { ok: true, periodId };
    },

    // הסרת שורה מהיסטוריית הסטטוס (תיקון של שינוי שהוזן בטעות). שורה עם תאריך סיום מוסרת יחד עם שורת החזרה שלה.
    'POST /api/student/status/delete': async ({ me, body }) => {
      need(me, 'students.edit');
      const row = (await db.query('SELECT * FROM student_status_periods WHERE id = $1', [Number(body.periodId)])).rows[0];
      const s = row && await studentInScope(db, me, row.student_id);
      if (!row || !s) throw fail(404, 'השורה לא נמצאה');
      if ((await db.query('SELECT count(*)::int AS n FROM student_status_periods WHERE student_id = $1', [row.student_id])).rows[0].n <= 1) throw fail(400, 'זו השורה היחידה בהיסטוריה. במקום להסיר אותה, קובעים סטטוס חדש.');
      await db.tx(async q => {
        const gone = (await q.query('DELETE FROM student_status_periods WHERE id = $1 OR (pair_id IS NOT NULL AND pair_id = $2 AND student_id = $3) RETURNING status, starts_on, ends_on, pair_id, reason, created_by', [row.id, row.pair_id, row.student_id])).rows;
        if (row.status === 'left') await q.query('UPDATE students SET exit_on = NULL WHERE id = $1', [row.student_id]);
        // השורות שהוסרו נשמרות בסל המחזור, ואדמין יכול להחזיר אותן
        await toBin(q, { kind: 'status', refId: String(row.id), studentId: row.student_id, by: me.id, payload: { rows: gone.map(g => ({ status: g.status, label: STATUS_LABEL[g.status], startsOn: iso(g.starts_on), endsOn: iso(g.ends_on), pairId: g.pair_id, reason: g.reason, createdBy: g.created_by })) } });
        await audit(q, { userId: me.id, action: 'student.status.delete', entity: 'student', entityId: row.student_id, before: { rows: gone.map(g => ({ status: g.status, startsOn: iso(g.starts_on) })) } });
      });
      return { ok: true };
    },

    'POST /api/student/note': async ({ me, body }) => {
      need(me, 'notes.add');
      const s = await studentInScope(db, me, body.id);
      if (!s) throw fail(404, 'התלמיד לא נמצא');
      const text = String(body.text ?? '').trim().slice(0, 4000);
      if (!text) throw fail(400, 'ההערה ריקה');
      const visibility = body.visibility === 'external' ? 'external' : 'internal'; // ברירת מחדל: פנימית
      const r = await db.query('INSERT INTO student_notes (student_id, visibility, body_plain, body_enc, author_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [s.id, visibility, visibility === 'external' ? text : null, visibility === 'internal' ? cipher.encrypt(text) : null, me.id]);
      await audit(db, { userId: me.id, action: 'note.create', entity: 'student_note', entityId: String(r.rows[0].id), after: { studentId: s.id, visibility } });
      return { id: r.rows[0].id };
    },

    'POST /api/student/note/classify': async ({ me, body }) => {
      need(me, 'classification.change');
      const note = (await db.query('SELECT * FROM student_notes WHERE id = $1 AND deleted_at IS NULL', [Number(body.noteId)])).rows[0];
      if (!note) throw fail(404, 'ההערה לא נמצאה');
      const to = body.visibility === 'external' ? 'external' : 'internal';
      if (to === note.visibility) return { ok: true };
      if (body.confirm !== true) throw fail(409, 'נדרש אישור מפורש לשינוי סיווג');
      const text = note.visibility === 'internal' ? cipher.decrypt(note.body_enc) : note.body_plain;
      await db.tx(async q => {
        await q.query('UPDATE student_notes SET visibility = $2, body_plain = $3, body_enc = $4 WHERE id = $1',
          [note.id, to, to === 'external' ? text : null, to === 'internal' ? cipher.encrypt(text) : null]);
        await audit(q, { userId: me.id, action: 'note.classify', entity: 'student_note', entityId: String(note.id), before: { visibility: note.visibility }, after: { visibility: to } });
      });
      return { ok: true };
    },

    // ===== נוכחות =====
    'GET /api/attendance': async ({ me, url }) => {
      need(me, 'students.view_full');
      const tests = testsParam(url);   // round 22: a test group's students only when it was picked in the filter (?tests=id)
      // כמה טווחים יחד: ranges=from:to,from:to (עד 12 טווחים, ועד 400 ימים בסך הכל). הסדרים מכל הטווחים ברצף, והאחוזים מחושבים על כולם יחד.
      if (url.searchParams.get('ranges')) {
        const list = url.searchParams.get('ranges').split(',').slice(0, 12).map(x => x.split(':')).filter(([a, b]) => validDate(a) && validDate(b)).map(([a, b]) => (a <= b ? [a, b] : [b, a]))
          .sort((x, y) => x[0].localeCompare(y[0]));
        if (!list.length) throw fail(400, 'טווח תאריכים לא תקין');
        if (list.reduce((n, [a, b]) => n + (Date.parse(b) - Date.parse(a)) / 86_400_000 + 1, 0) > 400) throw fail(400, 'טווח ארוך מדי');
        const reports = [];
        const today = localDate(now());
        for (const [a, b] of list) reports.push(await attendanceReport(db, me, { from: a, to: b, tests, today }));
        const merged = mergeReports(reports);
        return { ...merged, ...(await testGroupsFor(db, me)), ranges: list.map(([a, b]) => ({ from: a, to: b })), students: merged.students.map(gridStudent) };
      }
      const to = url.searchParams.get('to') ?? localDate();
      const from = url.searchParams.get('from') ?? addDays(to, -6);
      if (!validDate(from) || !validDate(to) || from > to) throw fail(400, 'טווח תאריכים לא תקין');
      if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) throw fail(400, 'טווח ארוך מדי');
      // לטבלה הגדולה התאים נשלחים כמחרוזת אחת לכל תלמיד (תו לכל סדר), ודקות האיחור רק היכן שיש: תשובה קטנה פי כמה.
      const report = await attendanceReport(db, me, { from, to, tests, today: localDate(now()) });
      return { ...report, ...(await testGroupsFor(db, me)), students: report.students.map(gridStudent) };
    },

    // the seder "תיקון רישום" opens on: the one held now, otherwise the last that ended, even yesterday's (fixDefaultSlot, src/schedule.mjs).
    // ?studentId=: a seder cancelled for that student's group is skipped too; &day=1 adds that day's list of the student (the dialog's one request)
    'GET /api/attendance/fix-default': async ({ me, url }) => {
      need(me, 'attendance.fix_past');
      const id = url?.searchParams.get('studentId');
      const st = id ? await studentInScope(db, me, id) : null;
      if (id && !st) throw fail(404, 'התלמיד לא נמצא');
      const at = now();
      const slot = fixDefaultSlot((await cacheFor(db).base()).config, at, { groupId: st?.group_id ?? null });
      const out = slot ? { date: slot.date, sederId: slot.sederId, name: slot.name, running: slot.running } : { date: null, sederId: null, name: null, running: false };
      if (st && url.searchParams.get('day') === '1') {
        const date = out.date ?? localDate(at);
        const report = await attendanceReport(db, me, { from: date, to: date, studentIds: [st.id], today: localDate(at) });
        out.day = { date, slots: report.slots, students: report.students.map(gridStudent) };
      }
      return out;
    },

    // תיקון רישום מהמחשב (מסך הנוכחות / כרטיס תלמיד), למי שמורשה לתקן סדרים קודמים
    'POST /api/attendance/set': async ({ me, body }) => {
      need(me, 'attendance.fix_past');
      const status = String(body.status ?? '');
      if (!['present', 'late', 'absent', 'clear'].includes(status)) throw fail(400, 'סטטוס לא תקין');
      if (!validDate(body.date)) throw fail(400, 'תאריך לא תקין');
      const late = status === 'late' && body.lateMinutes != null ? Number(body.lateMinutes) : null;
      if (late != null && (!Number.isInteger(late) || late < 0 || late > 600)) throw fail(400, 'דקות איחור לא תקינות');
      const student = await studentInScope(db, me, body.studentId);
      if (!student) throw fail(404, 'התלמיד לא נמצא');
      const seder = (await db.query('SELECT id FROM sedarim WHERE id = $1', [String(body.sederId)])).rows[0];
      if (!seder) throw fail(400, 'סדר לא תקין');
      const id = randomUUID();
      const at = new Date();
      let prev = null;
      await db.tx(async q => {
        await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${student.id}|${seder.id}|${body.date}`]);
        const before = (await q.query('SELECT status, late_minutes FROM attendance_marks WHERE student_id = $1 AND seder_id = $2 AND on_date = $3', [student.id, seder.id, body.date])).rows[0] ?? null;
        prev = before;
        await q.query(`INSERT INTO attendance_events (id, student_id, seder_id, on_date, status, marked_at, user_id, session_id, outcome, outcome_reason, late_minutes)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'applied','staff-edit',$9)`, [id, student.id, seder.id, body.date, status, at, me.id, me.session?.id ?? null, late]);
        await q.query(`INSERT INTO attendance_marks (student_id, seder_id, on_date, status, marked_at, event_id, late_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (student_id, seder_id, on_date) DO UPDATE SET status = EXCLUDED.status, marked_at = EXCLUDED.marked_at, event_id = EXCLUDED.event_id, late_minutes = EXCLUDED.late_minutes`,
          [student.id, seder.id, body.date, status === 'clear' ? 'cleared' : status, at, id, late]);
        await audit(q, { userId: me.id, action: 'attendance.edit', entity: 'student', entityId: student.id, before, after: { sederId: seder.id, date: body.date, status, lateMinutes: late } });
      });
      // the state before the change, so the screen can offer an immediate undo
      return { ok: true, before: { status: prev && prev.status !== 'cleared' ? prev.status : 'clear', lateMinutes: prev?.status === 'late' ? prev.late_minutes ?? null : null } };
    },

    // ===== אישורים =====
    'GET /api/approvals': async ({ me, url }) => {
      need(me, 'students.view_full');
      const from = url.searchParams.get('from') ?? addDays(localDate(), -30);
      const visible = new Map((await studentsInScope(db, me)).map(s => [s.id, s]));
      const names = displayNames([...visible.values()]);
      const rows = (await db.query(`SELECT a.*, (SELECT name FROM sedarim WHERE id = a.start_seder) AS start_name, (SELECT name FROM sedarim WHERE id = a.end_seder) AS end_name,
          array_agg(x.student_id) AS student_ids, (SELECT display_name FROM users WHERE id = a.created_by) AS by_name
        FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE a.ends_on >= $1 GROUP BY a.id ORDER BY a.starts_on DESC`, [from])).rows;
      return {
        groups: (await cacheFor(db).base()).groups?.map(g => ({ id: g.id, name: g.name })) ?? (await db.query('SELECT id, name FROM registration_groups ORDER BY sort_order')).rows,
        approvals: rows.map(a => ({ ...a, student_ids: a.student_ids.filter(id => visible.has(id)) })).filter(a => a.student_ids.length).map(a => dropEmpty({
          id: a.id, reason: a.reason, reasons: [a.reason, ...(a.extra_reasons ?? [])], startsOn: iso(a.starts_on), endsOn: iso(a.ends_on), startName: a.start_name, endName: a.end_name, startSeder: a.start_seder, endSeder: a.end_seder,
          startsHebrew: hebrewDate(iso(a.starts_on)), endsHebrew: hebrewDate(iso(a.ends_on)), recurrence: a.recurrence_weekdays, recurrenceUntil: iso(a.recurrence_until),
          students: a.student_ids.map(id => ({ id, name: names.get(id), groupId: visible.get(id).group_id })), noteParents: a.note_parents,
          noteInternal: a.note_internal_enc ? safeDecrypt(cipher, a.note_internal_enc) : null, byName: a.by_name, cancelled: !!a.cancelled_at,
        })),
      };
    },

    // ===== משתמשים =====
    'GET /api/users': async ({ me }) => {
      // "ניהול משתמשים": כל המשתמשים. "הוספת משתמשים" בלבד (כברירת מחדל: משגיח): רק המשתמשים שלו (ראה user-domain.mjs).
      if (!me) throw fail(401, 'לא מחובר');
      const limited = !can(me, 'users.manage');
      if (limited && !addableRoles(me).length) throw fail(403, 'אין הרשאה');
      const allUsers = (await db.query(`SELECT id, display_name, username, email, phone, extra_emails, extra_phones, role, is_active, created_at, scope_all, created_by, add_roles, grant_permissions,
        tablet_pin IS NOT NULL AS has_tablet_code, personal_code_allowed,
        must_change_password, can_change_password, password_hash IS NOT NULL AS has_password,
        (SELECT max(created_at) FROM sessions s WHERE s.user_id = users.id) AS last_login,
        (SELECT count(*)::int FROM passkeys p WHERE p.user_id = users.id) AS passkeys,
        (SELECT count(*)::int FROM sessions s WHERE s.user_id = users.id AND s.ended_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > now()
          AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.session_id = s.id)) AS active_sessions
        FROM users WHERE deleted_at IS NULL ORDER BY role, display_name`)).rows;
      const scopes = (await db.query('SELECT * FROM user_scopes')).rows;
      const overrides = (await db.query('SELECT * FROM user_permission_overrides')).rows;
      const scopesOf = u => scopes.filter(s => s.user_id === u.id).map(s => ({ kind: s.scope_kind, id: s.scope_id }));
      const overridesOf = u => Object.fromEntries(overrides.filter(o => o.user_id === u.id).map(o => [o.permission, o.granted]));
      const users = limited ? allUsers.filter(u => inUserDomain(me, u, scopesOf(u), overridesOf(u))) : allUsers;
      const mineOnly = givesOnlyOwn(me);
      const allGroups = (await db.query('SELECT id, name FROM registration_groups ORDER BY sort_order')).rows;
      const allClasses = (await db.query('SELECT id, name FROM classes WHERE is_active ORDER BY name')).rows;
      return {
        limited, scopeLimited: mineOnly, addableRoles: addableRoles(me), grantable: PERMISSIONS.filter(p => canGrant(me, p)), allCodes: await allCodes(db),
        addRoleDefaults: Object.fromEntries(Object.entries(ADD_ROLE_DEFAULTS).filter(([r]) => r !== 'rav_kita')),
        users: users.map(u => ({ id: u.id, display_name: u.display_name, username: u.username ?? null, role: u.role === 'rav_kita' ? 'mashgiach' : u.role, is_active: u.is_active, created_at: u.created_at, lastLogin: u.last_login,
          addRoles: u.add_roles ?? null, grantPermissions: u.grant_permissions ?? null, hasTabletCode: !!u.has_tablet_code, personalCodeAllowed: u.personal_code_allowed !== false, canManage: inUserDomain(me, u, scopesOf(u), overridesOf(u)),
          emails: [u.email, ...u.extra_emails].filter(Boolean), phones: [u.phone, ...u.extra_phones].filter(Boolean),
          scopeAll: u.scope_all ?? !SCOPED_ROLES.has(u.role), mustChangePassword: u.must_change_password, canChangePassword: u.can_change_password, hasPassword: u.has_password,
          passkeys: u.passkeys ?? 0, activeSessions: u.active_sessions ?? 0,
          scopes: scopes.filter(s => s.user_id === u.id).map(s => ({ kind: s.scope_kind, id: s.scope_id })),
          overrides: overridesOf(u) })),
        roles: Object.fromEntries(Object.entries(ROLE_DEFAULTS).filter(([r]) => r !== 'rav_kita').map(([r, set]) => [r, [...set]])),
        scopedRoles: [...SCOPED_ROLES],
        permissions: PERMISSIONS,
        // מי שמנהל רק את המשתמשים שלו ומוגבל לקבוצות: נותן גישה רק לקבוצות ולכיתות שלו
        groups: allGroups.filter(g => !mineOnly || me.scopes.groups.has(String(g.id))),
        classes: allClasses.filter(c => !mineOnly || me.scopes.classes.has(String(c.id))),
        // שמות לתצוגה בלבד (קבוצה שמנהל נתן לרושם מעבר לקבוצות של המשגיח מוצגת בשמה)
        scopeNames: Object.fromEntries([...allGroups, ...allClasses].map(x => [x.id, x.name])),
      };
    },

    'POST /api/users/save': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      // "ניהול משתמשים", או "הוספת משתמשים" בלבד (כברירת מחדל: משגיח שמוסיף רושמים ומנהל רק אותם)
      const limited = !can(me, 'users.manage');
      if (limited && !can(me, 'users.create')) throw fail(403, 'אין הרשאה');
      // round 22 (test report, finding 1): an update that leaves a field out keeps it as it is. A partial update (the AI connection
      // sends only what changed) used to reset "all students", the groups, the phones, the emails, the exceptions and "active".
      const prior = body.id ? (await db.query('SELECT role, display_name, email, phone, extra_emails, extra_phones, scope_all, is_active, can_change_password FROM users WHERE id = $1 AND deleted_at IS NULL', [String(body.id)])).rows[0] : null;
      if (body.id && !prior) throw fail(404, 'המשתמש לא נמצא');
      if (prior) {
        body = { ...body };
        if (body.role === undefined) body.role = prior.role;
        if (body.displayName === undefined) body.displayName = prior.display_name;
        if (body.emails === undefined && body.email === undefined) body.emails = [prior.email, ...(prior.extra_emails ?? [])].filter(Boolean);
        if (body.phones === undefined && body.phone === undefined) body.phones = [prior.phone, ...(prior.extra_phones ?? [])].filter(Boolean);
        if (typeof body.scopeAll !== 'boolean') body.scopeAll = givesOnlyOwn(me) ? false : prior.scope_all ?? !SCOPED_ROLES.has(prior.role);
        if (body.isActive === undefined) body.isActive = prior.is_active !== false;
        if (body.canChangePassword === undefined) body.canChangePassword = prior.can_change_password !== false;
      }
      const keepScopes = !!prior && body.scopes === undefined;
      const keepOverrides = !!prior && body.overrides === undefined;
      const role = String(body.role ?? '') === 'rav_kita' ? 'mashgiach' : String(body.role ?? '');
      if (!ROLE_DEFAULTS[role]) throw fail(400, 'תפקיד לא תקין');
      const editingSelf = !limited && body.id && String(body.id) === me.id;
      if (!addableRoles(me).includes(role) && !editingSelf) throw fail(403, 'אין לך הרשאה להוסיף או לנהל משתמש בתפקיד הזה');
      // שם משתמש לכניסה עם סיסמה, בלי חובת מייל: אותיות (עברית או אנגלית), ספרות, נקודה, מקף וקו תחתון
      const username = body.username == null ? undefined : String(body.username).trim().replace(/\s+/g, ' ') || null;
      if (username && (username.length < 2 || username.length > 40 || username.includes('@') || !/^[\p{L}\p{N}._ -]+$/u.test(username))) throw fail(400, 'שם המשתמש יכול לכלול אותיות בעברית או באנגלית, ספרות, נקודה, מקף או רווח (2 עד 40 תווים, בלי @)');
      if (username) {
        const taken = (await db.query('SELECT display_name FROM users WHERE deleted_at IS NULL AND lower(username) = lower($1) AND id IS DISTINCT FROM $2', [username, body.id ? String(body.id) : null])).rows[0];
        if (taken) throw fail(409, `שם המשתמש כבר תפוס (${taken.display_name})`);
      }
      if (role === 'admin' && me.role !== 'admin') throw fail(403, 'רק אדמין יכול להגדיר אדמין');
      const name = String(body.displayName ?? '').trim().slice(0, 80);
      if (!name) throw fail(400, 'צריך למלא שם');
      // כמה כתובות וכמה מספרים: הראשון בכל רשימה הוא הראשי. מייל או טלפון אינם חובה.
      const rawEmails = Array.isArray(body.emails) ? body.emails : body.email ? [body.email] : [];
      const rawPhones = Array.isArray(body.phones) ? body.phones : body.phone ? [body.phone] : [];
      // invisible direction marks (pasted from a Hebrew text) are dropped: with one, the address never matches at sign-in or in mail
      const emails = [...new Set(rawEmails.map(e => String(e ?? '').replace(/[​-‏‪-‮⁦-⁩﻿]/g, '').trim().toLowerCase()).filter(Boolean))].slice(0, 6);
      const badEmail = emails.find(e => !validEmail(e));
      if (badEmail) throw fail(400, `כתובת המייל לא תקינה: ${badEmail}`);
      const phones = [];
      for (const raw of rawPhones.map(p => String(p ?? '').trim()).filter(Boolean).slice(0, 6)) {
        const p = intlPhone(raw);
        if (!p) throw fail(400, `מספר הטלפון לא תקין: ${raw}. לדוגמה: 929-555-0123 או ‎+972-58-123-4567`);
        if (!phones.includes(p)) phones.push(p);
      }
      const password = body.password ? String(body.password) : null;
      if (password != null && password.length < 8) throw fail(400, 'הסיסמה צריכה לכלול לפחות 8 תווים');
      let id = body.id ? String(body.id) : null;
      // כתובת או מספר שכבר שייכים למשתמש אחר
      const clash = (await db.query(`SELECT display_name FROM users WHERE deleted_at IS NULL AND id IS DISTINCT FROM $1 AND
        (email = ANY($2) OR extra_emails && $2 OR phone = ANY($3) OR extra_phones && $3) LIMIT 1`, [id, emails, phones])).rows[0];
      if (clash) throw fail(409, `המייל או הטלפון כבר שייכים למשתמש אחר (${clash.display_name})`);
      // בקשה ישנה עם התפקיד rav_kita (למשל מחיבור חיצוני): כמו קודם, מוגבל לקבוצות ולכיתות שנבחרו
      // מי שנותן רק את הקבוצות שלו: בלי בחירה מפורשת, המשתמש החדש מוגבל לקבוצות שנבחרו
      const scopeAll = typeof body.scopeAll === 'boolean' ? body.scopeAll : body.role === 'rav_kita' || givesOnlyOwn(me) ? false : !SCOPED_ROLES.has(role);
      // אף אחד לא נותן גישה לתלמידים שאין לו: מי שמוגבל לקבוצות נותן רק את הקבוצות והכיתות שלו
      if (givesOnlyOwn(me)) {
        if (scopeAll) throw fail(403, 'אפשר לתת גישה רק לקבוצות שלך');
        for (const s of Array.isArray(body.scopes) ? body.scopes : []) {
          if (!(s.kind === 'group' ? me.scopes.groups : me.scopes.classes).has(String(s.id))) throw fail(403, 'אפשר לתת גישה רק לקבוצות שלך');
        }
        if (!keepScopes && !(Array.isArray(body.scopes) ? body.scopes : []).length) throw fail(400, 'צריך לבחור לפחות קבוצה אחת');
      }
      const canChange = body.canChangePassword !== false;
      const hash = password ? await hashPassword(password) : null;
      let prevRole = null;
      const mineOnly = givesOnlyOwn(me);
      const mine = s => (s.kind === 'group' ? me.scopes.groups : me.scopes.classes).has(String(s.id));
      return db.tx(async q => {
        if (id) {
          const target = (await q.query('SELECT id, role, display_name, username, created_by, scope_all FROM users WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
          if (!target) throw fail(404, 'המשתמש לא נמצא');
          const targetScopes = (await q.query('SELECT scope_kind AS kind, scope_id AS id FROM user_scopes WHERE user_id = $1', [id])).rows;
          // רק משתמש שבתחום שלו: מהתפקידים שהוא רשאי לנהל, ולמי שאינו מנהל משתמשים רק "המשתמשים שלו"
          const targetOverrides = Object.fromEntries((await q.query('SELECT permission, granted FROM user_permission_overrides WHERE user_id = $1', [id])).rows.map(r => [r.permission, r.granted]));
          if (!inUserDomain(me, target, targetScopes, targetOverrides) && !(id === me.id && !limited)) throw fail(limited ? 404 : 403, limited ? 'המשתמש לא נמצא' : 'אין לך הרשאה לנהל משתמש בתפקיד הזה');
          prevRole = target.role;
          if (target.role === 'admin' && me.role !== 'admin') throw fail(403, 'אי אפשר לערוך את האדמין');
          if (id === me.id && (body.isActive === false || role !== me.role)) throw fail(400, 'אי אפשר להשבית את החשבון של עצמך או לשנות לו תפקיד');
          // מי שמוגבל לקבוצות שלו לא משנה "כל התלמידים" של משתמש קיים (לא הוא נתן את זה)
          await q.query(`UPDATE users SET display_name = $2, email = $3, phone = $4, role = $5, is_active = $6, extra_emails = $7, extra_phones = $8, scope_all = CASE WHEN $11 THEN scope_all ELSE $9 END, can_change_password = $10 WHERE id = $1`,
            [id, name, emails[0] ?? null, phones[0] ?? null, role, body.isActive !== false, emails.slice(1), phones.slice(1), scopeAll, canChange, mineOnly]);
          if (username !== undefined) await q.query('UPDATE users SET username = $2 WHERE id = $1', [id, username]);
          // שינוי שם: נרשם ביומן עם השם הקודם. השם החדש מופיע בכל מקום מיד (השמות נקראים מטבלת המשתמשים).
          if (name !== target.display_name || (username !== undefined && (username ?? null) !== (target.username ?? null))) {
            await audit(q, { userId: me.id, action: 'user.rename', entity: 'user', entityId: id, before: { name: target.display_name, username: target.username ?? null },
              after: { name, username: username === undefined ? target.username ?? null : username } });
          }
          if (hash) {
            await q.query('UPDATE users SET password_hash = $2, must_change_password = $3 WHERE id = $1', [id, hash, body.mustChangePassword === true]);
            // סיסמה חדשה מהמנהל: כל החיבורים של המשתמש מתנתקים (טאבלט בלי אינטרנט יוצא כשיתחבר; רישומיו עד אז נשארים תקפים)
            if (id !== me.id) await revokeSessions(q, { userId: id, by: me.id });
          }
          if (body.isActive === false) await q.query('UPDATE sessions SET ended_at = now() WHERE user_id = $1 AND ended_at IS NULL', [id]);
        } else {
          need(me, 'users.create');
          id = newId(9);
          await q.query(`INSERT INTO users (id, display_name, email, phone, role, password_hash, created_by, extra_emails, extra_phones, scope_all, must_change_password, can_change_password, is_active)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [id, name, emails[0] ?? null, phones[0] ?? null, role, hash, me.id, emails.slice(1), phones.slice(1), scopeAll, !!hash && body.mustChangePassword === true, canChange, body.isActive !== false]);
          if (username) await q.query('UPDATE users SET username = $2 WHERE id = $1', [id, username]);
        }
        // מי שמוגבל לקבוצות שלו מחליף רק את הקבוצות והכיתות שלו; מה שמנהל נתן למשתמש מעבר להן נשאר
        if (keepScopes) { /* round 22: no "scopes" in an update: the groups and classes stay */ } else if (mineOnly) {
          const had = (await q.query('SELECT scope_kind AS kind, scope_id AS id FROM user_scopes WHERE user_id = $1', [id])).rows;
          for (const s of had.filter(mine)) await q.query('DELETE FROM user_scopes WHERE user_id = $1 AND scope_kind = $2 AND scope_id = $3', [id, s.kind, s.id]);
        } else await q.query('DELETE FROM user_scopes WHERE user_id = $1', [id]);
        for (const s of keepScopes ? [] : Array.isArray(body.scopes) ? body.scopes : []) {
          if (['group', 'class'].includes(s.kind)) await q.query('INSERT INTO user_scopes VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, s.kind, String(s.id)]);
        }
        // חריגים אישיים: האדמין קובע הכל. מי שאינו אדמין לא משנה חריגים של עצמו, של מנהל או של אדמין,
        // ולא נותן הרשאה שאין לו בעצמו. חריג שאינו בסמכותו נשאר כפי שהיה.
        const keepAll = me.role !== 'admin' && (id === me.id || ['admin', 'manager'].includes(role) || (body.id && ['admin', 'manager'].includes(prevRole)));
        // round 15: a registrar's permissions are fixed (attendance during the seder only), so he keeps no personal exceptions
        if (role === 'registrar') {
          await q.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [id]);
          await q.query('UPDATE users SET add_roles = NULL, grant_permissions = NULL WHERE id = $1', [id]);
        } else if (!keepAll) {
          const prev = new Map((await q.query('SELECT permission, granted FROM user_permission_overrides WHERE user_id = $1', [id])).rows.map(r => [r.permission, r.granted]));
          // אף אחד לא נותן הרשאה שאין לו, ורק מי שהוסמך לתת אותה (אדמין: הכל; מנהל: כל מה שיש לו; אחרים: רק מה שהוסמכו במפורש)
          const mayTouch = perm => canGrant(me, perm);
          // round 22: no "overrides" in an update: every personal exception stays as it was
          const next = keepOverrides ? new Map(prev) : new Map([...prev].filter(([perm]) => !mayTouch(perm)));
          for (const [perm, granted] of Object.entries(keepOverrides ? {} : body.overrides ?? {})) if (PERMISSIONS.includes(perm) && mayTouch(perm)) next.set(perm, !!granted);
          await q.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [id]);
          for (const [perm, granted] of next) await q.query('INSERT INTO user_permission_overrides VALUES ($1,$2,$3)', [id, perm, granted]);
          // אילו משתמשים הוא רשאי להוסיף, ואילו הרשאות הוא מוסמך לתת (רק מי שמנהל משתמשים קובע את זה)
          if (!limited && (body.addRoles !== undefined || body.grantPermissions !== undefined)) {
            const cur = (await q.query('SELECT add_roles, grant_permissions FROM users WHERE id = $1', [id])).rows[0];
            let addRoles = cur.add_roles, grants = cur.grant_permissions;
            if (body.addRoles !== undefined) {
              if (body.addRoles === null) addRoles = null;
              else {
                const mine = new Set(addableRoles(me));
                const want = [...new Set((Array.isArray(body.addRoles) ? body.addRoles : []).map(String))].filter(r => ROLE_DEFAULTS[r] && r !== 'rav_kita');
                const bad = want.find(r => !mine.has(r) && !(cur.add_roles ?? []).includes(r));
                if (bad) throw fail(403, 'אי אפשר להרשות למשתמש להוסיף תפקיד שאתה עצמך לא רשאי להוסיף');
                // תפקיד שיש בו הרשאה שאין למשתמש עצמו: הוא לא יוכל להוסיף אותו (אלא אם הוא מנהל משתמשים), ולכן לא שומרים אותו
                const has = perm => (next.has(perm) ? next.get(perm) : ROLE_DEFAULTS[role].has(perm));
                const over = has('users.manage') ? null : want.find(r => !roleFits(r, has) && !(cur.add_roles ?? []).includes(r));
                if (over) throw fail(400, `אי אפשר להרשות לו להוסיף את התפקיד הזה (${over}): יש בתפקיד הרשאות שאין למשתמש עצמו.`);
                addRoles = want;
              }
            }
            if (body.grantPermissions !== undefined) {
              if (body.grantPermissions === null) grants = null;
              else {
                // "מוסמך לתת" רק הרשאה שיש למשתמש עצמו (לפי התפקיד והחריגים שנשמרו עכשיו)
                const has = perm => (next.has(perm) ? next.get(perm) : ROLE_DEFAULTS[role].has(perm));
                const want = [...new Set((Array.isArray(body.grantPermissions) ? body.grantPermissions : []).map(String))].filter(p => PERMISSIONS.includes(p));
                const missing = want.find(p => !has(p));
                if (missing) throw fail(400, `אי אפשר להסמיך לתת הרשאה שאין למשתמש עצמו (${missing}). קודם מסמנים לו את ההרשאה.`);
                const bad = want.find(p => !canGrant(me, p) && !(cur.grant_permissions ?? []).includes(p));
                if (bad) throw fail(403, 'אי אפשר להסמיך לתת הרשאה שאתה עצמך לא מוסמך לתת');
                grants = want;
              }
            }
            await q.query('UPDATE users SET add_roles = $2, grant_permissions = $3 WHERE id = $1', [id, addRoles, grants]);
          } else if (!limited) {
            // הרשאה שנשללה מהמשתמש: הוא גם לא מוסמך לתת אותה יותר
            const cur = (await q.query('SELECT grant_permissions FROM users WHERE id = $1', [id])).rows[0];
            if (Array.isArray(cur?.grant_permissions)) {
              const has = perm => (next.has(perm) ? next.get(perm) : ROLE_DEFAULTS[role].has(perm));
              const kept = cur.grant_permissions.filter(has);
              if (kept.length !== cur.grant_permissions.length) await q.query('UPDATE users SET grant_permissions = $2 WHERE id = $1', [id, kept]);
            }
          }
        }
        await audit(q, { userId: me.id, action: body.id ? 'user.update' : 'user.create', entity: 'user', entityId: id,
          after: { name, emails, phones, role, scopeAll, scopes: body.scopes, overrides: body.overrides, passwordSet: !!hash, canChangePassword: canChange,
            ...(body.addRoles !== undefined ? { addRoles: body.addRoles } : {}), ...(body.grantPermissions !== undefined ? { grantPermissions: body.grantPermissions } : {}) } });
        return { id };
      });
    },

    // מחיקת משתמש. השורה נשארת (כדי שיומן הפעולות והרישומים הישנים ימשיכו להציג מי עשה מה), אבל המשתמש נעלם מהרשימה,
    // לא יכול להיכנס, והמייל והטלפון שלו משתחררים.
    'POST /api/users/delete': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const limited = !can(me, 'users.manage');
      if (limited && !can(me, 'users.create')) throw fail(403, 'אין הרשאה');
      const id = String(body.id ?? '');
      if (id === me.id) throw fail(400, 'אי אפשר למחוק את החשבון של עצמך');
      await db.tx(async q => {
        const target = (await q.query('SELECT id, role, display_name, created_by, scope_all FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0];
        if (!target) throw fail(404, 'המשתמש לא נמצא');
        const targetScopes = (await q.query('SELECT scope_kind AS kind, scope_id AS id FROM user_scopes WHERE user_id = $1', [id])).rows;
        const targetOverrides = Object.fromEntries((await q.query('SELECT permission, granted FROM user_permission_overrides WHERE user_id = $1', [id])).rows.map(r => [r.permission, r.granted]));
        if (!inUserDomain(me, target, targetScopes, targetOverrides)) throw fail(limited ? 404 : 403, limited ? 'המשתמש לא נמצא' : 'אין לך הרשאה לנהל משתמש בתפקיד הזה');
        if (target.role === 'admin' && me.role !== 'admin') throw fail(403, 'רק אדמין יכול למחוק אדמין');
        if (target.role === 'admin' && !(await q.query("SELECT 1 FROM users WHERE role = 'admin' AND is_active AND deleted_at IS NULL AND id <> $1", [id])).rows.length) throw fail(400, 'חייב להישאר אדמין פעיל אחד לפחות');
        await q.query(`UPDATE users SET deleted_at = now(), is_active = false, username = NULL, email = NULL, phone = NULL, extra_emails = '{}', extra_phones = '{}', password_hash = NULL WHERE id = $1`, [id]);
        await q.query('UPDATE sessions SET ended_at = now() WHERE user_id = $1 AND ended_at IS NULL', [id]);
        await q.query('DELETE FROM login_codes WHERE user_id = $1', [id]);
        await q.query('DELETE FROM passkeys WHERE user_id = $1', [id]);
        await q.query('UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
        await q.query('DELETE FROM user_scopes WHERE user_id = $1', [id]);
        await q.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [id]);
        await audit(q, { userId: me.id, action: 'user.delete', entity: 'user', entityId: id, before: { name: target.display_name, role: target.role } });
      });
      return { ok: true };
    },

    // ===== מכשירים =====
    'GET /api/devices': async ({ me }) => {
      need(me, 'devices.manage');
      // round 22: the kind (a phone of the Play app, or a tablet / browser), mesh membership, whose phone it is, and today's
      // mesh counts (src/mesh.mjs): the same fields as tablets_status and tablets_overview
      const rows = (await db.query(`SELECT d.id, d.label, d.enrolled_at, d.revoked_at, d.last_seen_at, u.display_name AS enrolled_by_name,
          d.kiosk_released_until, d.native_info, d.native_seen_at, d.registrars_approved, d.native_key IS NOT NULL AS native_key_bound,
          (SELECT count(*)::int FROM attendance_events e WHERE e.device_id = d.id) AS events,
          ${LIST_COLS}
        FROM devices d LEFT JOIN users u ON u.id = d.enrolled_by LEFT JOIN users mu ON mu.id = d.mesh_user_id ORDER BY d.revoked_at NULLS FIRST, d.label`)).rows;
      return { devices: await withMeshFields(db, rows, now()) };
    },

    // ===== הגדרות =====
    'GET /api/settings': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const config = await loadScheduleConfig(db);
      const today = localDate(now());
      return {
        sedarim: config.sedarim.map(s => ({ ...s, active_from: iso(s.active_from), active_until: iso(s.active_until) })),
        // the weekly table, the base the settings screen edits (the real times of a date, after the rules: GET /api/settings/seder-times)
        schedules: config.schedules.map(s => ({ ...s, starts_at: String(s.starts_at).slice(0, 5), ends_at: String(s.ends_at).slice(0, 5) })),
        // round 23: the weekdays each seder is held on in the coming year, by the same walk as slotsBetween (its dates, its season;
        // a rule never adds or removes a day). The approval form offers a seder by these (public/screens/approvals.mjs).
        sederDays: Object.fromEntries(heldWeekdays(config, today, addDays(today, 370))),
        groups: (await db.query('SELECT * FROM registration_groups ORDER BY sort_order')).rows,
        registrationWindow: await getSetting(db, 'registration_window', { mode: 'after_end', minutes: 10 }),
        registrationWindowRules: await getSetting(db, 'registration_window_rules', []),
        lateAfterMinutes: Number(await getSetting(db, 'late_after_minutes', 15)),
        defaultThreshold: await getSetting(db, 'default_threshold', { kind: 'count', value: 15 }),
        parentSmsEnabled: (await getSetting(db, 'parent_sms_enabled', false)) === true,
        attendanceRules: attendanceRules(await getSetting(db, 'attendance_rules', null)),
        // the calculation line in each state of the switch, as parents see it (the screen shows it under the switch)
        calcLines: Object.fromEntries(APPROVAL_MODES.map(m => [m, calcLine({ approvalMode: m }, { audience: 'parents' }).line])),
        // the staff's calculation line now (for a report built in the browser, such as the students' export)
        calcLine: calcLine(attendanceRules(await getSetting(db, 'attendance_rules', null)), { audience: 'staff' }).line,
        dashboardDayCutoff: String(await getSetting(db, 'dashboard_day_cutoff', '21:30')),
        approvalSearchTerms: await getSetting(db, 'approval_search_terms', null),
        mailArchiveNotices: (await getSetting(db, 'mail_archive_notices', true)) !== false,
        dorms: (await db.query('SELECT id, name, is_active FROM dorms ORDER BY sort_order, name')).rows,
        canEdit: can(me, 'settings.manage'), canLists: can(me, 'lists.manage'),
      };
    },

    'POST /api/settings/save': async ({ me, body }) => {
      need(me, 'settings.manage');
      await db.tx(async q => {
        // חלון רישום לכל סדר ולכל קבוצה בנפרד (מעל ההגדרה הכללית)
        if (Array.isArray(body.registrationWindowRules)) {
          const seen = new Set();
          const rules = [];
          for (const r of body.registrationWindowRules.slice(0, 200)) {
            const sederId = String(r?.sederId ?? '*'), groupId = String(r?.groupId ?? '*'), minutes = Number(r?.minutes);
            if (sederId === '*' && groupId === '*') continue;                       // זו ההגדרה הכללית
            if (!['after_end', 'from_start'].includes(r?.mode) || !Number.isInteger(minutes) || minutes < 0 || minutes > 600) throw fail(400, 'כלל חלון רישום לא תקין');
            if (seen.has(`${sederId}|${groupId}`)) continue;
            seen.add(`${sederId}|${groupId}`);
            rules.push({ sederId, groupId, mode: r.mode, minutes });
          }
          await q.query("INSERT INTO settings (key, value) VALUES ('registration_window_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(rules)]);
        }
        if (body.registrationWindow) {
          const w = body.registrationWindow;
          const minutes = Number(w.minutes);
          if (!['after_end', 'from_start'].includes(w.mode) || !Number.isInteger(minutes) || minutes < 0 || minutes > 600) throw fail(400, 'חלון רישום לא תקין');
          await q.query("INSERT INTO settings (key, value) VALUES ('registration_window', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ mode: w.mode, minutes })]);
        }
        if (body.lateAfterMinutes != null) {
          const m = Number(body.lateAfterMinutes);
          if (!Number.isInteger(m) || m < -1 || m > 600) throw fail(400, 'זמן איחור לא תקין');
          await q.query("INSERT INTO settings (key, value) VALUES ('late_after_minutes', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(m)]);
        }
        if (body.attendanceRules) {
          const r = body.attendanceRules;
          const late = r.lateAbsentAfter === '' || r.lateAbsentAfter == null ? null : Number(r.lateAbsentAfter);
          if (late != null && (!Number.isInteger(late) || late < 0 || late > 600)) throw fail(400, 'מספר דקות לא תקין');
          // calc-line round: only excluded (off) or separate (on). The old present ("counts as attendance") is refused.
          if (!APPROVAL_MODES.includes(r.approvalMode)) throw Object.assign(fail(400, 'היעדרות באישור: הערך צריך להיות excluded (כבוי: אינה נכללת בחישוב כלל) או separate (דלוק: נכללת בחישוב, ואינה נספרת כנוכחות). לא נשמר דבר.'), { code: 'E_APPROVAL_MODE' });
          await q.query("INSERT INTO settings (key, value) VALUES ('attendance_rules', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ lateAbsentAfter: late, approvalMode: r.approvalMode })]);
        }
        if (body.dashboardDayCutoff != null) {
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.dashboardDayCutoff))) throw fail(400, 'שעה לא תקינה');
          await q.query("INSERT INTO settings (key, value) VALUES ('dashboard_day_cutoff', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(String(body.dashboardDayCutoff))]);
        }
        if (Array.isArray(body.approvalSearchTerms)) {
          const terms = [...new Set(body.approvalSearchTerms.map(t => String(t).trim().slice(0, 40)).filter(t => t.length >= 2))].slice(0, 80);
          await q.query("INSERT INTO settings (key, value) VALUES ('approval_search_terms', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(terms)]);
        }
        if (typeof body.mailArchiveNotices === 'boolean') {
          await q.query("INSERT INTO settings (key, value) VALUES ('mail_archive_notices', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(body.mailArchiveNotices)]);
        }
        if (typeof body.parentSmsEnabled === 'boolean') {
          await q.query("INSERT INTO settings (key, value) VALUES ('parent_sms_enabled', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(body.parentSmsEnabled)]);
        }
        if (body.defaultThreshold) {
          const t = body.defaultThreshold;
          if (!['count', 'percent'].includes(t.kind) || !(Number(t.value) > 0) || Number(t.value) > 1000) throw fail(400, 'סף לא תקין');
          await q.query("INSERT INTO settings (key, value) VALUES ('default_threshold', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ kind: t.kind, value: Number(t.value) })]);
        }
        for (const g of Array.isArray(body.groupThresholds) ? body.groupThresholds : []) {
          const kind = ['inherit', 'count', 'percent'].includes(g.kind) ? g.kind : 'inherit';
          await q.query('UPDATE registration_groups SET threshold_kind = $2, threshold_value = $3 WHERE id = $1', [String(g.id), kind, kind === 'inherit' ? null : Number(g.value)]);
        }
        for (const row of Array.isArray(body.schedules) ? body.schedules : []) {
          const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
          if (row.remove) { await q.query('DELETE FROM seder_schedules WHERE seder_id = $1 AND weekday = $2', [String(row.seder_id), Number(row.weekday)]); continue; }
          if (!hm.test(row.starts_at) || !hm.test(row.ends_at) || !(row.weekday >= 0 && row.weekday <= 6)) throw fail(400, 'שעה לא תקינה');
          await q.query(`INSERT INTO seder_schedules VALUES ($1,$2,$3,$4) ON CONFLICT (seder_id, weekday) DO UPDATE SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at`,
            [String(row.seder_id), Number(row.weekday), row.starts_at, row.ends_at]);
        }
        // סדר חדש: שם, קיצור, מקום בסדר היום, עם איזה סדר הוא נספר בסיכומים (או עמודה משלו), ובאילו ימים ושעות.
        // הטבלאות, הייצוא והגיליון החי נבנים מרשימת הסדרים, ולכן עמודה חדשה מופיעה בהם לבד.
        if (body.newSeder) {
          const n = body.newSeder;
          const name = String(n.name ?? '').trim().slice(0, 60);
          if (!name) throw fail(400, 'צריך שם לסדר');
          const all = (await q.query('SELECT id, sort_order, summary_bucket FROM sedarim ORDER BY sort_order')).rows;
          if (all.some(x => x.id === n.countsAs) === false && n.countsAs && n.countsAs !== 'own') throw fail(400, 'הסדר שאליו הוא נספר לא נמצא');
          const after = all.find(x => x.id === n.after);
          const order = after ? Number(after.sort_order) + 1 : (all.length ? Math.max(...all.map(x => Number(x.sort_order))) + 1 : 1);
          await q.query('UPDATE sedarim SET sort_order = sort_order + 1 WHERE sort_order >= $1', [order]);
          const id = `s${randomUUID().replace(/-/g, '').slice(0, 10)}`;
          const target = n.countsAs && n.countsAs !== 'own' ? all.find(x => x.id === n.countsAs) : null;
          const bucket = target ? columnIdOf(target) : null;     // the column of the seder it counts in (public/shared/summary-columns.mjs)
          if (n.active_from && !validDate(n.active_from)) throw fail(400, 'תאריך לא תקין');
          if (n.active_until && !validDate(n.active_until)) throw fail(400, 'תאריך לא תקין');
          // round 23: only in winter time / only in summer time (New York), next to the dates
          const season = n.active_season == null || n.active_season === '' ? 'all' : n.active_season;
          if (!SEASONS.includes(season)) throw fail(400, 'עונה לא תקינה');
          await q.query(`INSERT INTO sedarim (id, name, sort_order, summary_bucket, counts_in_overall, short_name, active_from, active_until, is_active, active_season)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9)`, [id, name, order, bucket, n.countsInOverall !== false, String(n.short_name ?? '').trim().slice(0, 6) || name.slice(0, 3), n.active_from || null, n.active_until || null, season]);
          const hm = /^([01]\d|2[0-3]):[0-5]\d$/;
          for (const r of Array.isArray(n.schedule) ? n.schedule : []) {
            if (!hm.test(r.starts_at) || !hm.test(r.ends_at) || !(r.weekday >= 0 && r.weekday <= 6)) throw fail(400, 'שעה לא תקינה');
            await q.query('INSERT INTO seder_schedules VALUES ($1,$2,$3,$4) ON CONFLICT (seder_id, weekday) DO UPDATE SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at', [id, Number(r.weekday), r.starts_at, r.ends_at]);
          }
          if (!(Array.isArray(n.schedule) && n.schedule.length)) throw fail(400, 'צריך לבחור לפחות יום אחד עם שעות');
        }
        for (const s of Array.isArray(body.sedarim) ? body.sedarim : []) {
          // עם איזה סדר הוא נספר בסיכום השבועי והחודשי ('own' = עמודה משלו), והאם נכלל באחוז הכללי
          if ('countsAs' in s) {
            const target = s.countsAs && s.countsAs !== 'own' ? String(s.countsAs) : null;
            if (target === String(s.id)) throw fail(400, 'סדר לא נספר בתוך עצמו');
            const targetRow = target ? (await q.query('SELECT id, summary_bucket FROM sedarim WHERE id = $1', [target])).rows[0] : null;
            if (target && !targetRow) throw fail(400, 'הסדר שאליו הוא נספר לא נמצא');
            if (targetRow && !isMainSeder(targetRow)) throw fail(400, 'אפשר לצרף רק לסדר שיש לו עמודה משלו');
            if (!target || !(await q.query('SELECT 1 FROM sedarim WHERE summary_bucket = $1 LIMIT 1', [String(s.id)])).rows.length) await q.query('UPDATE sedarim SET summary_bucket = $2 WHERE id = $1', [String(s.id), target]);
            else throw fail(400, 'לסדר הזה מצורפים סדרים אחרים, ולכן הוא צריך עמודה משלו');
          }
          if (typeof s.counts_in_overall === 'boolean') await q.query('UPDATE sedarim SET counts_in_overall = $2 WHERE id = $1', [String(s.id), s.counts_in_overall]);
          if (s.active_from && !validDate(s.active_from)) throw fail(400, 'תאריך לא תקין');
          if (s.active_until && !validDate(s.active_until)) throw fail(400, 'תאריך לא תקין');
          const late = s.late_after_minutes === '' || s.late_after_minutes == null ? null : Number(s.late_after_minutes);
          if (late != null && (!Number.isInteger(late) || late < -1 || late > 600)) throw fail(400, 'זמן איחור לא תקין');
          await q.query('UPDATE sedarim SET name = COALESCE($2, name), active_from = $3, active_until = $4, is_active = $5, short_name = COALESCE($6, short_name), late_after_minutes = $7 WHERE id = $1',
            [String(s.id), s.name ? String(s.name).slice(0, 60) : null, s.active_from || null, s.active_until || null, s.is_active !== false,
              s.short_name ? String(s.short_name).slice(0, 6) : null, late]);
          // round 23: the seder's season (only in winter / summer time); left out = as it is
          if ('active_season' in s) {
            if (!SEASONS.includes(s.active_season)) throw fail(400, 'עונה לא תקינה');
            await q.query('UPDATE sedarim SET active_season = $2 WHERE id = $1', [String(s.id), s.active_season]);
          }
        }
        // round 23: the weekly table or the sedarim changed: with the time rules, no seder may start at or after it ends
        if (Array.isArray(body.schedules) || body.newSeder || Array.isArray(body.sedarim)) await assertNoRuleConflicts(q, localDate(now()), 'הסדרים לא נשמרו');
        // dryRun (the assistant's card for a seder change, src/seder-rules.mjs): every check above ran; nothing is kept
        if (body.dryRun === true) throw SETTINGS_DRY_RUN;
        await audit(q, { userId: me.id, action: 'settings.save', entity: 'settings', after: body });
      }).catch(error => { if (error !== SETTINGS_DRY_RUN) throw error; });
      return body.dryRun === true ? { ok: true, dryRun: true } : { ok: true };
    },
  };
}

function safeDecrypt(cipher, token) {
  try { return cipher.decrypt(token); } catch { return '(לא ניתן לפענח)'; }
}

/** דוח נוכחות: תאים לכל תלמיד וסדר, וסיכומים לפי סדר ובכללי. מחושב במטמון של השרת (cache.mjs). */
/** today: the date whose sedarim carry their start time (the server's clock; without it, the cache's own date) */
export function attendanceReport(db, me, { from, to, studentIds = null, tests = null, today = null }) {
  return cacheFor(db).report(me, { from, to, studentIds, tests, today });
}

/**
 * "תיקון רישום" without a date or a seder (the assistant, MCP): what is missing comes from the dialog's rule (GET /api/attendance/fix-default).
 * A date without a seder is filled only when it is that rule's date.
 * @param {{ date?: string|null, sederId?: string|null }} given
 * @param {() => Promise<{ date: string|null, sederId: string|null, name?: string|null, running?: boolean }>} fixDefault
 */
export async function fillFixSlot({ date = null, sederId = null }, fixDefault) {
  if (date && sederId) return { date, sederId, filled: false };
  const d = await fixDefault();
  if (!d?.date) throw fail(400, 'אין סדר שמתקיים עכשיו או שהסתיים בשבוע האחרון. צריך לציין תאריך וסדר.');
  if (date && date !== d.date) throw fail(400, `צריך לציין גם את הסדר. בלי סדר אפשר רק את הסדר שמתקיים עכשיו או שהסתיים אחרון (${d.name}, ${d.date}).`);
  return { date: date ?? d.date, sederId: sederId ?? d.sederId, name: sederId ? null : d.name, running: !!d.running, filled: true };
}

/** איחוד של כמה דוחות נוכחות (טווחים שונים) לדוח אחד: הסדרים ברצף, והאחוזים מכל הטווחים יחד */
export function mergeReports(reports) {
  const first = reports[0];
  const slots = reports.flatMap(r => r.slots);
  const sum = parts => {
    let att = 0, den = 0, act = 0, ab = 0;
    for (const p of parts) { if (!p || !p.denominator) continue; att += p.attended ?? 0; den += p.denominator; act += (p.actual ?? 0) * p.denominator; ab += p.absent ?? 0; }
    const summary = { attended: att, denominator: den, actual: den ? act / den : null, absent: ab };
    return { ...percentLabel(summary), color: colorFor(summary.actual), ...summary };
  };
  const byId = new Map(reports.map(r => new Map(r.students.map(s => [s.id, s]))).map((m, i) => [i, m]));
  const students = first.students.map(s => {
    const parts = reports.map((r, i) => byId.get(i).get(s.id));
    const cells = []; const minutes = []; const approved = [];
    reports.forEach((r, i) => { const p = parts[i]; for (let j = 0; j < r.slots.length; j++) { cells.push(p ? p.cells[j] : ''); minutes.push(p ? p.minutes[j] : null); approved.push(!!p?.approved?.[j]); } });
    return { ...s, cells, minutes, ...(approved.some(Boolean) ? { approved } : {}), overall: sum(parts.map(p => p?.overall)),
      byBucket: Object.fromEntries(first.buckets.map(b => [b.id, sum(parts.map(p => p?.byBucket[b.id]))])) };
  });
  return { ...first, from: reports[0].from, to: reports.at(-1).to, slots, students, held: reports.reduce((n, r) => n + (r.held ?? 0), 0) };
}
