// מיון ושינוי רוחב בכל טבלת נתונים במערכת, בלי שכל מסך יצטרך לבנות את זה בעצמו.
// - לחיצה על כותרת של עמודה ממיינת לפיה; לחיצה שנייה הופכת את הכיוון; שלישית מחזירה לסדר המקורי.
// - גרירה של קצה הכותרת משנה את רוחב העמודה (גם במגע בטלפון). לחיצה כפולה על הקצה: חזרה לרוחב הרגיל.
// - המיון והרוחב נשמרים לכל משתמש ולכל טבלה, וחוזרים גם כשהמסך מצויר מחדש (נתונים מעודכנים, סינון).
// - סדר העמודות והסתרה: גרירה של כותרת אל כותרת אחרת, או כפתור העמודות בסוף שורת הכותרות (נשמר לכל משתמש ולכל טבלה).
// טבלה שמנהלת את עצמה (טבלת הנוכחות) או שאין טעם למיין אותה מסומנת data-plain.
// טבלה עם data-own-cols בוחרת עמודות בעצמה: כפתור העמודות וגרירת כותרת שולחים אירוע (table-columns / table-column-move) למסך.
// ערך המיון של תא: data-sort אם יש (למשל תאריך ISO), אחרת datetime של <time>, אחרת הטקסט. מספרים ואחוזים ממוינים כמספרים.
import { loadPref, savePref, dialog, button, el, icon } from './ui.mjs';

const keyOf = table => {
  const heads = [...table.tHead?.rows[0]?.cells ?? []].map(th => th.textContent.trim()).join('|');
  let h = 0;
  for (const ch of `${location.pathname.split('/')[1] ?? ''}|${heads}`) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return `t${(h >>> 0).toString(36)}`;
};

const NUM = /^[-+]?\d[\d,]*(\.\d+)?\s*(%|׳|דק׳|דקות)?$/;
function sortValue(cell) {
  if (!cell) return '';
  if (cell.dataset.sort != null) return cell.dataset.sort;
  const t = cell.querySelector('[data-sort]');
  if (t) return t.dataset.sort;
  const time = cell.querySelector('time[datetime]');
  if (time) return time.getAttribute('datetime');
  return cell.textContent.trim();
}
function compare(a, b) {
  if (a === b) return 0;
  if (a === '' || a === '—') return 1;                 // ריק תמיד בסוף
  if (b === '' || b === '—') return -1;
  if (NUM.test(a) && NUM.test(b)) return parseFloat(a.replace(/,/g, '')) - parseFloat(b.replace(/,/g, ''));
  return a.localeCompare(b, 'he', { numeric: true });
}

function sortable(table, count) {
  const body = table.tBodies[0];
  if (!body || body.rows.length < 2) return false;
  for (const row of body.rows) {
    if (row.cells.length !== count) return false;
    for (const c of row.cells) if (c.rowSpan > 1 || c.colSpan > 1) return false;
  }
  return true;
}

function applySort(table, col, dir) {
  const body = table.tBodies[0];
  if (!body) return;
  const rows = [...body.rows];
  if (!table._origin) table._origin = rows.slice();
  const ordered = col == null ? table._origin.filter(r => r.parentNode === body) : rows
    .map((r, i) => ({ r, i, v: sortValue(r.cells[col]) }))
    .sort((x, y) => (compare(x.v, y.v) * (dir === 'desc' ? -1 : 1)) || x.i - y.i)
    .map(x => x.r);
  // ריק בסוף גם במיון יורד
  if (col != null && dir === 'desc') ordered.sort((x, y) => (sortValue(x.cells[col]) === '' ? 1 : 0) - (sortValue(y.cells[col]) === '' ? 1 : 0));
  body.append(...ordered);
  const heads = table.tHead.rows[0].cells;
  for (let i = 0; i < heads.length; i++) {
    heads[i].querySelector(':scope > .sort-arrow')?.remove();
    if (i === col) { heads[i].setAttribute('aria-sort', dir === 'desc' ? 'descending' : 'ascending'); heads[i].append(Object.assign(document.createElement('span'), { className: 'sort-arrow', textContent: dir === 'desc' ? '▼' : '▲', ariaHidden: 'true' })); }
    else if (heads[i].dataset.sortable) heads[i].removeAttribute('aria-sort');
  }
}

function applyWidths(table, widths) {
  const heads = [...table.tHead.rows[0].cells];
  // cols-sized: the user set the widths, so a cell never shows text beyond its column (app.css cuts it with an ellipsis)
  table.classList.toggle('cols-sized', !!widths && widths.length === heads.length);
  if (!widths || widths.length !== heads.length) { table.style.tableLayout = ''; table.style.width = ''; table.style.minWidth = ''; for (const th of heads) { th.style.width = ''; th.style.minWidth = ''; th.style.maxWidth = ''; } return; }
  table.style.tableLayout = 'fixed';
  const total = widths.reduce((a, b) => a + b, 0);
  table.style.width = `${total}px`; table.style.minWidth = `${total}px`;
  heads.forEach((th, i) => { th.style.width = `${widths[i]}px`; th.style.minWidth = ''; th.style.maxWidth = ''; });
}

