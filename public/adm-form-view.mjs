// קבלת תלמידים: טופס שמולא, לעיני הצוות. שלושה דברים שחלקים אחרים מייבאים מכאן:
//   formView(describedAnswers, { files, highlight, hideEmpty }) → אלמנט לקריאה בלבד: שאלה ותשובה לפי עמודי הטופס (לתיק המועמד ולמסך הדירוג).
//   submissionView(id) → טוען טופס שמולא מהשרת ומחזיר { data, node } (כותרת קצרה + formView).
//   openSubmissionEditor({ submissionId | formId, applicantId, onSaved }) → חלונית שבה הצוות מקליד טופס שהגיע על נייר, או מתקן תשובות.
// וגם formInputs(definition, values, options): השאלות כשדות למילוי (משמש את החלונית הזו ואת התצוגה המקדימה בבונה השאלות).
// describedAnswers: מה שמחזיר GET /api/admissions/submission ב־answers: [{ id, type, label, section, text, value, sensitive, role, empty, hidden? }]
import { el, api, icon, button, dialog, toast, input, textarea, select, phoneLink, emailLink, hebrewDate, hebrewDateTime, gregorianLong, fileToDataUrl, fileSize, preparePhoto, nextId } from './ui.mjs';
import { pagesOf, isVisible, isInput, isEmpty, isOther, otherText, inputItems } from './adm-form-core.mjs';

const fileUrl = (id, download = false) => `/api/admissions/file?id=${encodeURIComponent(id)}${download ? '&download=1' : ''}`;
const stable = v => JSON.stringify(v ?? null);

// ===== תצוגה לקריאה בלבד =====
/** קובץ מצורף: תמונה מוצגת קטנה (לחיצה פותחת אותה בלשונית), קובץ אחר כקישור */
export function fileTile(file) {
  const isImage = String(file.mime ?? '').startsWith('image/');
  const name = file.filename || 'קובץ';
  return el('a', { class: `admv-file${isImage ? ' is-image' : ''}`, href: fileUrl(file.id), target: '_blank', rel: 'noopener', title: `פתיחה: ${name}` },
    isImage ? el('img', { src: fileUrl(file.id), alt: name, loading: 'lazy', decoding: 'async' }) : icon('file', { size: 18 }),
    isImage ? null : el('span', { class: 'admv-file-name' }, name),
    !isImage && file.size ? el('span', { class: 'admv-file-size' }, fileSize(file.size)) : null);
}

function gridRows(a) {
  // הטקסט בנוי "שורה: ערך · שורה: ערך" (answerText): מפרקים אותו בחזרה לשורות
  return String(a.text ?? '').split(' · ').map(part => { const i = part.lastIndexOf(': '); return i < 0 ? [part, ''] : [part.slice(0, i), part.slice(i + 2)]; });
}

function answerNode(a, files) {
  if (a.hidden) return el('span', { class: 'admv-hidden' }, icon('lock', { size: 15 }), 'תשובה רגישה: מוצגת רק למי שמנהל את הקבלה');
  if (a.empty) return el('span', { class: 'admv-none' }, 'לא נענה');
  switch (a.type) {
    case 'phone': return phoneLink(a.value);
    case 'email': return emailLink(a.value);
    case 'date': {
      const iso = String(a.value ?? '');
      // תאריך לידה: לועזי, והעברי לצידו. כל תאריך אחר: עברי, והלועזי לצידו.
      return a.role === 'birthDate'
        ? el('span', {}, gregorianLong(iso), el('span', { class: 'admv-sub-date' }, hebrewDate(iso)))
        : el('span', {}, hebrewDate(iso), el('span', { class: 'admv-sub-date' }, gregorianLong(iso)));
    }
    case 'longtext': return el('p', { class: 'admv-long' }, a.text);
    case 'grid': return el('ul', { class: 'admv-grid' }, gridRows(a).map(([row, value]) => el('li', {}, el('span', { class: 'admv-grid-row' }, row), el('span', { class: 'admv-grid-value' }, value))));
    case 'multi': return el('ul', { class: 'admv-multi' }, (Array.isArray(a.value) ? a.text.split(', ') : [a.text]).map(x => el('li', {}, x)));
    case 'consent': return el('span', { class: 'admv-yes' }, icon('check', { size: 16 }), 'אושר');
    case 'photo': case 'file': {
      const ids = Array.isArray(a.value) ? a.value : [];
      const list = ids.map(id => files.find(f => f.id === id) ?? { id, filename: 'קובץ מצורף', mime: a.type === 'photo' ? 'image/jpeg' : '' });
      return el('div', { class: 'admv-files' }, list.map(fileTile));
    }
    default: return el('span', { class: 'admv-text' }, a.text);
  }
}

