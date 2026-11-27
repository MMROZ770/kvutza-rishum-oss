// בחירה של כמה משבצות בטבלת הנוכחות (סבב 10): גרירה בעכבר, Shift+לחיצה (טווח), Ctrl+לחיצה (הוספה או הסרה של משבצת),
// ובטלפון לחיצה ארוכה. כשיש בחירה, לחיצה על משבצת מוסיפה או מסירה אותה (ולא פותחת את חלונית התיקון), ובתחתית המסך
// מופיע סרגל: כמה נבחרו, קביעת רישום לכולן, אישור לבחירה, וביטול הבחירה (גם Esc). בלי בחירה: הכל כמו קודם.
// הטבלה מציירת רק את מה שעל המסך, ולכן הבחירה נשמרת לפי תלמיד + תאריך + סדר, ולא לפי האלמנטים.
import { el, icon, button, dialog, field, input } from './ui.mjs';

const LONG_PRESS_MS = 450;
const coarse = () => matchMedia?.('(pointer: coarse)').matches;

/**
 * @param {{ page: HTMLElement, canSet: boolean, canApprove: boolean,
 *   apply: (status: string, lateMinutes: number|null, cells: object[]) => Promise<void>, approve: (cells: object[]) => void }} options
 */
export function createCellSelection({ page, canSet, canApprove, apply, approve }) {
  const sel = new Map();          // key -> { studentId, name, sederId, date, k }
  let grid = null;                // { wrap, students, slots, selectable(student, k) }
  let anchor = null;              // { studentId, k }
  let rangeMode = false;          // בטלפון: הלחיצה הבאה בוחרת טווח מהמשבצת האחרונה
  let suppressUntil = 0;          // הלחיצה שאחרי גרירה או לחיצה ארוכה לא פותחת את חלונית התיקון
  const bar = el('div', { class: 'cell-selbar', role: 'toolbar', 'aria-label': 'פעולות על המשבצות שנבחרו', hidden: true });
  page.append(bar);

  const keyOf = (studentId, sl) => `${studentId}|${sl.date}|${sl.sederId}`;
  const cells = () => [...sel.values()];
  const cellAt = target => {
    const td = target?.closest?.('td.cell[data-r]');
    if (!td || !grid?.wrap.contains(td)) return null;
    return { td, r: Number(td.dataset.r), k: Number(td.dataset.k) };
  };
  const rowOf = studentId => grid.students.findIndex(s => s.id === studentId);
  function add(r, k) {
    const s = grid.students[r], sl = grid.slots[k];
    if (!s || !sl || !grid.selectable(s, k)) return;
    sel.set(keyOf(s.id, sl), { studentId: s.id, name: s.name, sederId: sl.sederId, date: sl.date, k });
  }
  function toggle(r, k) {
    const s = grid.students[r], sl = grid.slots[k];
    if (!s || !sl) return;
    const key = keyOf(s.id, sl);
    if (sel.has(key)) sel.delete(key); else add(r, k);
    anchor = { studentId: s.id, k };
  }
  function rect(a, b) {
    const ra = rowOf(a.studentId), rb = b.r;
    if (ra < 0) { toggle(b.r, b.k); return; }
    for (let r = Math.min(ra, rb); r <= Math.max(ra, rb); r++) for (let k = Math.min(a.k, b.k); k <= Math.max(a.k, b.k); k++) add(r, k);
  }
  function syncDom() {
    if (!grid) return;
    for (const td of grid.wrap.querySelectorAll('td.cell[data-r]')) {
      const s = grid.students[Number(td.dataset.r)], sl = grid.slots[Number(td.dataset.k)];
      td.classList.toggle('sel', !!(s && sl && sel.has(keyOf(s.id, sl))));
    }
  }
  function changed() { syncDom(); drawBar(); }
  function clear() { sel.clear(); anchor = null; rangeMode = false; changed(); }

  function askMinutes() {
    return new Promise(resolve => {
      let done = false;
      const mins = input({ type: 'number', inputmode: 'numeric', min: 0, max: 600, value: '10', 'aria-label': 'דקות איחור' });
      const ok = () => { const n = Number(mins.value); if (!Number.isInteger(n) || n < 0 || n > 600) { mins.focus(); return; } done = true; d.close(); resolve(n); };
      mins.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
      const d = dialog({ title: `איחור ל־${sel.size} משבצות`, size: 'sm', body: field('כמה דקות איחור', mins), onClose: () => { if (!done) resolve(undefined); },
        actions: [button('קביעה', ok, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
      mins.select();
    });
  }
  const statusBtn = (status, label, iconName) => button(label, async () => {
    const late = status === 'late' ? await askMinutes() : null;
    if (late === undefined) return;
    await apply(status, late, cells());
  }, { size: 'sm', iconName, variant: 'secondary', title: `קביעת "${label}" לכל המשבצות שנבחרו` });

  function drawBar() {
    const n = sel.size;
    bar.hidden = !n;
    if (!n) { bar.replaceChildren(); return; }
    const people = new Set(cells().map(c => c.studentId)).size;
    bar.replaceChildren(...[
      el('span', { class: 'selbar-count', 'aria-live': 'polite' }, el('strong', {}, `נבחרו ${n}`), people > 1 ? el('small', { class: 'muted' }, ` · ${people} תלמידים`) : null),
      canSet ? el('span', { class: 'selbar-group' }, statusBtn('present', 'נוכח', 'check'), statusBtn('late', 'איחור', 'clock'), statusBtn('absent', 'חסר', 'x'), statusBtn('clear', 'ניקוי', 'undo')) : null,
      canApprove ? button('אישור', () => approve(cells()), { size: 'sm', iconName: 'file', title: 'אישור היעדרות לתלמידים שנבחרו, מהמשבצת הראשונה עד האחרונה' }) : null,
      coarse() ? el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(rangeMode), title: 'הלחיצה הבאה בוחרת את כל המשבצות שבין המשבצת האחרונה לבינה',
        onclick: () => { rangeMode = !rangeMode; drawBar(); } }, 'טווח') : null,
      el('button', { type: 'button', class: 'btn btn-quiet btn-sm selbar-cancel', onclick: clear, 'aria-label': 'ביטול הבחירה (Esc)', title: 'ביטול הבחירה (Esc)' }, icon('x', { size: 18 }), el('span', { class: 'btn-label' }, 'ביטול'))].filter(Boolean));
  }

  const onKey = e => {
    if (!bar.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (e.key === 'Escape' && sel.size && !document.querySelector('dialog[open]')) { e.preventDefault(); clear(); }
  };
  document.addEventListener('keydown', onKey);

  /** מחבר את הבחירה לטבלה שצוירה עכשיו (הטבלה נבנית מחדש בכל מיון וסינון) */
  function bind({ wrap, students, slots, selectable }) {
    grid = { wrap, students, slots, selectable };
    // תלמיד שירד מהטבלה (סינון): המשבצות שלו יוצאות מהבחירה, כדי שהמספר יתאים למה שרואים
    const visible = new Set(students.map(s => s.id));
    for (const [key, c] of sel) if (!visible.has(c.studentId)) sel.delete(key);
    drawBar();
    let press = null;
    wrap.addEventListener('pointerdown', e => {
      const c = cellAt(e.target);
      if (!c) return;
      if (e.pointerType === 'mouse') {
        if (e.button !== 0) return;
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          e.preventDefault();
          suppressUntil = Date.now() + 600;
          if (e.shiftKey && anchor) rect(anchor, c); else toggle(c.r, c.k);
          changed();
          return;
        }
        // גרירה: מהמשבצת שנלחצה עד המשבצת שמתחת לעכבר. בלי תזוזה למשבצת אחרת זו לחיצה רגילה.
        e.preventDefault();
        const base = new Map(sel);
        let moved = false;
        const move = ev => {
          const cc = cellAt(document.elementFromPoint(ev.clientX, ev.clientY));
          if (!cc || (!moved && cc.r === c.r && cc.k === c.k)) return;
          moved = true;
          sel.clear(); for (const [k, v] of base) sel.set(k, v);
          const s = grid.students[c.r];
          if (s) rect({ studentId: s.id, k: c.k }, cc);
          changed();
        };
        const up = () => {
          removeEventListener('pointermove', move); removeEventListener('pointerup', up);
          if (moved) { suppressUntil = Date.now() + 600; const s = grid.students[c.r]; if (s) anchor = { studentId: s.id, k: c.k }; }
        };
        addEventListener('pointermove', move); addEventListener('pointerup', up);
        return;
      }
      // מגע: לחיצה ארוכה מתחילה בחירה. תזוזה (גלילה) מבטלת.
      const x0 = e.clientX, y0 = e.clientY;
      press = { timer: setTimeout(() => {
        press = null;
        suppressUntil = Date.now() + 900;
        toggle(c.r, c.k);
        navigator.vibrate?.(12);
        changed();
      }, LONG_PRESS_MS) };
      const stop = ev => {
        if (ev.type === 'pointermove' && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 10) return;
        if (press) { clearTimeout(press.timer); press = null; }
        wrap.removeEventListener('pointermove', stop); wrap.removeEventListener('pointerup', stop); wrap.removeEventListener('pointercancel', stop);
      };
      wrap.addEventListener('pointermove', stop); wrap.addEventListener('pointerup', stop); wrap.addEventListener('pointercancel', stop);
    });
    // נלכד לפני הכפתור של המשבצת: כשיש בחירה, לחיצה מוסיפה או מסירה ולא פותחת את חלונית התיקון
    wrap.addEventListener('click', e => {
      const c = cellAt(e.target);
      if (Date.now() < suppressUntil) { suppressUntil = 0; e.stopPropagation(); e.preventDefault(); return; }
      if (!c || !sel.size) return;
      e.stopPropagation(); e.preventDefault();
      if (rangeMode && anchor) { rect(anchor, c); rangeMode = false; } else toggle(c.r, c.k);
      changed();
    }, true);
    wrap.addEventListener('contextmenu', e => { if (cellAt(e.target) && (press || Date.now() < suppressUntil || coarse())) e.preventDefault(); });
  }

  return { bind, clear, has: (studentId, sl) => sel.has(keyOf(studentId, sl)), get size() { return sel.size; } };
}
