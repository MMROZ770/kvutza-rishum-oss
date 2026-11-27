// לוח הבקרה: הסדר הנוכחי והתקדמות כל קבוצה מול הסף, מדדי נוכחות, ומה דורש טיפול.
// כל משתמש מסדר לעצמו את הלוח (אילו משבצות ורשימות, באיזה סדר, עם אילו פרמטרים וכללים). המבנה: public/dashboard-core.mjs.
import { getSetting, loadScheduleConfig, audit, displayNames } from './store.mjs';
import { can } from './permissions.mjs';
import { slotsBetween, addDays, localDate, weekdayOf, zonedTime } from './schedule.mjs';
import { attendanceReport, studentsInScope } from './staff.mjs';
import { lateCountsAbsent } from './attendance.mjs';
import { hebrewDate, TIMEZONE } from './schedule.mjs';
import { matchStudents } from './filters.mjs';
import { flatRules } from '../public/filter-core.mjs';
import { SYSTEM_LAYOUT, LAYOUT_PREF, normalizeLayout, kpiRange, showOf } from '../public/dashboard-core.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });

export const DAY_CUTOFF_DEFAULT = '21:30';
const hhmmNY = at => new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

/**
 * "The last day": the day the dashboard ("לא נכחו באף סדר") and the student mini-card show. Before the cutoff (New York time)
 * it is yesterday, from the cutoff on it is today. Friday and Shabbat fall back to Thursday (the sedarim are on Sunday to Thursday),
 * so from Thursday at the cutoff until Sunday at the cutoff it is Thursday.
 * @param {Date} at
 * @param {string} cutoff "HH:MM" (the setting dashboard_day_cutoff)
 */
export function dashboardDay(at, cutoff = DAY_CUTOFF_DEFAULT) {
  const today = localDate(at);
  let day = hhmmNY(at) >= cutoff ? today : addDays(today, -1);
  // round 15: Friday and Shabbat keep Thursday's list
  while ([5, 6].includes(weekdayOf(day))) day = addDays(day, -1);
  return day;
}

/** The dashboard's day with the setting: { day, today, cutoff, changesIn } (changesIn: ms until the next cutoff, when the day may change) */
export async function dashboardDayInfo(db, at) {
  const cutoff = String(await getSetting(db, 'dashboard_day_cutoff', DAY_CUTOFF_DEFAULT));
  const today = localDate(at);
  let next = zonedTime(today, cutoff);
  if (next.getTime() <= at.getTime()) next = zonedTime(addDays(today, 1), cutoff);
  return { day: dashboardDay(at, cutoff), today, cutoff, changesIn: Math.max(0, next.getTime() - at.getTime()) };
}

/** הלוח שחל על המשתמש: שלו, אחרת ברירת המחדל שהאדמין קבע, אחרת של המערכת */
export async function effectiveLayout(db, userId) {
  return (await layoutInfo(db, userId)).layout;
}
async function layoutInfo(db, userId) {
  const mine = normalizeLayout((await db.query('SELECT value FROM user_prefs WHERE user_id = $1 AND key = $2', [userId, LAYOUT_PREF])).rows[0]?.value);
  if (mine) return { layout: mine, source: 'user' };
  const admin = normalizeLayout((await getSetting(db, 'ui_defaults', {}))?.[LAYOUT_PREF]);
  if (admin) return { layout: admin, source: 'admin', adminDefault: admin };
  return { layout: SYSTEM_LAYOUT, source: 'system' };
}

/** מי לא נכח באף סדר ביום מסוים (ולא היה לו אישור באף סדר) */
function absentOn(report, date) {
  const idx = report.slots.map((sl, i) => (sl.date === date ? i : -1)).filter(i => i >= 0);
  const list = [];
  for (const s of report.students) {
    let counted = 0; let came = false;
    for (const i of idx) { const c = s.cells[i]; if (c === 'P' || c === 'L' || c === 'R' || c === 'p' || c === 'l') { came = true; break; } if (c === 'A') counted++; }
    if (!came && counted > 0) list.push({ id: s.id, name: s.name, group: s.group, groupId: s.groupId, photoV: s.photoV, sedarim: counted });
  }
  // round 15: a day where no seder counted (nothing reached the threshold, or nothing was held) is not "everybody came"
  const held = report.students.some(s => idx.some(i => 'PLAR'.includes(s.cells[i])));
  return { date, dateHebrew: hebrewDate(date), sedarim: idx.length, students: list, held };
}
export async function allDayAbsent(db, me, date) {
  return absentOn(await attendanceReport(db, me, { from: date, to: date }), date);
}

