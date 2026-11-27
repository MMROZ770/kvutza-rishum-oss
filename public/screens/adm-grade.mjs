// קבלת תלמידים: מסך הדירוג. המשגיח עובר על המועמדים וקובע לכל אחד אחת מתשע הדרגות.
//   /admissions/grade                         אחד אחד: תמונה ושם, ההערכות שבהמלצה, דגלים, ההצעה המחושבת, תשע הדרגות, הערה, והטפסים לצידם
//   ?mode=table                               טבלה צפופה של כולם, ושינוי דרגה במקום
//   ?filter=ungraded|partial|graded|all       ממתינים לדירוג (ברירת מחדל) · תיק חסר · דורגו · הכל
//   ?yeshiva=<שם>   ?a=<מזהה מועמד>   ?q=<חיפוש בטבלה>   ?sort=<מיון הטבלה>   ?hint=1 (חלונית ההגדרות של ההצעה, למנהל)
// מקשים (במצב אחד אחד): 1–9 דרגה · Enter קבלת ההצעה · חץ שמאלה הבא · חץ ימינה הקודם.
import { el, api, icon, button, dialog, toast, undoToast, field, input, select, emptyState, errorState, skeleton, hebrewDateTime, loadPref, savePref } from '../ui.mjs';
import { href, setParams, go } from '../nav.mjs';
import { GRADES, applicantName } from '../adm-shared.mjs';
import { face, ageOf, ratingStrip, flagChips, hintBox, gradePad, gradeChip, stageChip } from '../adm-card-flow.mjs';

const FILTERS = [['ungraded', 'ממתינים לדירוג'], ['partial', 'תיק חסר'], ['graded', 'דורגו'], ['all', 'הכל']];
const SORTS = [['yeshiva', 'לפי ישיבה ושם'], ['name', 'לפי שם'], ['no', 'לפי מספר'], ['score', 'לפי ציון ההמלצה'], ['grade', 'לפי הדרגה']];
let formViewP = null;
const formView = () => (formViewP ??= import('../adm-form-view.mjs').then(m => (typeof m.formView === 'function' ? m.formView : null)).catch(() => null));

let screen = null;          // המסך הפעיל: { apply(params) }