const labelOf = th => [...th.childNodes].filter(n => !(n.nodeType === 1 && n.matches('.col-resize, .sort-arrow, .th-cols-btn'))).map(n => n.textContent).join('').trim();

/** סדר העמודות והעמודות המוסתרות שנשמרו לטבלה (לפי שם הכותרת, כדי שיחזיק גם כשהמסך מצייר את הטבלה מחדש) */
function applyCols(table, key) {
  if (table.dataset.ownCols != null) return;           // the screen manages its own columns (e.g. the students database)
  const pref = (loadPref('tableCols', {}) ?? {})[key];
  if (!pref) return;
  const n = table.tHead.rows[0].cells.length;
  const labels = [...table.tHead.rows[0].cells].map(labelOf);
  const order = Array.isArray(pref.order) ? pref.order : [];
  const perm = [...order.map(l => labels.indexOf(l)).filter(i => i >= 0), ...labels.map((l, i) => i).filter(i => !order.includes(labels[i]))];
  if (perm.length === n && perm.some((v, i) => v !== i)) {
    for (const row of table.rows) { if (row.cells.length !== n) continue; const cells = [...row.cells]; for (const i of perm) row.append(cells[i]); }
  }
  const hidden = new Set(pref.hidden ?? []);
  const now = [...table.tHead.rows[0].cells].map(labelOf);
  for (const row of table.rows) { if (row.cells.length !== n) continue; [...row.cells].forEach((c, i) => { c.hidden = hidden.has(now[i]) && !!now[i]; }); }
}

function saveCols(key, order, hidden) {
  const all = { ...(loadPref('tableCols', {}) ?? {}) };
  if (order) all[key] = { order, hidden }; else delete all[key];
  savePref('tableCols', all);
  // המיון והרוחב נשמרו לפי מיקום העמודות, ולכן מתאפסים כשהסדר משתנה
  const sorts = { ...(loadPref('tableSort', {}) ?? {}) }; delete sorts[key]; savePref('tableSort', sorts);
  const widths = { ...(loadPref('tableWidths', {}) ?? {}) }; delete widths[key]; savePref('tableWidths', widths);
}

/** חלונית העמודות של טבלה: הצגה / הסתרה וסדר */
function openCols(table, key) {
  const heads = [...table.tHead.rows[0].cells];
  let list = heads.map(th => ({ label: labelOf(th), hidden: th.hidden })).filter(c => c.label);
  const host = el('ul', { class: 'col-chooser', role: 'list' });
  const apply = () => {
    saveCols(key, list.map(c => c.label), list.filter(c => c.hidden).map(c => c.label));
    for (const row of table.rows) for (const c of row.cells) c.hidden = false;
    applyCols(table, key);
    applyWidths(table, null);
  };
  const draw = () => host.replaceChildren(...list.map((c, i) => el('li', { class: 'col-chooser-item' },
    el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: !c.hidden, onchange: e => { c.hidden = !e.target.checked; if (list.every(x => x.hidden)) { c.hidden = false; e.target.checked = true; return; } apply(); } }), c.label),
    el('span', { class: 'col-chooser-move' },
      el('button', { type: 'button', class: 'icon-btn flip-v', 'aria-label': `הזזת ${c.label} למעלה`, disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); apply(); } }, icon('chevronDown', { size: 16 })),
      el('button', { type: 'button', class: 'icon-btn', 'aria-label': `הזזת ${c.label} למטה`, disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); apply(); } }, icon('chevronDown', { size: 16 }))))));
  draw();
  const d = dialog({ title: 'עמודות בטבלה', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, 'סימון = מוצגת. אפשר גם לגרור כותרת בטבלה אל מקום אחר.'), host),
    actions: [button('חזרה לברירת המחדל', () => { saveCols(key, null); location.reload(); }, { variant: 'quiet', iconName: 'undo' }), button('סגירה', () => d.close(), { variant: 'primary' })] });
}

