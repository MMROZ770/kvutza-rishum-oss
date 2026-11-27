// מסך ההדרכה: חוברת מלאה על המערכת והחיבורים שלה, לכל בעלי התפקידים.
// כל משתמש רואה רק את הפרקים והסעיפים שההרשאות שלו בפועל פותחות (מתעדכן לבד כשההרשאות משתנות). מי שמנהל משתמשים יכול להציג את כל החוברת.
// יש חיפוש, וכפתור הדפסה (שמדפיס את כל מה שמוצג).
// כתובת: /help/<פרק>
import { el, icon, button, input, select, richText, emptyState, loadPref, savePref } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { go, href } from '../nav.mjs';
import { GUIDE, ROLE_NAMES, hasFor, chapterAllowed, chapterText } from './help-content.mjs';

export function render([chapter] = []) {
  ctx.setTitle('הדרכה');
  const has = hasFor(p => ctx.can(p), ctx.me.role);
  const wide = ctx.can('users.manage');                   // רק מי שמנהל משתמשים יכול להציג את כל החוברת
  let scope = wide && loadPref('helpScope', 'mine') === 'all' ? 'all' : 'mine';   // mine = לפי ההרשאות שלי · all = כל החוברת
  const textOf = c => chapterText(c, scope === 'all' ? () => true : has);
  let q = '';
  let current = GUIDE.some(c => c.id === chapter) ? chapter : null;

  const toc = el('nav', { class: 'help-toc', 'aria-label': 'פרקי ההדרכה' });
  const body = el('div', { class: 'help-body' });
  const search = input({ type: 'search', placeholder: 'חיפוש בהדרכה…', 'aria-label': 'חיפוש בהדרכה', oninput: e => { q = e.target.value.trim(); draw(); } });
  const scopeSel = !wide ? null : select([['mine', 'מה שההרשאות שלי פותחות'], ['all', 'כל החוברת']],
    { value: scope, 'aria-label': 'אילו פרקים להציג', onchange: e => { scope = e.target.value; savePref('helpScope', scope); current = null; draw(); } });

  const visible = () => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return GUIDE.filter(c => (scope === 'all' || chapterAllowed(c, has)) && textOf(c).trim() && (!words.length || words.every(w => `${c.title}\n${textOf(c)}`.toLowerCase().includes(w))));
  };
  const section = c => el('article', { class: 'card help-chapter', id: `help-${c.id}` },
    el('header', { class: 'card-head' }, el('h2', {}, c.title), wide ? el('span', { class: 'muted help-roles' }, c.roles.length >= 5 ? 'לכולם' : [...new Set(c.roles.map(r => ROLE_NAMES[r]))].join(' · ')) : null),
    el('div', { class: 'card-body' }, richText(textOf(c).trim())));

  function draw() {
    const list = visible();
    if (current && !list.some(c => c.id === current)) current = null;
    toc.replaceChildren(el('ul', {}, list.map(c => el('li', {}, el('a', { href: href(`/help/${c.id}`), 'aria-current': current === c.id ? 'page' : null,
      onclick: e => { e.preventDefault(); current = c.id; history.replaceState(null, '', href(`/help/${c.id}`)); draw(); document.getElementById(`help-${c.id}`)?.scrollIntoView({ block: 'start' }); } }, c.title)))));
    if (!list.length) { body.replaceChildren(el('div', { class: 'card' }, emptyState('search', 'לא נמצא בהדרכה', wide ? 'נסה מילה אחרת, או בחר "כל החוברת".' : 'נסה מילה אחרת.'))); return; }
    // בלי חיפוש ובלי פרק שנבחר: כל הפרקים ברצף (כך נוח לקרוא ולהדפיס). עם פרק שנבחר: הוא ראשון, והשאר אחריו.
    body.replaceChildren(...(current ? [list.find(c => c.id === current), ...list.filter(c => c.id !== current)] : list).map(section));
  }

  draw();
  ctx.main.replaceChildren(el('div', { class: 'page help-page' },
    el('header', { class: 'page-head page-head-tight' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'הדרכה'),
      el('p', { class: 'page-sub' }, wide ? 'כל מה שיש במערכת ואיך משתמשים בו. מוצג מה שההרשאות שלך פותחות, ואפשר להציג את כל החוברת.' : 'מה שיש לך במערכת ואיך משתמשים בו. החוברת מוצגת לפי ההרשאות שלך, ומתעדכנת כשהן משתנות.')),
      el('div', { class: 'page-actions' }, button('הדפסה', () => window.print(), { iconName: 'download', title: 'הדפסה או שמירה כקובץ PDF של הפרקים המוצגים' }))),
    el('div', { class: 'toolbar help-tools' }, el('div', { class: 'search search-wide' }, icon('search'), search), scopeSel),
    // שאלה לעוזר על השימוש במערכת: הוא עונה מתוך החוברת, לפי התפקיד וההרשאות של מי ששואל
    ctx.can('ai.use') ? el('form', { class: 'card help-ask', onsubmit: e => { e.preventDefault(); const q = e.currentTarget.querySelector('input').value.trim(); if (q) ctx.openAssistant({ context: { screen: 'הדרכה' }, prompt: `שאלה על השימוש במערכת: ${q}`, autoSend: true }); } },
      el('div', { class: 'card-body toolbar' }, icon('sparkles'), input({ placeholder: 'שאלה לעוזר על השימוש במערכת, למשל: איך נותנים אישור לכמה תלמידים?', 'aria-label': 'שאלה לעוזר על השימוש במערכת', style: { flex: '1 1 260px' } }),
        button('שאל את העוזר', null, { variant: 'primary', type: 'submit', iconName: 'sparkles' }))) : null,
    el('div', { class: 'help-layout' }, toc, body)));
  if (current) requestAnimationFrame(() => document.getElementById(`help-${current}`)?.scrollIntoView({ block: 'start' }));
}
