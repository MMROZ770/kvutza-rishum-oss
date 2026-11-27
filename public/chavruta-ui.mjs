// רכיבים משותפים לחברותות: תיבת בחירת שם בהקלדה, ועורך החברותות של תלמיד בסדר אחד.
// תיבת השם מזהה ראשי תיבות, קיצורים, כינויים וכתיב שונה (name-match.mjs), ותמיד מציגה את השם לתצוגה.
// כל שינוי נשמר מיד (בלי כפתור "שמירה" כללי), ונרשם פעם אחת לזוג: הוא מופיע לבד גם אצל החברותא.
import { el, api, load, icon, button, input, toast, avatar } from './ui.mjs';
import { matchName } from './name-match.mjs';
import { studySection } from './study-ui.mjs';

let comboSeq = 0;

/**
 * תיבת בחירת תלמיד בהקלדה.
 * @param {{ people: object[], exclude?: () => Set<string>, placeholder?: string, label?: string, onPick: (person: object) => void }} options
 * people: מערך קבוע (אותו מערך בכל קריאה, כדי שההכנה לזיהוי תישמר).
 */
export function nameCombo({ people, exclude = () => new Set(), placeholder = 'הקלד שם, ראשי תיבות או כינוי…', label = 'חברותא', onPick }) {
  const id = `nc${++comboSeq}`;
  const byId = new Map(people.map(p => [p.id, p]));
  const box = input({ type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder, role: 'combobox', 'aria-label': label, 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': `${id}-list` });
  const list = el('ul', { class: 'nc-list', id: `${id}-list`, role: 'listbox', hidden: true, 'aria-label': 'הצעות' });
  let items = [], active = -1, picked = null;
  const close = () => { list.hidden = true; box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant'); };
  const setActive = i => {
    active = i;
    [...list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    if (i >= 0 && list.children[i]) { box.setAttribute('aria-activedescendant', list.children[i].id); list.children[i].scrollIntoView({ block: 'nearest' }); }
  };
  const choose = i => {
    const p = byId.get(items[i]?.studentId);
    if (!p) return;
    picked = p;
    box.value = p.name;
    close();
    onPick?.(p);
  };
  const draw = () => {
    const q = box.value.trim();
    picked = null;
    if (!q) { items = []; close(); return; }
    const skip = exclude();
    items = matchName(q, people, { limit: 14 }).filter(r => !skip.has(r.studentId) && !byId.get(r.studentId)?.left).slice(0, 8);
    list.replaceChildren(...(items.length ? items.map((r, i) => {
      const p = byId.get(r.studentId);
      return el('li', { id: `${id}-o${i}`, role: 'option', class: `nc-opt${r.score >= 0.6 ? ' nc-sure' : ''}`, 'aria-selected': 'false',
        onpointerdown: e => { e.preventDefault(); choose(i); } },
      avatar(p, { size: 28 }), el('span', { class: 'nc-name' }, p.name), p.group ? el('span', { class: 'nc-group' }, p.group) : null);
    }) : [el('li', { class: 'nc-empty', role: 'presentation' }, 'לא נמצא תלמיד מתאים')]));
    list.hidden = false;
    box.setAttribute('aria-expanded', 'true');
    setActive(items.length ? 0 : -1);          // ההצעה הראשונה מסומנת: Enter בוחר אותה
  };
  box.addEventListener('input', draw);
  box.addEventListener('focus', () => { if (box.value.trim() && !picked) draw(); });
  box.addEventListener('blur', () => setTimeout(close, 120));
  box.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) draw(); else setActive(Math.min(items.length - 1, active + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1)); }
    else if (e.key === 'Enter') { if (!list.hidden && active >= 0) { e.preventDefault(); choose(active); } }
    else if (e.key === 'Escape') { if (!list.hidden) { e.preventDefault(); e.stopPropagation(); close(); } }
  });
  const wrap = el('div', { class: 'nc' }, box, list);
  wrap.input = box;
  wrap.value = () => picked;
  wrap.clear = () => { picked = null; box.value = ''; close(); };
  return wrap;
}

/** נתוני החברותות (כל הזוגות הפעילים והתלמידים), טריים מהשרת */
export const loadChavrutas = (fresh = false) => load('/api/chavrutas', { fresh });

/** החברותות של תלמיד בסדר: [{ pair, partner }] */
export function partnersOf(data, studentId, sederId) {
  const people = new Map(data.people.map(p => [p.id, p]));
  return data.pairs.filter(p => p.sederId === sederId && (p.a === studentId || p.b === studentId) && !p.ended)
    .map(pair => ({ pair, partner: people.get(pair.a === studentId ? pair.b : pair.a) ?? { id: pair.a === studentId ? pair.b : pair.a, name: '?' } }))
    .sort((x, y) => String(x.partner.name).localeCompare(String(y.partner.name), 'he'));
}

