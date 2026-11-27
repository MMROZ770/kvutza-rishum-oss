// round 11, P6 of the staff channel: approvals. Listing with ids, a new approval (replaces the assistant's propose_approval in the bot
// only: weekday in the card, full day by the weekday's schedule, overlap warning, one code for several), update / cancel / restore of
// existing approvals over the app's routes, the staff member's recent actions, and the fixed words "בדוק מצב" / "מה ממתין לאישור".
// Every write is a proposal confirmed with the 3-digit code; the routes check permissions and scope again when it runs.
// Defaults are settings (staff.reports in public/bot-shared.mjs): overlap warning, no duplicate of a covering approval, how many
// "recent" approvals, which of these tools are offered, and the texts.
import { cacheFor } from '../cache.mjs';
import { localDate, addDays, weekdayOf } from '../schedule.mjs';
import { displayNames } from '../store.mjs';
import { assistantQuestion } from '../bot-requests.mjs';
import { daySederIn, activeSedarim, resolveSedarim, dayLabel, validIso } from '../staff-reports.mjs';
import { hebrewDate, WEEKDAY_LETTERS } from '../../public/hebrew.mjs';

export const REASON_LABEL = { home: 'נסיעה הביתה', family_event: 'אירוע משפחתי', medical: 'רפואי', shlichus: 'שליחות', ohel: 'נסיעה לאוהל', military: 'צבא', other: 'אחר' };
const REASONS = Object.keys(REASON_LABEL);
const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const ids = (v, max = 200) => (Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))].slice(0, max) : []);
const pad = n => String(n ?? 0).padStart(3, '0');
const key = (date, order) => `${date}|${pad(order)}`;
const hm = d => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d));
const listNames = list => (list.length > 4 ? `${list.slice(0, 4).join(', ')} ועוד ${list.length - 4}` : list.join(', '));
const version = a => new Date(a.updated_at ?? a.created_at).toISOString();
const ID_PROP = { type: 'array', items: { type: 'string' }, description: 'מספרי האישורים (id) מ־approvals_of, 1 עד 10' };

/** existing approvals with their students, sedarim (name, order) and dates as text */
async function loadApprovals(db, where, args, { limit = 50, order = 'a.starts_on' } = {}) {
  return (await db.query(`SELECT a.id, a.reason, a.extra_reasons, a.starts_on::text AS starts_on, a.ends_on::text AS ends_on, a.start_seder, a.end_seder, a.recurrence_weekdays,
      a.recurrence_until::text AS recurrence_until, a.note_parents, a.created_by, a.created_at, a.updated_at, a.updated_by, a.cancelled_at,
      ss.name AS start_name, ss.sort_order AS so, es.name AS end_name, es.sort_order AS eo, (SELECT display_name FROM users WHERE id = a.created_by) AS by_name,
      array_agg(x.student_id ORDER BY x.student_id) AS sids
    FROM approvals a JOIN approval_students x ON x.approval_id = a.id LEFT JOIN sedarim ss ON ss.id = a.start_seder LEFT JOIN sedarim es ON es.id = a.end_seder
    WHERE ${where} GROUP BY a.id, ss.name, ss.sort_order, es.name, es.sort_order ORDER BY ${order} DESC, a.id DESC LIMIT ${Math.max(1, Math.min(200, limit))}`, args)).rows;
}
const rangeText = (date, seder) => `${dayLabel(date)} · ${seder}`;
const recurText = a => (a.recurrence_weekdays?.length ? `חוזר בימים ${a.recurrence_weekdays.map(d => WEEKDAY_LETTERS[d]).join(', ')} עד ${hebrewDate(a.recurrence_until, { style: 'short' })}` : null);

