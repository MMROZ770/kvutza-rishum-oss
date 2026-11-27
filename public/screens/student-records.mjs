// תלמידים, חלקים משותפים: המסכים שתחת מסד התלמידים (תלמיד חדש, ייבוא, העלאת מסמכים, סל המחזור),
// מחיקה לסל המחזור, תגית המספר המזהה, והגדרת הקידומות (ניהול ← רשימות ותצוגה).
import { el, api, button, input, toast, dialog, invalidateData } from '../ui.mjs';
import { ctx } from '../ctx.mjs';

const PAGES = {
  new: () => import('./student-new.mjs'),
  import: () => import('./student-import.mjs'),
  documents: () => import('./student-docs.mjs'),
  bin: () => import('./student-bin.mjs'),
};
export const isRecordPage = key => Object.hasOwn(PAGES, key ?? '');
export async function renderPage([key, ...rest]) {
  const mod = await PAGES[key]();
  return mod.render(rest);
}

/** המספר המזהה כתגית קטנה (משמאל לימין, כדי שהאותיות והמספר לא יתהפכו) */
export const studentNoTag = (no, extra = {}) => (no ? el('span', { class: 'student-no', dir: 'ltr', title: 'מספר מזהה', ...extra }, no) : null);

/**
 * מחיקה לסל המחזור, עם אישור. students: [{ id, name, studentNo }]. מחזיר true אם נמחקו.
 * רק אדמין משחזר או מוחק לצמיתות, מתוך סל המחזור.
 */
export function deleteStudents(students, { onDone } = {}) {
  return new Promise(resolve => {
    const names = students.map(s => s.name ?? s.id);
    const many = students.length > 1;
    const list = el('ul', { class: 'bin-names' }, names.slice(0, 12).map(n => el('li', {}, n)), names.length > 12 ? el('li', { class: 'muted' }, `ועוד ${names.length - 12}`) : null);
    let done = false;
    const d = dialog({ title: many ? `מחיקת ${students.length} תלמידים` : `מחיקת ${names[0]}`, size: 'sm', onClose: () => { if (!done) resolve(false); }, body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { style: { margin: 0 } }, many ? 'התלמידים יעברו לסל המחזור:' : 'התלמיד יעבור לסל המחזור.'), many ? list : null,
      el('p', { class: 'muted', style: { margin: 0 } }, 'הם ייעלמו מכל המסכים, מהרישום, מהדוחות ומהייצוא. הנוכחות, המסמכים וההיסטוריה נשמרים. אדמין יכול לשחזר מסל המחזור.')),
    actions: [
      button(many ? 'העברה לסל המחזור' : 'מחיקה', async () => {
        try {
          const r = await api('POST', '/api/students/delete', { ids: students.map(s => s.id) });
          invalidateData();
          done = true;
          d.close();
          toast(r.deleted === 1 ? 'התלמיד הועבר לסל המחזור' : `${r.deleted} תלמידים הועברו לסל המחזור`, ctx.me.role === 'admin' ? { action: { label: 'לסל המחזור', onClick: () => import('../nav.mjs').then(m => m.go('/students/bin')) } } : {});
          resolve(true);
          onDone?.(r);
        } catch (err) { toast(err.message, { kind: 'error' }); }
      }, { variant: 'danger', iconName: 'trash' }),
      button('ביטול', () => d.close(), { variant: 'quiet' })] });
  });
}

/** הקידומות של המספר המזהה לכל ישיבה (ניהול ← רשימות ותצוגה) */
export async function prefixCard() {
  const data = await api('GET', '/api/students/numbers');
  const edit = data.canEdit;
  const boxes = new Map();
  const box = (value, placeholder, label) => input({ value: value ?? '', placeholder, maxlength: 2, dir: 'ltr', class: 'input prefix-input', 'aria-label': label, disabled: !edit,
    oninput: e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); } });
  const rows = data.yeshivot.map(y => {
    const b = box(y.prefix, y.defaultPrefix, `קידומת ל${y.name}`);
    boxes.set(y.id, b);
    return el('tr', {}, el('th', { scope: 'row' }, y.name), el('td', { class: 'num' }, String(y.students)), el('td', {}, b), el('td', { class: 'muted', dir: 'ltr' }, `${y.prefix ?? y.defaultPrefix}0001`));
  });
  const fallback = box(data.fallback, 'KV', 'קידומת לתלמיד בלי ישיבה');
  const apply = el('input', { type: 'checkbox', disabled: !edit });
  return el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מספר מזהה לתלמידים')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'לכל תלמיד מספר מזהה: שתי אותיות באנגלית לפי הישיבה, ומספר רץ (למשל OY0123). תלמיד חדש מקבל מספר אוטומטית. המספר מופיע בכרטיס התלמיד, ומשמש לייבוא ולהעלאת מסמכים לפי שם הקובץ. שדה ריק = ברירת המחדל (האותיות האפורות).'),
    el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['ישיבה', 'תלמידים', 'קידומת', 'לדוגמה'].map(h => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows))),
    el('label', { class: 'inline-label' }, el('span', {}, 'תלמיד בלי ישיבה:'), fallback),
    edit ? el('label', { class: 'check' }, apply, 'להחיל את הקידומות גם על המספרים הקיימים (המספר עצמו לא משתנה, רק האותיות)') : null,
    edit ? el('div', { class: 'form-actions' }, button('שמירה', async () => {
      const prefixes = Object.fromEntries([...boxes].map(([id, b]) => [id, b.value || null]));
      if ([...boxes.values(), fallback].some(b => b.value && b.value.length !== 2)) { toast('קידומת היא שתי אותיות באנגלית', { kind: 'error' }); return; }
      try {
        const r = await api('POST', '/api/students/numbers', { prefixes, fallback: fallback.value || 'KV', apply: apply.checked });
        toast(apply.checked ? `נשמר. ${r.applied} מספרים עודכנו` : 'נשמר. תלמידים חדשים יקבלו את הקידומת החדשה');
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }, { variant: 'primary' })) : null));
}
