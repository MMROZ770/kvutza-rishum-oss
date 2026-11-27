// round 11, P5 of the staff channel: attendance reports, complete lists in numbered parts, follow-up on the last list,
// and the fixed words "המשך" / "שלח שוב חלק N". Registered in src/staff-tools/index.mjs.
// Numbers: src/staff-reports.mjs over the attendance cache (the app's numbers). A list is rendered by code (ctx.render) and sent as
// it is; the model only gets its id and size. Which reports are offered, the part size, how long a list is remembered and the
// texts are settings (staff.reports in public/bot-shared.mjs, on the bot screen).
import { cacheFor } from '../cache.mjs';
import { declarationAiTools } from '../declarations.mjs';
import { localDate } from '../schedule.mjs';
import { columnIdOf } from '../../public/shared/summary-columns.mjs';
import {
  dayFacts, renderDay, renderDayList, LIST_STATUS, periodOf, periodFacts, renderSummary, renderThreshold, renderFollowup, CELL_WORD,
  resolveSedarim, activeSedarim, validIso, rangeLabel, fill,
} from '../staff-reports.mjs';

const str = (v, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const idList = v => (Array.isArray(v) ? [...new Set(v.map(String))].slice(0, 2000) : null);
const settings = ctx => ctx.cfg.staff.reports;
const SCOPE_PROPS = { group: { type: 'string', description: 'קבוצת רישום (חלק מהשם). בלי ערך: כל התלמידים שאיש הצוות רשאי לראות' }, yeshiva: { type: 'string', description: 'ישיבת מוצא (חלק מהשם)' } };

/** the sedarim meant by the text: on a date (only the sedarim of that day), or any active seder (a period) */
async function sedarimFor(ctx, text, date = null) {
  if (!str(text)) return { list: null, label: '' };
  const config = (await cacheFor(ctx.db).base()).config;
  const pool = date ? activeSedarim(config, date) : config.sedarim.filter(s => s.is_active && !s.is_one_time);
  const hit = resolveSedarim(pool, text, settings(ctx).sederAliases);
  if (!hit.length) {
    const all = resolveSedarim(config.sedarim.filter(s => s.is_active && !s.is_one_time), text, settings(ctx).sederAliases);
    return { error: all.length && date ? `אין ${all.map(s => s.name).join(' / ')} ביום הזה. הסדרים ביום הזה: ${pool.map(s => s.name).join(', ') || 'אין'}` : `סדר לא מוכר: ${String(text).slice(0, 40)}. הסדרים: ${pool.map(s => s.name).join(', ')}` };
  }
  return { list: hit, label: hit.map(s => s.name).join(' ו') };
}
const bucketsOf = list => [...new Set(list.map(columnIdOf))];   // the summary columns of these sedarim (public/shared/summary-columns.mjs)
/** round 23: the registrars' count and the signatures, through the routes of the screens (one seder and group counts once) */
const REGISTRAR_TOOLS = ['registrars_stats', 'signatures_list'];
const registrarTools = ctx => declarationAiTools({ me: ctx.me, routes: ctx.routes }).filter(t => REGISTRAR_TOOLS.includes(t.name));

export default {
  id: 'attendance',
  // round 23: the registrars' count and the signatures (the assistant's own tools, src/declarations.mjs declarationAiTools), offered
  // with the attendance reports; each still needs declaration.manage, as on the screen
  topics: { students: ['attendance_day', 'attendance_list', 'attendance_summary', 'attendance_threshold_list', 'last_list', ...REGISTRAR_TOOLS] },
  tools: ctx => {
    const { db, me } = ctx;
    if (!ctx.can(me, 'students.view_full')) return registrarTools(ctx);
    const s = settings(ctx);
    const on = s.types;
    const at = () => ctx.now();
    const today = () => localDate(at());
    const dateOf = v => (validIso(v) ? v : today());

    /** a rendered list goes to the staff member as it is; the model gets its id and size, and it becomes the list of follow-up questions */
    const deliver = (tool, input, r, extra = {}) => {
      if (r.error) return { error: r.error };
      const answer = ctx.render(r.text);
      ctx.remember({ tool, input, ids: r.ids, title: r.title, count: r.count });
      return { answer_id: answer, complete: true, sent_as_is: true, title: r.title, count: r.count, ...extra };
    };

    // the list renderers by tool name (last_list with mode "filter" runs the original one again, narrowed)
    const lists = {
      async attendance_list(input, ids = null) {
        const date = dateOf(input.date);
        const status = LIST_STATUS[input.status] ? input.status : 'absent';
        const seder = await sedarimFor(ctx, input.seder, date);
        if (seder.error) return { error: seder.error };
        const facts = await dayFacts(db, me, { date, at: at(), group: str(input.group), yeshiva: str(input.yeshiva), ids });
        if (facts.error) return facts;
        return renderDayList(facts, { status, sederIds: seder.list?.map(x => x.id) ?? null, texts: s.texts });
      },
      async attendance_threshold_list(input, ids = null) {
        const period = await periodOf(db, { from: input.from, to: input.to, at: at() });
        if (period.error) return period;
        const seder = await sedarimFor(ctx, input.seder);
        if (seder.error) return { error: seder.error };
        const comparison = ['lt', 'lte', 'gt', 'gte', 'eq', 'no_absences'].includes(input.comparison) ? input.comparison : 'lt';
        const n = Number(input.threshold);
        const threshold = Number.isFinite(n) && n >= 0 && n <= 100 ? n : ['gt', 'gte'].includes(comparison) ? s.highPercent : s.lowPercent;
        const facts = await periodFacts(db, me, { ...period, bucketIds: seder.list ? bucketsOf(seder.list) : null, group: str(input.group), yeshiva: str(input.yeshiva), ids });
        if (facts.error) return facts;
        return renderThreshold(facts, { comparison, threshold, seder: seder.label, texts: s.texts });
      },
      async last_list(input, ids) {
        const prev = ctx.memory?.list;
        const date = validIso(input.date) ? input.date : null;
        const period = date ? { from: date, to: date } : await periodOf(db, { from: input.from, to: input.to, at: at() });
        if (period.error) return period;
        const seder = await sedarimFor(ctx, input.seder, period.from === period.to ? period.from : null);
        if (seder.error) return { error: seder.error };
        // one seder on one day: what was recorded for each student; otherwise their percents in the frame
        if (period.from === period.to && seder.list?.length === 1) {
          const facts = await dayFacts(db, me, { date: period.from, at: at(), group: str(input.group), yeshiva: str(input.yeshiva), ids });
          if (facts.error) return facts;
          const slot = facts.slots.find(x => x.sederId === seder.list[0].id);
          const rows = facts.students.map(st => ({ id: st.id, name: st.name, word: slot ? CELL_WORD[st.cells[slot.j]] ?? '—' : '—' })).sort((a, b) => a.name.localeCompare(b.name, 'he'));
          const word = slot?.state === 'notStarted' ? ` (${s.texts.notStarted})` : slot?.state === 'ongoing' ? ` (${s.texts.notFinal})` : '';
          return { text: renderFollowup({ rows, from: period.from, to: period.to, seder: `${seder.label}${word}`, day: true, previous: prev?.title }), ids: rows.map(r => r.id), count: rows.length, title: `${seder.label}, ${rangeLabel(period.from, period.to)} — מהרשימה הקודמת` };
        }
        const facts = await periodFacts(db, me, { ...period, bucketIds: seder.list ? bucketsOf(seder.list) : null, group: str(input.group), yeshiva: str(input.yeshiva), ids });
        if (facts.error) return facts;
        return { text: renderFollowup({ rows: facts.all, from: period.from, to: period.to, seder: seder.label, previous: prev?.title, calcLine: facts.calcLine }), ids: facts.all.map(r => r.id), count: facts.all.length, title: `נוכחות ${rangeLabel(period.from, period.to)} — מהרשימה הקודמת` };
      },
    };

    const tools = [];
    if (on.day) tools.push({
      name: 'attendance_day',
      description: 'דוח נוכחות של יום אחד, במספרים כמו במערכת: לכל סדר כמה נוכחים, מאחרים, באישור, נעדרים ובלי רישום (קבוצה שלא התקיים בה רישום), ומה שעוד לא הסתיים או התחיל; בלי סדר גם תמונת היום כולו (נכחו לפחות בסדר אחד, באישור בלבד, לא נכחו באף סדר). מחזיר text מוכן להצגה ואת המספרים.',
      input_schema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: היום' }, seder: { type: 'string', description: 'שם הסדר או כינוי. "חסידות" = שני סדרי החסידות. בלי ערך: כל סדרי היום' }, ...SCOPE_PROPS } },
      run: async input => {
        const date = dateOf(input.date);
        const seder = await sedarimFor(ctx, input.seder, date);
        if (seder.error) return { error: seder.error };
        const facts = await dayFacts(db, me, { date, at: at(), group: str(input.group), yeshiva: str(input.yeshiva) });
        if (facts.error) return { error: facts.error };
        const ids = seder.list?.map(x => x.id) ?? null;
        const text = renderDay(facts, { sederIds: ids, texts: s.texts });
        const n = k => sl => sl.by[k].length;
        return { text, date, scope: facts.scope, final: facts.final,
          sedarim: facts.slots.filter(sl => !ids || ids.includes(sl.sederId)).map(sl => ({ seder: sl.name, state: sl.state, present: n('present')(sl), late: n('late')(sl), approved: n('approved')(sl), absent: n('absent')(sl), noRegistration: n('noReg')(sl), total: sl.total,
            groupsNotRegistered: sl.notHeld.map(([g, c]) => `${g} (${c})`) })),
          ...(ids ? {} : { day: { presentAny: facts.day.presentAny.length, approvedOnly: facts.day.approvedOnly.length, absentAll: facts.day.absentAll.length, unrecorded: facts.day.unrecorded.length } }) };
      },
    });
    if (on.lists) tools.push({
      name: 'attendance_list',
      description: 'רשימת שמות מלאה ליום אחד, שהמערכת עורכת ושולחת לאיש הצוות כמו שהיא (בחלקים ממוספרים אם היא ארוכה). status לפי סדר: absent (נעדרים), present, late, present_or_late, approved, no_registration; ליום כולו: no_presence (לא נכחו באף סדר), approved_only, present_any, unrecorded. בלי סדר: רשימה לכל סדר. מחזיר answer_id ומספר; אין צורך להעתיק שמות.',
      input_schema: { type: 'object', properties: { status: { type: 'string', enum: Object.keys(LIST_STATUS) }, date: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: היום' }, seder: { type: 'string' }, ...SCOPE_PROPS }, required: ['status'] },
      run: async input => deliver('attendance_list', input, await lists.attendance_list(input)),
    });
    if (on.summary) tools.push({
      name: 'attendance_summary',
      description: 'סיכום נוכחות לתקופה (עד 400 ימים) לקבוצה, לישיבת מוצא או לכל התלמידים: סך הכל (נוכחות מתוך רישומים ואחוז, אחוז אחד) ולפי סדר; עם student_ids (עד 30) גם שורה לכל תלמיד. המספרים כמו במערכת, ובסוף שורת החישוב (calcLine). מחזיר text מוכן להצגה.',
      input_schema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: תחילת השנה' }, to: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: היום' }, seder: { type: 'string', description: 'סדר אחד (או "חסידות" לשניהם). בלי ערך: כל הסדרים' },
        student_ids: { type: 'array', items: { type: 'string' } }, by_seder: { type: 'boolean', description: 'פירוט לפי סדר (ברירת מחדל: כן)' }, ...SCOPE_PROPS } },
      run: async input => {
        const period = await periodOf(db, { from: input.from, to: input.to, at: at() });
        if (period.error) return { error: period.error };
        const seder = await sedarimFor(ctx, input.seder);
        if (seder.error) return { error: seder.error };
        const ids = idList(input.student_ids)?.slice(0, 30) ?? null;
        const facts = await periodFacts(db, me, { ...period, bucketIds: seder.list ? bucketsOf(seder.list) : null, group: str(input.group), yeshiva: str(input.yeshiva), ids });
        if (facts.error) return { error: facts.error };
        for (const r of ids ? facts.all : []) ctx.touched?.add(r.id);
        const t = facts.total;
        return { text: renderSummary(facts, { seder: seder.label, bySeder: input.by_seder !== false, perStudent: !!ids }), range: rangeLabel(facts.from, facts.to), scope: facts.scope, students: facts.rows.length,
          total: { attended: t.counted, denominator: t.denominator },
          bySeder: facts.bySeder.map(b => ({ seder: b.name, attended: b.counted, denominator: b.denominator })), calcLine: facts.calcLine };
      },
    });
    if (on.threshold) tools.push({
      name: 'attendance_threshold_list',
      description: `רשימה מלאה של תלמידים לפי אחוז נוכחות בתקופה (עד 400 ימים), מהנמוך לגבוה, שהמערכת עורכת ושולחת כמו שהיא. comparison: lt / lte / gt / gte / eq, או no_absences (בלי חיסורים). השוואה לפי הספירות המדויקות. בלי threshold: ${s.lowPercent}% לנמוכה (lt/lte), ${s.highPercent}% לגבוהה (gt/gte). אחוז אחד, כמו במערכת (היעדרות באישור אינה נספרת כנוכחות). מחזיר answer_id ומספר.`,
      input_schema: { type: 'object', properties: { comparison: { type: 'string', enum: ['lt', 'lte', 'gt', 'gte', 'eq', 'no_absences'] }, threshold: { type: 'number' },
        from: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: תחילת השנה' }, to: { type: 'string', description: 'YYYY-MM-DD; ברירת מחדל: היום' }, seder: { type: 'string' }, ...SCOPE_PROPS }, required: ['comparison'] },
      run: async input => deliver('attendance_threshold_list', input, await lists.attendance_threshold_list(input)),
    });
    if (on.followup) tools.push({
      name: 'last_list',
      description: 'שאלת המשך על התלמידים של הרשימה האחרונה בשיחה (רשימת שמות, רשימה לפי אחוז או שאלת המשך קודמת). mode "percentages" (ברירת מחדל): אותם תלמידים בסדר, ביום או בתקופה אחרים (יום אחד וסדר אחד: מה נרשם לכל אחד). mode "filter": אותה רשימה, רק מקבוצה או מישיבה מסוימת. הרשימה נשלחת כמו שהיא; מחזיר גם את student_ids לפעולה על כולם.',
      input_schema: { type: 'object', properties: { mode: { type: 'string', enum: ['percentages', 'filter'] }, date: { type: 'string', description: 'YYYY-MM-DD (יום אחד)' }, from: { type: 'string' }, to: { type: 'string' }, seder: { type: 'string' }, ...SCOPE_PROPS } },
      run: async input => {
        const prev = ctx.memory?.list;
        if (!prev?.ids?.length) return { error: 'אין רשימה קודמת בשיחה (או שעבר זמן רב מדי). צריך לבקש שוב את הרשימה המקורית.' };
        if (input.mode === 'filter') {
          const run = lists[prev.tool];
          if (!run) return { error: 'את הרשימה הקודמת אי אפשר לסנן; אפשר לבקש אותה שוב עם הקבוצה.' };
          const r = await run({ ...prev.input, ...(str(input.group) ? { group: input.group } : {}), ...(str(input.yeshiva) ? { yeshiva: input.yeshiva } : {}) }, prev.ids);
          return deliver(prev.tool, { ...prev.input, group: input.group ?? prev.input?.group, yeshiva: input.yeshiva ?? prev.input?.yeshiva }, r, r.ids ? { student_ids: r.ids.slice(0, 200) } : {});
        }
        const r = await lists.last_list(input, prev.ids);
        return deliver('last_list', input, r, r.ids ? { student_ids: r.ids.slice(0, 200) } : {});
      },
    });
    return [...tools, ...registrarTools(ctx)];
  },

  // "המשך" / "שלח שוב חלק N" (the old bot's handleLongReplyCommand_): the parts of the last long answer, kept staff.reports.keepHours.
  // The parts go out from src/bot.mjs like any answer (live, draft or held); a command never changes data.
  commands: [
    { id: 'parts-continue', channel: 'staff', match: /^\s*(?:המשך|תמשיך|המשך (?:את )?הרשימה|שלח את המשך הרשימה)[?!. ]*$/, run: ctx => partsCommand(ctx, null) },
    { id: 'parts-resend', channel: 'staff', match: /^\s*(?:שלח(?: שוב)?|הצג|תציג)\s+(?:את\s+)?חלק\s+\d{1,2}(?:\s+שוב)?[?!. ]*$/, run: ctx => partsCommand(ctx, Number(/\d{1,2}/.exec(ctx.text)[0])) },
  ],
};

/** the last answer of this conversation, if it was long (in parts) and is still kept */
async function savedParts(ctx) {
  const s = ctx.cfg.staff.reports;
  const row = (await ctx.db.query(`SELECT id, at, parts_enc, ctx FROM bot_log WHERE phone = $1 AND channel = 'staff' AND ${ctx.sim ? "via = 'sim'" : "via <> 'sim'"}
    AND outcome = ANY($2::text[]) ORDER BY id DESC LIMIT 1`, [ctx.phone, ['answered', 'draft', 'held', 'proposal']])).rows[0];
  if (!row?.parts_enc || !row.ctx?.parts) return null;
  if (new Date(row.at).getTime() < ctx.now().getTime() - s.keepHours * 3_600_000) return null;
  let parts;
  try { parts = JSON.parse(ctx.cipher.decrypt(row.parts_enc)); } catch { return null; }
  if (!Array.isArray(parts) || parts.length < 2) return null;
  const status = Array.isArray(row.ctx.parts.status) && row.ctx.parts.status.length === parts.length ? row.ctx.parts.status : parts.map(() => 'sent');
  return { id: Number(row.id), parts, status };
}
async function partsCommand(ctx, n) {
  const t = ctx.cfg.staff.reports.texts;
  const saved = await savedParts(ctx);
  if (!saved) return n == null ? null : { reply: t.noSaved };       // "המשך" with nothing saved goes on to the assistant
  const { id, parts, status } = saved;
  if (n != null) {
    if (n < 1 || n > parts.length) return { reply: fill(t.badPart, { n: parts.length }) };
    return { reply: parts[n - 1], parts, partsSend: [n - 1], partsOf: id, partsStatus: status };
  }
  const pending = status.map((x, i) => (x === 'pending' ? i : -1)).filter(i => i >= 0).slice(0, ctx.cfg.staff.reports.partsAtOnce);
  if (!pending.length) {
    const unknown = status.map((x, i) => (x === 'unknown' ? i + 1 : null)).filter(Boolean);
    return { reply: unknown.length ? fill(t.uncertain, { list: unknown.join(', '), n: parts.length }) : fill(t.allSent, { n: parts.length }) };
  }
  return { reply: pending.map(i => parts[i]).join('\n\n'), parts, partsSend: pending, partsOf: id, partsStatus: status };
}