/**
 * טופס שמולא, לקריאה בלבד.
 * @param {object[]} answers describedAnswers · files: [{ id, itemId, filename, mime, size }] · highlight: Set של מזהי שאלות להדגשה (למשל מה ששונה בין שני שאלונים)
 *   · hideEmpty: בלי שאלות שלא נענו
 * @returns {HTMLElement}
 */
export function formView(answers, { files = [], highlight = null, hideEmpty = false } = {}) {
  const root = el('div', { class: 'admv' });
  let section = null;
  let list = null;
  for (const a of answers ?? []) {
    if (hideEmpty && a.empty && !a.hidden) continue;
    if (!list || a.section !== section) {
      section = a.section;
      if (section) root.append(el('h3', { class: 'admv-section' }, section));
      list = el('dl', { class: 'admv-list' });
      root.append(list);
    }
    list.append(el('div', { class: `admv-row${a.empty && !a.hidden ? ' is-empty' : ''}${highlight?.has?.(a.id) ? ' is-diff' : ''}`, 'data-item': a.id },
      el('dt', {}, a.label || '(בלי נוסח)'), el('dd', {}, answerNode(a, files))));
  }
  if (!root.children.length) root.append(el('p', { class: 'muted' }, 'אין תשובות להצגה.'));
  return root;
}

/** מזהי השאלות שהתשובה עליהן שונה בין שני טפסים (לפי הטקסט המוצג). להשוואה בין שני שאלונים של אותו מועמד. */
export function differingAnswers(a = [], b = []) {
  const other = new Map(b.map(x => [x.id, x.text ?? '']));
  const out = new Set();
  for (const x of a) if (other.has(x.id) && other.get(x.id) !== (x.text ?? '')) out.add(x.id);
  return out;
}

const SOURCES = { public: 'מולא באתר', staff: 'הוקלד בידי הצוות', import: 'יובא מגיליון', invite: 'מולא מקישור הזמנה' };
const STATUSES = { draft: 'טיוטה (עוד לא נשלח)', submitted: 'נשלח', withdrawn: 'בוטל' };

/** שורת כותרת קצרה לטופס שמולא: איזה טופס, באיזו גרסה, מתי ואיך הגיע, ואילו פרטי קשר אומתו */
export function submissionHead(data) {
  const s = data.submission;
  const verified = (data.contacts ?? []).filter(c => c.verifiedAt);
  return el('div', { class: 'admv-head' },
    el('strong', {}, data.form.title),
    el('span', { class: 'tag' }, `גרסה ${data.form.version}`),
    el('span', { class: `tag${s.status === 'draft' ? ' tag-internal' : ''}` }, STATUSES[s.status] ?? s.status),
    s.submittedAt ? el('span', { class: 'admv-when' }, hebrewDateTime(s.submittedAt)) : null,
    el('span', { class: 'admv-when' }, SOURCES[s.source] ?? ''),
    verified.length ? el('span', { class: 'admv-verified' }, icon('checkCircle', { size: 15 }), `אומת: ${verified.map(c => (c.kind === 'phone' ? 'טלפון' : 'מייל')).join(', ')}`) : null);
}

/**
 * טוען טופס שמולא ומחזיר אותו מוכן לתצוגה.
 * @returns {Promise<{ data: object, node: HTMLElement }>} data: התשובה של GET /api/admissions/submission
 */
export async function submissionView(id, options = {}) {
  const data = await api('GET', `/api/admissions/submission?id=${encodeURIComponent(id)}`);
  return { data, node: el('div', { class: 'admv-sub' }, submissionHead(data), formView(data.answers, { files: data.files, ...options })) };
}

