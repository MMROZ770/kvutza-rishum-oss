// טבלת נוכחות. מפרט: סעיף 4.3. כותרת בשתי שורות: יום ותאריך עברי, ומתחתיו ראשי תיבות של הסדרים.
// הטבלה מציגה סדר־סדר לכל תקופה, גם שנה שלמה: מצוירות רק השורות והימים שנמצאים כרגע על המסך,
// ולכן הגלילה חלקה גם עם מאות תלמידים ומאות ימים.
import { el, api, load, peek, icon, button, field, select, input, dialog, toast, emptyState, hebrewDatePicker, fitViewport, rangeSlider,
  hebrewDate, weekdayName, todayIso, addDays, weekRange, monthRange, hebrewMonth, CELL_STATUS, STATUS, statusPill, loadPref, savePref, avatar, foldButton, undoToast } from '../ui.mjs';
import { createCellSelection } from '../attendance-select.mjs';
import { exportTable } from '../export.mjs';
import { openFilterDialog, filterSummary, matchFilter, filterLookups } from '../filter-builder.mjs';
import { normalizeFilter } from '../filter-core.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { setParams, param, href } from '../nav.mjs';
import { testGroupLabel } from '../ui-labels.mjs';
import { nameMatches } from '../names.mjs';

export const SYMBOL = { present: '✓', late: '', absent: '✗', approved: 'א', none: '—', suspended: '⏸', uncounted: '✓', 'uncounted-late': '◷', 'suspended-marked': '✓' };

function presets() {
  const t = todayIso();
  const [ws, we] = weekRange(t);
  const [ms] = monthRange(t);
  const prevMonth = monthRange(addDays(ms, -1));
  return [
    ['week', 'השבוע', [ws, t]],
    ['lastweek', 'שבוע שעבר', [addDays(ws, -7), addDays(we, -7)]],
    ['month', `חודש ${hebrewMonth(t).title.split(' ')[0]}`, [ms, t]],
    ['lastmonth', `חודש ${hebrewMonth(prevMonth[0]).title.split(' ')[0]}`, prevMonth],
    ['year', 'מתחילת השנה', ['2026-10-12', t]],
  ];
}

/**
 * חלונית תיקון של משבצת אחת: נוכח / איחור (עם דקות) / חסר / ניקוי, או מתן אישור.
 * משותפת לטבלת הנוכחות ולכרטיס התלמיד.
 * @param {{ student: {id: string, name: string}, slot: {sederId: string, name: string, date: string}, status: string|null, minutes: number|null, onSaved: () => void }} options
 */
export function openCellEditor({ student, slot, status, minutes, onSaved }) {
  const mins = input({ type: 'number', inputmode: 'numeric', min: 0, max: 600, value: String(minutes ?? 10), 'aria-label': 'דקות איחור' });
  const setTo = async (next, lateMinutes = null) => {
    if (next === 'late' && !(Number.isInteger(lateMinutes) && lateMinutes >= 0 && lateMinutes <= 600)) { toast('מספר דקות לא תקין', { kind: 'error' }); return; }
    try {
      const r = await api('POST', '/api/attendance/set', { studentId: student.id, sederId: slot.sederId, date: slot.date, status: next, lateMinutes });
      d.close();
      // "בטל" מחזיר את מה שהיה במשבצת לפני התיקון (השרת מחזיר את המצב הקודם)
      undoToast('הרישום עודכן', r.before ? () => api('POST', '/api/attendance/set', { studentId: student.id, sederId: slot.sederId, date: slot.date, status: r.before.status, lateMinutes: r.before.lateMinutes }) : null,
        { onUndone: onSaved, undoneMessage: 'הרישום הקודם חזר' });
      onSaved?.();
    } catch (err) { toast(err.message, { kind: 'error' }); }
  };
  const d = dialog({ title: 'תיקון רישום', size: 'sm', body: el('div', { style: { display: 'grid', gap: '12px' } },
    el('p', { style: { margin: 0 } }, el('strong', {}, student.name), el('br'), `${slot.name} · ${hebrewDate(slot.date, { weekday: true })}`),
    el('div', {}, 'מצב נוכחי: ', status ? statusPill(status, minutes != null ? `${minutes} דק׳` : null) : '—'),
    el('div', { class: 'status-choices' },
      el('button', { class: 'choice present', type: 'button', onclick: () => setTo('present') }, icon('check', { size: 24 }), 'נוכח'),
      el('button', { class: 'choice late', type: 'button', onclick: () => setTo('late', Number(mins.value)) }, icon('clock', { size: 24 }), 'איחור'),
      el('button', { class: 'choice absent', type: 'button', onclick: () => setTo('absent') }, icon('x', { size: 24 }), 'חסר')),
    field('דקות איחור (אם נבחר איחור)', mins)),
  actions: [
    ctx.can('approvals.create') ? button('מתן אישור…', async () => {
      d.close();
      const m = await import('./approvals.mjs');
      m.openApprovalForm({ preselected: [student.id], start: { date: slot.date, sederId: slot.sederId }, end: { date: slot.date, sederId: slot.sederId }, onSaved });
    }, { variant: 'secondary', iconName: 'file' }) : null,
    button('ניקוי רישום', () => setTo('clear'), { variant: 'quiet', iconName: 'undo' }),
  ].filter(Boolean) });
  return d;
}

// העמודות הקבועות בתחילת הטבלה. ברירת המחדל: רק השם לתצוגה (וישיבה ואחוזים); שם משפחה מלא, שם פרטי מלא, קבוצה ומספר זיהוי מוסתרים.
const BASE_COLS = [['name', 'שם לתצוגה', 'name'], ['lastName', 'שם משפחה מלא', 'text'], ['firstName', 'שם פרטי מלא', 'text'], ['code', 'מספר זיהוי', 'text'],
  ['yeshiva', 'ישיבה', 'text'], ['group', 'קבוצת רישום', 'text'], ['overall', 'כללי', 'pct']];