/** approvals of these students that overlap the range (by date and seder order); covers = the whole range of the request */
async function overlapsOf(db, studentIds, { startsOn, startOrder, endsOn, endOrder, except = null }) {
  if (!studentIds.length) return [];
  const rows = await loadApprovals(db, `a.cancelled_at IS NULL AND a.starts_on <= $2 AND COALESCE(a.recurrence_until, a.ends_on) >= $3 AND a.id <> $4
    AND a.id IN (SELECT approval_id FROM approval_students WHERE student_id = ANY($1))`, [studentIds, endsOn, startsOn, except ?? ''], { limit: 200 });
  const from = key(startsOn, startOrder), to = key(endsOn, endOrder);
  const out = [];
  for (const a of rows) {
    const mine = a.sids.filter(id => studentIds.includes(id));
    if (!mine.length) continue;
    if (a.recurrence_weekdays?.length) {
      // a recurring approval overlaps when one of its weekdays falls in the range (it never "covers" a request)
      let hit = false;
      for (let d = startsOn > a.starts_on ? startsOn : a.starts_on, end = endsOn < (a.recurrence_until ?? a.ends_on) ? endsOn : (a.recurrence_until ?? a.ends_on), n = 0; d <= end && n < 400; d = addDays(d, 1), n++) {
        if (a.recurrence_weekdays.includes(weekdayOf(d))) { hit = true; break; }
      }
      if (hit) out.push({ a, students: mine, covers: false });
      continue;
    }
    const aFrom = key(a.starts_on, a.so), aTo = key(a.ends_on, a.eo);
    if (aFrom <= to && aTo >= from) out.push({ a, students: mine, covers: aFrom <= from && aTo >= to });
  }
  return out;
}

