// סינון מתקדם בשרת: מקבל עץ כללים (public/filter-core.mjs) ומחזיר את התלמידים שמתאימים, מתוך התלמידים שהמשתמש רשאי לראות.
// הנוכחות מחושבת מהמטמון (attendanceReport), לכל תקופה ולכל בחירת סדרים בנפרד. כמה טווחים בכלל אחד נסכמים יחד.
import { normalizeFilter, flatRules, compareNum, resolvePeriod, YEAR_START_DEFAULT, FIELD, FIELDS, SMART_STAGES, STATUSES } from '../public/filter-core.mjs';
import { attendanceReport, studentsInScope } from './staff.mjs';
import { getSetting, displayNames } from './store.mjs';
import { smartStage } from './smart.mjs';
import { waPresenceMap, studentPresence } from './wa-presence.mjs';
import { localDate } from './schedule.mjs';
import { nameMatches } from '../public/names.mjs';
import { can } from './permissions.mjs';
import { cacheFor } from './cache.mjs';
import { studyByStudent, studyLookups } from './study.mjs';
import { parentSameAsStudent } from '../public/contact-checks.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const ATTENDED = new Set(['P', 'L']);

/**
 * @returns {Promise<Set<string>|null>} null כשאין בסינון אף כלל
 * options.students: רשימת תלמידים מוכנה (studentsInScope), כדי לא לטעון שוב.
 * options.tests: round 22, test groups whose students may match (src/test-groups.mjs: true, or a set picked by name); without it, none.
 */
export async function matchStudents(db, me, filter, { today = localDate(), students = null, tests = null } = {}) {
  const f = normalizeFilter(filter);
  if (!f) return null;
  const rows = students ?? await studentsInScope(db, me, tests ? { tests } : {});
  const yearStart = await getSetting(db, 'report_start', YEAR_START_DEFAULT);
  const rules = flatRules(f);

  // דוחות נוכחות: אחד לכל טווח תאריכים שנדרש
  const reports = new Map();
  const reportFor = async (from, to) => {
    const key = `${from}|${to}`;
    if (!reports.has(key)) {
      const r = await attendanceReport(db, me, { from, to, tests });
      reports.set(key, { slots: r.slots, byId: new Map(r.students.map(s => [s.id, s])) });
    }
    return reports.get(key);
  };

  // מדד לכל כלל של נוכחות: מפה תלמיד → מספר
  const metric = new Map();
  for (const r of rules) {
    const def = FIELD[r.field];
    if (!def.period) continue;
    const ranges = resolvePeriod(r.period, today, yearStart);
    const parts = [];
    for (const [from, to] of ranges) parts.push(await reportFor(from, to));
    const wanted = r.sederIds?.length ? new Set(r.sederIds) : null;
    const values = new Map();
    for (const s of rows) {
      let att = 0; let den = 0; let count = 0;
      for (const p of parts) {
        const st = p.byId.get(s.id);
        if (!st) continue;
        if (r.field === 'attendance') {
          if (!wanted) { att += st.overall.attended ?? 0; den += st.overall.denominator ?? 0; }
          else for (const id of wanted) { const b = st.byBucket[id]; if (b) { att += b.attended ?? 0; den += b.denominator ?? 0; } }
        } else {
          for (let j = 0; j < p.slots.length; j++) {
            const sl = p.slots[j];
            if (wanted && !wanted.has(sl.bucket ?? sl.sederId) && !wanted.has(sl.sederId)) continue;
            const c = st.cells[j];
            if (r.field === 'attended' && ATTENDED.has(c)) count++;
            else if (r.field === 'absences' && c === 'A') count++;
            else if (r.field === 'lates' && c === 'L') count++;
            else if (r.field === 'approved' && c === 'R') count++;
          }
        }
      }
      values.set(s.id, r.field === 'attendance' ? (den ? Math.round((att / den) * 1000) / 10 : null) : count);
    }
    metric.set(r, values);
  }

  // רצף חיסורים ו"לא נכח היום": מתחילת השנה עד היום
  let year = null;
  if (rules.some(r => r.field === 'absentStreak' || r.field === 'absentToday')) year = await reportFor(yearStart, today);
  const streakOf = id => {
    const st = year?.byId.get(id); if (!st) return 0;
    let n = 0;
    for (let i = st.cells.length - 1; i >= 0; i--) { const c = st.cells[i]; if (c === 'A') n++; else if (c === 'P' || c === 'L' || c === 'R') break; }
    return n;
  };
  const absentTodayOf = id => {
    const st = year?.byId.get(id); if (!st) return false;
    const idx = year.slots.map((s, j) => (s.date === today ? j : -1)).filter(j => j >= 0);
    const codes = idx.map(j => st.cells[j]);
    return codes.some(c => c === 'A') && !codes.some(c => ATTENDED.has(c) || c === 'R');
  };

  // מכשירים חכמים
  let smart = null;
  if (rules.some(r => r.field.startsWith('smart'))) {
    smart = new Map((await db.query('SELECT student_id, has_smart, parent_approval, filter_installed, score_declared, score_technical, score_weighted FROM smart_devices')).rows.map(x => [x.student_id, x]));
  }

  // "בוואטסאפ": הודעת וואטסאפ למספר של התלמיד נמסרה (src/wa-presence.mjs)
  const wa = rules.some(r => r.field === 'onWhatsapp') ? await waPresenceMap(db) : null;
  const names = rules.some(r => r.field === 'name') ? displayNames(rows) : null;
  const study = rules.some(r => r.field === 'study') ? await studyByStudent(db) : null;
  const studyHit = (r, id) => {
    const list = study.get(id) ?? [];
    return r.values.some(v => { const i = v.indexOf('|'); const sid = v.slice(0, i), key = v.slice(i + 1); return list.some(e => e.key === key && (sid === '*' || e.sederId === sid)); });
  };
  const test = (r, s) => {
    const def = FIELD[r.field];
    if (def.period) return compareNum(r.cmp, metric.get(r).get(s.id), r.value, r.value2);
    switch (r.field) {
      case 'group': { const hit = r.values.includes(String(s.group_id)); return r.cmp === 'notIn' ? !hit : hit; }
      case 'yeshiva': { const hit = r.values.includes(String(s.yeshiva_id)); return r.cmp === 'notIn' ? !hit : hit; }
      case 'status': { const hit = r.values.includes(s.status ?? 'active'); return r.cmp === 'notIn' ? !hit : hit; }
      case 'absentStreak': return compareNum(r.cmp, streakOf(s.id), r.value, r.value2);
      case 'absentToday': return absentTodayOf(s.id) === r.value;
      case 'smartWeighted': return compareNum(r.cmp, smart.get(s.id)?.score_weighted ?? null, r.value, r.value2);
      case 'smartTechnical': return compareNum(r.cmp, smart.get(s.id)?.score_technical ?? null, r.value, r.value2);
      case 'smartDeclared': return compareNum(r.cmp, smart.get(s.id)?.score_declared ?? null, r.value, r.value2);
      case 'smartStage': { const hit = r.values.includes(smartStage(smart.get(s.id))); return r.cmp === 'notIn' ? !hit : hit; }
      case 'hasPhone': return !!String(s.phone ?? '').replace(/\D/g, '') === r.value;
      case 'hasParentsPhone': return [s.father_phone, s.mother_phone, s.parents_phone_alt].some(p => String(p ?? '').replace(/\D/g, '')) === r.value;
      case 'hasEmail': return !!String(s.email ?? '').includes('@') === r.value;
      case 'parentSameContact': return (parentSameAsStudent({ email: s.email, phone: s.phone, phoneAlt: s.phone_alt },
        { fatherEmail: s.father_email, motherEmail: s.mother_email, fatherPhone: s.father_phone, motherPhone: s.mother_phone, parentsPhoneAlt: s.parents_phone_alt }).length > 0) === r.value;
      case 'onWhatsapp': return (studentPresence(s, wa).student?.on === true) === r.value;
      case 'name': return nameMatches(names.get(s.id) ?? '', r.value) || nameMatches(`${s.first_name ?? ''} ${s.last_name ?? ''}`, r.value);
      case 'study': { const hit = studyHit(r, s.id); return r.cmp === 'notIn' ? !hit : hit; }
      default: return false;
    }
  };
  const evalNode = (n, s) => (n.rules ? (n.op === 'or' ? n.rules.some(x => evalNode(x, s)) : n.rules.every(x => evalNode(x, s))) : test(n, s));
  const out = new Set();
  for (const s of rows) if (!out.has(s.id) && evalNode(f, s)) out.add(s.id);
  return out;
}