const DEFAULT_HIDDEN = ['lastName', 'firstName', 'code', 'group'];
export function textValue(key, s) {
  return String({ name: s.name, lastName: s.lastName, firstName: s.firstName, code: s.code, yeshiva: s.yeshiva, group: s.group }[key] ?? '');
}
/** העמודות בסדר שהמשתמש בחר, עם סימון של המוסתרות (העדפה attCols: { order, hidden }) */
export function columnPrefs(data) {
  const all = [...BASE_COLS.map(([key, label, kind]) => ({ key, label, kind, title: key === 'overall' ? 'אחוז הנוכחות הכללי' : label })),
    ...data.buckets.map(b => ({ key: `b:${b.id}`, label: b.shortName, title: b.name, kind: 'pct' }))];
  const hasCode = data.students.some(st => st.code);
  const saved = loadPref('attCols', null);
  const hidden = new Set(saved?.hidden ?? [...DEFAULT_HIDDEN, ...(loadPref('attYeshivaCol', true) === false ? ['yeshiva'] : [])]);
  const order = Array.isArray(saved?.order) ? saved.order : [];
  const ordered = [...order.map(k => all.find(c => c.key === k)).filter(Boolean), ...all.filter(c => !order.includes(c.key))];
  const list = ordered.filter(c => c.key !== 'code' || hasCode).map(c => ({ ...c, hidden: hidden.has(c.key) }));
  if (list.every(c => c.hidden)) list.find(c => c.key === 'name').hidden = false;
  return list;
}

// where the table was scrolled to (rows and days): kept while the app is open, so returning from a student card lands on the same spot
let lastScroll = null;