// ===== השאלות כשדות למילוי =====
/**
 * בונה את השאלות של טופס כשדות. שאלות מותנות מופיעות ונעלמות לפי התשובות, כמו באתר.
 * @param {object} def הגדרת הטופס · initial: תשובות קיימות { itemId: ערך }
 * @param {{ page?: number, staff?: boolean, upload?: (item, file: File) => Promise<object>, files?: object[], onChange?: () => void }} options
 *   page: להציג רק עמוד אחד (מספר העמוד, מ־0) · staff: מצב הקלדה של הצוות ("בחר הכל" ו"נקה" ברשימות סימון) · upload: העלאת קובץ (בלי זה כפתורי הקבצים כבויים)
 * @returns {{ root: HTMLElement, values: () => object, changed: () => object, setErrors: (errors: object) => void, pages: number }}
 *   changed(): רק מה שהשתנה מאז initial (תשובה שנמחקה: null), לשליחה כתיקון
 */
export function formInputs(def, initial = {}, { page = null, staff = false, upload = null, files = [], onChange = () => {} } = {}) {
  const values = { ...initial };
  const known = new Map(files.map(f => [f.id, f]));
  const fields = new Map();
  const group = nextId('admi');
  const root = el('div', { class: 'admi' });
  const pages = pagesOf(def);
  const set = (item, value) => {
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete values[item.id]; else values[item.id] = value;
    fields.get(item.id)?.setError('');
    refresh();
    onChange();
  };
  const refresh = () => { for (const f of fields.values()) f.wrap.hidden = !isVisible(f.item, values, def); };

  const otherBox = (item, current, onText) => {
    const box = input({ type: 'text', class: 'input admi-other', placeholder: 'פרט', 'aria-label': `${item.label}: אחר`, value: otherText(current), maxlength: 300 });
    box.addEventListener('input', () => onText(box.value));
    return box;
  };

  function control(item, labelId) {
    const v = values[item.id];
    switch (item.type) {
      case 'text': case 'phone': case 'email': case 'number': {
        const c = input({ type: item.type === 'phone' ? 'tel' : item.type === 'email' ? 'email' : item.type === 'number' ? 'number' : 'text', value: v ?? '',
          placeholder: item.placeholder ?? '', 'aria-labelledby': labelId, dir: ['phone', 'email', 'number'].includes(item.type) ? 'ltr' : null,
          maxlength: item.type === 'text' ? (item.maxLength ?? 300) : null, min: item.min ?? null, max: item.max ?? null, autocomplete: 'off' });
        c.addEventListener('input', () => set(item, c.value.trim() ? c.value : undefined));
        return c;
      }
      case 'longtext': {
        const c = textarea({ rows: 3, value: v ?? '', placeholder: item.placeholder ?? '', 'aria-labelledby': labelId, maxlength: item.maxLength ?? 6000 });
        c.addEventListener('input', () => set(item, c.value.trim() ? c.value : undefined));
        return c;
      }
      case 'date': {
        const heb = el('span', { class: 'admi-heb', 'aria-live': 'polite' }, v ? hebrewDate(v) : '');
        const c = input({ type: 'date', value: v ?? '', 'aria-labelledby': labelId });
        c.addEventListener('input', () => { heb.textContent = c.value ? hebrewDate(c.value) : ''; set(item, c.value || undefined); });
        return el('div', { class: 'admi-date' }, c, heb);
      }
      case 'choice': {
        const name = `${group}-${item.id}`;
        const other = item.allowOther ? otherBox(item, v, text => { if (otherRadio.checked) set(item, `other:${text}`); }) : null;
        const radio = (value, label, checked) => {
          const r = el('input', { type: 'radio', name, value, checked });
          r.addEventListener('change', () => { if (other) other.disabled = value !== 'other'; set(item, value === 'other' ? `other:${other.value}` : value); });
          return [r, el('label', { class: 'check admi-option' }, r, el('span', {}, label))];
        };
        const list = (item.options ?? []).map(o => radio(o.id, o.label, v === o.id)[1]);
        let otherRadio = null;
        if (other) {
          const [r, label] = radio('other', 'אחר:', isOther(v));
          otherRadio = r;
          other.disabled = !isOther(v);
          list.push(el('div', { class: 'admi-other-row' }, label, other));
        }
        const clear = !item.required || staff ? el('button', { type: 'button', class: 'link-btn admi-clear', onclick: () => { for (const r of box.querySelectorAll('input[type=radio]')) r.checked = false; if (other) other.disabled = true; set(item, undefined); } }, 'נקה') : null;
        const box = el('div', { class: 'admi-options', role: 'radiogroup', 'aria-labelledby': labelId }, list, clear);
        return box;
      }
      case 'select': {
        const other = item.allowOther ? otherBox(item, v, text => set(item, `other:${text}`)) : null;
        const c = select([['', 'בחר…'], ...(item.options ?? []).map(o => [o.id, o.label]), ...(other ? [['other', 'אחר…']] : [])], { value: isOther(v) ? 'other' : (v ?? ''), 'aria-labelledby': labelId });
        if (other) other.hidden = !isOther(v);
        c.addEventListener('change', () => { if (other) other.hidden = c.value !== 'other'; set(item, c.value === 'other' ? `other:${other.value}` : c.value || undefined); if (c.value === 'other') other.focus(); });
        return el('div', { class: 'admi-select' }, c, other);
      }
      case 'multi': {
        const current = () => (Array.isArray(values[item.id]) ? values[item.id] : []);
        const boxes = [];
        const read = () => set(item, [...boxes.filter(b => b.box.checked && b.id !== 'other').map(b => b.id), ...(otherCheck?.checked ? [`other:${other.value}`] : [])]);
        const row = (id, label) => {
          const box = el('input', { type: 'checkbox', checked: id === 'other' ? current().some(isOther) : current().includes(id) });
          box.addEventListener('change', () => { if (id === 'other' && other) other.disabled = !box.checked; read(); });
          boxes.push({ id, box });
          return el('label', { class: 'check admi-option' }, box, el('span', {}, label));
        };
        const list = (item.options ?? []).map(o => row(o.id, o.label));
        let other = null; let otherCheck = null;
        if (item.allowOther) {
          other = otherBox(item, current().find(isOther), () => { if (otherCheck.checked) read(); });
          const label = row('other', 'אחר:');
          otherCheck = boxes.at(-1).box;
          other.disabled = !otherCheck.checked;
          list.push(el('div', { class: 'admi-other-row' }, label, other));
        }
        const all = on => { for (const b of boxes) if (b.id !== 'other') b.box.checked = on; if (!on && otherCheck) { otherCheck.checked = false; other.disabled = true; } read(); };
        // כלל של המערכת: לכל רשימת סימונים יש "בחר הכל" ו"נקה"
        const tools = el('div', { class: 'admi-tools' }, el('button', { type: 'button', class: 'link-btn', onclick: () => all(true) }, 'בחר הכל'), el('button', { type: 'button', class: 'link-btn', onclick: () => all(false) }, 'נקה'));
        return el('div', { class: 'admi-options', role: 'group', 'aria-labelledby': labelId }, tools, list);
      }
      case 'grid': {
        const current = () => (values[item.id] && typeof values[item.id] === 'object' ? values[item.id] : {});
        return el('div', { class: 'admi-gridq', role: 'group', 'aria-labelledby': labelId }, (item.rows ?? []).map(r => {
          const chips = el('div', { class: 'chips admi-scale', role: 'group', 'aria-label': r.label });
          const paint = () => { for (const b of chips.children) b.setAttribute('aria-pressed', String(current()[r.id] === b.dataset.value)); };
          for (const s of item.scale ?? []) {
            chips.append(el('button', { type: 'button', class: 'chip chip-sm', 'data-value': s.id, 'aria-pressed': 'false', onclick: () => {
              const next = { ...current() };
              if (next[r.id] === s.id) delete next[r.id]; else next[r.id] = s.id;
              set(item, Object.keys(next).length ? next : undefined);
              paint();
            } }, s.label));
          }
          paint();
          return el('div', { class: 'admi-gridrow' }, el('span', { class: 'admi-gridlabel' }, r.label), chips);
        }));
      }
      case 'consent': {
        const box = el('input', { type: 'checkbox', checked: v === true, 'aria-labelledby': labelId });
        box.addEventListener('change', () => set(item, box.checked ? true : undefined));
        return el('label', { class: 'check admi-consent' }, box, el('span', {}, 'מאשר'));
      }
      case 'photo': case 'file': {
        const list = el('div', { class: 'admv-files' });
        const ids = () => (Array.isArray(values[item.id]) ? values[item.id] : []);
        const max = item.type === 'photo' ? 1 : (item.maxFiles ?? 1);
        const paint = () => list.replaceChildren(...ids().map(id => el('span', { class: 'admi-file' }, fileTile(known.get(id) ?? { id, filename: 'קובץ מצורף', mime: item.type === 'photo' ? 'image/jpeg' : '' }),
          el('button', { type: 'button', class: 'icon-btn admi-file-x', 'aria-label': 'הסרת הקובץ', title: 'הסרה', onclick: () => { set(item, ids().filter(x => x !== id)); paint(); } }, icon('x', { size: 16 })))));
        const picker = el('input', { type: 'file', class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true', accept: item.type === 'photo' || item.accept === 'image' ? 'image/jpeg,image/png,image/webp' : item.accept === 'pdf' ? 'application/pdf' : 'image/jpeg,image/png,image/webp,application/pdf' });
        const err = el('p', { class: 'field-error', role: 'alert' });
        const add = button(item.type === 'photo' ? 'בחירת תמונה' : 'צירוף קובץ', () => picker.click(), { iconName: item.type === 'photo' ? 'image' : 'paperclip', size: 'sm' });
        if (!upload) { add.disabled = true; add.title = 'בתצוגה מקדימה לא מעלים קבצים'; }
        picker.addEventListener('change', async () => {
          const file = picker.files?.[0];
          picker.value = '';
          if (!file || !upload) return;
          err.textContent = '';
          add.disabled = true;
          try {
            const saved = await upload(item, file);
            known.set(saved.id, saved);
            set(item, max === 1 ? [saved.id] : [...ids(), saved.id].slice(-max));
            paint();
          } catch (error) { err.textContent = error.message; } finally { add.disabled = false; }
        });
        paint();
        return el('div', { class: 'admi-upload' }, list, add, picker, err);
      }
      default: return el('span', {});
    }
  }

  function renderItem(item) {
    if (item.type === 'info') {
      return el('div', { class: 'admi-info' }, item.label ? el('strong', {}, item.label) : null, item.help ? el('p', {}, item.help) : null);
    }
    if (!isInput(item)) return null;
    const labelId = nextId('admil');
    const err = el('p', { class: 'field-error', role: 'alert' });
    const wrap = el('div', { class: `admi-field${item.half ? ' is-half' : ''}${item.type === 'consent' ? ' is-consent' : ''}`, 'data-item': item.id },
      el('div', { class: 'admi-label', id: labelId }, item.label, item.required ? el('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null,
        item.sensitive ? el('span', { class: 'tag admi-tag' }, 'רגיש') : null),
      item.help ? el('p', { class: 'field-hint' }, item.help) : null,
      control(item, labelId), err);
    fields.set(item.id, { item, wrap, setError: message => { err.textContent = message ?? ''; wrap.classList.toggle('has-error', !!message); } });
    return wrap;
  }

  for (const p of page == null ? pages : [pages[Math.min(Math.max(page, 0), pages.length - 1)]]) {
    root.append(el('section', { class: 'admi-page' },
      p.title ? el('h3', { class: 'admi-page-title' }, p.title) : null,
      p.text ? el('p', { class: 'admi-page-text' }, p.text) : null,
      el('div', { class: 'admi-fields' }, p.items.map(renderItem))));
  }
  refresh();

  return {
    root,
    pages: pages.length,
    values: () => ({ ...values }),
    changed() {
      const out = {};
      for (const item of inputItems(def)) {
        if (stable(values[item.id]) === stable(initial[item.id])) continue;
        out[item.id] = isEmpty(item, values[item.id]) ? null : values[item.id];
      }
      return out;
    },
    setErrors(errors = {}) {
      let first = null;
      for (const [id, f] of fields) { f.setError(errors[id] ?? ''); if (errors[id] && !first) first = f.wrap; }
      first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      first?.querySelector('input, textarea, select, button')?.focus({ preventScroll: true });
    },
  };
}

// ===== הקלדה ותיקון בידי הצוות =====
/**
 * חלונית שבה הצוות מקליד טופס שהגיע על נייר (formId, ואפשר applicantId כדי לצרף לתיק קיים) או מתקן תשובות בטופס קיים (submissionId).
 * כל תשובה ששונתה נרשמת בהיסטוריה של המועמד (ישן ← חדש). onSaved({ id, applicantId, status }) נקרא אחרי שמירה שהצליחה.
 * @returns {Promise<{ close: () => void } | null>}
 */
export async function openSubmissionEditor({ submissionId = null, formId = null, applicantId = null, onSaved = () => {}, onClose = null } = {}) {
  let id = submissionId;
  let def; let initial = {}; let files = []; let title; let status = 'draft';
  try {
    if (id) {
      const data = await api('GET', `/api/admissions/submission?id=${encodeURIComponent(id)}&edit=1`);
      def = data.definition; initial = data.values ?? {}; files = data.files ?? []; title = data.form.title; status = data.submission.status; formId = data.form.id;
    } else {
      const data = await api('GET', `/api/admissions/form?id=${encodeURIComponent(formId)}`);
      if (!data.form.version) { toast('הטופס עוד לא פורסם. קודם מפרסמים אותו, ואז אפשר להקליד לתוכו.', { kind: 'error' }); return null; }
      def = data.form.published; title = data.form.title;
    }
  } catch (error) { toast(error.message, { kind: 'error' }); return null; }

  const err = el('p', { class: 'field-error', role: 'alert' });
  const note = el('p', { class: 'admi-note' }, id
    ? 'מתקנים רק את מה שצריך. כל שינוי נרשם בהיסטוריה של המועמד, עם הערך הקודם והחדש.'
    : 'מקלידים את התשובות כפי שהן בטופס. שאלות חובה שחסרות בנייר אינן עוצרות את השמירה: הן יסומנו כחסרות בתיק.');
  const save = async submit => {
    err.textContent = '';
    const answers = id ? form.changed() : form.values();
    if (id && !Object.keys(answers).length && !(submit && status === 'draft')) { d.close(); return; }
    try {
      const r = await api('POST', '/api/admissions/submission/save', { ...(id ? { id } : { formId, applicantId }), answers, submit });
      if (!r.ok) { form.setErrors(r.errors); err.textContent = 'יש תשובות שצריך לתקן (מסומנות למעלה). שום דבר לא נשמר.'; return; }
      id = r.id; status = r.status;
      d.close();
      toast(r.missing?.length ? `נשמר. חסרות ${r.missing.length} תשובות חובה.` : 'נשמר');
      onSaved(r);
    } catch (error) { err.textContent = error.message; }
  };
  /** קובץ בטופס שעוד לא נשמר: קודם נשמרת טיוטה (כדי שיהיה לאן לצרף), ואז הקובץ עולה */
  const upload = async (item, file) => {
    if (!id) {
      const r = await api('POST', '/api/admissions/submission/save', { formId, applicantId, answers: form.values(), submit: false });
      if (!r.ok) { form.setErrors(r.errors); throw new Error('לפני צירוף קובץ צריך לתקן את התשובות המסומנות.'); }
      id = r.id; initial = form.values();
    }
    const dataUrl = item.type === 'photo' ? (await preparePhoto(file)).full : await fileToDataUrl(file);
    return (await api('POST', '/api/admissions/file', { kind: 'answer', submissionId: id, itemId: item.id, filename: file.name, dataUrl })).file;
  };
  const form = formInputs(def, initial, { staff: true, upload, files });
  const actions = status === 'draft'
    ? [button('שמירה ושליחה לתיק', () => save(true), { variant: 'primary', iconName: 'check' }), button('שמירה כטיוטה', () => save(false)), button('ביטול', () => d.close(), { variant: 'quiet' })]
    : [button('שמירת התיקונים', () => save(false), { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })];
  const d = dialog({ title: id ? `תיקון תשובות: ${title}` : `הקלדת טופס: ${title}`, size: 'lg', body: el('div', { class: 'admi-dialog' }, note, form.root, err), actions, onClose });
  return d;
}