export function enhanceTable(table) {
  if (table.dataset.enhanced || table.dataset.plain != null || table.classList.contains('att')) return;
  const headRow = table.tHead?.rows[0];
  if (!headRow || table.tHead.rows.length !== 1) return;
  table.dataset.enhanced = '1';
  const key = keyOf(table);
  applyCols(table, key);
  const heads = [...headRow.cells];
  const canSort = sortable(table, heads.length);
  const sorts = loadPref('tableSort', {}) ?? {};
  const widthsAll = loadPref('tableWidths', {}) ?? {};

  heads.forEach((th, i) => {
    const interactive = th.querySelector('input, button, select, a');
    const label = th.textContent.trim();
    if (canSort && label && !interactive) {
      th.dataset.sortable = '1';
      th.tabIndex = 0;
      th.title = th.title || 'לחיצה: מיון לפי העמודה. לחיצה נוספת: מיון הפוך';
      const go = () => {
        const cur = (loadPref('tableSort', {}) ?? {})[key];
        let next;
        if (!cur || cur.col !== i) next = { col: i, dir: 'asc' };
        else if (cur.dir === 'asc') next = { col: i, dir: 'desc' };
        else next = null;
        applySort(table, next?.col ?? null, next?.dir);
        const all = { ...(loadPref('tableSort', {}) ?? {}) };
        if (next) all[key] = next; else delete all[key];
        savePref('tableSort', all);
      };
      th.addEventListener('click', e => { if (!e.target.closest('.col-resize')) go(); });
      th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    }
    // שינוי רוחב: לכל עמודה חוץ מעמודת הבחירה
    if (th.classList.contains('check-col')) return;
    const grip = document.createElement('span');
    grip.className = 'col-resize'; grip.ariaHidden = 'true'; grip.title = 'גרירה: שינוי רוחב העמודה. לחיצה כפולה: חזרה לרוחב הרגיל';
    grip.addEventListener('click', e => e.stopPropagation());
    grip.addEventListener('dblclick', e => {
      e.stopPropagation();
      const all = { ...(loadPref('tableWidths', {}) ?? {}) }; delete all[key]; savePref('tableWidths', all);
      applyWidths(table, null);
    });
    grip.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      grip.setPointerCapture(e.pointerId);
      const widths = heads.map(h => Math.round(h.getBoundingClientRect().width));
      const rtl = getComputedStyle(table).direction === 'rtl';
      const startX = e.clientX, start = widths[i];
      let raf = 0;
      const move = ev => {
        widths[i] = Math.max(40, Math.min(900, Math.round(start + (rtl ? startX - ev.clientX : ev.clientX - startX))));
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; applyWidths(table, widths); });
      };
      const up = () => {
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
        savePref('tableWidths', { ...(loadPref('tableWidths', {}) ?? {}), [key]: widths });
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    th.append(grip);
  });

  heads.forEach(th => {
    if (!labelOf(th) || th.classList.contains('check-col')) return;
    th.draggable = true;
    th.addEventListener('dragstart', e => { if (e.target.closest?.('.col-resize')) { e.preventDefault(); return; } e.dataTransfer.setData('text/plain', `tcol:${labelOf(th)}`); th.classList.add('dragging'); });
    th.addEventListener('dragend', () => th.classList.remove('dragging'));
    th.addEventListener('dragover', e => { e.preventDefault(); th.classList.add('drop-target'); });
    th.addEventListener('dragleave', () => th.classList.remove('drop-target'));
    th.addEventListener('drop', e => {
      e.preventDefault(); th.classList.remove('drop-target');
      const src = (e.dataTransfer.getData('text/plain') || '').replace(/^tcol:/, '');
      const labels = [...headRow.cells].map(labelOf);
      const from = labels.indexOf(src), to = labels.indexOf(labelOf(th));
      if (from < 0 || to < 0 || from === to) return;
      if (table.dataset.ownCols != null) { table.dispatchEvent(new CustomEvent('table-column-move', { detail: { from: src, to: labelOf(th) } })); return; }
      const order = labels.slice(); order.splice(from, 1); order.splice(order.indexOf(labelOf(th)) + (from < to ? 1 : 0), 0, src);
      const hidden = [...headRow.cells].filter(c => c.hidden).map(labelOf);
      saveCols(key, order.filter(Boolean), hidden);
      applyCols(table, key);
      applyWidths(table, null);
    });
  });
  if (heads.length > 2) {
    const last = heads.at(-1);
    last.append(el('button', { type: 'button', class: 'th-cols-btn', title: 'עמודות: הצגה, הסתרה וסדר', 'aria-label': 'בחירת עמודות', onclick: e => { e.stopPropagation(); if (table.dataset.ownCols != null) table.dispatchEvent(new CustomEvent('table-columns')); else openCols(table, key); } }, icon('layout', { size: 14 })));
  }

  if (widthsAll[key]) applyWidths(table, widthsAll[key]);
  const saved = sorts[key];
  if (canSort && saved && saved.col < heads.length && heads[saved.col]?.dataset.sortable) applySort(table, saved.col, saved.dir);
}

/** מפעיל את השיפור על כל טבלה שנכנסת לדף (מסכים, חלוניות), גם כשמסך מצייר את הטבלה מחדש */
export function watchTables(root = document.body) {
  const scan = node => { if (node.nodeType !== 1) return; if (node.matches?.('table.data')) enhanceTable(node); for (const t of node.querySelectorAll?.('table.data') ?? []) enhanceTable(t); };
  scan(root);
  new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes) scan(n); }).observe(root, { childList: true, subtree: true });
}

/** מסך שמשנה את המיון בעצמו (למשל בחירה מרשימת "מיון"): מוחק את המיון שנשמר מכותרת, כדי שלא יתנגשו */
export function clearTableSort(table) {
  if (!table) return;
  const all = { ...(loadPref('tableSort', {}) ?? {}) }; delete all[keyOf(table)]; savePref('tableSort', all);
}
