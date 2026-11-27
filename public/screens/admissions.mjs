// קבלת תלמידים חדשים: המסך הראשי. הקובץ הזה רק מחלק ללשוניות; כל לשונית היא קובץ משלה (public/screens/adm-*.mjs).
//   /admissions                  המועמדים: סיכום, תורים ורשימה          adm-list.mjs
//   /admissions/a/<id>           תיק מועמד                                adm-card.mjs
//   /admissions/grade            דירוג                                    adm-grade.mjs
//   /admissions/assembly         אסיפת היכרות                             adm-assembly.mjs
//   /admissions/match            התאמות וכפילויות                         adm-match.mjs
//   /admissions/messages         תכתובת ותבניות                           adm-messages.mjs
//   /admissions/forms            הטפסים ובונה השאלות                      adm-builder.mjs
//   /admissions/office           המשרד הגשמי והאיגוד                      adm-office.mjs
//   /admissions/settings         הגדרות                                   adm-settings.mjs
// כל קובץ מייצא render(host, { segments, params, adm }) ויכול לייצא update({ segments, params, adm }) לעדכון במקום.
// adm: { can: { view, manage, grade }, settings, publicBase, reload() }
import { el, api, tabs, errorState } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { go } from '../nav.mjs';

const TABS = [
  ['', 'מועמדים', 'view', () => import('./adm-list.mjs')],
  ['grade', 'דירוג', 'grade', () => import('./adm-grade.mjs')],
  ['assembly', 'אסיפת היכרות', 'manage', () => import('./adm-assembly.mjs')],
  ['match', 'התאמות', 'manage', () => import('./adm-match.mjs')],
  ['messages', 'תכתובת', 'manage', () => import('./adm-messages.mjs')],
  ['forms', 'טפסים', 'manage', () => import('./adm-builder.mjs')],
  ['office', 'המשרד והאיגוד', 'manage', () => import('./adm-office.mjs')],
  ['settings', 'הגדרות', 'manage', () => import('./adm-settings.mjs')],
];
const CARD = () => import('./adm-card.mjs');

let adm = null;
let current = null;         // { key, mod }

async function loadAdm() {
  adm = { ...(await api('GET', '/api/admissions/me')), reload: () => loadAdm() };
  return adm;
}
const allowed = t => !!adm?.can?.[t[2]] || (t[2] === 'view' && adm?.can?.manage);

export async function render(segments, params) {
  ctx.setTitle('קבלת תלמידים');
  try { await loadAdm(); } catch (error) { ctx.main.replaceChildren(errorState(error)); return; }
  const first = segments[0] ?? '';
  // מי שרשאי רק לדרג נכנס ישר למסך הדירוג
  const visible = TABS.filter(allowed);
  if (first === 'a') return show('a', CARD, segments, params, visible);
  const tab = visible.find(t => t[0] === first) ?? visible[0];
  if (!tab) { ctx.main.replaceChildren(el('div', { class: 'empty' }, el('h3', {}, 'אין הרשאה לקבלת תלמידים'))); return; }
  if (tab[0] !== first) { go(tab[0] ? `/admissions/${tab[0]}` : '/admissions', {}, { replace: true }); return; }
  return show(tab[0], tab[3], segments, params, visible);
}

async function show(key, loader, segments, params, visible) {
  const host = el('div', { class: 'adm-host' });
  const bar = key === 'a' ? null : tabs(visible.map(t => [t[0], t[1]]), key, k => go(k ? `/admissions/${k}` : '/admissions'));
  ctx.main.replaceChildren(el('div', { class: 'page adm-page' },
    el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'קבלת תלמידים'))), bar, host));
  try {
    const mod = await loader();
    current = { key, mod };
    await mod.render(host, { segments: segments.slice(1), params, adm });
  } catch (error) {
    console.error(error);
    host.replaceChildren(errorState(error));
  }
}

/** אותו מסך עם פרמטרים אחרים (אחורה / קדימה, סינון): הלשונית מעדכנת את עצמה אם היא יודעת */
export async function update({ segments, params }) {
  const key = segments[0] === 'a' ? 'a' : (segments[0] ?? '');
  if (!current || current.key !== key || !current.mod.update) return false;
  return current.mod.update({ segments: segments.slice(1), params, adm });
}
