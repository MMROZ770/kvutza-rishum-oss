// אישורים. מפרט: סעיף 4.6.
import { el, api, load, icon, button, field, select, input, textarea, dialog, toast, confirmDialog, emptyState, hebrewDatePicker,
  hebrewDate, weekdayLetter, weekdayIndex, todayIso, addDays, REASONS, reasonText, WEEKDAY_LETTERS, undoToast } from '../ui.mjs';
import { templateBar, templatesOn, templateRange, asTemplate } from '../approval-extras.mjs';
import { withRecent, rememberRecent } from '../recent-values.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { studentPicker } from './picker.mjs';
import { setParams, param, paramList, href } from '../nav.mjs';
import { nameMatches } from '../names.mjs';

const FILTERS = [['current', 'פעילים היום'], ['future', 'עתידיים'], ['ended', 'הסתיימו'], ['cancelled', 'בוטלו'], ['all', 'הכל']];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** האם האישור חל ביום מסוים (כולל אישור חוזר בימים קבועים בשבוע) */
const covers = (a, d) => (a.recurrence?.length
  ? d >= a.startsOn && d <= (a.recurrenceUntil ?? a.endsOn) && a.recurrence.includes(weekdayIndex(d))
  : a.startsOn <= d && a.endsOn >= d);

