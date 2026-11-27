// רשימות מעקב בכל המערכת: עזרים שכל מסך משתמש בהם בשורה אחת, בלי import (כמו public/personal.mjs):
//   ctx.trackBadge?.(studentId)            סימן קטן (עין) ליד שם של תלמיד שבמעקב. ריק כשהוא לא בשום רשימה.
//   ctx.trackButton?.(studentId, name)     כפתור "למעקב" (כרטיס התלמיד)
//   ctx.openTracking?.(ids, { names })     חלונית "למעקב": סימון ברשימות, רשימה חדשה, והוספת תלמידים נוספים
//   ctx.trackingSelection?.(ids)           כפתור "מעקב" לבחירה מרובה (מסד התלמידים): "הוספה לרשימת מעקב" / "רשימת מעקב חדשה"
//   ctx.trackingTile?.(w)                  משבצת בלוח הבקרה האישי
import { el, api, load, icon, button, input, select, field, dialog, toast, card, emptyState, menuButton } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { go, href } from './nav.mjs';
import { COLORS } from './tracking-shared.mjs';

let marks = null;               // { marks: { studentId: [listId] }, lists: { id: { title, color, owner, mine } } }
let loading = null;
const on = () => ctx.can('students.view_full') && ctx.feature('tracking');

/** טעינה (או רענון) של "מי באיזו רשימה", ועדכון כל הסימנים שבמסך */
export async function refreshMarks({ fresh = true } = {}) {
  if (!on()) return;
  loading = load('/api/tracking/marks', { fresh, onFresh: data => { marks = data; fillAll(); } }).then(data => { marks = data; fillAll(); return data; }).catch(() => null).finally(() => { loading = null; });
  return loading;
}

function fill(node) {
  const id = node.dataset.trk;
  const lists = (marks?.marks?.[id] ?? []).map(lid => ({ id: lid, ...(marks.lists[lid] ?? {}) })).filter(l => l.title);
  node.hidden = !lists.length;
  if (!lists.length) { node.replaceChildren(); return; }
  const mine = lists.filter(l => l.mine);
  const color = (mine[0] ?? lists[0]).color ?? COLORS[0];
  node.style.setProperty('--trk', mine.length ? color : '#7a837b');
  const label = `במעקב: ${lists.map(l => `${l.title}${l.mine ? '' : l.owner ? ` (${l.owner})` : ''}`).join(', ')}`;
  node.title = label;
  node.setAttribute('aria-label', label);
  node.replaceChildren(...[icon('eye', { size: 13 }), lists.length > 1 ? el('span', {}, String(lists.length)) : null].filter(Boolean));
}
function fillAll() { for (const n of document.querySelectorAll('[data-trk]')) fill(n); }

function badge(id) {
  if (!on() || !id) return null;
  const node = el('span', { class: 'trk-badge', 'data-trk': id, role: 'img', hidden: true });
  if (marks) fill(node); else if (!loading) refreshMarks({ fresh: false });
  return node;
}

let studentsPromise = null;
const allStudents = () => (studentsPromise ??= load('/api/students').then(r => r.students).catch(error => { studentsPromise = null; throw error; }));

