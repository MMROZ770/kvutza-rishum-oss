// בוחר תלמידים משותף (אישורים, הודעות): חיפוש, הוספת קבוצה שלמה, "בחר את כל המוצגים" ו"נקה בחירה".
import { el, icon, input, button, avatar } from '../ui.mjs';
import { nameMatches } from '../names.mjs';
import { matchName } from '../name-match.mjs';
import { ctx } from '../ctx.mjs';

/**
 * @param {{ all: {id: string, name: string, group?: string, groupId?: string, status?: string, photoV?: number|null}[], chosen: Set<string>, onChange?: () => void, max?: number }} options
 * @returns {HTMLElement & { refresh: () => void }}
 */
export function studentPicker({ all, chosen, onChange = () => {}, max = 80 }) {
  const active = all.filter(s => (s.status ?? 'active') !== 'left');
  const byId = new Map(all.map(s => [s.id, s]));
  const groups = [...new Map(active.filter(s => s.groupId).map(s => [s.groupId, s.group])).entries()];
  let groupFilter = '';
  const q = input({ type: 'search', placeholder: 'חיפוש לפי שם…', 'aria-label': 'חיפוש תלמיד' });
  const chosenHost = el('div', { class: 'chosen', 'aria-live': 'polite' });
  const listHost = el('div', { class: 'picklist', role: 'group', 'aria-label': 'תלמידים לבחירה' });
  const count = el('span', { class: 'selection-count' });
  const more = el('p', { class: 'field-hint', hidden: true });

  const visible = () => {
    const term = q.value.trim();
    const inGroup = active.filter(s => !groupFilter || s.groupId === groupFilter);
    if (!term) return inGroup;
    if (ctx.feature?.('smart_autocomplete') === false) return inGroup.filter(s => nameMatches(s.name, term));
    // smart autocomplete (round 10): the shared matcher, best match first
    const byId = new Map(inGroup.map(s => [s.id, s]));
    return matchName(term, inGroup, { limit: inGroup.length }).map(m => byId.get(m.studentId)).filter(Boolean);
  };
  const changed = () => { drawChosen(); drawList(); onChange(); };
  function drawChosen() {
    count.textContent = chosen.size ? `נבחרו ${chosen.size}` : 'לא נבחרו תלמידים';
    const ids = [...chosen];
    chosenHost.replaceChildren(...ids.slice(0, 40).map(id => {
      const s = byId.get(id);
      return el('span', { class: 'pill' }, s?.name ?? id, el('button', { type: 'button', class: 'pill-x', 'aria-label': `הסרת ${s?.name ?? ''}`, onclick: () => { chosen.delete(id); changed(); } }, icon('x', { size: 14 })));
    }), ...(ids.length > 40 ? [el('span', { class: 'muted' }, `ועוד ${ids.length - 40}`)] : []));      // (replaceChildren would print a null as "null")
  }
  function drawList() {
    const list = visible();
    more.hidden = list.length <= max;
    more.textContent = `מוצגים ${max} מתוך ${list.length}. אפשר לצמצם בחיפוש, או ללחוץ "בחר את כל המוצגים" כדי לבחור את כל ${list.length}.`;
    listHost.replaceChildren(...(list.length ? list.slice(0, max).map(s => el('label', {},
      el('input', { type: 'checkbox', checked: chosen.has(s.id), onchange: e => { if (e.target.checked) chosen.add(s.id); else chosen.delete(s.id); drawChosen(); onChange(); } }),
      avatar(s, { size: 28 }), el('span', {}, s.name), el('span', { class: 'muted pick-group' }, s.group ?? ''))) : [el('p', { class: 'muted', style: { margin: '8px' } }, 'אין תלמידים שמתאימים לחיפוש.')]));
  }
  q.addEventListener('input', drawList);
  const groupChips = el('div', { class: 'chips', role: 'group', 'aria-label': 'סינון לפי קבוצה' },
    [['', 'כל הקבוצות'], ...groups].map(([id, name]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(groupFilter === id), onclick: e => {
      groupFilter = id;
      for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      drawList();
    } }, name)));
  const wrap = el('div', { class: 'picker' },
    el('div', { class: 'selection-bar' }, count,
      button('בחר את כל המוצגים', () => { for (const s of visible()) chosen.add(s.id); changed(); }, { variant: 'quiet', size: 'sm' }),
      button('נקה בחירה', () => { chosen.clear(); changed(); }, { variant: 'quiet', size: 'sm' })),
    chosenHost,
    el('div', { class: 'search' }, icon('search'), q),
    groups.length > 1 ? groupChips : null,
    listHost, more);
  wrap.refresh = () => { drawChosen(); drawList(); };
  wrap.refresh();
  return wrap;
}