/** הרשימות לבורר: קבוצות, ישיבות, סדרים (לפי עמודות הסיכום), סטטוסים ושלבי מכשיר */
export async function filterLookups(db, me) {
  const rows = await studentsInScope(db, me);
  const groups = new Map(); const yeshivot = new Map();
  for (const s of rows) {
    if (s.group_id) groups.set(String(s.group_id), s.group_name ?? s.group_id);
    if (s.yeshiva_id) yeshivot.set(String(s.yeshiva_id), s.yeshiva_name ?? s.yeshiva_id);
  }
  const base = await cacheFor(db).base();
  const buckets = (base?.buckets ?? []).map(b => ({ id: b.id, name: b.name, shortName: b.shortName }));
  return {
    groups: [...groups].map(([id, name]) => ({ id, name })),
    yeshivot: [...yeshivot].map(([id, name]) => ({ id, name })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'he')),
    buckets, statuses: STATUSES.map(([id, name]) => ({ id, name })), smartStages: SMART_STAGES.map(([id, name]) => ({ id, name })),
    materials: await studyLookups(db, (base?.config?.sedarim ?? []).filter(x => x.is_active && !x.is_one_time).sort((a, b) => a.sort_order - b.sort_order)).catch(() => []),
    fields: FIELDS.filter(f => !f.key.startsWith('smart') || can(me, 'smart.view')).map(f => f.key),
  };
}

export function filterRoutes({ db }) {
  return {
    'GET /api/filters/lookups': async ({ me }) => {
      if (!me || !can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      return filterLookups(db, me);
    },
    /** אילו תלמידים מתאימים לסינון (מזהים בלבד; כל מסך מסנן את השורות שלו לפיהם) */
    'POST /api/filters/match': async ({ me, body }) => {
      if (!me || !can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      if (JSON.stringify(body?.filter ?? null).length > 20_000) throw fail(400, 'הסינון ארוך מדי');
      if (!can(me, 'smart.view') && flatRules(normalizeFilter(body?.filter)).some(r => r.field.startsWith('smart'))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
      const ids = await matchStudents(db, me, body?.filter);
      return ids ? { ids: [...ids], count: ids.size } : { ids: null, count: null };
    },
  };
}