/** חלונית "רשימת מעקב חדשה": שם, הערה, ולמנהל: בשביל איזה משגיח. מחזירה את המזהה החדש (או null). */
export async function newListDialog(ids = [], { onSaved = null } = {}) {
  let staff = null, canAll = false;
  try { const r = await load('/api/tracking'); canAll = r.canManageAll; staff = r.staff; } catch { /* בלי בחירת משגיח */ }
  const title = input({ maxlength: 120, placeholder: 'למשל: נוכחות חלשה בחסידות בוקר', 'aria-label': 'שם הרשימה' });
  const note = input({ maxlength: 300, placeholder: 'למה במעקב (לא חובה, מופיע ליד כל תלמיד)', 'aria-label': 'למה במעקב' });
  const owner = canAll && staff?.length ? select(staff.map(u => [u.id, u.id === ctx.me.id ? `${u.name} (אני)` : u.name]), { value: ctx.me.id, 'aria-label': 'של מי הרשימה' }) : null;
  const err = el('p', { class: 'field-error', role: 'alert' });
  return new Promise(resolve => {
    let done = false;
    const d = dialog({ title: ids.length ? `רשימת מעקב חדשה (${ids.length} תלמידים)` : 'רשימת מעקב חדשה', size: 'sm', body: el('div', { class: 'trk-form' },
      field('שם הרשימה', title, { required: true }), field('למה במעקב', note), owner ? field('של מי הרשימה', owner, { hint: 'מנהל יכול ליצור רשימה בשביל משגיח. ההתראות יגיעו אליו.' }) : null, err),
    actions: [button('יצירה', async () => {
      err.textContent = '';
      if (!title.value.trim()) { err.textContent = 'צריך לתת שם לרשימה.'; title.focus(); return; }
      try {
        const r = await api('POST', '/api/tracking/save', { title: title.value, studentIds: ids, memberNote: note.value || undefined, ownerId: owner?.value || undefined });
        done = true; d.close();
        toast(`הרשימה "${title.value.trim()}" נוצרה${r.added ? ` עם ${r.added} תלמידים` : ''}`, { action: { label: 'פתיחה', onClick: () => go(`/tracking/${r.id}`) } });
        refreshMarks();
        onSaved?.(r.id);
        resolve(r.id);
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'plus' }), button('ביטול', () => d.close(), { variant: 'quiet' })],
    onClose: () => { if (!done) resolve(null); } });
    title.focus();
  });
}

/**
 * חלונית "למעקב": באילו רשימות התלמידים שנבחרו (סימון והסרה), רשימה חדשה, והוספת תלמידים נוספים (נפתחה לתלמיד אחד, ואפשר להוסיף עוד).
 * @param {string[]} ids
 * @param {{ names?: Record<string,string>, onSaved?: Function }} [opts]
 */
export async function openTrackDialog(ids = [], { names = {}, onSaved = null } = {}) {
  const chosen = new Set(ids);
  let lists = [];
  const want = new Map();                     // listId -> true (כולם בפנים) / false (אף אחד)
  const host = el('div', { class: 'trk-pick', role: 'group', 'aria-label': 'רשימות המעקב' });
  const chosenHost = el('div', { class: 'chosen trk-chosen', 'aria-live': 'polite' });
  const note = input({ maxlength: 300, placeholder: 'למה במעקב (לא חובה)', 'aria-label': 'למה במעקב' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const nameOf = id => names[id] ?? studentName.get(id) ?? id;
  const studentName = new Map();
  allStudents().then(all => { for (const s of all) studentName.set(s.id, s.name); drawChosen(); }).catch(() => {});

  const loadLists = async () => {
    const r = await api('GET', `/api/tracking/pick?ids=${encodeURIComponent([...chosen].join(','))}`);
    lists = r.lists;
  };
  const stateOf = l => (want.has(l.id) ? (want.get(l.id) ? 'all' : 'none') : l.has === 0 ? 'none' : l.has >= chosen.size ? 'all' : 'some');
  function drawChosen() {
    chosenHost.replaceChildren(...[...[...chosen].slice(0, 30).map(id => el('span', { class: 'pill' }, nameOf(id),
      chosen.size > 1 ? el('button', { type: 'button', class: 'pill-x', 'aria-label': `הסרה מהבחירה: ${nameOf(id)}`, onclick: async () => { chosen.delete(id); await refresh(); } }, icon('x', { size: 14 })) : null)),
    chosen.size > 30 ? el('span', { class: 'muted' }, `ועוד ${chosen.size - 30}`) : null,
    button('עוד תלמידים', addMore, { variant: 'quiet', size: 'sm', iconName: 'plus' })].filter(Boolean));
  }
  function drawLists() {
    host.replaceChildren(...(lists.length ? [
      el('div', { class: 'selection-bar' }, el('span', { class: 'selection-count' }, `${lists.length} רשימות`),
        button('סמן הכל', () => { for (const l of lists) want.set(l.id, true); drawLists(); }, { variant: 'quiet', size: 'sm' }),
        button('נקה', () => { for (const l of lists) want.set(l.id, false); drawLists(); }, { variant: 'quiet', size: 'sm' })),
      el('ul', { class: 'trk-pick-list' }, lists.map(l => {
        const st = stateOf(l);
        // סימון בודד לא מצייר את הרשימה מחדש (כדי שהגלילה בתוכה לא תקפוץ)
        const count = el('small', { class: 'muted trk-pick-count' }, st === 'some' ? `${l.has} מתוך ${chosen.size} כבר בפנים` : `${l.count} תלמידים`);
        const box = el('input', { type: 'checkbox', checked: st === 'all', onchange: e => { want.set(l.id, e.target.checked); count.textContent = `${l.count} תלמידים`; } });
        box.indeterminate = st === 'some';
        return el('li', {}, el('label', { class: 'check trk-pick-row' }, box, el('span', { class: 'trk-dot', style: { '--trk': l.color } }),
          el('span', { class: 'trk-pick-title' }, l.title, l.mine ? null : el('small', { class: 'muted' }, ` · ${l.ownerName ?? ''}`)), count));
      }))] : [el('p', { class: 'muted', style: { margin: 0 } }, 'עוד אין לך רשימות מעקב. אפשר ליצור עכשיו את הראשונה.')]));
  }
  const refresh = async () => { await loadLists().catch(e => { err.textContent = e.message; }); drawChosen(); drawLists(); };
  async function addMore() {
    const all = await allStudents().catch(() => []);
    const pick = new Set();
    const { studentPicker } = await import('./screens/picker.mjs');
    const d2 = dialog({ title: 'הוספת תלמידים לבחירה', size: 'lg', body: studentPicker({ all: all.filter(s => !chosen.has(s.id)), chosen: pick }), actions: [
      button('הוספה', async () => { for (const id of pick) chosen.add(id); d2.close(); await refresh(); }, { variant: 'primary' }), button('ביטול', () => d2.close(), { variant: 'quiet' })] });
  }

  const newTitle = input({ maxlength: 120, placeholder: 'שם לרשימה חדשה', 'aria-label': 'שם לרשימה חדשה' });
  const createNew = async () => {
    err.textContent = '';
    if (!newTitle.value.trim()) { newTitle.focus(); return; }
    try {
      const r = await api('POST', '/api/tracking/save', { title: newTitle.value, studentIds: [...chosen], memberNote: note.value || undefined });
      toast(`נוצרה הרשימה "${newTitle.value.trim()}"`);
      newTitle.value = '';
      await refresh();
      want.delete(r.id);
      refreshMarks();
      onSaved?.();
    } catch (e) { err.textContent = e.message; }
  };
  newTitle.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); createNew(); } });

  const single = chosen.size === 1 ? nameOf([...chosen][0]) : null;
  const d = dialog({ title: single && single !== [...chosen][0] ? `למעקב: ${single}` : 'למעקב', size: 'md', body: el('div', { class: 'trk-form' },
    chosenHost,
    el('fieldset', { class: 'form-section' }, el('legend', {}, 'ברשימות'), host,
      el('div', { class: 'trk-new' }, newTitle, button('רשימה חדשה', createNew, { iconName: 'plus' }))),
    field('למה במעקב', note, { hint: 'נשמר ליד התלמידים שנוספים עכשיו' }),
    err),
  actions: [
    button('שמירה', async () => {
      err.textContent = '';
      const changes = lists.filter(l => want.has(l.id) && stateOf({ ...l, id: -1 }) !== (want.get(l.id) ? 'all' : 'none'));
      try {
        let added = 0, removed = 0;
        for (const l of changes) {
          const r = await api('POST', '/api/tracking/members', want.get(l.id) ? { id: l.id, add: [...chosen], note: note.value || undefined } : { id: l.id, remove: [...chosen] });
          added += r.added; removed += r.removed;
        }
        d.close();
        toast(!changes.length ? 'לא היה מה לשנות' : [added ? `נוספו ${added}` : null, removed ? `הוסרו ${removed}` : null].filter(Boolean).join(' · ') || 'נשמר');
        refreshMarks();
        onSaved?.();
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'check' }),
    el('a', { class: 'btn btn-quiet', href: '/tracking', onclick: () => d.close() }, icon('eye'), el('span', { class: 'btn-label' }, 'ניהול הרשימות')),
    button('סגירה', () => d.close(), { variant: 'quiet' })] });
  await refresh();
}

