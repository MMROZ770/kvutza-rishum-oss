// סל המחזור (אדמין בלבד): תלמידים, מסמכים, הערות, שורות סטטוס ותמונות שנמחקו.
// משחזרים בלחיצה, או מוחקים לצמיתות (עם אישור מפורש). זו הדרך היחידה במערכת למחוק מידע לצמיתות.
import { el, api, button, input, toast, icon, dialog, emptyState, hebrewDateTime, fileSize, selectionBar, invalidateData } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { href, param, setParams } from '../nav.mjs';
import { studentNoTag } from './student-records.mjs';

/** מחליף את התוכן; רכיב שאינו קיים (null) פשוט לא מוצג */
const fill = (host, ...kids) => host.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false && k !== ''));

const KIND_ICON = { student: 'user', document: 'file', 'portal-document': 'file', note: 'edit', status: 'history', photo: 'image' };

export function render() {
  return screen('סל המחזור', async () => {
    const back = el('a', { href: href('/students'), class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'חזרה למסד התלמידים');
    if (ctx.me.role !== 'admin') return el('div', { class: 'page' }, back, el('div', { class: 'card' }, el('div', { class: 'empty' }, icon('lock', { size: 36 }), el('h3', {}, 'סל המחזור פתוח לאדמין בלבד'),
      el('p', {}, 'מה שנמחק נשמר שם, ואדמין יכול לשחזר אותו.'))));
    const data = await api('GET', '/api/bin');
    const st = { kind: param('kind') ?? '', q: param('q') ?? '', selected: new Set() };
    const host = el('div', {});
    const selHost = el('div', {});
    const count = el('span', { class: 'muted', 'aria-live': 'polite' });

    const filtered = () => {
      const q = st.q.trim().toLowerCase();
      return data.items.filter(i => (!st.kind || i.kind === st.kind) && (!q || [i.studentName, i.studentNo, i.label, i.by].some(v => String(v ?? '').toLowerCase().includes(q))));
    };
    const act = async (ids, purge) => {
      try {
        const r = await api('POST', purge ? '/api/bin/purge' : '/api/bin/restore', { ids, ...(purge ? { confirm: true } : {}) });
        const bad = r.results.filter(x => !x.ok);
        toast(purge ? `${r.done} נמחקו לצמיתות` : `${r.done} שוחזרו`, bad.length ? { kind: 'error' } : {});
        if (bad.length) toast(bad[0].error, { kind: 'error' });
        invalidateData();
        const gone = new Set(r.results.filter(x => x.ok).map(x => x.id));
        // מחיקה לצמיתות של תלמיד מוחקת גם את שאר הפריטים שלו
        const purgedStudents = purge ? new Set(data.items.filter(i => i.kind === 'student' && gone.has(i.id)).map(i => i.studentId)) : new Set();
        data.items = data.items.filter(i => !gone.has(i.id) && !purgedStudents.has(i.studentId));
        for (const id of gone) st.selected.delete(id);
        draw();
      } catch (err) { toast(err.message, { kind: 'error' }); }
    };
    const confirmPurge = ids => {
      const items = data.items.filter(i => ids.includes(i.id));
      const students = items.filter(i => i.kind === 'student').length;
      const word = input({ 'aria-label': 'להקלדת המילה מחיקה', autocomplete: 'off' });
      const go = button('מחיקה לצמיתות', async () => { if (word.value.trim() !== 'מחיקה') { toast('כדי לאשר מקלידים: מחיקה', { kind: 'error' }); word.focus(); return; } d.close(); await act(ids, true); }, { variant: 'danger', iconName: 'trash' });
      const d = dialog({ title: `מחיקה לצמיתות (${items.length})`, size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } },
        el('p', { style: { margin: 0 } }, students ? 'הפרטים האישיים, המסמכים, ההערות והתמונה של התלמיד יימחקו, ואי אפשר יהיה לשחזר אותם. נשארת רק שורה ריקה ביומנים.' : 'הפריטים יימחקו, ואי אפשר יהיה לשחזר אותם.'),
        el('label', { class: 'field' }, el('span', {}, 'כדי לאשר, מקלידים: מחיקה'), word)), actions: [go, button('ביטול', () => d.close(), { variant: 'quiet' })] });
      word.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });     // בלי preventDefault, ה־Enter מגיע גם לכפתור שמקבל את המיקוד אחרי הסגירה
    };

    function itemRow(i) {
      const what = i.kind === 'student'
        ? el('span', { class: 'name-cell' }, el('strong', {}, i.studentName ?? i.label), studentNoTag(i.studentNo))
        : el('span', {}, el('strong', {}, i.label || i.kindLabel), i.studentName ? el('div', { class: 'muted' }, i.studentName, ' ', studentNoTag(i.studentNo), i.studentDeleted ? ' · התלמיד בסל' : '') : null);
      return el('tr', { class: st.selected.has(i.id) ? 'selected' : '' },
        el('td', { class: 'check-col' }, el('input', { type: 'checkbox', class: 'row-check', checked: st.selected.has(i.id), 'aria-label': `בחירת ${i.studentName ?? i.label ?? i.kindLabel}`,
          onchange: e => { if (e.target.checked) st.selected.add(i.id); else st.selected.delete(i.id); drawSel(); e.target.closest('tr').classList.toggle('selected', e.target.checked); } })),
        el('td', {}, el('span', { class: 'bin-kind' }, icon(KIND_ICON[i.kind] ?? 'file', { size: 16 }), i.kindLabel)),
        el('th', { scope: 'row' }, what, i.kind === 'document' && i.size ? el('div', { class: 'muted' }, [i.category, fileSize(i.size)].filter(Boolean).join(' · ')) : null),
        el('td', {}, [i.group, i.yeshiva].filter(Boolean).join(' · ')),
        el('td', {}, hebrewDateTime(i.deletedAt), i.by ? el('div', { class: 'muted' }, i.by) : null),
        el('td', {}, el('div', { class: 'row-actions' }, button('שחזור', () => act([i.id], false), { size: 'sm', iconName: 'undo' }),
          button('מחיקה לצמיתות', () => confirmPurge([i.id]), { size: 'sm', variant: 'quiet', iconName: 'trash' }))));
    }
    function drawSel() {
      const ids = [...st.selected];
      fill(selHost, ids.length ? selectionBar({ count: ids.length, total: filtered().length, onAll: on => { if (on) for (const i of filtered()) st.selected.add(i.id); else st.selected.clear(); draw(); },
        extra: [button('שחזור הנבחרים', () => act(ids, false), { size: 'sm', iconName: 'undo', variant: 'primary' }), button('מחיקה לצמיתות', () => confirmPurge(ids), { size: 'sm', iconName: 'trash' })] }) : null);
    }
    function draw() {
      setParams({ kind: st.kind || null, q: st.q || null });
      const list = filtered();
      count.textContent = `${list.length} פריטים`;
      for (const b of kindSeg.children) {
        b.setAttribute('aria-pressed', String(b.dataset.kind === st.kind));
        const n = b.dataset.kind ? data.items.filter(i => i.kind === b.dataset.kind).length : data.items.length;
        b.textContent = `${kindName(b.dataset.kind)} (${n})`;
        b.hidden = !!b.dataset.kind && !n && st.kind !== b.dataset.kind;
      }
      drawSel();
      fill(host, list.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data bin-table' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', class: 'check-col' }, el('span', { class: 'sr-only' }, 'בחירה')), ['סוג', 'מה נמחק', 'קבוצה', 'מתי ומי', ''].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, list.map(itemRow))))
        : el('div', { class: 'card' }, emptyState('trash', data.items.length ? 'אין פריטים שמתאימים לסינון' : 'סל המחזור ריק', data.items.length ? null : 'מה שיימחק מתיק של תלמיד יגיע לכאן.')));
    }
    const kindName = k => (!k ? 'הכל' : k === 'status' ? 'סטטוס' : data.kinds[k]);
    const kindSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'סוג' }, ['', ...Object.keys(data.kinds)].map(k =>
      el('button', { type: 'button', 'data-kind': k, 'aria-pressed': String(st.kind === k), onclick: () => { st.kind = k; st.selected.clear(); draw(); } }, kindName(k))));
    const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', value: st.q, placeholder: 'חיפוש לפי שם, מספר או מי מחק…', 'aria-label': 'חיפוש בסל', oninput: e => { st.q = e.target.value; draw(); } }));
    const page = el('div', { class: 'page' }, back,
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'סל המחזור'), count)),
      el('div', { class: 'notice notice-info' }, icon('info'), el('span', {}, 'כל מה שנמחק מתיק של תלמיד נשמר כאן: התלמיד עצמו, מסמכים, הערות, שורות סטטוס ותמונות. תלמיד שבסל מוסתר מכל המסכים, מהרישום ומהדוחות. רק אדמין רואה את הסל, משחזר ממנו או מוחק לצמיתות.')),
      el('div', { class: 'card' }, el('div', { class: 'card-body toolbar' }, kindSeg, search)), selHost, host);
    draw();
    return page;
  });
}
