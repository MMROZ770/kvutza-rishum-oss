// מטמון הנתונים בזיכרון השרת.
// רשימת התלמידים וחישוב הנוכחות נשמרים בזיכרון, כדי שכל מסך יקבל תשובה מיד ולא יחשב את כל השנה מחדש בכל בקשה.
// המסד עצמו רושם כל שינוי ב־change_log (ראה migration 005), והמטמון מחשב מחדש רק את מה שהשתנה:
//   'marks' + תאריך  -> טוענים מחדש את הרישומים של אותו יום בלבד
//   'base'           -> טוענים מחדש את הטבלאות הקטנות (תלמידים, סדרים, אישורים, הגדרות)
//   'all'            -> הכל
import { declarationRequired, requiredFor as groupRequiredFor, isDeclared, validSignaturesSql } from './declaration-rule.mjs';
import { createHash } from 'node:crypto';
import { fullFirstName } from './names.mjs';
import { prepareEngine, computeSlot, summaryFromCounts, percentLabel, colorFor, attendanceRules, lateCountsAbsent, calcLine } from './attendance.mjs';
import { slotsBetween, addDays, hebrewDate, localDate } from './schedule.mjs';
import { canAccessStudent } from './permissions.mjs';
import { showsTest } from './test-groups.mjs';
import { displayNames, fullNameOf, SEDER_RULES_SQL } from './store.mjs';
import { declarationThresholds } from './declarations.mjs';
import { summaryColumns } from '../public/shared/summary-columns.mjs';

const MARK = { present: 1, late: 2, absent: 3 };
const MARK_NAME = [undefined, 'present', 'late', 'absent'];
const CELL = { present: 1, late: 2, absent: 3, approved: 4, 'no-registration': 5, suspended: 6, 'not-eligible': 7, cancelled: 8, 'uncounted-present': 9, 'uncounted-late': 10, 'suspended-marked': 11 };
// p / l = נרשם בסדר שלא נספר · s = מושהה שנרשם. מוצגים רק במערכת הרישום (ראה outsideCode).
const CODE = ['', 'P', 'L', 'A', 'R', '-', 'S', '.', 'C', 'p', 'l', 's'];
/** הקוד כפי שהוא יוצא מחוץ למערכת (האזור האישי, חיבורים): רישום שלא נספר הוא "לא התקיים רישום", ומושהה נשאר מושהה */
export const outsideCode = c => (c === 'p' || c === 'l' ? '-' : c === 's' ? 'S' : c);
// round 22: the declaration rule lives in one place (src/declaration-rule.mjs), shared with the registrars' count
export { declarationRequired } from './declaration-rule.mjs';
const POLL_MS = 1500;            // בדיקת שינויים שנעשו מחוץ לתהליך הזה, לכל היותר פעם ב־1.5 שניות
const LOOKBACK_MS = 15_000;      // פעם ב־15 שניות: גם שינויים מעסקאות ארוכות שנסגרו באיחור
const BASE_MAX_AGE = 10 * 60_000;

const iso = d => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const caches = new WeakMap();

/** המטמון של מסד נתונים מסוים (אחד לכל תהליך) */
export function cacheFor(db) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, cache = createCache(db));
  return cache;
}