export function render() {
  const state = {
    preset: param('preset') ?? loadPref('attPreset', 'week'), from: param('from'), to: param('to'),
    group: param('group') ?? '', yeshiva: param('yeshiva') ?? '', q: param('q') ?? '', dense: !!loadPref('attDense', false),
    // סינון לפי אחוז נוכחות: בין pmin ל־pmax, בסדר מסוים או בכללי. הקישור הישן ?max=65 עדיין עובד.
    pctSeder: param('pseder') ?? '', pctMin: Number(param('pmin') ?? 0) || 0, pctMax: param('pmax') != null ? Number(param('pmax')) : param('max') ? Number(param('max')) : 100,
    sort: param('sort') ?? '', dir: param('dir') === 'desc' ? 'desc' : 'asc', scroll: lastScroll,
    // כמה טווחי תאריכים יחד (למשל א׳ חשוון–ז׳ כסלו וגם א׳ שבט–ז׳ אדר א׳): ?ranges=from:to,from:to
    ranges: (param('ranges') ?? '').split(',').map(x => x.split(':')).filter(([a, b]) => /^\d{4}-\d{2}-\d{2}$/.test(a ?? '') && /^\d{4}-\d{2}-\d{2}$/.test(b ?? '')).map(([a, b]) => ({ from: a, to: b })),
    adv: loadPref('attAdvFilter', null), advIds: null,
  };
  if (state.ranges.length) state.preset = 'ranges';
  if (state.from && state.to && state.preset !== 'ranges') state.preset = 'custom';
  return screen('טבלת נוכחות', async () => {
    const body = el('div', { class: 'page' });
    const tableHost = el('div', {});
    const presetBtns = el('div', { class: 'segmented', role: 'group', 'aria-label': 'תקופה' });
    const customFrom = hebrewDatePicker({ label: 'מתאריך', value: state.from ?? todayIso(), onChange: () => { state.preset = 'custom'; state.from = customFrom.value; reload(); } });
    const customTo = hebrewDatePicker({ label: 'עד תאריך', value: state.to ?? todayIso(), onChange: () => { state.preset = 'custom'; state.to = customTo.value; reload(); } });
    const rangeRow = el('div', { class: 'range-row' }, el('div', { class: 'range-field' }, el('span', { class: 'range-label' }, 'מתאריך'), customFrom), el('div', { class: 'range-field' }, el('span', { class: 'range-label' }, 'עד תאריך'), customTo));
    const rangesRow = el('div', { class: 'ranges-row' });
    const drawRanges = () => {
      if (!state.ranges.length) state.ranges = [{ from: addDays(todayIso(), -6), to: todayIso() }];
      rangesRow.replaceChildren(...state.ranges.map((r, i) => {
        const a = hebrewDatePicker({ label: 'מתאריך', value: r.from, onChange: () => { r.from = a.value; reload(); } });
        const b = hebrewDatePicker({ label: 'עד תאריך', value: r.to, onChange: () => { r.to = b.value; reload(); } });
        return el('div', { class: 'range-row' }, el('span', { class: 'range-label' }, `טווח ${i + 1}`), a, el('span', {}, 'עד'), b,
          state.ranges.length > 1 ? el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת הטווח', onclick: () => { state.ranges.splice(i, 1); reload(); } }, icon('x', { size: 16 })) : null);
      }), button('עוד טווח', () => { const last = state.ranges.at(-1); state.ranges.push({ from: addDays(last.to, 1) > todayIso() ? todayIso() : addDays(last.to, 1), to: todayIso() }); reload(); }, { variant: 'quiet', iconName: 'plus', size: 'sm' }));
    };
    // round 22: the test groups this user may pick (data.testGroups); picking one loads its students
    let testIds = new Set();
    const groupSel = select([['', 'כל הקבוצות']], { 'aria-label': 'קבוצה', onchange: e => {
      state.group = e.target.value;
      if (testIds.has(state.group) && !data?.students.some(s => s.groupId === state.group)) reload(); else draw();
    } });
    const yeshivaSel = select([['', 'כל הישיבות']], { 'aria-label': 'ישיבה', onchange: e => { state.yeshiva = e.target.value; draw(); } });
    const pctSederSel = select([['', 'כללי']], { 'aria-label': 'אחוז הנוכחות באיזה סדר', value: state.pctSeder, onchange: e => { state.pctSeder = e.target.value; draw(); } });
    const pctRange = rangeSlider({ from: state.pctMin, to: state.pctMax, label: 'אחוז נוכחות', onChange: (a, b) => { state.pctMin = a; state.pctMax = b; draw(); } });
    const pctFilter = el('div', { class: 'pct-filter', role: 'group', 'aria-label': 'סינון לפי אחוז נוכחות' }, el('span', { class: 'inline-label' }, 'נוכחות ב־'), pctSederSel, el('span', { class: 'inline-label' }, 'בין'), pctRange);
    const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', value: state.q, placeholder: 'חיפוש שם…', 'aria-label': 'חיפוש תלמיד', oninput: e => { state.q = e.target.value.trim(); draw(); } }));
    const denseBtn = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.dense), title: 'שורות ומשבצות קטנות, בלי תמונות: יותר תלמידים וימים על המסך',
      onclick: () => { state.dense = !state.dense; savePref('attDense', state.dense); denseBtn.setAttribute('aria-pressed', String(state.dense)); draw(); } }, icon('rows', { size: 16 }), 'תצוגה צפופה');
    let data = null;
    const calcNote = el('p', { class: 'field-hint att-calc', style: { margin: '8px 4px 0' } });

    // ===== בחירה של כמה משבצות (סבב 10): קביעת רישום לכולן, או אישור לבחירה =====
    const canFix = ctx.can('attendance.fix_past'), canApprove = ctx.can('approvals.create');
    let currentWrap = null;
    const selection = ctx.feature('multi_select') && (canFix || canApprove) ? createCellSelection({ page: body, canSet: canFix, canApprove,
      apply: async (status, lateMinutes, cells) => {
        const items = cells.map(c => ({ studentId: c.studentId, sederId: c.sederId, date: c.date }));
        // מיד על המסך, לפני שהשרת ענה; הנתונים המעודכנים מהשרת מחליפים אחר כך (ובתקלה מחזירים את מה שהיה)
        const CODE = { present: 'P', late: 'L', absent: 'A' };
        if (CODE[status] && data) {
          const byId = new Map(data.students.map(s => [s.id, s]));
          for (const c of cells) {
            const s = byId.get(c.studentId);
            if (!s || typeof s.cells !== 'string') continue;
            s.cells = s.cells.slice(0, c.k) + CODE[status] + s.cells.slice(c.k + 1);
            s.minutes ??= {};
            if (status === 'late' && lateMinutes != null) s.minutes[c.k] = lateMinutes; else delete s.minutes[c.k];
          }
          currentWrap?.repaint();
        }
        try {
          const r = await api('POST', '/api/attendance/bulk-set', { items, status, lateMinutes });
          selection.clear();
          undoToast(`עודכנו ${r.count} משבצות`, () => api('POST', '/api/attendance/bulk-set', { items: r.before }), { onUndone: () => reload({ fresh: true, keep: true }), undoneMessage: 'הרישום הקודם חזר בכל המשבצות' });
        } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
        await reload({ fresh: true, keep: true });
      },
      approve: async cells => {
        const ids = [...new Set(cells.map(c => c.studentId))];
        const sorted = [...cells].sort((a, b) => a.k - b.k);
        const m = await import('./approvals.mjs');
        m.openApprovalForm({ preselected: ids, start: { date: sorted[0].date, sederId: sorted[0].sederId }, end: { date: sorted.at(-1).date, sederId: sorted.at(-1).sederId },
          onSaved: () => { selection.clear(); reload({ fresh: true, keep: true }); } });
      } }) : null;

    const range = () => {
      if (state.preset === 'ranges') { const all = state.ranges.flatMap(r => [r.from, r.to]).sort(); return [all[0], all.at(-1)]; }
      if (state.preset === 'custom') return [state.from ?? customFrom.value, state.to ?? customTo.value].sort();
      return (presets().find(p => p[0] === state.preset) ?? presets()[0])[2];
    };
    function drawPresets() {
      presetBtns.replaceChildren(...presets().map(([k, label]) => el('button', { 'aria-pressed': String(state.preset === k), onclick: () => { state.preset = k; savePref('attPreset', k); reload(); } }, label)),
        el('button', { 'aria-pressed': String(state.preset === 'custom'), onclick: () => { state.preset = 'custom'; reload(); } }, 'טווח מותאם'),
        el('button', { 'aria-pressed': String(state.preset === 'ranges'), title: 'כמה טווחי תאריכים יחד', onclick: () => { state.preset = 'ranges'; reload(); } }, 'כמה טווחים'));
    }
    const syncUrl = () => {
      const custom = state.preset === 'custom';
      setParams({ preset: custom || state.preset === 'ranges' ? null : state.preset, from: custom ? range()[0] : null, to: custom ? range()[1] : null,
        ranges: state.preset === 'ranges' ? state.ranges.map(r => `${r.from}:${r.to}`).join(',') : null, group: state.group, yeshiva: state.yeshiva, q: state.q, max: null,
        pseder: state.pctSeder, pmin: state.pctMin > 0 ? state.pctMin : null, pmax: state.pctMax < 100 ? state.pctMax : null, sort: state.sort, dir: state.sort && state.dir === 'desc' ? 'desc' : null });
    };
    // keep: אחרי תיקון של משבצת הטבלה הקיימת נשארת במקומה עד שהנתונים החדשים מגיעים, ונשמר מקום הגלילה
    async function reload({ fresh = false, keep = false } = {}) {
      if (!keep) selection?.clear();          // other dates: the selected cells are no longer on the table
      drawPresets();
      const [from, to] = range();
      customFrom.value = from; customTo.value = to;
      rangeRow.hidden = state.preset !== 'custom';
      rangesRow.hidden = state.preset !== 'ranges';
      if (state.preset === 'ranges') drawRanges();
      const slow = keep && data ? null : setTimeout(() => tableHost.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'skeleton' }, Array.from({ length: 6 }, () => el('span', { class: 'sk-line' }))))), 120);
      try {
        const url = state.preset === 'ranges' ? `/api/attendance?ranges=${state.ranges.map(r => [r.from, r.to].sort().join(':')).join(',')}` : `/api/attendance?from=${from}&to=${to}`;
        // round 22: a test group's students come only while the group is picked in the filter (?tests=id)
        // one load: a group goes with &tests= unless an answer we already have says it is not a test group
        const withTests = () => `${url}&tests=${encodeURIComponent(state.group)}`;
        const known = data ?? peek(url);
        const asTest = !!state.group && (known ? (known.testGroups ?? []).some(g => g.id === state.group) : true);
        data = await load(asTest ? withTests() : url, { fresh });
        testIds = new Set((data.testGroups ?? []).map(g => g.id));
        if (!asTest && testIds.has(state.group)) data = await load(withTests(), { fresh });   // only when the answer we had did not know it yet
        if (normalizeFilter(state.adv)) state.advIds = await matchFilter(state.adv).catch(() => null);
      } catch (err) {
        clearTimeout(slow);
        tableHost.replaceChildren(el('div', { class: 'card' }, emptyState('alert', 'לא הצלחנו לטעון', err.message, button('נסה שוב', () => reload(), { variant: 'primary' }))));
        return;
      }
      clearTimeout(slow);
      calcNote.textContent = data.calcLine ?? '';          // the calculation line under the table (src/attendance.mjs, calcLine)
      const groups = [...[...new Map(data.students.filter(s => s.groupId && !testIds.has(s.groupId)).map(s => [s.groupId, s.group])).entries()],
        ...(data.testGroups ?? []).map(g => [g.id, testGroupLabel(g.name)])];
      groupSel.replaceChildren(el('option', { value: '' }, 'כל הקבוצות'), ...groups.map(([id, n]) => el('option', { value: id, selected: state.group === id }, n)));
      const yeshivot = [...new Set(data.students.map(s => s.yeshiva).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he'));
      yeshivaSel.replaceChildren(el('option', { value: '' }, 'כל הישיבות'), ...yeshivot.map(y => el('option', { value: y, selected: state.yeshiva === y }, y)));
      if (state.pctSeder && !data.buckets.some(b => b.id === state.pctSeder)) state.pctSeder = '';
      pctSederSel.replaceChildren(el('option', { value: '' }, 'כללי'), ...data.buckets.map(b => el('option', { value: b.id, selected: state.pctSeder === b.id }, b.name)));
      draw();
    }

    /**
     * The students on the table, filtered and sorted exactly as shown. The export uses the same list, so the file holds what the screen
     * shows (until 2026-11-25 the export took every loaded student and ignored the group, yeshiva, search and percent filters and the sort).
     */
    function visibleStudents() {
      const pctOn = state.pctMin > 0 || state.pctMax < 100;
      const pctOf = s => (state.pctSeder ? s.byBucket[state.pctSeder]?.actual : s.overall.actual);
      const inRange = s => { const v = pctOf(s); if (v == null) return false; const p = Math.round(v * 100); return p >= state.pctMin && p <= state.pctMax; };
      const students = data.students.filter(s => (!state.group || s.groupId === state.group) && (!testIds.has(s.groupId) || s.groupId === state.group) && (!state.yeshiva || s.yeshiva === state.yeshiva) && (!state.q || nameMatches(s.name, state.q) || nameMatches(s.fullName ?? '', state.q))
        && (!pctOn || inRange(s)) && (!state.advIds || state.advIds.has(s.id)));
      // מיון: לחיצה על כותרת "כללי", על סדר, או על משבצת של סדר ביום מסוים. לחיצה שנייה הופכת את הכיוון, שלישית מחזירה לסדר השמות.
      if (['name', 'yeshiva', 'lastName', 'firstName', 'group', 'code'].includes(state.sort)) {
        const sign = state.dir === 'desc' ? -1 : 1;
        const txt = s => textValue(state.sort, s);
        students.sort((a, b) => (!txt(a) - !txt(b)) || txt(a).localeCompare(txt(b), 'he') * sign || a.name.localeCompare(b.name, 'he'));
      } else if (state.sort) {
        const sign = state.dir === 'desc' ? -1 : 1;
        const RANK = { A: 0, R: 1, L: 2, P: 3 };
        const slotIndex = state.sort.startsWith('s:') ? data.slots.findIndex(sl => `${sl.date}|${sl.sederId}` === state.sort.slice(2)) : -1;
        const value = s => (state.sort === 'overall' ? s.overall.actual : state.sort.startsWith('b:') ? s.byBucket[state.sort.slice(2)]?.actual : slotIndex >= 0 ? RANK[s.cells[slotIndex]] : null);
        students.sort((a, b) => {
          const x = value(a), y = value(b);
          if (x == null && y == null) return a.name.localeCompare(b.name, 'he');
          if (x == null) return 1;                                             // בלי נתון: תמיד בסוף
          if (y == null) return -1;
          return (x - y) * sign || a.name.localeCompare(b.name, 'he');
        });
      }
      return students;
    }

    function draw() {
      if (!data) return;
      currentWrap?.saveScroll?.();
      syncUrl();
      filterBtn.classList.toggle('chip-on', filtersOn());
      const students = visibleStudents();
      const [from, to] = range();
      if (!students.length) { tableHost.replaceChildren(el('div', { class: 'card' }, emptyState('search', 'אין תלמידים שמתאימים לסינון', null))); return; }
      const wrap = grid(students, { from, to });
      tableHost.replaceChildren(wrap,
        el('div', { class: 'table-foot' }, el('span', {}, `${students.length} תלמידים · ${data.slots.length} סדרים · ${hebrewDate(from)} – ${hebrewDate(to)}`),
          state.sort ? button('חזרה למיון לפי שם', () => { state.sort = ''; state.dir = 'asc'; draw(); }, { variant: 'quiet', size: 'sm' }) : null));
      fitViewport(wrap, { min: 280 })();
      wrap.place();
    }

    /** הטבלה עצמה. מצוירים רק השורות והימים שעל המסך (ועוד שוליים), והשאר מוחלף ברווח בגודל המתאים. */
    function grid(students, { from, to }) {
      const dense = state.dense;
      // רוחב העמודות: גרירה של קצה הכותרת. נשמר לכל משתמש, בנפרד לתצוגה הצפופה. לחיצה כפולה: ברירת מחדל.
      const W = { ...(dense ? { name: 150, yeshiva: 74, sum: 44, cell: 24, text: 96 } : { name: 210, yeshiva: 104, sum: 60, cell: 38, text: 124 }), ...((loadPref('attWidths', {}) ?? {})[dense ? 'd' : 'n'] ?? {}) };
      // העמודות הקבועות (שם, ישיבה, אחוזים...) בסדר ובהסתרה שהמשתמש בחר
      const cols = columnPrefs(data).filter(c => !c.hidden);
      const widthKey = c => (W[c.key] != null ? c.key : c.kind === 'pct' ? 'sum' : c.key === 'name' || c.key === 'yeshiva' ? c.key : 'text');
      const widthOf = c => W[widthKey(c)];
      const ROW = dense ? 24 : 40;
      const HEAD1 = dense ? 22 : 42, HEAD2 = dense ? 20 : 26;
      const days = [];
      data.slots.forEach((sl, i) => { if (!days.length || days.at(-1).date !== sl.date) days.push({ date: sl.date, first: i, slots: [] }); days.at(-1).slots.push({ ...sl, i }); });
      const nSlots = data.slots.length;
      let offsets = [], slotsStart = 0;
      const layout = () => { offsets = []; let x = 0; for (const c of cols) { offsets.push(x); x += widthOf(c); } slotsStart = x; };
      layout();
      const saveWidth = (key, value) => { const all = loadPref('attWidths', {}) ?? {}; const mine = { ...(all[dense ? 'd' : 'n'] ?? {}) }; if (value == null) delete mine[key]; else mine[key] = value; savePref('attWidths', { ...all, [dense ? 'd' : 'n']: mine }); };
      const resizer = (key, min = 48) => el('span', { class: 'col-resize', 'aria-hidden': 'true', title: 'גרירה: שינוי רוחב העמודה. לחיצה כפולה: חזרה לרוחב הרגיל',
        ondblclick: e => { e.stopPropagation(); saveWidth(key, null); state.scroll = null; draw(); },
        onclick: e => e.stopPropagation(),
        ondragstart: e => { e.preventDefault(); e.stopPropagation(); },
        onpointerdown: e => {
          e.preventDefault(); e.stopPropagation();
          const startX = e.clientX, start = W[key];
          const target = e.currentTarget; target.setPointerCapture(e.pointerId);
          table.classList.add('resizing');
          let next = start, raf = 0;
          const move = ev => { next = Math.max(min, Math.min(600, Math.round(start + (startX - ev.clientX)))); if (!raf) raf = requestAnimationFrame(() => { raf = 0; W[key] = next; layout(); liveWidth(); }); };
          const up = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up);
            table.classList.remove('resizing'); saveWidth(key, next); draw(); };
          target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
        } });
      // בזמן הגרירה רואים את התוצאה מיד: רוחב העמודות, רוחב הטבלה, ומיקום העמודות הקבועות (בלי לצייר את כל הטבלה מחדש)
      const liveWidth = () => {
        const colEls = table.querySelectorAll('colgroup col');
        cols.forEach((c, i) => { if (colEls[i]) colEls[i].style.width = `${widthOf(c)}px`; });
        for (const c of table.querySelectorAll('col.slot-col')) c.style.width = `${W.cell}px`;
        for (const c of table.querySelectorAll('col[data-gap]')) c.style.width = `${Number(c.dataset.gap) * W.cell}px`;
        for (const cell of table.querySelectorAll('[data-pin]')) cell.style.insetInlineStart = `${offsets[Number(cell.dataset.pin)]}px`;
        table.style.width = `${slotsStart + nSlots * W.cell}px`;
      };
      const canEdit = ctx.can('attendance.fix_past');
      const wrap = el('div', { class: 'table-wrap att-wrap', tabindex: '0', role: 'region', 'aria-label': 'טבלת הנוכחות. אפשר לגלול לכל הכיוונים' });
      const table = el('table', { class: `data att vt${dense ? ' dense' : ''}`, style: { width: `${slotsStart + nSlots * W.cell}px`, '--row': `${ROW}px`, '--h1': `${HEAD1}px`, '--h2': `${HEAD2}px` } });
      wrap.append(table);
      const pct = v => (!v || v.primary === '—' ? el('span', { class: 'pct pct-none' }, '—') : el('span', { class: `pct pct-${v.color}` }, v.primary));
      let win = null;
      const scrollKey = `${from}|${to}|${dense}|${nSlots}|${cols.map(c => c.key).join(',')}`;
      const sortBy = key => {
        const cur = state.sort || 'name';
        if (cur !== key) { state.sort = key === 'name' ? '' : key; state.dir = 'asc'; }
        else if (state.dir === 'asc') { state.sort = key; state.dir = 'desc'; }
        else { state.sort = ''; state.dir = 'asc'; }
        draw();
      };
      const arrow = key => ((state.sort || 'name') === key ? el('span', { class: 'sort-arrow', 'aria-hidden': 'true' }, state.dir === 'desc' ? '▼' : '▲') : null);
      const sortHead = (key, label, title) => el('button', { type: 'button', class: 'th-sort', title: `${title}. לחיצה: מיון לפי העמודה הזו. גרירה: הזזת העמודה`,
        'aria-label': `${title}. מיון לפי העמודה הזו${state.sort === key ? (state.dir === 'desc' ? ' (כעת מהגבוה לנמוך)' : ' (כעת מהנמוך לגבוה)') : ''}`, onclick: () => sortBy(key) }, label, arrow(key));
      const bucketShort = new Map(data.buckets.map(b => [b.id, b]));
      // גרירת כותרת של עמודה קבועה אל כותרת אחרת: שינוי הסדר (למשל ישיבה לפני השם)
      const dragAttrs = key => ({ draggable: 'true',
        ondragstart: e => { e.dataTransfer.setData('text/plain', `attcol:${key}`); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); },
        ondragend: e => e.currentTarget.classList.remove('dragging'),
        ondragover: e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('drop-target'); },
        ondragleave: e => e.currentTarget.classList.remove('drop-target'),
        ondrop: e => { e.preventDefault(); e.currentTarget.classList.remove('drop-target'); const src = (e.dataTransfer.getData('text/plain') || '').replace(/^attcol:/, ''); if (src && src !== key) moveColumn(src, key); } });

      function paint() {
        const CELL = W.cell;
        const top = wrap.scrollTop, x = Math.abs(wrap.scrollLeft), h = wrap.clientHeight || 600, w = wrap.clientWidth || 1200;
        const firstW = cols[0] ? widthOf(cols[0]) : 0;
        // שורות
        let r0 = Math.max(0, Math.floor((top - HEAD1 - HEAD2) / ROW) - 10);
        let r1 = Math.min(students.length, Math.ceil((top + h) / ROW) + 10);
        // ימים (תמיד ימים שלמים)
        const k0 = Math.max(0, Math.floor((x + (w >= 900 ? 0 : firstW - slotsStart)) / CELL) - 12);
        const k1 = Math.min(nSlots, Math.ceil((x + w - slotsStart) / CELL) + 12);
        let d0 = days.findIndex(d => d.first + d.slots.length > k0); if (d0 < 0) d0 = days.length;
        let d1 = days.findIndex(d => d.first >= k1); if (d1 < 0) d1 = days.length;
        if (win && r0 >= win.r0 && r1 <= win.r1 && d0 >= win.d0 && d1 <= win.d1) return;      // עדיין בתוך מה שכבר מצויר
        r0 = Math.max(0, r0 - 14); r1 = Math.min(students.length, r1 + 14); d0 = Math.max(0, d0 - 4); d1 = Math.min(days.length, d1 + 4);
        win = { r0, r1, d0, d1 };
        const shown = days.slice(d0, d1);
        const beforeN = shown[0]?.first ?? nSlots;
        const afterN = nSlots - (shown.length ? shown.at(-1).first + shown.at(-1).slots.length : nSlots);
        const colEls = [...cols.map(c => el('col', { style: { width: `${widthOf(c)}px` } })),
          beforeN ? el('col', { 'data-gap': beforeN, style: { width: `${beforeN * CELL}px` } }) : null, ...shown.flatMap(d => d.slots.map(() => el('col', { class: 'slot-col', style: { width: `${CELL}px` } }))),
          afterN ? el('col', { 'data-gap': afterN, style: { width: `${afterN * CELL}px` } }) : null].filter(Boolean);
        // במסך רחב כל העמודות הקבועות נשארות במקומן בזמן גלילה בין הימים; במסך צר רק הראשונה
        const pinAll = w >= 900;
        const fixedAttrs = (c, i, head = false) => {
          // עמודה קבועה נשארת במקומה רק כל עוד יש מקום (עד כ־60% מרוחב הטבלה); השאר נגללות עם הימים, כדי שלא יעלו זו על זו
          const pinned = i === 0 || (pinAll && offsets[i] + widthOf(c) <= w * 0.6);
          const cls = [pinned ? 'sticky-col' : '', c.kind === 'pct' ? 'sum-col' : c.key === 'name' ? '' : 'yesh-col', i === cols.length - 1 ? 'sum-last' : '', head ? 'att-fixed-head' : ''].filter(Boolean).join(' ');
          return { class: cls, ...(pinned ? { 'data-pin': String(i), style: { insetInlineStart: `${offsets[i]}px` } } : {}) };
        };
        const ariaSort = key => (state.sort === key ? (state.dir === 'desc' ? 'descending' : 'ascending') : null);
        const headTop = el('tr', {}, cols.map((c, i) => el('th', { rowspan: 2, scope: 'col', 'aria-sort': ariaSort(c.key) ?? (c.key === 'name' && !state.sort ? 'ascending' : null), ...fixedAttrs(c, i, true), ...dragAttrs(c.key) },
            sortHead(c.key, c.label, c.title ?? c.label), resizer(widthKey(c), c.kind === 'pct' ? 36 : 48))),
          beforeN ? el('th', { rowspan: 2, class: 'vt-gap' }) : null,
          shown.map(d => el('th', { class: 'day-head', colspan: d.slots.length, scope: 'colgroup', title: hebrewDate(d.date, { weekday: true }) },
            dense ? hebrewDate(d.date, { style: 'short' }) : [el('strong', {}, hebrewDate(d.date, { style: 'short' })), el('small', {}, `יום ${weekdayName(d.date)}`)])),
          afterN ? el('th', { rowspan: 2, class: 'vt-gap' }) : null);
        // סדר שנספר בתוך סדר אחר (נגלה מוצ״ש בתוך נגלה אחה״צ) מוצג בכותרת בשם הסדר שהוא נספר בו, עם סימון
        const headBottom = el('tr', {}, shown.flatMap(d => d.slots.map((sl, j) => {
          const merged = sl.bucket && sl.bucket !== sl.sederId ? bucketShort.get(sl.bucket) : null;
          const key = `s:${sl.date}|${sl.sederId}`;
          return el('th', { class: `seder-head${j === 0 ? ' day-start' : ''}${merged ? ' seder-merged' : ''}${state.sort === key ? ' sorted' : ''}`, scope: 'col' },
            sortHead(key, merged ? merged.shortName : sl.shortName, merged ? `${sl.name} (נספר בתוך ${merged.name})` : `${sl.name}, ${hebrewDate(sl.date, { weekday: true })}${sl.undeclared ? '. הרושם לא חתם על הצהרה: הרישום מוצג ואינו נספר' : ''}`), resizer('cell', 18));
        })));
        const span = cols.length + (beforeN ? 1 : 0) + shown.reduce((n, d) => n + d.slots.length, 0) + (afterN ? 1 : 0);
        const fixedCell = (c, i, s) => {
          if (c.key === 'name') return el('th', { scope: 'row', ...fixedAttrs(c, i) }, el('a', { href: href(`/student/${encodeURIComponent(s.id)}/attendance`), class: 'name-cell', title: s.name }, dense ? null : avatar(s, { size: 26 }), el('span', {}, s.name)));
          if (c.kind === 'pct') return el('td', fixedAttrs(c, i), pct(c.key === 'overall' ? s.overall : s.byBucket[c.key.slice(2)]));
          const v = textValue(c.key, s);
          return el('td', { ...fixedAttrs(c, i), title: v }, el('span', { class: 'yesh-text' }, v));
        };
        const rows = students.slice(r0, r1).map((s, rowAt) => el('tr', {},
          cols.map((c, i) => fixedCell(c, i, s)),
          beforeN ? el('td', { class: 'vt-gap' }) : null,
          shown.flatMap(d => d.slots.map((sl, j) => {
            const st = CELL_STATUS[s.cells[sl.i]];
            const minutes = s.minutes?.[sl.i] ?? null;
            // round 22: a late seder with an approval shows both ("א 44׳"), so it is read neither as absent nor as late without permission
            const appr = st === 'late' && !!s.approved?.[sl.i];
            const label = st ? `${STATUS[st].label}${minutes != null ? ` ${minutes} דקות` : ''}${appr ? ', באישור' : ''}` : 'לא שייך';
            const lateText = minutes != null ? `${minutes}׳` : '◷';
            // one inline element: the cell is a grid, and two children would stack
            const content = st === 'late' ? (appr ? el('span', {}, el('span', { class: 'appr' }, 'א'), lateText) : lateText) : SYMBOL[st] ?? '';
            const mark = canEdit && st && st !== 'suspended' && st !== 'suspended-marked'
              ? el('button', { class: `cellmark ${STATUS[st]?.cls ?? st}`, 'aria-label': `${s.name}, ${sl.name}, ${hebrewDate(sl.date, { style: 'short' })}: ${label}. לחץ לתיקון`,
                onclick: () => openCellEditor({ student: s, slot: sl, status: st, minutes, onSaved: () => reload({ fresh: true, keep: true }) }) }, content)
              : el('span', { class: `cellmark ${STATUS[st]?.cls ?? st ?? ''}`, title: label, 'aria-label': label }, content);
            return el('td', { class: `cell${j === 0 ? ' day-start' : ''}${selection?.has(s.id, sl) ? ' sel' : ''}`, ...(selection ? { 'data-r': String(r0 + rowAt), 'data-k': String(sl.i) } : {}) }, mark);
          })),
          afterN ? el('td', { class: 'vt-gap' }) : null));
        const gap = n => (n > 0 ? el('tr', { class: 'vt-space', 'aria-hidden': 'true', style: { height: `${n * ROW}px` } }, el('td', { colspan: span })) : null);
        table.replaceChildren(el('caption', { class: 'sr-only' }, `נוכחות מ${hebrewDate(from)} עד ${hebrewDate(to)}`), el('colgroup', {}, colEls),
          el('thead', {}, headTop, headBottom), el('tbody', {}, [gap(r0), ...rows, gap(students.length - r1)].filter(Boolean)));
      }
      let queued = false;
      wrap.addEventListener('scroll', () => {
        state.scroll = lastScroll = { key: scrollKey, top: wrap.scrollTop, left: wrap.scrollLeft };
        if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; paint(); });
      }, { passive: true });
      new ResizeObserver(() => { win = null; paint(); }).observe(wrap);
      paint();
      // אחרי שהטבלה נכנסה לדף: חוזרים בדיוק למקום שבו היא הייתה (אחרי תיקון, מיון או סינון). בפתיחה ראשונה: על הימים האחרונים, כי הם המעניינים.
      wrap.place = () => {
        const saved = state.scroll?.key === scrollKey ? state.scroll : null;
        if (saved) { wrap.scrollTop = saved.top; wrap.scrollLeft = saved.left; }
        else if (nSlots * W.cell > wrap.clientWidth - slotsStart) wrap.scrollLeft = -(wrap.scrollWidth);
        win = null; paint();
      };
      wrap.repaint = () => { win = null; paint(); };
      // before the table is drawn again (a fix, a bulk set): keep exactly where it was, even if it was never scrolled by hand
      wrap.saveScroll = () => { if (wrap.isConnected) state.scroll = lastScroll = { key: scrollKey, top: wrap.scrollTop, left: wrap.scrollLeft }; };
      currentWrap = wrap;
      selection?.bind({ wrap, students, slots: data.slots, selectable: (s, k) => { const st = CELL_STATUS[s.cells[k]]; return !!st && st !== 'suspended' && st !== 'suspended-marked'; } });
      return wrap;
    }

    // הזזת עמודה קבועה לפני עמודה אחרת (גרירה בכותרת, או בחלונית העמודות)
    function moveColumn(src, dst) {
      const all = columnPrefs(data);
      const order = all.map(c => c.key);
      const from = order.indexOf(src), to = order.indexOf(dst);
      if (from < 0 || to < 0) return;
      order.splice(from, 1);
      order.splice(order.indexOf(dst) + (from < to ? 1 : 0), 0, src);
      savePref('attCols', { order, hidden: all.filter(c => c.hidden).map(c => c.key) });
      state.scroll = null;
      draw();
    }

    /** חלונית "עמודות": הצגה או הסתרה של כל עמודה קבועה, וסדר (חיצים או גרירה). הייצוא הולך לפי אותה בחירה. */
    function openColumns() {
      let list = columnPrefs(data);
      const host = el('ul', { class: 'col-chooser', role: 'list' });
      const save = () => { savePref('attCols', { order: list.map(c => c.key), hidden: list.filter(c => c.hidden).map(c => c.key) }); state.scroll = null; draw(); };
      const drawList = () => host.replaceChildren(...list.map((c, i) => el('li', { class: 'col-chooser-item', draggable: 'true',
        ondragstart: e => { e.dataTransfer.setData('text/plain', String(i)); },
        ondragover: e => e.preventDefault(),
        ondrop: e => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); if (Number.isInteger(from) && from !== i) { const [m] = list.splice(from, 1); list.splice(i, 0, m); drawList(); save(); } } },
        el('span', { class: 'drag-handle', 'aria-hidden': 'true' }, '⋮⋮'),
        el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: !c.hidden, onchange: e => {
          c.hidden = !e.target.checked;
          if (list.every(x => x.hidden)) { c.hidden = false; e.target.checked = true; toast('צריך להשאיר לפחות עמודה אחת', { kind: 'error' }); return; }
          save(); } }), c.title ?? c.label),
        el('span', { class: 'col-chooser-move' },
          el('button', { type: 'button', class: 'icon-btn flip-v', 'aria-label': `הזזת ${c.label} למעלה`, disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; drawList(); save(); } }, icon('chevronDown', { size: 16 })),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `הזזת ${c.label} למטה`, disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; drawList(); save(); } }, icon('chevronDown', { size: 16 }))))));
      drawList();
      const d = dialog({ title: 'עמודות בטבלה', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
        el('p', { class: 'muted', style: { margin: 0 } }, 'סימון = מוצגת. הסדר כאן הוא הסדר בטבלה ובייצוא (עמודה מוסתרת לא נכללת בייצוא). אפשר גם לגרור כותרת בטבלה עצמה.'), host),
        actions: [button('חזרה לברירת המחדל', () => { savePref('attCols', null); list = columnPrefs(data); drawList(); state.scroll = null; draw(); }, { variant: 'quiet', iconName: 'undo' }), button('סגירה', () => d.close(), { variant: 'primary' })] });
    }

    // הסינון והמקרא נפתחים בלחיצה, כדי שהטבלה תקבל את רוב המסך. כשיש סינון פעיל הכפתור מסומן והחלונית נשארת פתוחה.
    const filtersOn = () => !!(state.group || state.yeshiva || state.pctMin > 0 || state.pctMax < 100 || state.pctSeder);
    const filterPanel = el('div', { class: 'toolbar att-filters', id: 'att-filters', hidden: !filtersOn() && !loadPref('attFiltersOpen', false) }, groupSel, yeshivaSel, pctFilter,
      button('ניקוי הסינון', () => { Object.assign(state, { group: '', yeshiva: '', pctSeder: '', pctMin: 0, pctMax: 100 }); groupSel.value = ''; yeshivaSel.value = ''; pctSederSel.value = ''; pctRange.set(0, 100); draw(); }, { variant: 'quiet', size: 'sm' }));
    const filterBtn = el('button', { class: 'chip', type: 'button', 'aria-expanded': String(!filterPanel.hidden), 'aria-controls': 'att-filters',
      onclick: () => { filterPanel.hidden = !filterPanel.hidden; filterBtn.setAttribute('aria-expanded', String(!filterPanel.hidden)); savePref('attFiltersOpen', !filterPanel.hidden); } }, icon('filter', { size: 16 }), 'סינון');
    const yeshColBtn = el('button', { class: 'chip', type: 'button', title: 'אילו עמודות מוצגות ובאיזה סדר (גם בייצוא)', onclick: () => data && openColumns() }, icon('layout', { size: 16 }), 'עמודות');
    const advSummary = el('div', {});
    const drawAdv = async () => {
      const lk = normalizeFilter(state.adv) ? await filterLookups().catch(() => ({})) : {};
      advSummary.replaceChildren(filterSummary(state.adv, lk, { count: state.advIds?.size ?? null, onEdit: () => editAdv(), onClear: () => { state.adv = null; state.advIds = null; savePref('attAdvFilter', null); drawAdv(); draw(); } }));
      advBtn.classList.toggle('chip-on', !!normalizeFilter(state.adv));
    };
    const editAdv = () => openFilterDialog({ value: state.adv, hint: 'הסינון חל על התלמידים בטבלה. התקופות בכללים לא תלויות בתאריכים שמוצגים.', onApply: async f => {
      state.adv = f; savePref('attAdvFilter', f); state.advIds = f ? await matchFilter(f) : null; drawAdv(); draw();
    } });
    const advBtn = el('button', { class: 'chip', type: 'button', title: 'סינון מתקדם: כמה כללים עם "וגם" / "או", טווחים ותקופות', onclick: editAdv }, icon('sliders', { size: 16 }), 'סינון מתקדם');
    const legendPanel = el('div', { class: 'legend', id: 'att-legend', 'aria-label': 'מקרא', hidden: true });
    const legendBtn = el('button', { class: 'chip', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'att-legend', title: 'הסבר על הסימנים בטבלה',
      onclick: () => { legendPanel.hidden = !legendPanel.hidden; legendBtn.setAttribute('aria-expanded', String(!legendPanel.hidden)); } }, icon('info', { size: 16 }), 'מקרא');
    const legendItem = st => el('span', { class: 'legend-item' }, el('span', { class: `cellmark ${st}`, 'aria-hidden': 'true' }, st === 'late' ? '12׳' : SYMBOL[st]), el('span', {}, STATUS[st].label));
    legendPanel.append(...['present', 'late'].map(legendItem), el('span', { class: 'legend-item' }, el('span', { class: 'cellmark late', 'aria-hidden': 'true' }, el('span', {}, el('span', { class: 'appr' }, 'א'), '12׳')), el('span', {}, 'איחור באישור')),
      ...['absent', 'approved', 'none', 'suspended'].map(legendItem), el('span', { class: 'legend-note' }, data0Note()));
    body.append(
      el('header', { class: 'page-head page-head-tight' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'טבלת נוכחות')),
        el('div', { class: 'page-actions' },
          ctx.savedViews?.({ screen: 'attendance', filter: () => normalizeFilter(state.adv), extra: () => ({ attCols: loadPref('attCols', null) }), apply: v => { savePref('attAdvFilter', v.filter ?? null); if (v.extra && 'attCols' in v.extra) savePref('attCols', v.extra.attCols); } }),
          ctx.can('ai.use') ? button('שאל את ה־AI', () => ctx.openAssistant({ context: { screen: 'טבלת נוכחות' }, prompt: `מי התלמידים עם הנוכחות הנמוכה ביותר בין ${range()[0]} ל־${range()[1]}? הצג עד 15, עם האחוז ורצף החיסורים.` }), { iconName: 'sparkles' }) : null,
          ctx.can('export') ? button('ייצוא לקובץ', () => {
            if (!data) return;
            // קובץ אקסל אמיתי: שם, קבוצה ואחוזים (כמספרים שאפשר למיין ולסכם), ואחריהם משבצת לכל סדר
            // העמודות הקבועות בדיוק כמו בטבלה: באותו סדר, ורק המוצגות (עמודה מוסתרת לא נכנסת לקובץ כלל)
            const vis = columnPrefs(data).filter(c => !c.hidden);
            const columns = [...vis.map(c => (c.kind === 'pct' ? { header: c.title ?? c.label, type: 'percent', width: c.key === 'overall' ? 9 : 12 } : { header: c.label, width: c.key === 'name' ? 26 : 16 })),
              ...data.slots.map(sl => ({ header: `${hebrewDate(sl.date, { style: 'short' })} ${sl.shortName}`, width: 11, date: sl.date, short: sl.shortName }))];
            const shownNow = visibleStudents();          // the rows on the table: same filters, same order
            exportTable(`נוכחות ${hebrewDate(range()[0], { style: 'short' })} - ${hebrewDate(range()[1], { style: 'short' })}`, { sheetName: 'נוכחות', columns,
              rows: shownNow.map(st => [...vis.map(c => (c.kind === 'pct' ? (c.key === 'overall' ? st.overall.actual : st.byBucket[c.key.slice(2)]?.actual) : textValue(c.key, st))),
                ...[...st.cells].map((c, i) => (CELL_STATUS[c] ? STATUS[CELL_STATUS[c]].label + (st.minutes?.[i] != null ? ` ${st.minutes[i]}` : '') + (st.approved?.[i] && CELL_STATUS[c] === 'late' ? ' · באישור' : '') : ''))]),
              note: data.calcLine });            // the calculation line: under the table in Excel, at the bottom of every PDF page
          }, { iconName: 'download' }) : null)),
      el('div', { class: 'card att-tools foldable' }, el('div', { class: 'card-body' },
        el('div', { class: 'toolbar' }, presetBtns, search, filterBtn, advBtn, denseBtn, yeshColBtn, legendBtn),
        rangeRow, rangesRow, filterPanel, advSummary, legendPanel)),
      tableHost, calcNote);
    body.querySelector('.page-actions')?.append(foldButton('attFolded', body));
    await reload();
    drawAdv();
    return body;

    function data0Note() { return `לחיצה על שם פותחת את כרטיס התלמיד. לחיצה על משבצת: תיקון או מתן אישור (למורשים).${selection ? ' גרירה, Shift או Ctrl (בטלפון: לחיצה ארוכה) בוחרים כמה משבצות יחד.' : ''} לחיצה על כותרת של עמודה ממיינת לפיה. ראשי התיבות בכותרת הם שמות הסדרים; ריחוף מציג את השם המלא.`; }
  });
}