export async function render(host, { params, adm }) {
  const state = { mode: 'one', filter: 'ungraded', yeshiva: '', id: null, q: '', sort: 'yeshiva' };
  let data = null;
  let rows = [];
  let loaded = '';                     // המפתח של התור שנטען (סינון + ישיבה)
  const formsCache = new Map();
  const bar = el('div', { class: 'admd-toolbar' });
  const body = el('div', { class: 'admd-body' });
  host.replaceChildren(bar, body);

  const read = p => {
    const mode = p.get('mode') ?? loadPref('admGradeMode', 'one');
    state.mode = mode === 'table' ? 'table' : 'one';
    state.filter = FILTERS.some(f => f[0] === p.get('filter')) ? p.get('filter') : 'ungraded';
    state.yeshiva = p.get('yeshiva') ?? '';
    state.id = p.get('a') || null;
    state.q = p.get('q') ?? '';
    state.sort = SORTS.some(s => s[0] === p.get('sort')) ? p.get('sort') : 'yeshiva';
  };
  const syncUrl = () => setParams({ mode: state.mode === 'table' ? 'table' : null, filter: state.filter === 'ungraded' ? null : state.filter, yeshiva: state.yeshiva || null,
    a: state.mode === 'one' ? state.id : null, q: state.mode === 'table' ? state.q : null, sort: state.mode === 'table' && state.sort !== 'yeshiva' ? state.sort : null });
  const index = () => Math.max(0, rows.findIndex(r => r.id === state.id));

  async function loadQueue() {
    const key = `${state.filter}|${state.yeshiva}`;
    data = await api('GET', href('/api/admissions/grade/queue', { filter: state.filter, yeshiva: state.yeshiva }));
    rows = data.rows;
    loaded = key;
    if (!rows.some(r => r.id === state.id)) state.id = rows[0]?.id ?? null;
  }
  async function refresh({ keepId = true } = {}) {
    const id = state.id;
    try { await loadQueue(); } catch (error) { body.replaceChildren(errorState(error, () => refresh())); return; }
    if (keepId && rows.some(r => r.id === id)) state.id = id;
    draw();
  }

  // ===== שמירת דרגה =====
  function bump(row, before, after) {
    if (!!before === !!after) return;
    const d = after ? 1 : -1;
    data.counts.graded += d;
    data.counts[row.ready ? 'ungraded' : 'partial'] -= d;
  }
  /** קביעת דרגה: המסך מתעדכן מיד, והשרת מקבל ברקע. תקלה מחזירה את המצב הקודם ומוצגת ליד המועמד. */
  async function saveGrade(row, grade, { note, quiet = false } = {}) {
    const before = { grade: row.grade, note: row.gradeNote };
    if (grade === before.grade && note === undefined) return true;
    bump(row, before.grade, grade);
    row.grade = grade;
    if (note !== undefined) row.gradeNote = note || null;
    paintProgress();
    try {
      const r = await api('POST', '/api/admissions/grade', { id: row.id, grade, ...(note !== undefined ? { note } : {}) });
      Object.assign(row, { grade: r.applicant.grade, gradeNote: r.applicant.gradeNote, gradedAt: r.applicant.gradedAt, gradedBy: r.applicant.gradedBy ?? row.gradedBy });
      if (!quiet && grade !== before.grade) {
        undoToast(`${applicantName(row)}: ${grade ? `דרגה ${grade}` : 'הדרגה נמחקה'}`, async () => { await saveGrade(row, before.grade, { quiet: true }); redrawRow(row); },
          { undoneMessage: before.grade ? `הדרגה חזרה ל־${before.grade}` : 'הדרגה נמחקה' });
      }
      return true;
    } catch (error) {
      bump(row, grade, before.grade);
      row.grade = before.grade; row.gradeNote = before.note;
      paintProgress();
      redrawRow(row, error.message);
      toast(error.message, { kind: 'error', duration: 8000 });
      return false;
    }
  }

  // ===== סרגל עליון: מצב, סינון, ישיבה, התקדמות =====
  let progressText = null;
  let progressFill = null;
  function paintProgress() {
    if (!progressText || !data) return;
    const { graded, total } = data.counts;
    progressText.textContent = `דורגו ${graded} מתוך ${total}`;
    progressFill.style.width = `${total ? Math.round((graded / total) * 100) : 0}%`;
    for (const [k] of FILTERS) { const n = bar.querySelector(`[data-count="${k}"]`); if (n) n.textContent = String(k === 'all' ? data.counts.total : data.counts[k] ?? 0); }
  }
  function drawBar() {
    const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'תצוגה' }, [['one', 'אחד אחד'], ['table', 'טבלה']].map(([k, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(state.mode === k), onclick: () => { if (state.mode === k) return; state.mode = k; savePref('admGradeMode', k); syncUrl(); draw(); } }, label)));
    const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'איזה מועמדים' }, FILTERS.map(([k, label]) =>
      el('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.filter === k), onclick: async () => { if (state.filter === k) return; state.filter = k; state.id = null; syncUrl(); await refresh({ keepId: false }); } },
        label, el('span', { class: 'chip-count', 'data-count': k }))));
    const yeshiva = select([['', `כל הישיבות (${data?.yeshivot.reduce((s, y) => s + y.total, 0) ?? 0})`], ...(data?.yeshivot ?? []).map(y => [y.name, `${y.name} (${y.graded}/${y.total})`])],
      { value: state.yeshiva, 'aria-label': 'ישיבה', class: 'input admd-yeshiva', onchange: async e => { state.yeshiva = e.target.value; state.id = null; syncUrl(); await refresh({ keepId: false }); } });
    progressText = el('span', { class: 'admd-progress-text' });
    progressFill = el('span', {});
    const settings = data?.canManage ? button('הגדרות ההצעה', () => openHintSettings(), { variant: 'quiet', size: 'sm', iconName: 'sliders' }) : null;
    bar.replaceChildren(el('div', { class: 'admd-toolbar-row' }, seg, yeshiva, el('div', { class: 'admd-progress', role: 'status' }, progressText, el('span', { class: 'admd-progress-bar', 'aria-hidden': 'true' }, progressFill)), settings), chips);
    paintProgress();
  }

  // ===== אחד אחד =====
  let redrawRow = () => {};
  const move = step => {
    const i = index() + step;
    if (i < 0 || i >= rows.length) { toast(step > 0 ? 'זה האחרון ברשימה' : 'זה הראשון ברשימה'); return false; }
    state.id = rows[i].id;
    syncUrl();
    drawOne({ focus: true });
    return true;
  };
  async function formsOf(id) {
    if (!formsCache.has(id)) formsCache.set(id, api('GET', `/api/admissions/grade/forms?id=${encodeURIComponent(id)}`).catch(error => { formsCache.delete(id); throw error; }));
    return formsCache.get(id);
  }
  const answersList = (answers, view) => {
    if (!answers.length) return el('p', { class: 'muted' }, 'אין תשובות להצגה.');
    if (view) { try { return view(answers, { hideEmpty: true }); } catch { /* תצוגה פשוטה */ } }
    return el('dl', { class: 'admd-answers' }, answers.map(a => el('div', { class: 'admd-answer' }, el('dt', {}, a.label), el('dd', {}, a.text))));
  };
  function formCard(key, title, sub, content) {
    const open = loadPref(`admGradeOpen.${key}`, true);
    const d = el('details', { class: 'card admd-form', open }, el('summary', { class: 'admd-form-head' }, el('h2', {}, title), sub ? el('span', { class: 'muted small' }, sub) : null, icon('chevronDown', { size: 18 })), el('div', { class: 'card-body' }, content));
    d.addEventListener('toggle', () => savePref(`admGradeOpen.${key}`, d.open));
    return d;
  }
  async function fillForms(panel, row) {
    panel.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'card-body' }, skeleton(5))));
    let forms, view;
    try { [forms, view] = await Promise.all([formsOf(row.id), formView()]); }
    catch (error) { if (state.id === row.id) panel.replaceChildren(el('p', { class: 'field-error', role: 'alert' }, error.message)); return; }
    if (state.id !== row.id || !panel.isConnected) return;
    const q = forms.questionnaires.at(-1);
    const cards = [formCard('q', 'השאלון', q ? [hebrewDateTime(q.submittedAt), forms.questionnaires.length > 1 ? `מילא ${forms.questionnaires.length} פעמים, מוצג האחרון` : null].filter(Boolean).join(' · ') : null,
      q ? answersList(q.answers, view) : el('p', { class: 'muted' }, 'עוד לא מילא שאלון.'))];
    if (!forms.recommendations.length) cards.push(formCard('r', 'ההמלצה', null, el('p', { class: 'muted' }, 'עוד לא התקבלה המלצה.')));
    forms.recommendations.forEach((r, i) => cards.push(formCard('r', forms.recommendations.length > 1 ? `המלצה ${i + 1}` : 'ההמלצה',
      [[r.by?.name, r.by?.role, r.by?.yeshiva].filter(Boolean).join(', '), hebrewDateTime(r.submittedAt)].filter(Boolean).join(' · '), answersList(r.answers, view))));
    if (adm?.can?.view) cards.push(el('a', { class: 'btn btn-quiet admd-open-card', href: href(`/admissions/a/${encodeURIComponent(row.id)}`) }, icon('external', { size: 16 }), el('span', { class: 'btn-label' }, 'לתיק המלא של המועמד')));
    panel.replaceChildren(...cards);
  }
  function drawOne({ focus = false, error = '' } = {}) {
    if (!rows.length) {
      const none = { ungraded: ['אין מועמדים שממתינים לדירוג', 'כל מי שיש לו שאלון והמלצה כבר דורג.'], partial: ['אין תיקים חסרים', 'לכל מי שעוד לא דורג יש גם שאלון וגם המלצה.'], graded: ['עוד לא דורג אף מועמד', ''], all: ['אין מועמדים להצגה', ''] }[state.filter];
      body.replaceChildren(el('div', { class: 'card' }, emptyState('checkCircle', none[0], none[1], state.filter !== 'all' ? button('הצג את כולם', async () => { state.filter = 'all'; syncUrl(); await refresh({ keepId: false }); }) : null)));
      redrawRow = () => {};
      return;
    }
    const i = index();
    const row = rows[i];
    state.id = row.id;
    const name = applicantName(row);
    const age = ageOf(row.birthDate);
    const err = el('p', { class: 'field-error', role: 'alert' }, error);
    const saved = el('span', { class: 'muted small admd-saved', role: 'status' });
    const gradedInfo = el('p', { class: 'muted small admd-graded-info' });
    const paintInfo = () => { gradedInfo.textContent = row.grade ? [`נקבעה דרגה ${row.grade}`, row.gradedBy, row.gradedAt ? hebrewDateTime(row.gradedAt) : null].filter(Boolean).join(' · ') : ''; clear.hidden = !row.grade; };
    const note = el('textarea', { class: 'input admd-note', rows: 2, maxlength: 1000, placeholder: 'הערה (רשות)', 'aria-label': `הערה על ${name}` });
    note.value = row.gradeNote ?? '';
    const noteDirty = () => (note.value.trim() || null) !== (row.gradeNote ?? null);
    const advance = el('input', { type: 'checkbox', checked: loadPref('admGradeAdvance', true), onchange: e => savePref('admGradeAdvance', e.target.checked) });
    const pick = async grade => {
      err.textContent = '';
      pad.set(grade, row.hint.grade);
      const ok = await saveGrade(row, grade, noteDirty() ? { note: note.value.trim() } : {});
      if (!ok || state.id !== row.id) return;
      paintInfo();
      if (grade && advance.checked && index() < rows.length - 1) setTimeout(() => { if (state.id === row.id && state.mode === 'one') move(1); }, 260);
    };
    const pad = gradePad({ value: row.grade, hint: row.hint.grade, keys: true, onPick: pick, label: `דרגה ל${name}` });
    const clear = button('מחיקת הדרגה', () => pick(null), { variant: 'quiet', size: 'sm', iconName: 'x' });
    note.addEventListener('change', async () => {
      if (!noteDirty()) return;
      saved.textContent = 'שומר…';
      const ok = await saveGrade(row, row.grade, { note: note.value.trim(), quiet: true });
      if (state.id === row.id) saved.textContent = ok ? 'ההערה נשמרה' : '';
    });
    paintInfo();
    const missing = [row.quests ? null : 'חסר שאלון', row.recs ? null : 'חסרה המלצה'].filter(Boolean);
    const main = el('section', { class: 'card admd-main', tabindex: '-1', 'aria-label': `דירוג: ${name}` },
      el('div', { class: 'card-body admd-main-body' },
        el('div', { class: 'admd-id' }, face(row, { size: 104, zoom: true }),
          el('div', { class: 'admd-id-text' },
            el('h2', { class: 'admd-name' }, name, row.nickname ? el('span', { class: 'admd-nick' }, ` (${row.nickname})`) : null),
            el('p', { class: 'admd-sub' }, [`מס׳ ${row.no}`, row.yeshiva, row.city, age ? `בן ${age}` : null].filter(Boolean).join(' · ')),
            el('div', { class: 'admd-tags' }, stageChip(row.stage), missing.map(m => el('span', { class: 'tag tag-internal' }, m))))),
        el('div', { class: 'admd-nav' },
          button('הקודם', () => { move(-1); }, { iconName: 'chevronRight', size: 'sm', ariaLabel: 'המועמד הקודם' }),
          el('span', { class: 'admd-pos', role: 'status' }, `${i + 1} מתוך ${rows.length}`),
          el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'aria-label': 'המועמד הבא', onclick: () => { move(1); } }, el('span', { class: 'btn-label' }, 'הבא'), icon('chevronLeft'))),
        ratingStrip(row.ratings) ?? el('p', { class: 'muted' }, 'עוד לא התקבלה המלצה, ולכן אין הערכות להצגה.'),
        flagChips(row.hint.flags),
        hintBox(row.hint, { open: loadPref('admGradeWhy', true) }),
        pad,
        el('div', { class: 'admd-under-pad' }, clear, gradedInfo),
        el('div', { class: 'admd-note-row' }, note, saved),
        err,
        el('div', { class: 'admd-foot' }, el('label', { class: 'check' }, advance, 'לעבור למועמד הבא אחרי דירוג'),
          el('p', { class: 'muted small admd-keys' }, 'מקשים: 1 עד 9 דרגה, 0 ל־ד · Enter קבלת ההצעה · חץ שמאלה הבא · חץ ימינה הקודם'))));
    main.querySelector('.admd-hint')?.addEventListener('toggle', e => savePref('admGradeWhy', e.target.open));
    const panel = el('div', { class: 'admd-forms' });
    body.replaceChildren(el('div', { class: 'admd-one' }, main, panel));
    redrawRow = (r, message = '') => { if (r.id === state.id) drawOne({ error: message }); };
    acceptHint = () => { if (row.hint.grade) pick(row.hint.grade); else toast('אין הצעה למועמד הזה'); };
    pickKey = n => pick(GRADES[n]);
    fillForms(panel, row);
    if (rows[i + 1]) formsOf(rows[i + 1].id).catch(() => {});          // הטפסים של הבא כבר בדרך
    if (focus) main.focus({ preventScroll: true });
  }
  let acceptHint = () => {};
  let pickKey = () => {};

  // ===== טבלה =====
  const collator = new Intl.Collator('he');
  const sorters = {
    yeshiva: null,
    name: (a, b) => collator.compare(applicantName(a), applicantName(b)),
    no: (a, b) => a.no - b.no,
    score: (a, b) => (b.hint.score ?? -1) - (a.hint.score ?? -1) || collator.compare(applicantName(a), applicantName(b)),
    grade: (a, b) => (a.grade ? GRADES.indexOf(a.grade) : 99) - (b.grade ? GRADES.indexOf(b.grade) : 99) || collator.compare(applicantName(a), applicantName(b)),
  };
  function drawTable() {
    const list = el('div', { class: 'admd-rows', role: 'list' });
    const count = el('span', { class: 'muted small', role: 'status' });
    const rowNode = (row, message = '') => {
      const sel = select([['', 'בלי דרגה'], ...GRADES.map(g => [g, g])], { value: row.grade ?? '', class: `input admd-row-grade${row.grade ? ' has-grade' : ''}`, 'aria-label': `דרגה ל${applicantName(row)}`,
        onchange: async e => { const ok = await saveGrade(row, e.target.value || null); if (ok) redrawRow(row); } });
      const hint = row.hint.grade
        ? el('button', { type: 'button', class: 'admd-row-hint', title: `${row.hint.reasons.join(' ')} לחיצה קובעת את ההצעה כדרגה.`, 'aria-label': `קבלת ההצעה ${row.hint.grade} ל${applicantName(row)}`,
          onclick: async () => { const ok = await saveGrade(row, row.hint.grade); if (ok) redrawRow(row); } }, gradeChip(row.hint.grade, { hint: true }), row.hint.score != null ? el('span', { class: 'muted small' }, String(row.hint.score)) : null)
        : el('span', { class: 'muted small admd-row-hint' }, row.recs ? 'אין הצעה' : 'אין המלצה');
      const flags = row.hint.flags.length ? el('span', { class: `admd-row-flags${row.hint.flags.some(f => f.steps) ? ' is-down' : ''}`, title: row.hint.flags.map(f => f.text).join(' · ') }, icon('alert', { size: 14 }), String(row.hint.flags.length)) : null;
      return el('div', { class: `admd-row${row.grade ? ' is-graded' : ''}`, role: 'listitem', 'data-id': row.id },
        el('a', { class: 'admd-row-who', href: href('/admissions/grade', { filter: state.filter === 'ungraded' ? null : state.filter, yeshiva: state.yeshiva || null, a: row.id }),
          onclick: e => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; e.preventDefault(); e.stopPropagation(); state.mode = 'one'; state.id = row.id; savePref('admGradeMode', 'one'); syncUrl(); draw(); } },
        el('span', { class: 'admd-row-name' }, applicantName(row)), el('span', { class: 'admd-row-sub' }, [`מס׳ ${row.no}`, row.yeshiva].filter(Boolean).join(' · '))),
        el('span', { class: 'admd-row-strip' }, ratingStrip(row.ratings, { mini: true }), flags),
        hint, sel, message ? el('p', { class: 'field-error admd-row-error', role: 'alert' }, message) : null);
    };
    const fill = () => {
      const words = state.q.trim().split(/\s+/).filter(Boolean);
      let shown = rows.filter(r => { const hay = `${applicantName(r)} ${r.nickname ?? ''} ${r.yeshiva ?? ''} ${r.no}`; return words.every(w => hay.includes(w)); });
      if (sorters[state.sort]) shown = [...shown].sort(sorters[state.sort]);
      count.textContent = words.length ? `מוצגים ${shown.length} מתוך ${rows.length}` : `${rows.length} מועמדים`;
      list.replaceChildren(...(shown.length ? shown.map(r => rowNode(r)) : [el('p', { class: 'muted admd-rows-none' }, rows.length ? 'אין מועמד שמתאים לחיפוש.' : 'אין מועמדים להצגה בסינון הזה.')]));
    };
    const search = input({ type: 'search', value: state.q, placeholder: 'חיפוש לפי שם, ישיבה או מספר', 'aria-label': 'חיפוש בטבלה',
      oninput: e => { state.q = e.target.value; syncUrl(); fill(); } });
    const sort = select(SORTS, { value: state.sort, 'aria-label': 'מיון', onchange: e => { state.sort = e.target.value; syncUrl(); fill(); } });
    redrawRow = (row, message = '') => { const old = list.querySelector(`[data-id="${CSS.escape(row.id)}"]`); if (old) old.replaceWith(rowNode(row, message)); };
    acceptHint = () => {};
    pickKey = () => {};
    fill();
    body.replaceChildren(el('section', { class: 'card admd-table' }, el('div', { class: 'card-body' },
      el('div', { class: 'toolbar admd-table-tools' }, el('div', { class: 'search' }, icon('search'), search), sort, count),
      el('div', { class: 'admd-rows-head', 'aria-hidden': 'true' }, el('span', {}, 'מועמד'), el('span', {}, 'ההערכות בהמלצה'), el('span', {}, 'הצעה'), el('span', {}, 'דרגה')),
      list)));
  }

  function draw() {
    drawBar();
    if (state.mode === 'table') drawTable(); else drawOne();
  }

  // ===== הגדרות ההצעה (מנהל) =====
  async function openHintSettings() {
    let s;
    try { s = await api('GET', '/api/admissions/grade/settings'); } catch (error) { toast(error.message, { kind: 'error' }); return; }
    setParams({ hint: 1 });
    const h = s.hint;
    const err = el('p', { class: 'field-error', role: 'alert' });
    const num = (value, attrs = {}) => input({ type: 'number', inputmode: 'decimal', value: String(value), class: 'input admd-num', ...attrs });
    const weights = s.rows.map(r => [r, num(h.weights[r.id] ?? h.otherWeight, { min: 0, max: 10, step: 0.5, 'aria-label': `משקל: ${r.label}` })]);
    const scale = s.scale.length >= 2 ? s.scale : ['הגבוה ביותר', '', '', '', '', 'הנמוך ביותר'];
    const pts = scale.length === h.points.length ? h.points : scale.map((_, i) => Math.round(100 * (1 - i / (scale.length - 1))));
    const points = scale.map((label, i) => [label, num(pts[i], { min: 0, max: 100, 'aria-label': `נקודות: ${label || i + 1}` })]);
    const thresholds = GRADES.slice(0, 8).map((g, i) => [g, num(h.thresholds[i], { min: 0, max: 100, 'aria-label': `הציון הקטן ביותר לדרגה ${g}` })]);
    const drops = [['0', 'לידיעה בלבד'], ['1', 'מוריד דרגה אחת'], ['2', 'מוריד שתי דרגות'], ['3', 'מוריד שלוש דרגות']];
    const flags = s.flags.map(f => [f, select(drops, { value: String(h.flags[f.key] ?? 0), 'aria-label': f.label })]);
    const maxDrop = select([['0', 'בלי הורדה'], ['1', 'דרגה אחת'], ['2', 'שתי דרגות'], ['3', 'שלוש דרגות'], ['4', 'ארבע דרגות']], { value: String(h.maxDrop), 'aria-label': 'כמה דרגות לכל היותר' });
    const listId = `admd-y-${Date.now()}`;
    const yeshivot = el('div', { class: 'admd-cal-list' });
    const shifts = [['2', 'שתי דרגות למעלה'], ['1', 'דרגה אחת למעלה'], ['0', 'בלי שינוי דרגה'], ['-1', 'דרגה אחת למטה'], ['-2', 'שתי דרגות למטה']];
    const addYeshiva = (name = '', c = { shift: 1, add: 0 }) => {
      const row = el('div', { class: 'admd-cal-row' },
        input({ value: name, list: listId, placeholder: 'שם הישיבה', 'aria-label': 'שם הישיבה', 'data-k': 'name' }),
        select(shifts, { value: String(c.shift ?? 0), 'aria-label': 'שינוי בדרגה', 'data-k': 'shift' }),
        el('label', { class: 'admd-cal-add' }, 'תוספת לציון', num(c.add ?? 0, { min: -30, max: 30, 'data-k': 'add' })),
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'הסרת הישיבה מהכיול', onclick: () => row.remove() }, icon('trash', { size: 18 })));
      yeshivot.append(row);
    };
    for (const [name, c] of Object.entries(h.perYeshiva ?? {})) addYeshiva(name, c);
    const collect = () => ({
      weights: Object.fromEntries(weights.map(([r, i]) => [r.id, i.value])), points: points.map(([, i]) => i.value), thresholds: thresholds.map(([, i]) => i.value),
      flags: Object.fromEntries(flags.map(([f, i]) => [f.key, i.value])), maxDrop: maxDrop.value,
      perYeshiva: Object.fromEntries([...yeshivot.children].map(r => [r.querySelector('[data-k=name]').value.trim(), { shift: r.querySelector('[data-k=shift]').value, add: r.querySelector('[data-k=add]').value }]).filter(([n]) => n)),
    });
    const save = async body => {
      err.textContent = '';
      try {
        const r = await api('POST', '/api/admissions/grade/settings', body);
        d.close();
        toast(r.changed ? `נשמר. ההצעה התעדכנה אצל ${r.changed} מועמדים.` : 'נשמר');
        await refresh();
      } catch (error) { err.textContent = error.message; }
    };
    const grid = (pairs, label) => el('div', { class: 'admd-set-grid' }, pairs.map(([x, control]) => el('label', { class: 'admd-set-cell' }, el('span', {}, label(x)), control)));
    const section = (title, text, ...content) => el('fieldset', { class: 'form-section' }, el('legend', {}, title), text ? el('p', { class: 'muted small' }, text) : null, content);
    const d = dialog({ title: 'איך מחושבת ההצעה', size: 'lg', onClose: () => setParams({ hint: null }),
      body: el('div', { class: 'admd-settings' },
        el('p', { class: 'muted' }, 'ההצעה היא רק נקודת פתיחה למדרג. היא מחושבת מטבלת ההערכות שבהמלצה, ויורדת כשיש דגלים בשאלון או בהמלצה. כל שינוי כאן מחשב מחדש את ההצעות של המחזור הנוכחי.'),
        section('משקל לכל שורה בטבלת ההערכות', '0 = השורה מוצגת למדרג ואינה נספרת בציון. השנה נספרו רק חמש שורות הלימוד.',
          weights.length ? grid(weights, r => r.label) : el('p', { class: 'muted' }, 'בטופס ההמלצה שפורסם אין טבלת הערכות.')),
        section('נקודות לכל מקום בסולם', 'מהגבוה לנמוך, מתוך 100. הציון של המלצה הוא הממוצע המשוקלל של השורות.', grid(points, x => x || '·')),
        section('הציון הקטן ביותר לכל דרגה', 'מי שציונו נמוך מהסף של ג מקבל ג-.', grid(thresholds, g => g)),
        section('דגלים', 'כל דגל מוצג למדרג עם ההסבר. אפשר לקבוע שהוא גם מוריד את ההצעה.', el('div', { class: 'admd-flag-set' }, flags.map(([f, control]) => el('label', { class: 'admd-flag-row' }, el('span', {}, f.label), control)),
          el('label', { class: 'admd-flag-row' }, el('span', {}, 'כל הדגלים יחד מורידים לכל היותר'), maxDrop))),
        section('כיול לישיבה', 'לישיבה שהממליץ שלה מחמיר (או מקל) יותר מהאחרים. הכיול מוצג למדרג בהסבר של ההצעה.',
          yeshivot, el('datalist', { id: listId }, s.yeshivot.map(y => el('option', { value: y.name }))), button('הוספת ישיבה', () => addYeshiva(), { size: 'sm', iconName: 'plus' })),
        err),
      actions: [
        button('שמירה', () => save({ hint: collect() }), { variant: 'primary', iconName: 'check' }),
        button('חזרה לברירת המחדל', () => save({ reset: true }), { variant: 'quiet' }),
        button('ביטול', () => d.close(), { variant: 'quiet' }),
      ] });
  }

  // ===== מקשים =====
  const onKey = e => {
    if (!host.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (state.mode !== 'one' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t?.closest?.('input, textarea, select, [contenteditable], [role=tab]')) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); pickKey(e.key === '0' ? 9 : Number(e.key) - 1); }     // 0 = ד, הדרגה העשירית
    else if (e.key === 'ArrowLeft') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && !t?.closest?.('button, a, summary')) { e.preventDefault(); acceptHint(); }
  };
  document.addEventListener('keydown', onKey);

  screen = { host, async apply(p) {
    const before = { ...state };
    read(p);
    if (`${state.filter}|${state.yeshiva}` !== loaded) await refresh({ keepId: true });
    else if (before.mode !== state.mode || before.id !== state.id || before.q !== state.q || before.sort !== state.sort) draw();
    if (p.get('hint') === '1' && !document.querySelector('dialog[open]') && data?.canManage) openHintSettings();
  } };

  read(params);
  body.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'card-body' }, skeleton(6))));
  try { await loadQueue(); } catch (error) { body.replaceChildren(errorState(error, () => refresh())); return; }
  draw();
  syncUrl();
  if (params.get('hint') === '1' && data.canManage) openHintSettings();
}

/** אותו מסך עם כתובת אחרת (אחורה / קדימה): מתעדכן במקום */
export async function update({ params }) {
  if (!screen?.host.isConnected) return false;
  await screen.apply(params);
  return true;
}
