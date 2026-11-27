// כרטיס "חברותות" בכרטיס התלמיד: לכל סדר, עם מי הוא לומד (ותווית), ועריכה במקום, בלי לעבור מסך.
// הוספה כאן נרשמת פעם אחת לזוג, ומופיעה לבד גם בכרטיס של החברותא.
import { el, icon, skeleton, errorState } from '../ui.mjs';
import { href } from '../nav.mjs';
import { loadChavrutas, partnersOf, chavrutaEditor } from '../chavruta-ui.mjs';
import { studyChips } from '../study-ui.mjs';
import { ctx } from '../ctx.mjs';

export function studentChavrutasCard(studentId) {
  const study = ctx.feature('study');                 // סבב 11: חומר לימוד לכל סדר
  const title = study ? 'חברותות וחומר לימוד' : 'חברותות';
  const body = el('div', { class: 'card-body' }, skeleton(3));
  const card = el('section', { class: 'card cv-student', 'aria-label': title },
    el('header', { class: 'card-head' }, el('h2', {}, title),
      el('div', { class: 'card-actions' }, el('a', { class: 'btn btn-quiet btn-sm', href: href('/chavrutas') }, 'לכל החברותות'))), body);
  const open = new Set();
  function draw(data) {
    const me = data.people.find(p => p.id === studentId);
    const rows = data.sedarim.map(s => {
      const list = partnersOf(data, studentId, s.id);
      const mats = study ? studyChips(data, studentId, s.id) : [];
      const any = list.length || mats.length;
      const editing = open.has(s.id);
      const toggle = data.canEdit && !me?.left ? el('button', { type: 'button', class: 'icon-btn cv-edit', 'aria-expanded': String(editing),
        'aria-label': `${editing ? 'סגירת העריכה' : any ? (study ? 'עריכת החברותות וחומר הלימוד' : 'עריכת החברותות') : (study ? 'הוספת חברותא או חומר לימוד' : 'הוספת חברותא')} ב${s.name}`, title: editing ? 'סגירה' : any ? 'עריכה' : 'הוספה',
        onclick: () => { if (open.has(s.id)) open.delete(s.id); else open.add(s.id); draw(data); if (open.has(s.id)) card.querySelector(`[data-seder="${s.id}"] .nc input`)?.focus(); } },
      icon(editing ? 'x' : any ? 'edit' : 'plus', { size: 16 })) : null;
      return el('li', { class: 'cv-srow', 'data-seder': s.id },
        el('div', { class: 'cv-srow-head' }, el('span', { class: 'cv-sname' }, s.name),
          el('div', { class: 'cv-cell' }, any ? [...list.map(({ pair, partner }) => el('span', { class: 'cv-chip' },
            el('a', { href: href(`/student/${encodeURIComponent(partner.id)}`) }, partner.name), pair.label ? el('span', { class: 'tag cv-tag' }, pair.label) : null)), ...mats] : el('span', { class: 'muted' }, '—')),
          toggle),
        editing ? chavrutaEditor({ data, studentId, sederId: s.id, compact: true, study, onChange: next => { draw(next); card.querySelector(`[data-seder="${s.id}"] .nc input`)?.focus(); } }) : null);
    });
    body.replaceChildren(data.sedarim.length ? el('ul', { class: 'cv-srows' }, rows) : el('p', { class: 'muted' }, 'אין סדרים פעילים.'));
  }
  loadChavrutas().then(draw).catch(error => body.replaceChildren(errorState(error, () => loadChavrutas(true).then(draw))));
  return card;
}
