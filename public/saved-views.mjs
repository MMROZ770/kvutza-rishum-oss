// תצוגות שמורות: הסינון והמיון של מסך (כולל הסינון המתקדם), בשם. כפתור אחד שכל מסך מוסיף בשורה אחת:
//   ctx.savedViews?.({ screen: 'students' })
// מה נשמר: הכתובת של המסך (כל הסינון והמיון שהמסך שומר בכתובת), ואם המסך מעביר: filter() = הסינון המתקדם, extra() = עוד מצב משלו.
// בבחירת תצוגה: apply(state) אם המסך העביר, ואחר כך מעבר לכתובת השמורה (המסך מצויר מחדש לפיה).
import { fitMenu, el, api, icon, button, field, input, dialog, toast, confirmDialog, emptyState } from './ui.mjs';
import { go } from './nav.mjs';

const EPHEMERAL = ['sel', 'item', 'message', 'thread', 'conv'];      // בחירה רגעית וחלוניות פתוחות לא נשמרות בתצוגה

function currentState({ filter, extra }) {
  const url = new URL(location.href);
  for (const k of EPHEMERAL) url.searchParams.delete(k);
  const state = { search: url.searchParams.size ? `?${url.searchParams}` : '' };
  try { const f = filter?.(); if (f) state.filter = f; } catch { /* בלי סינון מתקדם */ }
  try { const x = extra?.(); if (x) state.extra = x; } catch { /* בלי מצב נוסף */ }
  return state;
}

/**
 * @param {{ screen: string, filter?: () => object|null, extra?: () => object|null, apply?: (state: object) => void, label?: string }} opts
 */