export function render() {
  return screen('אישורים', async () => {
    const data = await load('/api/approvals?from=' + addDays(todayIso(), -60));
    const approvals = data.approvals.map(a => ({ ...a, cancelled: !!a.cancelled }));
    const t = todayIso();
    let filter = FILTERS.some(f => f[0] === param('filter')) ? param('filter') : 'current';
    let q = param('q') ?? '';
    let day = ISO_DAY.test(param('day') ?? '') ? param('day') : null;      // יום שנבחר: מוצגים האישורים שחלים בו
    let group = (data.groups ?? []).some(g => g.id === param('group')) ? param('group') : '';
    const listHost = el('div', {});
    const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'סינון אישורים' });
    const strip = el('div', { class: 'day-strip', role: 'group', 'aria-label': 'אישורים לפי יום' });
    const groupChips = el('div', { class: 'chips', role: 'group', 'aria-label': 'קבוצה' });
    const dayNote = el('div', { class: 'day-note' });
    const inGroup = a => !group || a.students.some(s => s.groupId === group);
    const byStatus = a => (filter === 'all' ? true : filter === 'cancelled' ? a.cancelled : filter === 'future' ? !a.cancelled && a.startsOn > t
      : filter === 'ended' ? !a.cancelled && a.endsOn < t : !a.cancelled && a.startsOn <= t && a.endsOn >= t);
    const pick = a => (day ? !a.cancelled && covers(a, day) : byStatus(a)) && inGroup(a)
      && (!q || a.students.some(s => nameMatches(s.name, q)) || reasonText(a).includes(q));
    const countOn = d => new Set(approvals.filter(a => !a.cancelled && covers(a, d) && inGroup(a)).flatMap(a => a.students.filter(s => !group || s.groupId === group).map(s => s.id))).size;
    const otherDay = hebrewDatePicker({ label: 'תאריך אחר', value: day ?? t, onChange: iso => { day = iso; draw(); } });

    function draw() {
      setParams({ filter: filter === 'current' ? null : filter, q: q || null, day, group: group || null });
      // פס הימים: לחיצה על יום מציגה את האישורים שחלים בו. לחיצה נוספת מחזירה לרשימה הרגילה.
      strip.replaceChildren(...Array.from({ length: 7 }, (_, i) => {
        const d = addDays(t, i);
        return el('button', { type: 'button', class: `day-tile${day === d ? ' active' : ''}`, 'aria-pressed': String(day === d), title: 'הצגת האישורים של היום הזה',
          onclick: () => { day = day === d ? null : d; draw(); } },
          el('span', { class: 'stat-label' }, i === 0 ? 'היום' : `יום ${weekdayLetter(d)}`), el('span', { class: 'stat-value num', style: { fontSize: '1.5rem' } }, String(countOn(d))),
          el('span', { class: 'stat-note' }, hebrewDate(d, { style: 'short' })));
      }));
      groupChips.replaceChildren(...[{ id: '', name: 'כל הקבוצות' }, ...(data.groups ?? []).filter(g => approvals.some(a => a.students.some(s => s.groupId === g.id)))].map(g =>
        el('button', { type: 'button', class: 'chip', 'aria-pressed': String(group === g.id), onclick: () => { group = g.id; draw(); } }, g.name)));
      seg.replaceChildren(...FILTERS.map(([k, label]) => el('button', { 'aria-pressed': String(!day && filter === k), onclick: () => { filter = k; day = null; draw(); } }, label)));
      dayNote.replaceChildren(...(day ? [el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('calendar'),
        el('span', {}, `מוצגים האישורים שחלים ב${hebrewDate(day, { weekday: true })}: ${countOn(day)} תלמידים.`),
        button('חזרה לכל האישורים', () => { day = null; draw(); }, { variant: 'quiet', size: 'sm' }))] : []));
      const list = approvals.filter(pick);
      if (!list.length) { listHost.replaceChildren(el('div', { class: 'card' }, emptyState('file', day ? 'אין אישורים ביום הזה' : 'אין אישורים להצגה', q || group ? 'נסה לנקות את החיפוש או לבחור "כל הקבוצות".' : null))); return; }
      // תצוגת יום: שורה אחת לכל תלמיד. אישור חוזר שמור כרשומות רבות (לכל יום או סדר בנפרד), ובלי קיבוץ עשרה תלמידים היו נראים כמאה שורות.
      if (day) {
        const groups = new Map();
        for (const a of list) for (const st of a.students.filter(x => !group || x.groupId === group)) {
          if (!groups.has(st.id)) groups.set(st.id, { student: st, items: [] });
          groups.get(st.id).items.push(a);
        }
        const uniq = values => [...new Set(values.filter(Boolean))];
        const span = a => (a.startName === a.endName ? a.startName : `${a.startName} עד ${a.endName}`);
        const cancel = a => (ctx.can('approvals.create') ? el('span', { class: 'row-actions' },
          button('עריכה', () => openApprovalForm({ edit: a, onSaved: render }), { variant: 'quiet', size: 'sm', iconName: 'edit' }),
          button('ביטול', async () => { if (await cancelApprovalFlow(a, a.students.length)) (ctx.softReload ?? render)(); }, { variant: 'quiet', size: 'sm' })) : null);
        const rows = [...groups.values()].sort((x, y) => String(x.student.name).localeCompare(String(y.student.name), 'he'));
        listHost.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
          el('thead', {}, el('tr', {}, ['תלמיד', 'סיבה', 'סדרים ביום הזה', 'הערות', 'פירוט'].map(h => el('th', { scope: 'col' }, h)))),
          el('tbody', {}, rows.map(({ student, items }) => el('tr', {},
            el('th', { scope: 'row' }, el('a', { href: href(`/student/${encodeURIComponent(student.id)}/approvals`) }, student.name)),
            el('td', {}, uniq(items.flatMap(a => reasonText(a).split(' · '))).join(' · ')),
            el('td', {}, uniq(items.map(span)).join(' · ')),
            el('td', {}, uniq(items.map(a => a.noteParents)).map(n => el('div', {}, el('span', { class: 'tag' }, 'הערה'), ' ', n)),
              uniq(items.map(a => a.noteInternal)).map(n => el('div', {}, el('span', { class: 'tag tag-internal' }, 'פנימי'), ' ', n))),
            el('td', {}, items.length === 1 ? cancel(items[0]) : el('details', {}, el('summary', {}, `${items.length} אישורים`),
              el('ul', { class: 'plain-list' }, items.map(a => el('li', { class: 'inline-row', style: { alignItems: 'center' } },
                el('span', {}, `${span(a)}${a.recurrence?.length ? ` · חוזר: ${a.recurrence.map(w => WEEKDAY_LETTERS[w]).join(' ')}` : ''}${a.byName ? ` · ${a.byName}` : ''}`), cancel(a))))))))))));
        return;
      }
      const dateCell = (iso, heb, name) => el('td', { 'data-sort': iso }, el('button', { type: 'button', class: 'link-btn', title: 'הצגת כל האישורים של היום הזה', onclick: () => { day = iso; draw(); scrollTo({ top: 0, behavior: 'smooth' }); } }, heb), el('small', { class: 'muted', style: { display: 'block' } }, name));
      listHost.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['תלמידים', 'סיבה', 'מ־', 'עד', 'הערות', 'נוצר על ידי', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, list.map(a => el('tr', { class: a.cancelled ? 'row-muted' : '' },
          el('td', {}, a.students.length === 1 ? el('a', { href: href(`/student/${encodeURIComponent(a.students[0].id)}/approvals`) }, a.students[0].name)
            : el('details', {}, el('summary', {}, `${a.students.length} תלמידים`), el('ul', { class: 'plain-list' }, a.students.map(s => el('li', {}, el('a', { href: href(`/student/${encodeURIComponent(s.id)}/approvals`) }, s.name)))))),
          el('td', {}, reasonText(a), a.recurrence?.length ? el('div', { class: 'muted' }, `חוזר: ${a.recurrence.map(w => WEEKDAY_LETTERS[w]).join(' ')}`) : null),
          dateCell(a.startsOn, a.startsHebrew, a.startName),
          dateCell(a.endsOn, a.endsHebrew, a.endName),
          el('td', {}, a.noteParents ? el('div', {}, el('span', { class: 'tag' }, 'הערה'), ' ', a.noteParents) : null,
            a.noteInternal ? el('div', {}, el('span', { class: 'tag tag-internal' }, 'פנימי'), ' ', a.noteInternal) : null),
          el('td', {}, a.byName ?? ''),
          el('td', {}, a.cancelled ? el('span', { class: 'pill pill-none' }, 'בוטל') : ctx.can('approvals.create') ? el('div', { class: 'row-actions' },
            ctx.remindButton?.({ type: 'approval', approvalId: a.id, day: a.startsOn, studentId: a.students[0]?.id, label: a.students.length === 1 ? a.students[0].name : `${a.students.length} תלמידים` }, { compact: true }),
            button('עריכה', () => openApprovalForm({ edit: a, onSaved: render }), { variant: 'quiet', size: 'sm', iconName: 'edit' }),
            button('ביטול', async () => { if (await cancelApprovalFlow(a, a.students.length)) (ctx.softReload ?? render)(); }, { variant: 'quiet', size: 'sm' })) : null)))))));
    }
    const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', value: q, placeholder: 'חיפוש תלמיד או סיבה…', 'aria-label': 'חיפוש באישורים', oninput: e => { q = e.target.value.trim(); draw(); } }));
    const page = el('div', { class: 'page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'אישורים'), el('p', { class: 'page-sub' }, 'אישור מכסה סדרים: היעדרות בהם היא "באישור", ואינה נספרת כנוכחות. לחיצה על יום או על תאריך מציגה את האישורים של אותו יום.')),
        el('div', { class: 'page-actions' }, ctx.can('approvals.create') ? button('אישור חדש', () => openApprovalForm({ onSaved: render }), { variant: 'primary', iconName: 'plus' }) : null)),
      strip, el('div', { class: 'toolbar' }, groupChips, el('div', { class: 'date-other' }, otherDay)), dayNote, el('div', { class: 'toolbar' }, seg, search), listHost);
    draw();
    // קישור ישיר לפתיחת אישור חדש: /approvals?new=1&students=a,b
    if (param('new') === '1' && ctx.can('approvals.create')) {
      const preselected = paramList('students');          // read before the address is cleaned (it used to arrive empty)
      setParams({ new: null, students: null });
      openApprovalForm({ preselected, onSaved: render });
    }
    return page;
  });
}