export default {
  id: 'approvals',
  topics: {
    approvals: ['approvals_of', 'propose_approval', 'propose_approval_update', 'propose_approval_cancel', 'propose_approval_restore', 'my_recent_actions'],
    // "בדוק מצב" / "מה עשינו" belongs to every topic that makes proposals
    students: ['my_recent_actions'], fixes: ['my_recent_actions'], notes: ['my_recent_actions'], messages: ['my_recent_actions'], events: ['my_recent_actions'],
  },
  tools: ctx => {
    const { db, me } = ctx;
    const s = ctx.cfg.staff.reports;
    const t = s.texts;
    const canRead = ctx.can(me, 'students.view_full') || ctx.can(me, 'approvals.create');
    const canWrite = ctx.can(me, 'approvals.create') && typeof ctx.propose === 'function';
    const config = async () => (await cacheFor(db).base()).config;
    const visible = async () => { const all = await ctx.scope(); return { map: new Map(all.map(x => [x.id, x])), names: displayNames(all) }; };

    /** a seder for a write: by name / alias (one only: "חסידות" alone asks which), or the first / last of that weekday */
    const sederFor = (cfg, value, date, which) => {
      if (!str(value, 60)) return daySederIn(cfg, date, which);
      let hit = resolveSedarim(activeSedarim(cfg, date), value, s.sederAliases);
      if (!hit.length) hit = resolveSedarim(cfg.sedarim.filter(x => x.is_active && !x.is_one_time), value, s.sederAliases);
      if (hit.length > 1) throw new Error(`"${String(value).slice(0, 30)}" יכול להיות ${hit.map(x => x.name).join(' או ')}. צריך לשאול איזה.`);
      if (!hit.length) throw new Error(`סדר לא מוכר: ${String(value).slice(0, 40)}. הסדרים: ${activeSedarim(cfg, date).map(x => x.name).join(', ')}`);
      return { id: hit[0].id, name: hit[0].name, sort_order: hit[0].sort_order };
    };
    /** existing approvals by id, each only if all its students are his (else a clear error) */
    const own = async (list, { cancelled }) => {
      const want = ids(list, 10);
      if (!want.length) throw new Error('חסרים מספרי אישורים (approval_ids)');
      const rows = await loadApprovals(db, 'a.id = ANY($1)', [want]);
      const { map, names } = await visible();
      return want.map(id => {
        const a = rows.find(r => r.id === id);
        if (!a) throw new Error(`האישור ${id} לא נמצא`);
        if (a.sids.some(sid => !map.has(sid))) throw new Error(`האישור ${id} כולל תלמידים שאינם בהרשאתך`);
        if (cancelled === false && a.cancelled_at) throw new Error(`האישור ${id} כבר בוטל`);
        if (cancelled === true && !a.cancelled_at) throw new Error(`האישור ${id} אינו מבוטל`);
        for (const sid of a.sids) ctx.touched?.add(sid);
        return { ...a, names: a.sids.map(sid => names.get(sid) ?? sid) };
      });
    };
    const warning = (list, names) => {
      const shown = list.slice(0, 2).map(o => `${listNames(o.students.map(id => names.get(id) ?? id))}: ${rangeText(o.a.starts_on, o.a.start_name)} עד ${rangeText(o.a.ends_on, o.a.end_name)} (${REASON_LABEL[o.a.reason] ?? o.a.reason}, מס׳ ${o.a.id})`);
      return list.length ? [[t.overlap, `${shown.join('; ')}${list.length > 2 ? ` ועוד ${list.length - 2}` : ''}`]] : [];
    };
    /** one new approval checked and turned into a step: { step } or { covered } */
    const newStep = async (input, cfg, vis) => {
      const sids = ids(input.student_ids);
      if (!sids.length) throw new Error('צריך לפחות תלמיד אחד');
      for (const sid of sids) if (!vis.map.has(sid)) throw new Error(`התלמיד ${sid} לא נמצא, או שאין לך הרשאה לראות אותו`);
      const startsOn = validIso(input.starts_on) ? input.starts_on : null, endsOn = validIso(input.ends_on) ? input.ends_on : null;
      if (!startsOn || !endsOn || endsOn < startsOn) throw new Error('תאריכים לא תקינים (YYYY-MM-DD, והסיום אחרי ההתחלה)');
      if (!REASONS.includes(input.reason)) throw new Error('סיבה לא תקינה');
      const a = sederFor(cfg, input.start_seder, startsOn, 'first'), b = sederFor(cfg, input.end_seder, endsOn, 'last');
      if (!a || !b) throw new Error('אין סדרים במערכת');
      if (key(endsOn, b.sort_order) < key(startsOn, a.sort_order)) throw new Error('סוף האישור לפני תחילתו');
      const names = sids.map(sid => vis.names.get(sid) ?? sid);
      for (const sid of sids) ctx.touched?.add(sid);
      const overlaps = s.overlapWarning || s.skipCovered ? await overlapsOf(db, sids, { startsOn, startOrder: a.sort_order, endsOn, endOrder: b.sort_order }) : [];
      const coveredAll = sids.every(sid => overlaps.some(o => o.covers && o.students.includes(sid)));
      if (s.skipCovered && coveredAll) {
        const by = overlaps.filter(o => o.covers);
        return { covered: { students: names, approvals: by.map(o => ({ id: o.a.id, from: rangeText(o.a.starts_on, o.a.start_name), to: rangeText(o.a.ends_on, o.a.end_name), reason: REASON_LABEL[o.a.reason] ?? o.a.reason })) } };
      }
      const note = str(input.note_parents, 300), internal = str(input.note_internal, 500);
      return { step: { route: 'POST /api/approvals', kind: 'approval', body: { studentIds: sids, reason: input.reason, startsOn, startSeder: a.id, endsOn, endSeder: b.id, noteParents: note, noteInternal: internal },
        card: { title: 'מתן אישור', icon: 'file', to: listNames(names), fields: [['סיבה', REASON_LABEL[input.reason]], ['מ־', rangeText(startsOn, a.name)], ['עד', rangeText(endsOn, b.name)], ...(note ? [['הערה', note]] : []),
          ...(s.overlapWarning ? warning(overlaps, vis.names) : [])], confirm: 'מאשר ושומר' } } };
    };
    const itemProps = { student_ids: { type: 'array', items: { type: 'string' } }, reason: { type: 'string', enum: REASONS }, starts_on: { type: 'string' }, ends_on: { type: 'string' },
      start_seder: { type: 'string' }, end_seder: { type: 'string' }, note_parents: { type: 'string' }, note_internal: { type: 'string' } };

    const tools = [];
    if (canWrite) tools.push({
      name: 'propose_approval',
      description: 'הצעת אישור היעדרות לתלמיד אחד או יותר, עם קוד. reason: home / family_event / medical / shlichus / ohel / military / other. תאריכים YYYY-MM-DD. start_seder / end_seder: שם הסדר; בלי ערך: הסדר הראשון של יום ההתחלה והאחרון של יום הסיום, לפי לוח הסדרים של אותו יום בשבוע. כמה אישורים שונים (טווחים או סדרים נפרדים) בקוד אחד: approvals (2 עד 10), כל אחד באותם שדות. אישור קיים שכבר מכסה את כל הבקשה: לא מוצע שוב, והתשובה already_covered.',
      input_schema: { type: 'object', properties: { ...itemProps, approvals: { type: 'array', items: { type: 'object', properties: itemProps } } } },
      run: async input => {
        const cfg = await config();
        const vis = await visible();
        const list = Array.isArray(input.approvals) && input.approvals.length ? input.approvals.slice(0, 10) : [input];
        const steps = [], covered = [];
        for (const item of list) { const r = await newStep(item, cfg, vis); if (r.step) steps.push(r.step); else covered.push(r.covered); }
        const extra = covered.length ? { already_covered: covered, note: t.covered } : {};
        if (!steps.length) return extra;
        const r = steps.length === 1 ? await ctx.propose('approval', { route: steps[0].route, body: steps[0].body }, steps[0].card) : await ctx.propose('approval', steps, { title: `${steps.length} אישורים` });
        return { ...r, ...extra };
      },
    });
    if (canRead && s.types.approvals) tools.push({
      name: 'approvals_of',
      description: 'אישורים קיימים עם המספר (id) של כל אחד: תלמידים, סיבה, מיום וסדר עד יום וסדר (עם היום בשבוע), חזרה, הערה ומי נתן. סינון: student_ids, date (אישורים שחלים ביום), from/to (חופפים לטווח), mine: created (שנתתי לאחרונה) / updated (שעדכנתי), include_cancelled. בלי סינון: אישורים שלא הסתיימו לפני יותר מחודש.',
      input_schema: { type: 'object', properties: { student_ids: { type: 'array', items: { type: 'string' } }, date: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
        mine: { type: 'string', enum: ['created', 'updated'] }, include_cancelled: { type: 'boolean' }, limit: { type: 'integer', description: `כמה לכל היותר (עם mine, ברירת מחדל ${s.recentCount})` } } },
      run: async input => {
        const { map, names } = await visible();
        const where = ['a.id IN (SELECT approval_id FROM approval_students WHERE student_id = ANY($1))'], args = [[...map.keys()]];
        const add = (sql, v) => { args.push(v); where.push(sql.replaceAll('?', `$${args.length}`)); };
        const sids = ids(input.student_ids);
        if (sids.length) add('a.id IN (SELECT approval_id FROM approval_students WHERE student_id = ANY(?))', sids);
        if (validIso(input.date)) add('a.starts_on <= ? AND COALESCE(a.recurrence_until, a.ends_on) >= ?', input.date);
        if (validIso(input.from)) add('COALESCE(a.recurrence_until, a.ends_on) >= ?', input.from);
        if (validIso(input.to)) add('a.starts_on <= ?', input.to);
        if (input.mine === 'created') add('a.created_by = ?', me.id);
        if (input.mine === 'updated') { add('a.updated_by = ?', me.id); where.push('a.updated_at IS NOT NULL'); }
        if (input.include_cancelled !== true) where.push('a.cancelled_at IS NULL');
        if (!sids.length && !input.date && !input.from && !input.to && !input.mine) add('COALESCE(a.recurrence_until, a.ends_on) >= ?', addDays(localDate(ctx.now()), -30));
        const limit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(50, input.limit) : input.mine ? s.recentCount : 20;
        const rows = await loadApprovals(db, where.join(' AND '), args, { limit, order: input.mine === 'created' ? 'a.created_at' : input.mine === 'updated' ? 'a.updated_at' : 'a.starts_on' });
        const out = rows.map(a => {
          const mine = a.sids.filter(id => map.has(id));
          if (rows.length <= 5) for (const id of mine) ctx.touched?.add(id);
          return { id: a.id, students: mine.map(id => names.get(id) ?? id), student_ids: mine, reason: [a.reason, ...(a.extra_reasons ?? [])].map(r => REASON_LABEL[r] ?? r).join(', '),
            from: rangeText(a.starts_on, a.start_name), to: rangeText(a.ends_on, a.end_name), ...(recurText(a) ? { recurring: recurText(a) } : {}), ...(a.note_parents ? { note: a.note_parents } : {}),
            by: a.by_name ?? null, given: hebrewDate(localDate(new Date(a.created_at)), { style: 'short' }), ...(a.cancelled_at ? { cancelled: true } : {}) };
        });
        return { count: out.length, approvals: out };
      },
    });
    if (canWrite && s.types.approvals) {
      tools.push({
        name: 'propose_approval_update',
        description: 'הצעת שינוי של אישור קיים אחד או כמה (עד 10, אותו שינוי לכולם), עם קוד אחד. רק מה שנשלח משתנה: reason, starts_on / ends_on (YYYY-MM-DD), start_seder / end_seder, note_parents, note_internal, add_student_ids, remove_student_ids. אישור שהיה ליום שלם נשאר ליום שלם כשמשנים תאריך.',
        input_schema: { type: 'object', properties: { approval_ids: ID_PROP, reason: { type: 'string', enum: REASONS }, starts_on: { type: 'string' }, ends_on: { type: 'string' }, start_seder: { type: 'string' }, end_seder: { type: 'string' },
          note_parents: { type: 'string' }, note_internal: { type: 'string' }, add_student_ids: { type: 'array', items: { type: 'string' } }, remove_student_ids: { type: 'array', items: { type: 'string' } } }, required: ['approval_ids'] },
        run: async input => {
          const cfg = await config();
          const list = await own(input.approval_ids, { cancelled: false });
          const vis = await visible();
          if (input.reason != null && !REASONS.includes(input.reason)) throw new Error('סיבה לא תקינה');
          if (input.starts_on != null && !validIso(input.starts_on)) throw new Error('תאריך התחלה לא תקין (YYYY-MM-DD)');
          if (input.ends_on != null && !validIso(input.ends_on)) throw new Error('תאריך סיום לא תקין (YYYY-MM-DD)');
          const addIds = ids(input.add_student_ids), removeIds = ids(input.remove_student_ids);
          for (const sid of addIds) if (!vis.map.has(sid)) throw new Error(`התלמיד ${sid} לא נמצא, או שאין לך הרשאה לראות אותו`);
          const steps = [];
          for (const a of list) {
            const startsOn = input.starts_on ?? a.starts_on, endsOn = input.ends_on ?? a.ends_on;
            // a full-day approval stays full-day on its new dates; an explicit seder wins; otherwise the seder stays
            const wasFirst = daySederIn(cfg, a.starts_on, 'first')?.id === a.start_seder, wasLast = daySederIn(cfg, a.ends_on, 'last')?.id === a.end_seder;
            const st = str(input.start_seder, 60) ? sederFor(cfg, input.start_seder, startsOn, 'first') : startsOn !== a.starts_on && wasFirst ? daySederIn(cfg, startsOn, 'first') : { id: a.start_seder, name: a.start_name, sort_order: a.so };
            const en = str(input.end_seder, 60) ? sederFor(cfg, input.end_seder, endsOn, 'last') : endsOn !== a.ends_on && wasLast ? daySederIn(cfg, endsOn, 'last') : { id: a.end_seder, name: a.end_name, sort_order: a.eo };
            if (key(endsOn, en.sort_order) < key(startsOn, st.sort_order)) throw new Error(`אישור ${a.id}: הסוף לפני ההתחלה`);
            const studentIds = [...new Set([...a.sids, ...addIds])].filter(id => !removeIds.includes(id));
            if (!studentIds.length) throw new Error(`אישור ${a.id}: לא נשאר אף תלמיד (לביטול האישור: propose_approval_cancel)`);
            const reasons = input.reason ? [input.reason] : [a.reason, ...(a.extra_reasons ?? [])];
            const note = input.note_parents != null ? str(input.note_parents, 300) ?? '' : null, internal = input.note_internal != null ? str(input.note_internal, 500) ?? '' : null;
            const rangeChanged = startsOn !== a.starts_on || endsOn !== a.ends_on || st.id !== a.start_seder || en.id !== a.end_seder;
            const added = studentIds.filter(id => !a.sids.includes(id)), removed = a.sids.filter(id => !studentIds.includes(id));
            if (!rangeChanged && !input.reason && note == null && internal == null && !added.length && !removed.length) throw new Error('לא צוין מה לשנות');
            if (input.reason === a.reason && !rangeChanged && note == null && internal == null && !added.length && !removed.length && !(a.extra_reasons ?? []).length) throw new Error(`אישור ${a.id}: הסיבה כבר ${REASON_LABEL[a.reason]}`);
            const overlaps = s.overlapWarning && (rangeChanged || added.length) ? await overlapsOf(db, studentIds, { startsOn, startOrder: st.sort_order, endsOn, endOrder: en.sort_order, except: a.id }) : [];
            const name = id => vis.names.get(id) ?? id;
            const fields = [
              ...(input.reason && input.reason !== a.reason ? [['סיבה', `${REASON_LABEL[input.reason]} (במקום ${REASON_LABEL[a.reason] ?? a.reason})`]] : []),
              ...(rangeChanged ? [['מ־', rangeText(startsOn, st.name)], ['עד', rangeText(endsOn, en.name)], ['במקום', `${rangeText(a.starts_on, a.start_name)} עד ${rangeText(a.ends_on, a.end_name)}`]] : [['טווח', `${rangeText(a.starts_on, a.start_name)} עד ${rangeText(a.ends_on, a.end_name)}`]]),
              ...(added.length ? [['נוספו', listNames(added.map(name))]] : []), ...(removed.length ? [['הוסרו', listNames(removed.map(name))]] : []),
              ...(note != null ? [['הערה', note || '(ריקה)']] : []), ...(internal != null ? [['הערה פנימית', internal ? 'חדשה' : '(ריקה)']] : []),
              ...warning(overlaps, vis.names)];
            steps.push({ route: 'POST /api/approvals/update', kind: 'approval', body: { id: a.id, expectedVersion: version(a), studentIds, reasons, startsOn, startSeder: st.id, endsOn, endSeder: en.id,
              recurrenceWeekdays: a.recurrence_weekdays ?? null, recurrenceUntil: a.recurrence_until ?? null, ...(note != null ? { noteParents: note } : {}), ...(internal != null ? { noteInternal: internal } : {}) },
            card: { title: `עדכון אישור מס׳ ${a.id}`, icon: 'file', to: listNames(studentIds.map(name)), fields, confirm: 'מאשר ומעדכן' } });
          }
          return steps.length === 1 ? ctx.propose('approval', { route: steps[0].route, body: steps[0].body }, steps[0].card) : ctx.propose('approval', steps, { title: `עדכון ${steps.length} אישורים` });
        },
      });
      for (const [name, cancelled, route, title, verb] of [['propose_approval_cancel', false, 'POST /api/approvals/cancel', 'ביטול אישור', 'ביטול'], ['propose_approval_restore', true, 'POST /api/approvals/restore', 'החזרת אישור שבוטל', 'החזרה']]) {
        tools.push({
          name,
          description: `הצעת ${verb} של אישור קיים אחד או כמה (עד 10), עם קוד אחד. approval_ids מ־approvals_of${cancelled ? ' (עם include_cancelled)' : ''}.`,
          input_schema: { type: 'object', properties: { approval_ids: ID_PROP }, required: ['approval_ids'] },
          run: async input => {
            const list = await own(input.approval_ids, { cancelled });
            const steps = list.map(a => ({ route, kind: 'approval', body: { id: a.id },
              card: { title: `${title} מס׳ ${a.id}`, icon: 'file', to: listNames(a.names), fields: [['סיבה', REASON_LABEL[a.reason] ?? a.reason], ['מ־', rangeText(a.starts_on, a.start_name)], ['עד', rangeText(a.ends_on, a.end_name)], ...(recurText(a) ? [['חוזר', recurText(a)]] : [])], confirm: 'מאשר' } }));
            return steps.length === 1 ? ctx.propose('approval', { route, body: steps[0].body }, steps[0].card) : ctx.propose('approval', steps, { title: `${verb} ${steps.length} אישורים` });
          },
        });
      }
    }
    if (s.types.recent) tools.push({
      name: 'my_recent_actions',
      description: `הפעולות האחרונות שאיש הצוות הציע בבוט ומה קרה בהן (ממתינה לקוד, בוצעה, בוטלה, נכשלה, פגה, הוחלפה), עם הקוד. ל"בדוק מצב", "מה ממתין לאישור", "מה עשינו". ברירת מחדל: ${s.recentCount} האחרונות. לאישורים עצמם (עם המספרים): approvals_of עם mine.`,
      input_schema: { type: 'object', properties: { limit: { type: 'integer' }, open_only: { type: 'boolean' } } },
      run: async input => {
        const limit = Number.isInteger(input.limit) && input.limit > 0 ? Math.min(20, input.limit) : s.recentCount;
        const rows = await recentRows(db, me.id, limit, input.open_only === true, ctx.now());
        return { count: rows.length, actions: rows.map(r => ({ code: r.code, status: statusWord(r, ctx.now()), what: r.summary, at: `${hebrewDate(localDate(new Date(r.created_at)), { style: 'short' })} ${hm(r.created_at)}`, ...(r.result && !['ok', 'superseded', 'training'].includes(r.result) ? { result: r.result } : {}) })) };
      },
    });
    return tools;
  },

  // the fixed words "בדוק מצב" and "מה ממתין לאישור" are the admin module's commands (src/staff-tools/admin.mjs, editable words)
  commands: [
  ],
};

async function recentRows(db, userId, limit, openOnly, at) {
  return (await db.query(`SELECT id, code, status, summary, created_at, decided_at, expires_at, result FROM bot_requests WHERE origin = 'staff' AND requested_by = $1 AND action->>'type' = 'assistant'
    ${openOnly ? 'AND status = \'open\' AND expires_at > $3' : ''} ORDER BY id DESC LIMIT $2`, openOnly ? [userId, limit, at] : [userId, limit])).rows;
}
function statusWord(r, at) {
  if (r.status === 'open') return new Date(r.expires_at) > at ? `ממתינה לקוד (עד ${hm(r.expires_at)})` : 'פגה ולא בוצעה';
  if (r.status === 'done') return `בוצעה${r.decided_at ? ` ב־${hm(r.decided_at)}` : ''}`;
  if (r.status === 'dismissed') return 'בוטלה';
  if (r.status === 'failed') return `לא הושלמה${r.result ? `: ${r.result}` : ''}`;
  if (r.status === 'expired') return 'פגה ולא בוצעה';
  if (r.result === 'superseded') return 'הוחלפה בהצעה חדשה ולא בוצעה';
  if (r.result === 'training') return 'מצב אימון: לא בוצעה';
  return 'נסגרה';
}