export function savedViewsButton(opts) {
  const { screen, label = 'תצוגות' } = opts;
  const list = el('div', { class: 'menu-list sv-list', role: 'menu', hidden: true });
  const trigger = el('button', { type: 'button', class: 'btn btn-secondary', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'תצוגות שמורות: סינון ומיון בשם' },
    icon('star'), el('span', { class: 'btn-label' }, label), icon('chevronDown', { size: 16 }));
  const wrap = el('div', { class: 'menu sv-menu' }, trigger, list);
  const close = () => { list.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  let data = null;

  async function draw() {
    list.replaceChildren(el('p', { class: 'muted', style: { margin: '6px 10px' } }, 'טוען…'));
    try { data = await api('GET', `/api/views?screen=${encodeURIComponent(screen)}`); } catch (e) { list.replaceChildren(el('p', { class: 'field-error', style: { margin: '6px 10px' } }, e.message)); return; }
    const item = v => el('button', { type: 'button', class: 'menu-item', role: 'menuitem', onclick: () => { close(); applyView(v); } },
      icon(v.shared ? 'users' : 'star', { size: 16 }), el('span', { class: 'sv-name' }, v.name), v.shared ? el('span', { class: 'tag' }, 'לכולם') : null);
    const mine = data.views.filter(v => !v.shared), shared = data.views.filter(v => v.shared);
    list.replaceChildren(...[
      ...(data.views.length ? [...mine.map(item), shared.length && mine.length ? el('hr', { class: 'sv-sep' }) : null, ...shared.map(item)] : [el('p', { class: 'muted sv-empty' }, 'עוד אין תצוגות שמורות למסך הזה.')]),
      el('hr', { class: 'sv-sep' }),
      el('button', { type: 'button', class: 'menu-item', role: 'menuitem', onclick: () => { close(); saveDialog(); } }, icon('plus', { size: 16 }), 'שמירת התצוגה הנוכחית…'),
      data.views.some(v => v.canEdit) ? el('button', { type: 'button', class: 'menu-item', role: 'menuitem', onclick: () => { close(); manage(); } }, icon('settings', { size: 16 }), 'ניהול התצוגות…') : null].filter(Boolean));
    list.querySelector('.menu-item')?.focus();
  }

  function applyView(v) {
    try { opts.apply?.(v.state); } catch (e) { console.error(e); }
    go(`${location.pathname}${v.state.search ?? ''}`);
    toast(`התצוגה "${v.name}"`, { duration: 2500 });
  }

  function saveDialog(existing = null, after = null) {
    const name = input({ maxlength: 80, value: existing?.name ?? '', placeholder: 'למשל: נוכחות נמוכה בקבוצה שלי', 'aria-label': 'שם התצוגה' });
    const share = el('input', { type: 'checkbox', checked: !!existing?.shared });
    const err = el('p', { class: 'field-error', role: 'alert' });
    const d = dialog({ title: existing ? 'עדכון תצוגה' : 'שמירת התצוגה', size: 'sm', body: el('div', { style: { display: 'grid', gap: '12px' } },
      existing ? null : el('p', { class: 'muted', style: { margin: 0 } }, 'נשמרים הסינון (גם המתקדם), המיון והתצוגה של המסך כפי שהם עכשיו.'),
      field('שם', name, { required: true }),
      data?.canShare ? el('label', { class: 'check' }, share, 'לשתף עם כל המשתמשים') : null, err),
    actions: [button('שמירה', async () => {
      err.textContent = '';
      const same = !existing && data?.views.find(v => v.canEdit && v.name === name.value.trim());
      if (same && !(await confirmDialog({ title: 'תצוגה בשם הזה כבר קיימת', message: `לעדכן את "${same.name}" לתצוגה הנוכחית?`, confirmLabel: 'עדכון' }))) return;
      try {
        // עריכת תצוגה קיימת משנה רק את השם והשיתוף; "עדכון למה שמוצג עכשיו" מחליף את הסינון
        await api('POST', '/api/views', { id: existing?.id ?? same?.id, screen, name: name.value, shared: data?.canShare ? share.checked : undefined, ...(existing ? {} : { state: currentState(opts) }) });
        d.close(); toast('התצוגה נשמרה'); after?.();
      } catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'star' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
    name.focus();
  }

  async function manage() {
    const host = el('div', {});
    const drawList = async () => {
      try { data = await api('GET', `/api/views?screen=${encodeURIComponent(screen)}`); } catch (e) { host.replaceChildren(el('p', { class: 'field-error' }, e.message)); return; }
      const editable = data.views.filter(v => v.canEdit);
      host.replaceChildren(editable.length ? el('ul', { class: 'sv-manage' }, editable.map(v => el('li', {},
        el('div', { class: 'sv-manage-name' }, el('strong', {}, v.name), v.shared ? el('span', { class: 'tag' }, 'לכולם') : null, v.filterText ? el('small', { class: 'muted' }, v.filterText) : null),
        el('div', { class: 'row-actions' },
          button('שינוי שם', () => saveDialog(v, drawList), { size: 'sm', variant: 'quiet', iconName: 'edit' }),
          button('עדכון למה שמוצג עכשיו', async () => { try { await api('POST', '/api/views', { id: v.id, name: v.name, state: currentState(opts) }); toast('התצוגה עודכנה'); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'refresh' }),
          data.canShare ? button(v.shared ? 'הפסקת שיתוף' : 'שיתוף עם כולם', async () => { try { await api('POST', '/api/views', { id: v.id, name: v.name, shared: !v.shared }); drawList(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'users' }) : null,
          button('מחיקה', async () => {
            if (!(await confirmDialog({ title: 'מחיקת תצוגה', message: `למחוק את "${v.name}"?${v.shared ? ' היא תימחק לכל המשתמשים.' : ''}`, confirmLabel: 'מחיקה', danger: true }))) return;
            try { await api('POST', '/api/views/delete', { id: v.id }); drawList(); } catch (e) { toast(e.message, { kind: 'error' }); }
          }, { size: 'sm', variant: 'quiet', iconName: 'trash' }))))) : emptyState('star', 'אין תצוגות לעריכה', null));
    };
    const d = dialog({ title: 'ניהול התצוגות', size: 'md', body: host, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
    await drawList();
  }

  trigger.addEventListener('click', () => {
    const open = list.hidden;
    list.hidden = !open; trigger.setAttribute('aria-expanded', String(open));
    if (open) { fitMenu(list); draw().then(() => fitMenu(list)); }
  });
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape' && !list.hidden) { e.stopPropagation(); close(); trigger.focus(); } });
  document.addEventListener('click', e => { if (!wrap.contains(e.target)) close(); });
  return wrap;
}