/** משבצת "רשימות המעקב שלי" בלוח הבקרה: כל רשימה, כמה תלמידים, ומה היה היום */
function tile(w) {
  const host = el('div', {}, el('p', { class: 'muted', style: { margin: 0 } }, 'טוען…'));
  load('/api/tracking/today', { onFresh: data => draw(data) }).then(draw).catch(e => host.replaceChildren(el('p', { class: 'field-error' }, e.message)));
  function draw(r) {
    host.replaceChildren(r.lists.length ? el('ul', { class: 'trk-tile' }, r.lists.map(l => el('li', {},
      el('a', { href: href(`/tracking/${l.id}`), class: 'trk-tile-row' }, el('span', { class: 'trk-dot', style: { '--trk': l.color } }),
        el('span', { class: 'trk-tile-main' }, el('strong', {}, l.title), el('small', { class: 'muted' }, `${l.count} תלמידים`)),
        el('span', { class: 'trk-tile-stats' }, !l.held ? el('span', { class: 'muted small' }, 'היום עוד אין רישום')
          : [l.absent ? el('span', { class: 'pill pill-absent' }, `${l.absent} לא נכחו`) : null, l.partial ? el('span', { class: 'pill pill-late' }, `${l.partial} חלקית`) : null,
            el('span', { class: 'pill pill-present' }, `${l.full} בכל הסדרים`)])))))
      : emptyState('eye', 'אין עדיין רשימות מעקב', 'מסמנים תלמידים "למעקב" מהכרטיס שלהם, מתפריט השם, או מבחירה במסד התלמידים.'));
  }
  return card(w.title ?? 'רשימות המעקב שלי', host, { actions: [el('a', { class: 'btn btn-quiet btn-sm', href: href('/tracking') }, 'לכל הרשימות')] });
}

export function startTracking() {
  if (!ctx.can('students.view_full')) return;
  if (!document.getElementById('tracking-css')) document.head.append(el('link', { id: 'tracking-css', rel: 'stylesheet', href: '/tracking.css' }));
  ctx.trackBadge = id => badge(id);
  ctx.trackButton = (id, name, opts = {}) => (on() ? button('למעקב', () => openTrackDialog([id], { names: { [id]: name } }), { iconName: 'eye', variant: 'secondary', title: 'הוספה לרשימת מעקב, או הסרה ממנה', ...opts }) : null);
  ctx.openTracking = (ids, opts) => openTrackDialog(ids, opts);
  ctx.trackingSelection = ids => (on() && ids.length ? menuButton('מעקב', [['הוספה לרשימת מעקב…', () => openTrackDialog(ids), 'eye'], ['רשימת מעקב חדשה מהנבחרים…', () => newListDialog(ids), 'plus']], { iconName: 'eye', className: 'btn-sm' }) : null);
  ctx.trackingTile = w => (on() ? tile(w) : null);
  ctx.refreshTracking = () => refreshMarks();
  if (on()) (window.requestIdleCallback ?? (fn => setTimeout(fn, 600)))(() => refreshMarks({ fresh: false }));
}