function createCache(db) {
  let base = null;
  let baseDirty = true;
  let baseVersion = 0;
  let baseAt = 0;
  const days = new Map();
  let lastSeq = null;
  const seen = new Set();
  let lastPoll = 0;
  let lastLookback = 0;
  let forcePoll = true;
  let lastCleanup = Date.now();
  let version = 0;               // עולה בכל שינוי; משמש את השרת כדי לדעת אם תשובה שמורה עדיין נכונה

  let chain = Promise.resolve();
  const exclusive = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

  // ===== זיהוי שינויים =====
  async function poll() {
    const t = Date.now();
    if (!forcePoll && !db.memory && t - lastPoll < POLL_MS) return;
    forcePoll = false;
    lastPoll = t;
    let rows;
    try {
      if (lastSeq == null) {
        lastSeq = Number((await db.query('SELECT COALESCE(max(seq), 0) AS m FROM change_log')).rows[0].m);
        return;
      }
      const lookback = t - lastLookback > LOOKBACK_MS;
      if (lookback) lastLookback = t;
      rows = (await db.query(lookback
        ? "SELECT seq, topic, on_date::text AS d FROM change_log WHERE seq > $1 OR at > now() - interval '10 minutes'"
        : 'SELECT seq, topic, on_date::text AS d FROM change_log WHERE seq > $1', [Math.max(0, lastSeq - 200)])).rows;
    } catch (error) {
      // בלי יומן שינויים אי אפשר לסמוך על המטמון: מחשבים הכל מחדש
      console.error('change log unavailable', error.message);
      baseDirty = true; baseVersion += 1; days.clear(); version += 1;
      return;
    }
    for (const r of rows) {
      const seq = Number(r.seq);
      if (seen.has(seq)) continue;
      seen.add(seq);
      if (seq > lastSeq) lastSeq = seq;
      version += 1;
      if (r.topic === 'marks' && r.d) {
        const day = days.get(r.d);
        if (day) { day.marksLoaded = false; day.dirty += 1; day.cells = null; }
      } else if (r.topic === 'all') {
        baseDirty = true; baseVersion += 1; days.clear();
      } else { baseDirty = true; baseVersion += 1; }
    }
    if (seen.size > 20_000) { const keep = lastSeq - 5000; for (const s of seen) if (s < keep) seen.delete(s); }
    // היומן נדרש רק לזמן קצר: פעם בשעה מוחקים שורות ישנות מיום
    if (t - lastCleanup > 3_600_000) {
      lastCleanup = t;
      db.query("DELETE FROM change_log WHERE at < now() - interval '1 day'").catch(() => {});
    }
  }

  // ===== הטבלאות הקטנות =====
  async function loadBase(today) {
    const q = sql => db.query(sql).then(r => r.rows);
    const [students, photos, periods, classRows, sedarim, schedules, overrides, vacations, approvals, groups, settings, rules, declThresholds] = await Promise.all([
      q(`SELECT s.*, y.name AS yeshiva_name, g.name AS group_name, COALESCE(g.is_test, false) AS group_is_test, d.name AS dorm_name,
           f.father_name AS f_father, f.mother_name AS f_mother, f.father_phone, f.mother_phone, f.parents_phone_alt, f.father_email, f.mother_email,
           f.father_occupation, f.mother_occupation, f.address, f.city, f.country, f.postal_code
         FROM students s
         LEFT JOIN yeshivot y ON y.id = s.yeshiva_id
         LEFT JOIN registration_groups g ON g.id = s.group_id
         LEFT JOIN dorms d ON d.id = s.dorm_id
         LEFT JOIN student_families sf ON sf.student_id = s.id
         LEFT JOIN families f ON f.id = sf.family_id
         WHERE s.deleted_at IS NULL
         ORDER BY s.last_name, s.first_name, s.id`),
      q('SELECT student_id, extract(epoch FROM updated_at)::bigint AS v FROM student_photos'),
      q('SELECT student_id, status, starts_on::text AS starts_on FROM student_status_periods ORDER BY starts_on, id'),
      q('SELECT student_id, class_id FROM class_members'),
      q('SELECT * FROM sedarim ORDER BY sort_order'),
      q('SELECT * FROM seder_schedules'),
      q('SELECT * FROM seder_day_overrides'),
      q('SELECT * FROM vacations'),
      q(`SELECT a.id, a.starts_on::text AS starts_on, a.ends_on::text AS ends_on, a.recurrence_weekdays, a.recurrence_until::text AS recurrence_until,
           (SELECT sort_order FROM sedarim WHERE id = a.start_seder) AS so, (SELECT sort_order FROM sedarim WHERE id = a.end_seder) AS eo,
           array_agg(x.student_id ORDER BY x.student_id) AS sids
         FROM approvals a JOIN approval_students x ON x.approval_id = a.id WHERE a.cancelled_at IS NULL GROUP BY a.id ORDER BY a.id`),
      q('SELECT id, name, sort_order, threshold_kind, threshold_value, declaration_required, is_test FROM registration_groups ORDER BY sort_order'),
      q('SELECT key, value FROM settings'),
      q(SEDER_RULES_SQL),   // round 23: the seder time rules (a step for each date in slotsBetween); base_log on the table, like the weekly one
      declarationThresholds(db),   // round 23: a signature holds only where the group's marks reach its declaration threshold
    ]);
    const photoV = new Map(photos.map(p => [p.student_id, p.v]));
    const periodsBy = new Map();
    const statusNow = new Map();
    for (const p of periods) {
      if (!periodsBy.has(p.student_id)) periodsBy.set(p.student_id, []);
      periodsBy.get(p.student_id).push({ status: p.status, startsOn: p.starts_on });
      if (p.starts_on <= today) statusNow.set(p.student_id, p.status);   // ממוין לפי תאריך: האחרון קובע
    }
    const classes = new Map();
    for (const r of classRows) { if (!classes.has(r.student_id)) classes.set(r.student_id, []); classes.get(r.student_id).push(r.class_id); }
    const rows = students.map(s => ({ ...s, status: statusNow.get(s.id) ?? null, photo_v: photoV.get(s.id) ?? null, classIds: classes.get(s.id) ?? [] }));

    // תלמיד עם שתי משפחות מופיע פעמיים ברשימה; למנוע מספיקה שורה אחת
    const ids = [...new Set(rows.map(s => s.id))];
    const index = new Map(ids.map((id, i) => [id, i]));
    const firstRow = new Map();
    for (const s of rows) if (!firstRow.has(s.id)) firstRow.set(s.id, s);
    const engineStudents = ids.map(id => { const s = firstRow.get(id); return { id, groupId: s.group_id, enrolledOn: iso(s.enrolled_on), exitOn: iso(s.exit_on), statusPeriods: periodsBy.get(id) ?? [] }; });
    const engineApprovals = approvals.map(a => ({ id: a.id, studentIds: a.sids, startsOn: a.starts_on, endsOn: a.ends_on, startOrder: a.so, endOrder: a.eo,
      recurrenceWeekdays: a.recurrence_weekdays, recurrenceUntil: a.recurrence_until }));
    const settingMap = new Map(settings.map(s => [s.key, s.value]));
    const thresholds = new Map(groups.filter(g => g.threshold_kind !== 'inherit').map(g => [g.id, { kind: g.threshold_kind, value: Number(g.threshold_value) }]));
    const defaultThreshold = settingMap.get('default_threshold') ?? { kind: 'count', value: 15 };
    const declOverride = new Map(groups.filter(g => g.declaration_required != null).map(g => [g.id, g.declaration_required]));   // חובת הצהרה לפי קבוצה
    const config = { sedarim, schedules, overrides, vacations, rules };
    const hash = value => createHash('sha1').update(JSON.stringify(value)).digest('base64');
    return {
      today, rows, ids, index, config, groups, settings: settingMap, thresholds, defaultThreshold, declOverride, declThresholds,
      groupOfIndex: ids.map(id => firstRow.get(id).group_id ?? null),
      prep: prepareEngine({ students: engineStudents, approvals: engineApprovals }),
      // the summary columns, named after their main seder only (public/shared/summary-columns.mjs)
      buckets: summaryColumns(sedarim),
      shortNames: new Map(sedarim.map(s => [s.id, s.short_name ?? s.name])),
      shape: hash([ids, config]),                                        // סדר התלמידים ולוח הסדרים
      inputs: hash([engineStudents, engineApprovals, [...thresholds], defaultThreshold, settingMap.get('declaration') ?? null, [...declOverride], declThresholds]),   // כל מה שמשפיע על התאים
    };
  }

  async function ensureBase() {
    const today = localDate();
    if (base && !baseDirty && base.today === today && Date.now() - baseAt < BASE_MAX_AGE) return base;
    const loadedVersion = baseVersion;
    const next = await loadBase(today);
    if (!base || next.shape !== base.shape) days.clear();
    else if (next.inputs !== base.inputs) for (const day of days.values()) day.cells = null;
    base = next;
    baseAt = Date.now();
    if (baseVersion === loadedVersion) baseDirty = false;
    return base;
  }

  // ===== ימים =====
  function dayFor(date) {
    let day = days.get(date);
    if (!day) {
      const slots = slotsBetween(base.config, date, date);
      day = { date, hebrew: hebrewDate(date), slots, slotIndex: new Map(slots.map((s, k) => [s.sederId, k])),
        marks: null, late: new Map(), declared: new Set(), byRegistrar: new Set(), marksLoaded: false, dirty: 0, cells: null, held: null };
      days.set(date, day);
    }
    return day;
  }

  async function ensureDays(from, to) {
    const b = await ensureBase();
    const dates = [];
    for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
    const need = dates.filter(d => !dayFor(d).marksLoaded);
    if (need.length) {
      const stamp = new Map(need.map(d => [d, days.get(d).dirty]));
      const sql = "SELECT student_id, seder_id, on_date::text AS d, status, late_minutes FROM attendance_marks WHERE status <> 'cleared' AND ";
      const rows = need.length > 12
        ? (await db.query(`${sql} on_date BETWEEN $1 AND $2`, [need[0], need.at(-1)])).rows
        : (await db.query(`${sql} on_date = ANY($1::date[])`, [need])).rows;
      // הצהרות ואישורים בדיעבד (לכל קבוצה, או '*' לכולן), ובאילו סדר+קבוצה רשם רושם (רק שם נדרשת הצהרה; צוות ויבוא מדעתא לא)
      const range = need.length > 12;
      const dateSql = col => (range ? `${col} BETWEEN $1 AND $2` : `${col} = ANY($1::date[])`);
      const args = range ? [need[0], need.at(-1)] : [need];
      // round 23: a signature holds only for the groups its signer marked in (src/declaration-rule.mjs); one that arrived below the
      // threshold (pending) holds once the group's marks reach it, checked in compute() on the day's marks (b.declThresholds)
      const signed = (await db.query(validSignaturesSql(dateSql), args)).rows;
      const waived = (await db.query(`SELECT seder_id, on_date::text AS d, group_id AS g FROM declaration_waivers WHERE ${dateSql('on_date')}`, args)).rows;
      const byRegistrar = (await db.query(`SELECT DISTINCT e.seder_id, e.on_date::text AS d, s.group_id AS g FROM attendance_events e
        JOIN users u ON u.id = e.user_id AND u.role = 'registrar' JOIN students s ON s.id = e.student_id
        WHERE ${dateSql('e.on_date')} AND e.outcome = 'applied' AND e.status IN ('present','late')`, args)).rows;
      for (const d of need) {
        const day = dayFor(d);                          // ייתכן שהמטמון התרוקן בזמן השאילתה
        day.marks = day.slots.map(() => new Uint8Array(b.ids.length));
        day.late = new Map();
        day.declared = new Map();                       // `${sederId}|${groupId}` where the signer marked in the group -> pending (below the threshold)
        day.waived = new Set();                         // `${sederId}|${groupId or '*'}` approved afterwards
        day.byRegistrar = new Set();
      }
      for (const r of signed) if (stamp.has(r.d)) days.get(r.d).declared.set(`${r.seder_id}|${r.g}`, r.pending === true);
      for (const r of waived) if (stamp.has(r.d)) days.get(r.d).waived.add(`${r.seder_id}|${r.g}`);
      for (const r of byRegistrar) if (stamp.has(r.d) && r.g) days.get(r.d).byRegistrar.add(`${r.seder_id}|${r.g}`);
      for (const r of rows) {
        if (!stamp.has(r.d)) continue;
        const day = days.get(r.d);
        const k = day.slotIndex.get(r.seder_id);
        const i = b.index.get(r.student_id);
        if (k == null || i == null) continue;
        day.marks[k][i] = MARK[r.status] ?? 0;
        if (r.late_minutes != null) day.late.set(i * 64 + k, r.late_minutes);
      }
      for (const d of need) {
        const day = days.get(d);
        day.cells = null;
        day.marksLoaded = day.dirty === (stamp.get(d) ?? 0);   // שינוי שהגיע בזמן הטעינה: נטען שוב בבקשה הבאה
      }
    }
    const list = dates.map(d => days.get(d));
    for (const day of list) if (!day.cells) compute(day, b);
    return { b, list };
  }

  function compute(day, b) {
    const n = b.ids.length;
    day.cells = day.slots.map(() => new Uint8Array(n));
    day.held = day.slots.map(() => []);
    day.lateApproved = new Set();               // round 22: i * 64 + k of a late seder that an approval covers
    const setting = b.settings.get('declaration');
    const needsDeclaration = declarationRequired(setting, day.date);
    // קבוצה שהמשגיח קבע לה חובת הצהרה (או פטור) גוברת על ההגדרה הכללית; החובה חלה מתאריך ההתחלה הכללי, אם נקבע
    const requiredFor = groupId => groupRequiredFor(setting, b.declOverride, day.date, groupId);
    const anyRequired = needsDeclaration || [...b.declOverride.values()].some(Boolean);
    day.slots.forEach((slot, k) => {
      const marks = day.marks[k];
      const cells = day.cells[k];
      const held = day.held[k];
      let engineSlot = slot;
      if (anyRequired && !day.waived?.has(`${slot.sederId}|*`)) {
        // round 23: a signature that arrived below the threshold (pending) holds once the group's marks (present / late) in this
        // seder reach its declaration threshold; any other signature of a signer who marked in the group holds
        let marked = null;
        const markedIn = groupId => {
          if (!marked) {
            marked = new Map();
            for (let i = 0; i < marks.length; i++) if (marks[i] === MARK.present || marks[i] === MARK.late) { const g = b.groupOfIndex[i]; marked.set(g, (marked.get(g) ?? 0) + 1); }
          }
          return marked.get(groupId) ?? 0;
        };
        const key = groupId => `${slot.sederId}|${groupId}`;
        const declaredFor = groupId => isDeclared(day.waived ?? new Set(), slot.sederId, groupId)
          || (day.declared.has(key(groupId)) && (!day.declared.get(key(groupId)) || markedIn(groupId) >= (b.declThresholds?.[groupId] ?? 0)));
        const missing = new Set();
        for (const key of day.byRegistrar ?? []) {
          const [sederId, groupId] = key.split('|');
          if (sederId === slot.sederId && !declaredFor(groupId) && requiredFor(groupId)) missing.add(groupId);
        }
        if (missing.size) engineSlot = { ...slot, undeclaredFor: missing };
      }
      computeSlot(b.prep, engineSlot, id => MARK_NAME[marks[b.index.get(id)]], b.thresholds, b.defaultThreshold,
        (student, cell, lateApproved) => { const i = b.index.get(student.id); cells[i] = CELL[cell]; if (lateApproved) day.lateApproved.add(i * 64 + k); },
        (groupId, info) => held.push(info));
    });
  }

  // round 22: a test group's students are left out unless the principal is the reviewer account or the request picked the group
  const scopeRows = (b, me, tests = null) => b.rows.filter(s => (!s.group_is_test || showsTest(me, s.group_id, tests))
    && canAccessStudent(me, { id: s.id, groupId: s.group_id, classIds: s.classIds })).map(s => ({ ...s }));

  return {
    /** אחרי פעולת כתיבה בתהליך הזה: בודקים שינויים כבר בבקשה הבאה, בלי להמתין */
    noteWrite() { forcePoll = true; },
    /** מספר שעולה בכל שינוי בנתונים */
    get version() { return version; },

    /**
     * התלמידים שהמשתמש רשאי לראות, עם כל הפרטים (כמו studentsInScope הישן).
     * round 22: tests = true (every test group) or a set of test groups picked in a filter; otherwise test groups are left out.
     */
    async students(me, { tests = null } = {}) {
      const b = await exclusive(async () => { await poll(); return ensureBase(); });
      return scopeRows(b, me, tests);
    },

    /** לוח הסדרים, הקבוצות וההגדרות */
    async base() {
      return exclusive(async () => { await poll(); return ensureBase(); });
    },

    /** טעינה מוקדמת (בהפעלת השרת), כדי שגם הבקשה הראשונה אחרי הפעלה תיענה מיד */
    async warm(from, to) {
      await exclusive(async () => { await poll(); return ensureDays(from, to); });
    },

    /**
     * דוח נוכחות: תאים לכל תלמיד וסדר, וסיכומים לפי סדר ובכללי.
     * round 22: students asked for by id (studentIds) are shown even in a test group; a report of everyone leaves test groups out
     * unless tests says otherwise (as in students()).
     */
    async report(me, { from, to, studentIds = null, tests = null, today = null }) {
      const { b, list } = await exclusive(async () => { await poll(); return ensureDays(from, to); });
      const visible = scopeRows(b, me, tests ?? (studentIds ? true : null));
      const wanted = studentIds ? new Set(studentIds) : null;
      const names = displayNames(visible);
      const seenIds = new Set();
      const chosen = visible.filter(s => (!wanted || wanted.has(s.id)) && !seenIds.has(s.id) && seenIds.add(s.id));

      const flat = [];
      for (const day of list) day.slots.forEach((slot, k) => flat.push({ day, k, slot }));
      const bucketPos = new Map(b.buckets.map((x, i) => [x.id, i]));
      const slotBucket = flat.map(f => bucketPos.get(f.slot.bucket ?? f.slot.sederId) ?? -1);
      const inOverall = flat.map(f => f.slot.countsInOverall !== false);
      const rules = attendanceRules(b.settings.get('attendance_rules'));
      const toSummary = c => summaryFromCounts({ present: c[1], late: c[2], absent: c[3], approved: c[4] }, rules);
      let notHeld = 0;
      for (const f of flat) for (const h of f.day.held[f.k]) if (!h.held && h.members > 0) notHeld += 1;
      const undeclared = flat.map(f => f.day.held[f.k].some(h => h.undeclared));

      return {
        from, to, rules, calcLine: calcLine(rules, { audience: 'staff' }).line,   // the calculation line of every staff report
        // startsAt only on today's sedarim (the fix dialog's "not started yet"), so long reports do not grow
        slots: flat.map((f, j) => ({ date: f.slot.date, dateHebrew: f.day.hebrew, sederId: f.slot.sederId, name: f.slot.name, shortName: b.shortNames.get(f.slot.sederId) ?? f.slot.name, bucket: f.slot.bucket, order: f.slot.order,
          ...(f.slot.date === (today ?? b.today) ? { startsAt: f.slot.startsAt.toISOString() } : {}), ...(undeclared[j] ? { undeclared: true } : {}) })),
        buckets: b.buckets.map(x => ({ ...x })),
        students: chosen.map(s => {
          const i = b.index.get(s.id);
          const cells = new Array(flat.length);
          const minutes = new Array(flat.length).fill(null);
          let approved = null;                     // round 22: true where a late seder also has an approval (both are shown)
          const all = [0, 0, 0, 0, 0];
          const per = b.buckets.map(() => [0, 0, 0, 0, 0]);
          for (let j = 0; j < flat.length; j++) {
            const f = flat[j];
            const c = f.day.cells[f.k][i];
            cells[j] = CODE[c];
            let counted = c;
            if (c === 2) {
              const m = f.day.late.get(i * 64 + f.k);
              if (m != null) minutes[j] = m;
              const appr = f.day.lateApproved?.has(i * 64 + f.k);
              if (appr) (approved ??= new Array(flat.length).fill(false))[j] = true;
              // איחור ארוך: מוצג כאיחור, נספר כחיסור; round 22: with an approval it counts as the approvals do
              if (lateCountsAbsent(m, rules)) counted = appr ? 4 : 3;
            }
            if (counted >= 1 && counted <= 4) {
              if (inOverall[j]) all[counted] += 1;
              if (slotBucket[j] >= 0) per[slotBucket[j]][counted] += 1;
            }
          }
          const overall = toSummary(all);
          return {
            id: s.id, studentNo: s.student_no ?? null, name: names.get(s.id), fullName: fullNameOf(s), lastName: s.last_name ?? '', firstName: s.first_name_full || fullFirstName(s.first_name ?? ''), code: s.student_no ?? s.code ?? null,
            group: s.group_name, groupId: s.group_id, yeshiva: s.yeshiva_name, photoV: s.photo_v == null ? null : Number(s.photo_v),
            cells, minutes, ...(approved ? { approved } : {}),
            overall: { ...percentLabel(overall), color: colorFor(overall.actual), actual: overall.actual, absent: overall.absent, attended: overall.attended, denominator: overall.denominator },
            byBucket: Object.fromEntries(b.buckets.map((x, p) => {
              const sum = toSummary(per[p]);
              return [x.id, { ...percentLabel(sum), color: colorFor(sum.actual), actual: sum.actual, absent: sum.absent, attended: sum.attended, denominator: sum.denominator }];
            })),
          };
        }),
        held: notHeld,
      };
    },
  };
}
