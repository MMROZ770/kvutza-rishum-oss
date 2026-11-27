// תלמיד חדש: אותו טופס כמו לשונית "פרטים" בכרטיס התלמיד, עם תמונה, תאריך כניסה וסטטוס התחלתי.
// המספר המזהה ניתן אוטומטית בשמירה. תלמיד שנוצר כאן אינו מדעתא, והסנכרון מדעתא לא נוגע בו.
import { el, api, load, button, field, select, toast, icon, hebrewDatePicker, todayIso, preparePhoto, confirmDialog, invalidateData } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { go, href, param } from '../nav.mjs';
import { lookups, studentForm } from './forms.mjs';

/** מחליף את התוכן; רכיב שאינו קיים (null) פשוט לא מוצג */
const fill = (host, ...kids) => host.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false && k !== ''));

export function render() {
  return screen('תלמיד חדש', async () => {
    if (!ctx.can('students.create')) return el('div', { class: 'page' }, el('div', { class: 'card' }, el('div', { class: 'empty' }, icon('lock', { size: 36 }), el('h3', {}, 'אין לך הרשאה להוסיף תלמידים'))));
    const look = await lookups();
    let photo = null;
    const blank = () => ({ family: {}, groupId: param('group') ?? '', yeshivaId: param('yeshiva') ?? '', kvutzaYear: look.kvutzaYears.includes('תשפ״ז') ? 'תשפ״ז' : '' });
    const formHost = el('div', {});
    let form = null;
    const enrolled = hebrewDatePicker({ label: 'תאריך כניסה', value: todayIso() });
    const status = select([['active', 'פעיל'], ['trial', 'ניסיון']], { 'aria-label': 'סטטוס התחלתי' });
    const errors = el('div', { class: 'notice notice-error', role: 'alert', hidden: true });

    // תמונה: נבחרת ומוקטנת בדפדפן (כמו בכרטיס), ונשמרת יחד עם התלמיד
    const preview = el('span', { class: 'avatar avatar-initials new-photo', 'aria-hidden': 'true' }, icon('user', { size: 34 }));
    const photoInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'בחירת תמונה', onchange: async e => {
      const file = e.target.files?.[0]; e.target.value = '';
      if (!file) return;
      try { photo = await preparePhoto(file); fill(preview, el('img', { src: photo.thumb, alt: '', class: 'avatar-img' })); removePhoto.hidden = false; }
      catch (err) { toast(err.message, { kind: 'error' }); }
    } });
    const removePhoto = button('הסרה', () => { photo = null; fill(preview, icon('user', { size: 34 })); removePhoto.hidden = true; }, { variant: 'quiet', size: 'sm' });
    removePhoto.hidden = true;

    const reset = () => {
      form = studentForm(blank(), look, { sections: ['student', 'contact', 'dorm', 'family'] });
      fill(formHost, form.node);
      photo = null; fill(preview, icon('user', { size: 34 })); removePhoto.hidden = true;
      errors.hidden = true;
    };
    reset();

    async function save(again) {
      errors.hidden = true;
      if (!form.validate()) return;
      const { student, family } = form.values();
      // אותו שם כבר קיים: שואלים לפני שמוסיפים (אולי זה אותו תלמיד)
      const all = (await load('/api/students').catch(() => ({ students: [] }))).students;
      const same = all.filter(s => s.lastName === student.lastName && s.firstName === student.firstName);
      if (same.length && !(await confirmDialog({ title: 'כבר יש תלמיד בשם הזה', confirmLabel: 'להוסיף בכל זאת',
        message: `${same.map(s => `${s.name}${s.group ? ` (${s.group})` : ''}${s.studentNo ? ` · ${s.studentNo}` : ''}`).join(', ')}. אם זה תלמיד אחר, כדאי להוסיף כינוי מבדיל.` }))) return;
      try {
        const r = await api('POST', '/api/students/create', { students: [{ ...student, family, enrolledOn: enrolled.value, status: status.value, ...(photo ? { photo } : {}) }] });
        const res = r.results[0];
        if (!res.ok) { fill(errors, icon('alert'), el('div', {}, el('strong', {}, 'התלמיד לא נשמר'), el('ul', {}, res.errors.map(e => el('li', {}, e.reason))))); errors.hidden = false; errors.scrollIntoView({ block: 'center' }); return; }
        invalidateData();
        toast(`${res.name} נוסף · מספר מזהה ${res.studentNo}`, again ? { action: { label: 'לכרטיס', onClick: () => go(`/student/${encodeURIComponent(res.id)}`) }, duration: 8000 } : {});
        if (again) { reset(); scrollTo(0, 0); } else go(`/student/${encodeURIComponent(res.id)}`);
      } catch (err) { toast(err.message, { kind: 'error' }); }
    }

    return el('div', { class: 'page new-student' },
      el('a', { href: href('/students'), class: 'btn btn-quiet', style: { justifySelf: 'start' } }, icon('chevronRight'), 'חזרה למסד התלמידים'),
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'תלמיד חדש'),
        el('p', { class: 'muted', style: { margin: 0 } }, 'המספר המזהה ניתן אוטומטית בשמירה. אפשר גם לייבא הרבה תלמידים יחד מקובץ או מגיליון.')),
        el('div', { class: 'page-actions' }, el('a', { class: 'btn btn-secondary', href: href('/students/import') }, icon('upload'), el('span', { class: 'btn-label' }, 'ייבוא מקובץ')))),
      errors,
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'תמונה והצטרפות'), el('div', { class: 'new-photo-row' },
        el('div', { class: 'new-photo-box' }, preview, el('div', { class: 'toolbar' }, button('בחירת תמונה', () => photoInput.click(), { iconName: 'image', size: 'sm' }), removePhoto), photoInput),
        el('div', { class: 'form-grid', style: { flex: '1 1 320px' } }, field('תאריך כניסה', enrolled, { hint: 'הנוכחות נספרת מהתאריך הזה' }), field('סטטוס התחלתי', status)))),
      formHost,
      el('div', { class: 'form-actions sticky-actions' },
        button('שמירה', () => save(false), { variant: 'primary', iconName: 'check', busyLabel: 'שומר…' }),
        button('שמירה והוספת עוד', () => save(true), { iconName: 'plus', busyLabel: 'שומר…' }),
        el('a', { class: 'btn btn-quiet', href: href('/students') }, 'ביטול')));
  });
}