/**
 * טופס אישור, משותף לכל המסכים (אישורים, כרטיס תלמיד, טבלת הנוכחות, מסך הרישום, מסד התלמידים).
 * - נפתח מתלמיד מסוים: האישור מיועד לו, ובלחיצה על "+ הוספת תלמידים" אפשר לצרף עוד.
 * - הסיבה נבחרת בכפתורים, ואין ברירת מחדל: צריך לבחור.
 * - start / end: { date, sederId } לקביעת הטווח ההתחלתי (למשל המשבצת שנלחצה בטבלת הנוכחות).
 * - edit: אישור קיים לעריכה (כל השדות ניתנים לשינוי, כולל רשימת התלמידים).
 * students / sedarim: אפשר להעביר רשימות מוכנות (מסך הרישום עובד כך גם בלי הרשאה למסד התלמידים).
 * prefill: { reasons, noteParents, noteInternal } ממולאים מראש (למשל מתוך הודעה); notice: שורת הסבר בראש החלונית;
 * source: { text, from } ההודעה שממנה מולא האישור, להשוואה. תבניות (סבב 10): שורת קיצורים בראש החלונית.
 */
export async function openApprovalForm({ preselected = [], students = null, sedarim = null, start = null, end = null, edit = null, onSaved, prefill = null, notice = null, source = null } = {}) {
  if (!navigator.onLine) { toast(edit ? 'עריכת אישור דורשת חיבור לאינטרנט.' : 'יצירת אישור דורשת חיבור לאינטרנט.', { kind: 'error' }); return; }
  let all = students;
  let ordered = sedarim;
  try {
    if (!all) all = (await load('/api/students?att=1')).students;
    if (!ordered) {
      const st = await api('GET', '/api/settings');
      // סדר שמתקיים רק בשבת (נגלה מוצ"ש): מוצע רק כשתחילת האישור או סופו בשבת.
      // round 23: the days each seder is held on come from the server (sederDays, by slotsBetween's walk), not from the weekly table
      const daysOf = id => st.sederDays?.[id] ?? [...new Set(st.schedules.filter(x => x.seder_id === id).map(x => x.weekday))];
      const satOnly = id => { const w = daysOf(id); return w.length > 0 && w.every(d => d === 6); };
      ordered = st.sedarim.filter(s => s.is_active && !s.is_one_time).sort((a, b) => a.sort_order - b.sort_order).map(s => ({ id: s.id, name: s.name, shabbatOnly: satOnly(s.id), days: daysOf(s.id) }));
    }
  } catch (err) { toast(err.message, { kind: 'error' }); return; }
  const initial = edit ? (edit.studentIds ?? (edit.students ?? []).map(x => x.id)) : preselected;
  const chosen = new Set(initial.filter(id => all.some(s => s.id === id)));
  const hasSeder = id => ordered.some(s => s.id === id);

  // ===== סיבות: כפתורים, בלי ברירת מחדל. אפשר לבחור כמה, ולחיצה נוספת מורידה סיבה שנבחרה =====
  const reasons = new Set(edit ? (edit.reasons ?? [edit.reason]).filter(r => r && !(r === 'other' && (edit.reasons ?? []).length > 1))
    : (prefill?.reasons ?? []).filter(r => REASONS[r] && !(r === 'other' && prefill.reasons.length > 1)));
  if (edit && reasons.size === 1 && reasons.has('other') && !edit.noteParents && !edit.noteInternal) { /* "אחר" בלי פירוט נשאר מסומן */ }
  const reasonText = () => [...reasons].map(r => REASONS[r]).join(' · ');
  const reasonError = el('p', { class: 'field-error', role: 'alert' });
  const reasonChips = el('div', { class: 'chips reason-chips', role: 'group', 'aria-label': 'סיבת האישור' }, Object.entries(REASONS).map(([key, label]) =>
    el('button', { type: 'button', class: 'chip', 'data-key': key, 'aria-pressed': String(reasons.has(key)), onclick: e => {
      if (reasons.has(key)) reasons.delete(key); else reasons.add(key);
      reasonError.textContent = '';
      e.currentTarget.setAttribute('aria-pressed', String(reasons.has(key)));
      updateSummary();
    } }, label)));

  // ===== טווח =====
  const today = todayIso();
  const fromDate = hebrewDatePicker({ label: 'מתאריך', value: edit?.startsOn ?? start?.date ?? today });
  // נגלה מוצ"ש (סדר של שבת בלבד) מופיע ברשימה רק כשהתאריך שנבחר הוא שבת. אחרת אישור "עד מוצ"ש" ביום חול היה נשמר על סדר שלא קיים בו.
  const satIds = new Set(ordered.filter(s => s.shabbatOnly).map(s => s.id));
  // סדר מוצג רק בימים שבהם הוא מתקיים (נגלה מוצ״ש רק בשבת; סדר שנוסף לימים מסוימים רק בהם). סדר בלי שעות כלל: תמיד.
  const sederOpts = date => ordered.filter(s => (!satIds.has(s.id) || (date && weekdayIndex(date) === 6)) && (!date || !s.days?.length || s.days.includes(weekdayIndex(date)))).map(s => [s.id, s.name]);
  const fromSeder = select(ordered.map(s => [s.id, s.name]), { value: (edit && hasSeder(edit.startSeder) ? edit.startSeder : null) ?? start?.sederId ?? ordered[0]?.id });
  const toDate = hebrewDatePicker({ label: 'עד תאריך', value: edit?.endsOn ?? end?.date ?? start?.date ?? today });
  const toSeder = select(ordered.map(s => [s.id, s.name]), { value: (edit && hasSeder(edit.endSeder) ? edit.endSeder : null) ?? end?.sederId ?? ordered.at(-1)?.id });
  const refill = (sel, date, pick) => {
    const opts = sederOpts(date);
    const keep = sel.value;
    if (sel.options.length !== opts.length || [...sel.options].some((o, i) => o.value !== opts[i][0])) sel.replaceChildren(...opts.map(([id, name]) => el('option', { value: id }, name)));
    sel.value = opts.some(o => o[0] === keep) ? keep : pick(opts);
  };
  const refillSedarim = () => { refill(fromSeder, fromDate.value, o => o[0]?.[0]); refill(toSeder, toDate.value, o => o.at(-1)?.[0]); };
  const setRange = (a, b, sa, sb) => { fromDate.value = a; toDate.value = b; refillSedarim(); fromSeder.value = sa ?? fromSeder.options[0]?.value; toSeder.value = sb ?? toSeder.options[toSeder.options.length - 1]?.value; updateSummary(); };
  const friday = addDays(today, (5 - weekdayIndex(today) + 7) % 7);
  const quick = el('div', { class: 'chips', role: 'group', 'aria-label': 'טווחים מהירים' },
    start?.sederId ? el('button', { type: 'button', class: 'chip chip-sm', onclick: () => setRange(start.date, start.date, start.sederId, start.sederId) }, 'הסדר שנבחר בלבד') : null,
    start?.date && start.date !== today ? el('button', { type: 'button', class: 'chip chip-sm', onclick: () => setRange(start.date, start.date) }, `כל ${hebrewDate(start.date, { style: 'short' })}`) : null,
    el('button', { type: 'button', class: 'chip chip-sm', onclick: () => setRange(today, today) }, 'היום כולו'),
    el('button', { type: 'button', class: 'chip chip-sm', onclick: () => setRange(addDays(today, 1), addDays(today, 1)) }, 'מחר'),
    el('button', { type: 'button', class: 'chip chip-sm', onclick: () => setRange(today, addDays(today, 1)) }, 'היום ומחר'),
    friday > today ? el('button', { type: 'button', class: 'chip chip-sm', onclick: () => setRange(today, friday) }, 'עד יום שישי') : null);

  const recur = new Set(edit?.recurrence ?? []);
  const days = WEEKDAY_LETTERS.map((d, i) => el('label', { class: 'check', style: { minHeight: '36px' } }, el('input', { type: 'checkbox', value: i, checked: recur.has(i) }), d));
  const until = hebrewDatePicker({ label: 'חוזר עד', allowEmpty: true, value: edit?.recurrenceUntil ?? null });
  // ההערה הרגילה היא העיקרית (חלונית גדולה); ההערה המוצפנת נדירה יותר (שורה אחת)
  const noteParents = textarea({ maxlength: 300, rows: 3, value: edit?.noteParents ?? prefill?.noteParents ?? '' });
  const noteInternal = input({ maxlength: 500, value: edit?.noteInternal ?? prefill?.noteInternal ?? '' });
  const summary = el('p', { class: 'notice notice-info', style: { margin: 0 }, 'aria-live': 'polite' });
  const updateSummary = () => {
    const rec = days.filter(d => d.querySelector('input').checked).map(d => d.textContent);
    const who = chosen.size === 1 ? (all.find(s => chosen.has(s.id))?.name ?? 'תלמיד אחד') : `${chosen.size} תלמידים`;
    refillSedarim();
    summary.replaceChildren(icon('file'), `${who} · ${reasons.size ? reasonText() : 'בלי סיבה'} · מ${fromSeder.selectedOptions[0]?.text ?? ''} ב${hebrewDate(fromDate.value)} עד ${toSeder.selectedOptions[0]?.text ?? ''} ב${hebrewDate(toDate.value)}${rec.length ? ` · חוזר בימים ${rec.join(' ')}` : ''}`);
    drawWho();
  };

  // ===== תלמידים: מי שנבחר מראש מוצג בקצרה, עם "+" לצירוף תלמידים נוספים =====
  const compact = chosen.size > 0 && chosen.size <= 6;
  const picker = studentPicker({ all, chosen, onChange: () => updateSummary() });
  picker.hidden = compact;
  const who = el('div', { class: 'chosen', hidden: !compact });
  const addMore = button('הוספת תלמידים', () => { picker.hidden = false; who.hidden = true; addMore.hidden = true; picker.refresh(); picker.querySelector('input[type=search]')?.focus(); }, { iconName: 'plus', size: 'sm' });
  addMore.hidden = !compact;
  function drawWho() {
    if (who.hidden) return;
    who.replaceChildren(...[...chosen].map(id => el('span', { class: 'pill' }, all.find(s => s.id === id)?.name ?? id,
      chosen.size > 1 ? el('button', { type: 'button', class: 'pill-x', 'aria-label': 'הסרה', onclick: () => { chosen.delete(id); updateSummary(); } }, icon('x', { size: 14 })) : null)));
  }

  const aiNote = ctx.can('ai.use') && ctx.feature('ai_draft') ? el('button', { type: 'button', class: 'link-btn', onclick: async e => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    const names = [...chosen].map(id => all.find(s => s.id === id)?.name).filter(Boolean).slice(0, 5).join(', ');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'ה־AI מנסח…';
    try {
      const r = await api('POST', '/api/ai/draft', { kind: 'approval-note',
        prompt: `נסח הערה פנימית קצרה ועניינית לצוות (עד 2 משפטים; היא לא מוצגת להורים ולתלמידים) על אישור היעדרות${names ? ` עבור ${names}` : ''}: ${reasons.size ? reasonText() : 'בלי סיבה מוגדרת'}, מ${hebrewDate(fromDate.value)} עד ${hebrewDate(toDate.value)}.${noteParents.value.trim() ? ` הטיוטה שכתבתי: "${noteParents.value.trim()}". שפר אותה.` : ''} החזר רק את נוסח ההערה, עד 300 תווים.` });
      if (r.text) { noteParents.value = r.text.slice(0, 300); noteParents.focus(); toast('ה־AI הציע נוסח. אפשר לתקן אותו לפני השמירה.'); }
    } catch (err) { toast(err.message, { kind: 'error' }); }
    btn.disabled = false; btn.textContent = label;
  } }, 'עזרה בניסוח מה־AI') : null;

  const notesBox = el('details', { open: !!(edit?.noteParents || edit?.noteInternal || prefill?.noteParents || prefill?.noteInternal) }, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'הערות (לא חובה)'),
    el('div', { style: { display: 'grid', gap: '10px', marginTop: '10px' } },
      field('הערה', withRecent(noteParents, 'approvalNote'), { hint: 'לצוות בלבד: לא מוצגת להורים ולתלמידים, לא באזור האישי ולא בבוט.' }), aiNote,
      field('הערה פנימית', withRecent(noteInternal, 'approvalNoteInternal'), { hint: 'לצוות בלבד. נשמרת מוצפנת.' })));

  // ===== תבניות (סבב 10): לחיצה אחת ממלאת סיבה, סדרים, משך והערה, לפי התאריך שממנו החלונית נפתחה =====
  const base = start?.date ?? today;
  const templates = !edit && templatesOn() ? templateBar({ sedarim: ordered,
    apply: t => {
      reasons.clear();
      for (const r of t.reasons ?? []) if (REASONS[r]) reasons.add(r);
      for (const chip of reasonChips.children) chip.setAttribute('aria-pressed', String(reasons.has(chip.dataset.key)));
      reasonError.textContent = '';
      const { from, to } = templateRange(t, base);
      setRange(from, to, t.startSeder && hasSeder(t.startSeder) ? t.startSeder : undefined, t.endSeder && hasSeder(t.endSeder) ? t.endSeder : undefined);
      if (t.note) { noteParents.value = t.note; notesBox.open = true; }
      updateSummary();
    },
    current: () => asTemplate({ reasons: [...reasons], from: fromDate.value, to: toDate.value, base, startSeder: fromSeder.value, endSeder: toSeder.value, note: noteParents.value.trim() }) }) : null;
  // מולא מתוך הודעה: ההודעה עצמה מוצגת, כדי לבדוק מולה
  const sourceBox = source?.text ? el('details', { class: 'msg-source', open: true }, el('summary', {}, icon('message', { size: 15 }), source.from ? `ההודעה מ${source.from}` : 'ההודעה'),
    el('blockquote', { dir: 'auto' }, source.text.length > 600 ? `${source.text.slice(0, 600)}…` : source.text)) : null;

  const body = el('div', { style: { display: 'grid', gap: '14px' }, onchange: updateSummary },
    notice ? el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('sparkles'), el('span', {}, notice)) : null,
    sourceBox, templates,
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'תלמידים'), who, addMore, picker),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'סיבה (לא חובה; אפשר לבחור כמה)'), reasonChips, reasonError),
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'מתי'), quick,
      el('div', { class: 'form-grid' }, field('מתאריך', fromDate), field('מסדר', fromSeder), field('עד תאריך', toDate), field('עד סדר (כולל)', toSeder)),
      el('details', { open: recur.size > 0 }, el('summary', { style: { cursor: 'pointer', fontWeight: 700 } }, 'אישור חוזר (ימים קבועים בשבוע)'),
        el('div', { style: { display: 'grid', gap: '10px', marginTop: '10px' } }, el('div', { class: 'chips' }, days), field('חוזר עד תאריך', until)))),
    notesBox,
    summary);
  updateSummary();
  const d = dialog({ title: edit ? 'עריכת אישור' : 'אישור חדש', size: 'lg', body, actions: [
    button(edit ? 'שמירת השינויים' : 'שמירת אישור', async () => {
      if (!chosen.size) { toast('צריך לבחור לפחות תלמיד אחד', { kind: 'error' }); return; }
      if (fromDate.value > toDate.value) { toast('תאריך הסיום מוקדם מתאריך ההתחלה', { kind: 'error' }); return; }
      const weekdays = days.map(x => x.querySelector('input')).filter(i => i.checked).map(i => Number(i.value));
      if (weekdays.length && !until.value) { toast('לאישור חוזר צריך תאריך סיום', { kind: 'error' }); return; }
      try {
        const saved = await api('POST', edit ? '/api/approvals/update' : '/api/approvals', { ...(edit ? { id: edit.id } : {}), studentIds: [...chosen], reasons: reasons.size ? [...reasons] : ['other'], startsOn: fromDate.value, startSeder: fromSeder.value,
          endsOn: toDate.value, endSeder: toSeder.value, recurrenceWeekdays: weekdays, recurrenceUntil: until.value, noteParents: noteParents.value, noteInternal: noteInternal.value });
        rememberRecent('approvalNote', noteParents.value); rememberRecent('approvalNoteInternal', noteInternal.value);
        if (templates?.usedId()) api('POST', '/api/approval-templates/used', { id: templates.usedId() }).catch(() => {});
        d.close(); toast(edit ? 'האישור עודכן' : chosen.size === 1 ? 'האישור נשמר' : `האישור נשמר עבור ${chosen.size} תלמידים`); onSaved?.();
        if (saved?.present?.length) presentUnderDialog(saved.present, onSaved);
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary' }),
    button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

/** ביטול אישור, אחרי שאלה. מחזיר true אם בוטל. אחרי הביטול: "בטל" לכמה שניות מחזיר את האישור (onUndone מרענן). */
export async function cancelApprovalFlow(a, count = 1, { onUndone = () => ctx.softReload?.() } = {}) {
  const ok = await confirmDialog({ title: 'ביטול אישור', message: `האישור (${reasonText(a)}, ${a.startsHebrew}) יבוטל${count > 1 ? ` עבור ${count} תלמידים` : ''}. החיסורים שהוא כיסה ייספרו שוב באחוזים.`, confirmLabel: 'ביטול האישור', cancelLabel: 'להשאיר', danger: true });
  if (!ok) return false;
  try {
    await api('POST', '/api/approvals/cancel', { id: a.id });
    undoToast('האישור בוטל', () => api('POST', '/api/approvals/restore', { id: a.id }), { onUndone, undoneMessage: 'האישור הוחזר' });
    return true;
  } catch (err) { toast(err.message, { kind: 'error' }); return false; }
}


/**
 * Round 15: after saving an approval, the marks of present it covers. A real present beats the approval (the student came after all),
 * so by default they stay. If the mashgiach meant "he was not there, with approval", one click clears them and the approval applies.
 */
function presentUnderDialog(rows, onSaved) {
  const late = r => (r.status === 'late' ? 'איחור' : 'נוכח');
  const d = dialog({ title: 'רשום כנוכח בסדרים שהאישור חל עליהם', body: el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { style: { margin: 0 } }, 'נוכחות בפועל גוברת על אישור: בסדרים האלה התלמיד ייחשב נוכח, והאישור יחול על שאר הסדרים. אם התלמיד לא היה בסדרים האלה, אפשר לבטל את הרישום שם, והאישור יחול גם עליהם.'),
    el('ul', { class: 'note-list', style: { maxHeight: '40vh', overflowY: 'auto', margin: 0 } }, rows.map(r => el('li', {}, el('strong', {}, r.name), el('span', { class: 'muted' }, ` · ${hebrewDate(r.date, { weekday: true })} · ${r.sederName} · ${late(r)}`))))),
  actions: [
    button('להשאיר את הנוכחות', () => d.close(), { variant: 'primary' }),
    ctx.can('attendance.fix_past') ? button(rows.length === 1 ? 'לבטל את הרישום (ייחשב באישור)' : `לבטל ${rows.length} רישומים (ייחשבו באישור)`, async () => {
      try {
        await api('POST', '/api/attendance/bulk-set', { items: rows.map(r => ({ studentId: r.studentId, sederId: r.sederId, date: r.date })), status: 'clear' });
        d.close(); toast('הרישום בוטל, והאישור חל גם על הסדרים האלה'); onSaved?.();
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'secondary' }) : null].filter(Boolean) });
  return d;
}