/**
 * עורך החברותות של תלמיד אחד בסדר אחד: הזוגות הקיימים (תווית לכל אחד, הסרה), והוספה בהקלדת שם.
 * onChange(data): אחרי כל שינוי, עם הנתונים המעודכנים. שגיאה מוצגת בתוך העורך (גם כשהוא בתוך חלונית).
 */
export function chavrutaEditor({ data, studentId, sederId, onChange = () => {}, compact = false, study = false }) {
  const host = el('div', { class: `cv-editor${compact ? ' cv-compact' : ''}` });
  const error = el('p', { class: 'field-error', role: 'alert', hidden: true });
  let current = data;
  const fail = err => { error.textContent = err.message; error.hidden = false; };
  const after = async () => { current = await loadChavrutas(true); onChange(current); draw(); };
  function draw() {
    error.hidden = true;
    const rows = partnersOf(current, studentId, sederId);
    const list = el('ul', { class: 'cv-rows' }, rows.map(({ pair, partner }) => {
      const label = input({ value: pair.label ?? '', maxlength: 60, placeholder: 'תווית (רשות)', 'aria-label': `תווית לחברותא עם ${partner.name}`, class: 'input cv-label' });
      const saveLabel = async () => {
        if ((label.value.trim() || null) === (pair.label ?? null)) return;
        try { await api('POST', '/api/chavrutas/save', { id: pair.id, sederId, studentId, partnerId: partner.id, label: label.value }); toast('התווית נשמרה'); await after(); }
        catch (err) { fail(err); }
      };
      // round 15: a visible "שמירה" while the label differs (Enter and leaving the field still save), and a worded "הסרה"
      const saveBtn = button('שמירה', saveLabel, { variant: 'primary', size: 'sm', busyLabel: 'שומר…' });
      saveBtn.hidden = true;
      label.addEventListener('input', () => { saveBtn.hidden = (label.value.trim() || null) === (pair.label ?? null); });
      label.addEventListener('change', saveLabel);
      label.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); label.blur(); } });
      return el('li', { class: 'cv-row' },
        el('a', { class: 'cv-partner', href: `/student/${encodeURIComponent(partner.id)}` }, avatar(partner, { size: 28 }), el('span', {}, partner.name)),
        label, current.canEdit ? saveBtn : null,
        current.canEdit ? button('הסרה', async () => {
          try { await api('POST', '/api/chavrutas/remove', { id: pair.id }); toast(`החברותא עם ${partner.name} הוסרה`); await after(); }
          catch (err) { fail(err); }
        }, { variant: 'quiet', size: 'sm', iconName: 'x', ariaLabel: `הסרת החברותא עם ${partner.name}`, title: 'הסרה (נשמר בהיסטוריה)' }) : null);
    }));
    const newLabel = input({ maxlength: 60, placeholder: 'תווית (רשות)', 'aria-label': 'תווית לחברותא החדשה', class: 'input cv-label' });
    let chosen = null;
    const addBtn = button('הוספה', async () => {
      const p = chosen ?? combo.value();
      if (!p) { fail(new Error('בחר תלמיד מהרשימה')); combo.input.focus(); return; }
      try {
        const r = await api('POST', '/api/chavrutas/save', { sederId, studentId, partnerId: p.id, label: newLabel.value });
        toast(r.existed ? `${p.name} כבר חברותא בסדר הזה${newLabel.value.trim() ? '. התווית עודכנה' : ''}` : `${p.name} נוסף כחברותא`);
        await after();
        host.querySelector('.nc input')?.focus();
      } catch (err) { fail(err); }
    }, { variant: 'primary', size: 'sm', iconName: 'plus', busyLabel: 'שומר…' });
    const combo = nameCombo({ people: current.people, exclude: () => new Set([studentId, ...rows.map(r => r.partner.id)]), onPick: p => { chosen = p; newLabel.focus(); } });
    combo.input.addEventListener('input', () => { chosen = null; });
    combo.input.setAttribute('autofocus', '');          // בחלונית: הסמן מתחיל בהוספה, לא בתווית של הזוג הראשון
    newLabel.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addBtn.click(); } });
    host.replaceChildren(...[
      study ? el('h3', { class: 'st-sub' }, 'חברותא') : null,
      current.canEdit && !compact ? el('p', { class: 'muted small', style: { margin: 0 } }, 'כל שינוי נשמר מיד: הוספה, תווית (שמירה או Enter) והסרה.') : null,
      rows.length ? list : el('p', { class: 'muted cv-none' }, 'אין עדיין חברותא בסדר הזה.'),
      current.canEdit ? el('div', { class: 'cv-add' }, combo, newLabel, addBtn) : null,
      study ? studySection({ data: current, studentId, sederId, partners: rows, fail, after: async () => { await after(); host.querySelector('.st-add .st-material')?.focus(); } }) : null,
      error].filter(Boolean));
  }
  draw();
  return host;
}
