// ממשק קריאה למערכות האחרות של הישיבה: האזור האישי, גיליון הנוכחות והבוט.
// מערכת הרישום היא מקור האמת: כולן קוראות ממנה את אותם נתונים ואת אותו חישוב נוכחות, ולכן המספרים זהים בכל מקום.
//
// - קריאה בלבד, חוץ מהממשק של האזור האישי (src/portal-api.mjs), שכותב רק עם המפתח של האזור האישי.
// - לכל מערכת מפתח משלה (Authorization: Bearer ...). במסד נשמר רק גיבוב של המפתח, והוא מוצג פעם אחת ביצירה.
// - המפתח של האזור האישי (RISHUM_PORTAL_TOKEN) פותח רק את הממשק של האזור האישי (/api/v1/portal). בשאר הנתיבים הוא נדחה,
//   כך שמפתח שדלף אינו ייצוא של כל הנתונים. ובכיוון ההפוך: מפתח שנוצר במערכת לא פותח את הממשק של האזור האישי (src/portal-api.mjs).
// - לכל מפתח רשימת תחומים מותרים (scopes). מידע פנימי (הערות פנימיות, מסמכים פנימיים) לא יוצא בממשק הזה בכלל.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { listDocuments, readDocument } from './documents.mjs';
import { audit, getSetting, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { cacheFor, outsideCode } from './cache.mjs';
import { sha256, newId } from './security.mjs';
import { addDays, hebrewDate, localDate, localTime, slotsBetween } from './schedule.mjs';
import { smartStage } from './smart.mjs';
import { columnIdOf } from '../public/shared/summary-columns.mjs';
import { portalApiRoutes } from './portal-api.mjs';      // the parents' portal: family-scoped grades, external documents, photo

const fail = (status, message) => Object.assign(new Error(message), { status });
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
export const SCOPES = { students: 'פרטי תלמידים ומשפחות', attendance: 'נוכחות', approvals: 'אישורים', smart: 'מעקב מכשירים חכמים', documents: 'מסמכים חיצוניים (מה שההורים רואים)', notes: 'הערות חיצוניות', grades: 'ציונים במבחנים' };
const STATUS = { P: 'present', L: 'late', A: 'absent', R: 'approved', '-': 'no_registration', S: 'suspended', C: 'cancelled' };
/** "משתמש" של מערכת חיצונית: רואה את כל התלמידים, בלי הרשאות של איש צוות */
const SYSTEM = { id: 'system', name: 'system', role: 'admin', overrides: new Map(), scopes: { groups: new Set(), classes: new Set() }, studentOverrides: new Map() };

/** כמו SYSTEM, אבל בלי גישה למסמכים פנימיים: כך הממשק החיצוני לא יכול להחזיר מסמך פנימי גם בטעות */
const SYSTEM_EXTERNAL = { ...SYSTEM, id: 'system-external', overrides: new Map([['documents.internal', false]]) };

/**
 * האם זה המפתח של האזור האישי. הוא מוגדר בהגדרות השרת (RISHUM_PORTAL_TOKEN), לא נשמר במסד ולא עובר דרך אף מסך.
 * בזמן החלפת מפתח מתקבל גם המפתח הבא (RISHUM_PORTAL_TOKEN_NEXT), כך שמחליפים בשני צעדים בלי רגע שבו האזור האישי מנותק
 * (npm run portal:link -- --rotate). ההשוואה היא של גיבובים: מפתח בכל אורך ובכל תווים פשוט "אינו המפתח", בלי תקלה.
 */
export function isPortalKey(token) {
  const mine = Buffer.from(sha256(String(token ?? '')));
  return [process.env.RISHUM_PORTAL_TOKEN, process.env.RISHUM_PORTAL_TOKEN_NEXT]
    .some(key => typeof key === 'string' && key.length >= 32 && timingSafeEqual(mine, Buffer.from(sha256(key))));
}

export function integrationRoutes({ db, now = () => new Date(), portal = null, codes = null }) {
  const limiter = new Map();
  /**
   * מי קורא. portal: הקריאה היא לממשק של האזור האישי (רק src/portal-api.mjs מעביר true). המפתח של האזור האישי מתקבל רק שם.
   */
  async function client(req, scope, { portal: portalRoute = false } = {}) {
    const header = String(req.headers.authorization ?? '');
    const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    if (!token) throw fail(401, 'missing token');
    if (isPortalKey(token)) {
      if (!portalRoute) throw fail(403, 'the portal key opens only /api/v1/portal');
      return { id: 'api-portal', name: 'האזור האישי', scopes: Object.keys(SCOPES) };
    }
    const row = (await db.query('SELECT id, name, scopes FROM api_clients WHERE token_hash = $1 AND revoked_at IS NULL', [sha256(token)])).rows[0];
    if (!row) throw fail(401, 'invalid token');
    if (scope && !row.scopes.includes(scope)) throw fail(403, `scope not granted: ${scope}`);
    // הגבלת קצב לכל מפתח: עד 240 בקשות בדקה
    const minute = Math.floor(Date.now() / 60_000);
    const cur = limiter.get(row.id);
    if (cur?.minute === minute) { if (++cur.n > 240) throw fail(429, 'rate limit'); } else limiter.set(row.id, { minute, n: 1 });
    if (!cur || cur.minute !== minute) db.query('UPDATE api_clients SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => {});
    return row;
  }
  const range = url => {
    const to = url.searchParams.get('to') ?? localDate(now());
    const from = url.searchParams.get('from') ?? addDays(to, -29);
    if (!ISO.test(from) || !ISO.test(to) || from > to) throw fail(400, 'bad date range');
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) throw fail(400, 'range too long');
    return { from, to };
  };
  const yearStart = () => getSetting(db, 'report_start', '2026-10-12');
  // one percentage only (calc-line round: no "with approvals" figure)
  const summary = o => ({ attended: o.attended, of: o.denominator, percent: o.actual == null ? (o.denominator ? Math.round((o.attended / o.denominator) * 100) : null) : Math.round(o.actual * 100) });
  const streak = cells => { let n = 0; for (let i = cells.length - 1; i >= 0; i--) { const c = cells[i]; if (c === 'A') n++; else if (c === 'P' || c === 'L' || c === 'R') break; } return n; };

  return {
    ...portalApiRoutes({ db, now, client, portal, codes }),
    'GET /api/v1/health': async ({ req }) => {
      const c = await client(req, null);
      return { ok: true, client: c.name, scopes: c.scopes, time: now().toISOString(), today: localDate(now()), hebrewToday: hebrewDate(localDate(now())) };
    },

    /** כל התלמידים עם פרטי הקשר והמשפחה. status=current (ברירת מחדל) בלי מי שעזבו; status=all כולל אותם. */
    'GET /api/v1/students': async ({ req, url }) => {
      await client(req, 'students');
      const rows = await cacheFor(db).students(SYSTEM);
      const names = displayNames(rows);
      const all = url.searchParams.get('status') === 'all';
      const seen = new Set();
      return { students: rows.filter(s => (all || (s.status ?? 'active') !== 'left') && !seen.has(s.id) && seen.add(s.id)).map(s => ({
        id: s.id, name: names.get(s.id), lastName: s.last_name, firstName: s.first_name, firstNameEn: s.first_name_en, lastNameEn: s.last_name_en, nickname: s.nickname,
        status: s.status ?? 'active', group: s.group_name, groupId: s.group_id, yeshiva: s.yeshiva_name, yeshivaId: s.yeshiva_id, kvutzaYear: s.kvutza_year, classIds: s.classIds,
        phone: s.phone, phoneAlt: s.phone_alt, email: s.email, birthDate: iso(s.birth_date), birthHebrew: s.birth_hebrew, enrolledOn: iso(s.enrolled_on), exitOn: iso(s.exit_on),
        dorm: s.dorm_name, dormRoom: s.dorm_room, hasPhoto: s.photo_v != null, photoVersion: s.photo_v == null ? null : Number(s.photo_v),
        family: { father: s.f_father ?? s.father_name, mother: s.f_mother, fatherPhone: s.father_phone, motherPhone: s.mother_phone, homePhone: s.parents_phone_alt,
          fatherEmail: s.father_email, motherEmail: s.mother_email, address: s.address, city: s.city, country: s.country, postalCode: s.postal_code },
      })) };
    },

    /**
     * לוח הסדרים: שם, סדר ביום, ושעות לפי יום בשבוע (0 = ראשון). round 23: schedule is the weekly table (the base); upcoming is
     * the real times of the coming 14 days by slotsBetween (the weekly table, the seder time rules and a change for one day).
     */
    'GET /api/v1/sedarim': async ({ req }) => {
      await client(req, 'attendance');
      const base = await cacheFor(db).base();
      const today = localDate(now());
      const upcoming = slotsBetween(base.config, today, addDays(today, 13));
      return { sedarim: base.config.sedarim.map(s => ({ id: s.id, name: s.name, shortName: s.short_name, order: s.sort_order, active: s.is_active, countedIn: columnIdOf(s),
        activeFrom: iso(s.active_from), activeUntil: iso(s.active_until), activeSeason: s.active_season ?? 'all',
        schedule: base.config.schedules.filter(x => x.seder_id === s.id).map(x => ({ weekday: x.weekday, start: String(x.starts_at).slice(0, 5), end: String(x.ends_at).slice(0, 5) })),
        upcoming: upcoming.filter(x => x.sederId === s.id).map(x => ({ date: x.date, start: localTime(x.startsAt), end: localTime(x.endsAt), ...(x.allCancelled ? { cancelled: true } : {}) })) })),
        groups: base.groups.filter(g => !g.is_test).map(g => ({ id: g.id, name: g.name })) };   // round 22: not a test group (src/test-groups.mjs)
    },

    /** סיכום נוכחות לכל תלמיד בטווח תאריכים: כללי ולפי סדר, ורצף החיסורים הנוכחי. בלי from/to: מתחילת השנה עד היום. */
    'GET /api/v1/attendance/summary': async ({ req, url }) => {
      await client(req, 'attendance');
      const { from, to } = url.searchParams.get('from') || url.searchParams.get('to') ? range(url) : { from: await yearStart(), to: localDate(now()) };
      const report = await cacheFor(db).report(SYSTEM, { from, to });
      return { from, to, calcLine: report.calcLine, sedarim: report.buckets, students: report.students.map(s => ({ id: s.id, name: s.name, groupId: s.groupId, overall: summary(s.overall),
        bySeder: Object.fromEntries(report.buckets.map(b => [b.id, summary(s.byBucket[b.id])])), absentStreak: streak(s.cells) })) };
    },

    /** נוכחות של תלמיד אחד יום אחר יום: לכל סדר סטטוס (present / late / absent / approved / no_registration / suspended / cancelled) ודקות איחור. */
    'GET /api/v1/attendance/student': async ({ req, url }) => {
      await client(req, 'attendance');
      const id = String(url.searchParams.get('id') ?? '');
      const { from, to } = url.searchParams.get('from') || url.searchParams.get('to') ? range(url) : { from: await yearStart(), to: localDate(now()) };
      const report = await cacheFor(db).report(SYSTEM, { from, to, studentIds: [id] });
      const s = report.students[0];
      if (!s) throw fail(404, 'student not found');
      const days = new Map();
      report.slots.forEach((sl, i) => {
        const code = outsideCode(s.cells[i]);
        if (!code || code === '.') return;                                // לא שייך לישיבה בתאריך הזה
        if (!days.has(sl.date)) days.set(sl.date, { date: sl.date, hebrew: sl.dateHebrew, sessions: [] });
        days.get(sl.date).sessions.push({ sederId: sl.sederId, countedIn: sl.bucket, name: sl.name, order: sl.order, status: STATUS[code] ?? code, ...(s.minutes[i] != null ? { lateMinutes: s.minutes[i] } : {}), ...(code === 'L' && s.approved?.[i] ? { approved: true } : {}) });
      });
      return { id: s.id, name: s.name, from, to, calcLine: report.calcLine, sedarim: report.buckets, overall: summary(s.overall),
        bySeder: Object.fromEntries(report.buckets.map(b => [b.id, summary(s.byBucket[b.id])])), absentStreak: streak(s.cells), days: [...days.values()] };
    },

    /** טבלת הנוכחות המלאה בטווח (לגיליון): רשימת הסדרים בטווח, ולכל תלמיד מחרוזת עם תו לכל סדר (P L A R - S C או רווח). */
    'GET /api/v1/attendance/grid': async ({ req, url }) => {
      await client(req, 'attendance');
      const { from, to } = range(url);
      const report = await cacheFor(db).report(SYSTEM, { from, to });
      return { from, to, legend: { P: 'present', L: 'late', A: 'absent', R: 'approved', '-': 'no_registration', S: 'suspended', C: 'cancelled', ' ': 'not_enrolled' },
        slots: report.slots.map(sl => ({ date: sl.date, hebrew: sl.dateHebrew, sederId: sl.sederId, name: sl.name, shortName: sl.shortName, countedIn: sl.bucket })),
        sedarim: report.buckets,
        students: report.students.map(s => ({ id: s.id, name: s.name, group: s.group, groupId: s.groupId, yeshiva: s.yeshiva, cells: s.cells.map(c => (c && c !== '.' ? outsideCode(c) : ' ')).join(''),
          lateMinutes: Object.fromEntries(s.minutes.map((m, i) => [i, m]).filter(([, m]) => m != null)), overall: summary(s.overall),
          bySeder: Object.fromEntries(report.buckets.map(b => [b.id, summary(s.byBucket[b.id])])) })) };
    },

    /** אישורים (בלי ההערה הפנימית). from = אישורים שמסתיימים מהתאריך הזה והלאה (ברירת מחדל: 30 יום אחורה). */
    'GET /api/v1/approvals': async ({ req, url }) => {
      await client(req, 'approvals');
      const from = url.searchParams.get('from') ?? addDays(localDate(now()), -30);
      if (!ISO.test(from)) throw fail(400, 'bad date');
      const rows = (await db.query(`SELECT a.id, a.reason, a.starts_on, a.ends_on, a.start_seder, a.end_seder, a.recurrence_weekdays, a.recurrence_until, a.note_parents, a.created_at, a.cancelled_at,
          array_agg(x.student_id ORDER BY x.student_id) AS student_ids
        FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE COALESCE(a.recurrence_until, a.ends_on) >= $1 GROUP BY a.id ORDER BY a.starts_on DESC, a.id`, [from])).rows;
      return { approvals: rows.map(a => ({ id: a.id, reason: a.reason, studentIds: a.student_ids, startsOn: iso(a.starts_on), startSederId: a.start_seder, endsOn: iso(a.ends_on), endSederId: a.end_seder,
        recurrenceWeekdays: a.recurrence_weekdays, recurrenceUntil: iso(a.recurrence_until), noteToParents: a.note_parents, createdAt: a.created_at, cancelled: !!a.cancelled_at })) };
    },

    /** מעקב מכשירים חכמים: שלב הטיפול, מה הוצהר, אישור הורים וחסימה. בלי ההערות הפנימיות. */
    'GET /api/v1/smart': async ({ req }) => {
      await client(req, 'smart');
      const rows = (await db.query('SELECT * FROM smart_devices')).rows;
      return { students: rows.map(r => ({ id: r.student_id, stage: smartStage(r), declared: r.has_smart, formChoice: r.form_choice, parentApproval: r.parent_approval, parentApprovalOn: iso(r.parent_approval_on),
        filterInstalled: r.filter_installed, filterKind: r.filter_kind, company: r.company, model: r.model, scores: { declared: r.score_declared, technical: r.score_technical, weighted: r.score_weighted } })) };
    },

    /** המסמכים שההורים רשאים לראות (חיצוניים בלבד). מסמך שסווג כפנימי במערכת הרישום לא מופיע כאן, ולכן נעלם מהאזור האישי. */
    'GET /api/v1/documents': async ({ req, url }) => {
      await client(req, 'documents');
      const id = String(url.searchParams.get('student') ?? '');
      if (!id) throw fail(400, 'missing student');
      const list = await listDocuments(db, SYSTEM_EXTERNAL, id);
      // מבחן סרוק: המסמך מקושר למבחן (exam), כדי שהאזור האישי יציג אותו ליד הציון
      const exams = new Map((await db.query(`SELECT i.document_id, e.id, e.title, e.on_date::text AS day FROM event_invitees i JOIN events e ON e.id = i.event_id
        WHERE i.student_id = $1 AND i.document_id IS NOT NULL AND i.removed_at IS NULL AND e.deleted_at IS NULL`, [id])).rows.map(r => [r.document_id, { id: r.id, title: r.title, date: r.day }]));
      return { student: id, documents: list.filter(d => d.visibility === 'external').map(d => ({ id: d.id, title: d.title, category: d.category, mime: d.mime, size: d.size, date: d.createdAt, source: d.source ?? 'rishum',
        exam: exams.get(d.id) ?? null })) };
    },

    /**
     * ציונים במבחנים, לאזור האישי. רק מבחנים שהציונים שלהם מוצגים להורים (הגדרה בכל מבחן), שלא בוטלו ולא נמחקו.
     * ההערה שהצוות כתב לציון לא יוצאת מכאן (היא לצוות בלבד).
     * - student=<מזהה>: כל המבחנים שהתלמיד הוזמן אליהם, עם הציון (או null) והמבחן הסרוק אם הוא מסמך חיצוני.
     * - בלי student: כל הציונים שנרשמו בטווח from..to (ברירת מחדל: מתחילת השנה עד היום), שורה לכל ציון.
     */
    'GET /api/v1/grades': async ({ req, url }) => {
      await client(req, 'grades');
      const pct = (g, max) => (g == null ? null : Math.round((Number(g) / (Number(max ?? 100) || 100)) * 100));
      const examOf = r => ({ id: r.id, title: r.title, date: r.day, hebrewDate: hebrewDate(r.day), maxGrade: r.max_grade == null ? 100 : Number(r.max_grade) });
      const scanOf = r => (r.doc_id ? { documentId: r.doc_id, title: r.doc_title, mime: r.doc_mime } : null);
      const SELECT = `SELECT e.id, e.title, e.on_date::text AS day, e.max_grade, i.student_id, i.grade, i.attendance, d.id AS doc_id, d.title AS doc_title, d.mime AS doc_mime
        FROM event_invitees i JOIN events e ON e.id = i.event_id
        LEFT JOIN documents d ON d.id = i.document_id AND d.deleted_at IS NULL AND d.visibility = 'external'
        WHERE e.kind = 'exam' AND e.grades_to_parents AND e.deleted_at IS NULL AND e.cancelled_at IS NULL AND i.removed_at IS NULL`;
      const id = url.searchParams.get('student');
      if (id != null) {
        if (!id) throw fail(400, 'missing student');
        const rows = (await db.query(`${SELECT} AND i.student_id = $1 ORDER BY e.on_date DESC, e.id`, [String(id)])).rows;
        const graded = rows.filter(r => r.grade != null);
        return { student: String(id), exams: rows.map(r => ({ ...examOf(r), grade: r.grade == null ? null : Number(r.grade), percent: pct(r.grade, r.max_grade), attendance: r.attendance ?? null, scan: scanOf(r) })),
          average: graded.length ? Math.round(graded.reduce((a, r) => a + pct(r.grade, r.max_grade), 0) / graded.length) : null };
      }
      const { from, to } = url.searchParams.get('from') || url.searchParams.get('to') ? range(url) : { from: await yearStart(), to: localDate(now()) };
      const rows = (await db.query(`${SELECT} AND e.on_date BETWEEN $1 AND $2 AND (i.grade IS NOT NULL OR d.id IS NOT NULL) ORDER BY e.on_date DESC, e.id, i.student_id`, [from, to])).rows;
      const exams = new Map();
      for (const r of rows) if (!exams.has(r.id)) exams.set(r.id, examOf(r));
      return { from, to, exams: [...exams.values()], grades: rows.map(r => ({ studentId: r.student_id, examId: r.id, grade: r.grade == null ? null : Number(r.grade), percent: pct(r.grade, r.max_grade),
        attendance: r.attendance ?? null, scanDocumentId: r.doc_id ?? null })) };
    },
    /**
     * הערות חיצוניות של תלמיד (מה שהצוות כתב כדי שההורים יראו). הערות פנימיות לא יוצאות מכאן לעולם:
     * השאילתה קוראת רק שורות עם visibility = external, ורק את העמודה הלא מוצפנת.
     */
    'GET /api/v1/notes': async ({ req, url }) => {
      await client(req, 'notes');
      const id = String(url.searchParams.get('student') ?? '');
      if (!id) throw fail(400, 'missing student');
      const rows = (await db.query(`SELECT n.id, n.body_plain, n.created_at, u.display_name AS author FROM student_notes n LEFT JOIN users u ON u.id = n.author_id
        WHERE n.student_id = $1 AND n.visibility = 'external' AND n.deleted_at IS NULL AND n.body_plain IS NOT NULL ORDER BY n.created_at DESC LIMIT 200`, [id])).rows;
      return { student: id, notes: rows.map(r => ({ id: Number(r.id), text: r.body_plain, date: r.created_at, author: r.author ?? null })) };
    },
    /** תוכן של מסמך חיצוני אחד */
    'GET /api/v1/document': async ({ req, url }) => {
      await client(req, 'documents');
      const d = await readDocument(db, SYSTEM_EXTERNAL, null, String(url.searchParams.get('id') ?? ''));
      if (!d || d.visibility !== 'external') throw fail(404, 'not found');
      return { raw: d.bytes, type: d.mime, filename: d.title, inline: false };
    },

    // ===== ניהול המפתחות (מתוך המערכת, לאדמין) =====
    'GET /api/integrations/clients': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      const rows = (await db.query('SELECT id, name, scopes, created_at, last_used_at, revoked_at FROM api_clients ORDER BY created_at')).rows;
      return { scopes: SCOPES, clients: rows.map(r => ({ id: r.id, name: r.name, scopes: r.scopes, createdAt: r.created_at, lastUsedAt: r.last_used_at, revoked: !!r.revoked_at })) };
    },
    'POST /api/integrations/clients/create': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      const name = String(body.name ?? '').trim().slice(0, 60);
      const scopes = [...new Set((Array.isArray(body.scopes) ? body.scopes : []).filter(s => SCOPES[s]))];
      if (!name) throw fail(400, 'צריך שם למערכת');
      if (!scopes.length) throw fail(400, 'צריך לבחור לפחות תחום אחד');
      const id = `api-${newId(8)}`;
      const token = `rsh_${randomBytes(32).toString('base64url')}`;
      await db.query('INSERT INTO api_clients (id, name, token_hash, scopes, created_by) VALUES ($1,$2,$3,$4,$5)', [id, name, sha256(token), scopes, me.id]);
      await audit(db, { userId: me.id, action: 'integration.create', entity: 'api_client', entityId: id, after: { name, scopes } });
      return { id, token };                                                   // המפתח מוצג פעם אחת בלבד
    },
    'POST /api/integrations/clients/revoke': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'settings.manage')) throw fail(403, 'אין הרשאה');
      await db.query('UPDATE api_clients SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [String(body.id)]);
      await audit(db, { userId: me.id, action: 'integration.revoke', entity: 'api_client', entityId: String(body.id) });
      return { ok: true };
    },
  };
}