/** אחוז נוכחות בטווח, לקבוצות שנבחרו (או לכולם), באותו חישוב כמו המשבצות הקבועות */
function totalsOf(report, from, to, groups = null, sederIds = null) {
  let attended = 0; let denom = 0;
  report.slots.forEach((sl, i) => {
    if (sl.date < from || sl.date > to) return;
    if (sederIds && !sederIds.has(sl.bucket ?? sl.sederId) && !sederIds.has(sl.sederId)) return;
    for (const s of report.students) {
      if (groups && !groups.has(s.groupId)) continue;
      const c = s.cells[i];
      if (c === 'P' || (c === 'L' && !lateCountsAbsent(s.minutes?.[i], report.rules))) { attended++; denom++; }
      else if (c === 'A' || (c === 'L' && !s.approved?.[i])) denom++;
      // round 22: a long late with an approval counts as the approvals do
      else if ((c === 'R' || c === 'L') && report.rules.approvalMode === 'separate') denom++;
    }
  });
  return { attended, denominator: denom, ratio: denom ? attended / denom : null };
}

export function dashboardRoutes({ db, now = () => new Date() }) {
  return {
    'GET /api/dashboard': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      const today = localDate(now());
      const config = await loadScheduleConfig(db);
      const todaySlots = slotsBetween(config, today, today).filter(s => !s.allCancelled);
      const t = now().getTime();
      const window = await getSetting(db, 'registration_window', { mode: 'after_end', minutes: 10 });
      const closes = s => (window.mode === 'from_start' ? s.startsAt.getTime() : s.endsAt.getTime()) + window.minutes * 60_000;
      const current = todaySlots.find(s => t >= s.startsAt.getTime() && t <= closes(s)) ?? todaySlots.find(s => s.startsAt.getTime() > t) ?? null;

      const students = await studentsInScope(db, me);
      // round 22: the Google Play reviewer account sees its own group only (the other groups' names carry the rabbis' names)
      // round 22: a test group is not on the dashboard of the staff (src/test-groups.mjs)
      const groups = (await db.query('SELECT id, name, threshold_kind, threshold_value, is_test FROM registration_groups ORDER BY sort_order')).rows.filter(g => (me.reviewer ? me.scopes.groups.has(g.id) : !g.is_test));
      const defaultThreshold = await getSetting(db, 'default_threshold', { kind: 'count', value: 15 });
      let progress = [];
      if (current) {
        const marks = (await db.query("SELECT student_id, status FROM attendance_marks WHERE on_date = $1 AND seder_id = $2 AND status IN ('present','late')", [today, current.sederId])).rows;
        const marked = new Set(marks.map(m => m.student_id));
        progress = groups.map(g => {
          const members = students.filter(s => s.group_id === g.id && (s.status ?? 'active') !== 'suspended' && (s.status ?? 'active') !== 'left');
          const th = g.threshold_kind === 'inherit' ? defaultThreshold : { kind: g.threshold_kind, value: Number(g.threshold_value) };
          const required = th.kind === 'percent' ? Math.max(1, Math.ceil(th.value / 100 * members.length)) : th.value;
          const count = members.filter(s => marked.has(s.id)).length;
          return { id: g.id, name: g.name, members: members.length, marked: count, required, held: members.length > 0 && count >= required };
        }).filter(g => g.members > 0);
      }

      // מדדים: היום, השבוע (ראשון עד היום), 30 הימים האחרונים
      const report = await attendanceReport(db, me, { from: addDays(today, -29), to: today });
      const weekStart = addDays(today, -new Date(today + 'T12:00:00Z').getUTCDay());
      const totals = from => totalsOf(report, from, today);
      // רצף היעדרויות: חיסורים (בלי אישור) בסדרים האחרונים שבהם התקיים רישום
      const streakList = min => {
        const out = [];
        for (const s of report.students) {
          let n = 0;
          for (let i = report.slots.length - 1; i >= 0; i--) {
            const c = s.cells[i];
            if (c === 'A') n++; else if (c === 'P' || c === 'L' || c === 'R') break;
          }
          if (n >= min) out.push({ id: s.id, name: s.name, group: s.group, groupId: s.groupId, photoV: s.photoV, count: n });
        }
        return out.sort((a, b) => b.count - a.count);
      };
      const streaks = streakList(3);
      // תקלות מ־48 השעות האחרונות (הכל מוכרע אוטומטית; זה רק לידיעה)
      const faults = can(me, 'audit.view')
        ? (await db.query("SELECT count(*)::int AS n FROM faults WHERE at > now() - interval '48 hours' AND severity <> 'info'")).rows[0].n : 0;
      const approvalsToday = (await db.query(`SELECT count(DISTINCT x.student_id)::int AS n FROM approvals a JOIN approval_students x ON x.approval_id = a.id
        WHERE a.cancelled_at IS NULL AND a.starts_on <= $1 AND a.ends_on >= $1`, [today])).rows[0].n;
      // סדרים שהסתיימו היום בלי שהתקיים רישום (לפי קבוצה)
      const ended = todaySlots.filter(s => closes(s) < t);
      const notHeld = [];
      if (ended.length) {
        const idx = new Map(report.slots.map((sl, i) => [`${sl.date}|${sl.sederId}`, i]));
        for (const sl of ended) {
          const i = idx.get(`${today}|${sl.sederId}`);
          if (i == null) continue;
          for (const g of groups) {
            const members = report.students.filter(s => s.groupId === g.id);
            if (members.length && members.every(s => '-S.pls'.includes(s.cells[i]))) notHeld.push({ seder: sl.name, group: g.name });
          }
        }
      }
      // מי לא נכח באף סדר ביום האחרון, ולא היה לו אישור באף סדר. "היום האחרון": אתמול, ומשעת החיתוך (21:30) והלאה: היום (dashboardDay).
      const cutoff = String(await getSetting(db, 'dashboard_day_cutoff', DAY_CUTOFF_DEFAULT));
      const lastDay = dashboardDay(now(), cutoff);
      // תלמידים מושהים שנרשמו בשבוע האחרון: הרישום לא נספר, אבל הוא סימן שהתלמיד חזר
      const weekAgo = addDays(today, -6);
      const recent = report.slots.map((sl, i) => (sl.date >= weekAgo ? i : -1)).filter(i => i >= 0);
      const returned = report.students.map(s => {
        const hits = recent.filter(i => s.cells[i] === 's');
        return hits.length ? { id: s.id, name: s.name, group: s.group, count: hits.length, last: report.slots[hits.at(-1)].date } : null;
      }).filter(Boolean);

      // ===== הלוח האישי: מה שהמשתמש בחר להציג, מחושב רק לפי הצורך =====
      const info = await layoutInfo(db, me.id);
      const yearStart = await getSetting(db, 'report_start', '2026-10-12');
      const reports = new Map([[`${addDays(today, -29)}|${today}`, report]]);
      const reportFor = async (from, to) => {
        const key = `${from}|${to}`;
        if (!reports.has(key)) reports.set(key, await attendanceReport(db, me, { from, to }));
        return reports.get(key);
      };
      const names = displayNames(students);
      const byId = new Map(students.map(s => [s.id, s]));
      const studentBrief = id => { const s = byId.get(id); return s ? { id, name: names.get(id), group: s.group_name ?? null, groupId: s.group_id ?? null, photoV: s.photo_v == null ? null : Number(s.photo_v) } : null; };
      const smartOk = can(me, 'smart.view');
      const runFilter = async filter => {
        if (!smartOk && flatRules(filter).some(r => r.field.startsWith('smart'))) return { error: 'אין הרשאה לסנן לפי מכשירים חכמים' };
        const ids = [...(await matchStudents(db, me, filter, { today, students }) ?? [])];
        const list = ids.map(studentBrief).filter(Boolean).sort((a, b) => String(a.name).localeCompare(String(b.name), 'he'));
        return { count: list.length, students: list.slice(0, 200) };
      };
      const widgets = {};
      for (const w of info.layout.widgets) {
        try {
          if (w.type === 'kpi') {
            const [from, to] = kpiRange(w, today, yearStart);
            const isDefault = !w.groups && !w.sederIds && to === today && from >= addDays(today, -29);
            const rep = isDefault ? report : await reportFor(from, to);
            widgets[w.id] = { from, to, ...totalsOf(rep, from, to, w.groups ? new Set(w.groups) : null, w.sederIds ? new Set(w.sederIds) : null) };
          } else if (w.type === 'attention') {
            const show = showOf(w);
            const data = { rules: [] };
            if (show.streaks) data.streaks = streakList(w.streakMin ?? 3).slice(0, 40);
            for (const rule of w.rules ?? []) data.rules.push({ id: rule.id, title: rule.title, ...(await runFilter(rule.filter)) });
            widgets[w.id] = data;
          } else if (w.type === 'list') {
            widgets[w.id] = await runFilter(w.filter);
          } else if (w.type === 'approvals') {
            const rows = (await db.query(`SELECT DISTINCT x.student_id, a.reason, a.ends_on FROM approvals a JOIN approval_students x ON x.approval_id = a.id
              WHERE a.cancelled_at IS NULL AND a.starts_on <= $1 AND a.ends_on >= $1`, [today])).rows;
            const seen = new Set();
            const list = rows.filter(r => byId.has(r.student_id) && !seen.has(r.student_id) && seen.add(r.student_id) && (!w.groups || w.groups.includes(byId.get(r.student_id).group_id)))
              .map(r => ({ ...studentBrief(r.student_id), reason: r.reason, endsOn: new Date(r.ends_on).toISOString().slice(0, 10) }));
            widgets[w.id] = { count: list.length, students: list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'he')) };
          }
        } catch (error) {
          console.error('dashboard widget', w.type, error.message);
          widgets[w.id] = { error: 'לא הצלחנו לחשב את המשבצת הזו' };
        }
      }

      return {
        today, returned,
        absentAllDay: absentOn(report, lastDay), cutoff,
        current: current && { sederId: current.sederId, name: current.name, startsAt: current.startsAt, endsAt: current.endsAt, closesAt: new Date(closes(current)), open: t >= current.startsAt.getTime() },
        progress,
        kpis: { today: totals(today), week: totals(weekStart), month: totals(addDays(today, -29)) },
        attention: { faults, streaks: streaks.slice(0, 12), streakCount: streaks.length, approvalsToday, notHeld },
        studentCount: students.filter(s => (s.status ?? 'active') !== 'left').length,
        personal: { layout: info.layout, source: info.source, canSetDefault: can(me, 'ui.defaults'), widgets, groups: groups.map(g => ({ id: g.id, name: g.name })) },
      };
    },

    /**
     * היום שלוח הבקרה מציג ("לא נכחו באף סדר"), לפי שעת החיתוך. הכרטיסון על שם של תלמיד מציג את הרישום של היום הזה.
     * { day, today, cutoff, changesIn }: changesIn = אלפיות שנייה עד שעת החיתוך הבאה (עד אז אפשר לשמור את התשובה).
     */
    'GET /api/dashboard/day': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      return dashboardDayInfo(db, now());
    },

    /** הלוח שחל עכשיו, ברירת המחדל של האדמין ושל המערכת (לחלונית ההתאמה) */
    'GET /api/dashboard/layout': async ({ me }) => {
      if (!me) throw fail(401, 'לא מחובר');
      const info = await layoutInfo(db, me.id);
      return { layout: info.layout, source: info.source, adminDefault: normalizeLayout((await getSetting(db, 'ui_defaults', {}))?.[LAYOUT_PREF]), system: SYSTEM_LAYOUT, canSetDefault: can(me, 'ui.defaults') };
    },
    /**
     * שמירת הלוח: { layout } לעצמי · { reset: true } חזרה לברירת המחדל ·
     * { layout, asDefault: true } ברירת מחדל לכולם · { reset: true, asDefault: true } ביטול ברירת המחדל לכולם (חזרה לזו של המערכת)
     */
    'POST /api/dashboard/layout': async ({ me, body }) => {
      if (!me) throw fail(401, 'לא מחובר');
      if (!can(me, 'students.view_full')) throw fail(403, 'אין הרשאה');
      const asDefault = body.asDefault === true;
      if (asDefault && !can(me, 'ui.defaults')) throw fail(403, 'רק מי שמורשה לקבוע ברירות מחדל לכולם');
      let layout = null;
      if (body.reset !== true) {
        if (JSON.stringify(body.layout ?? null).length > 60_000) throw fail(413, 'הלוח גדול מדי');
        layout = normalizeLayout(body.layout);
        if (!layout) throw fail(400, 'מבנה לוח לא תקין');
        if (!can(me, 'smart.view')) {
          const rules = layout.widgets.flatMap(w => [...(w.rules ?? []).map(r => r.filter), ...(w.filter ? [w.filter] : [])]);
          if (rules.some(f => flatRules(f).some(r => r.field.startsWith('smart')))) throw fail(403, 'אין הרשאה לסנן לפי מכשירים חכמים');
        }
      }
      if (asDefault) {
        await db.tx(async q => {
          const current = (await q.query("SELECT value FROM settings WHERE key = 'ui_defaults' FOR UPDATE")).rows[0]?.value ?? {};
          const next = { ...current };
          if (layout) next[LAYOUT_PREF] = layout; else delete next[LAYOUT_PREF];
          await q.query("INSERT INTO settings (key, value) VALUES ('ui_defaults', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(next)]);
          await audit(q, { userId: me.id, action: 'ui.default', entity: 'settings', entityId: LAYOUT_PREF, after: { reset: !layout, widgets: layout?.widgets.length } });
        });
      } else if (layout) {
        await db.query(`INSERT INTO user_prefs (user_id, key, value) VALUES ($1,$2,$3) ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [me.id, LAYOUT_PREF, JSON.stringify(layout)]);
      } else {
        await db.query('DELETE FROM user_prefs WHERE user_id = $1 AND key = $2', [me.id, LAYOUT_PREF]);
      }
      const info = await layoutInfo(db, me.id);
      return { ok: true, layout: info.layout, source: info.source };
    },
  };
}
