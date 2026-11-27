// טופס פרטי תלמיד ומשפחה: לשונית "פרטים" בכרטיס התלמיד.
// כל שדה מקבל רק ערך בפורמט שלו: טלפון אמריקאי תמיד עם ‎+1, מייל בפורמט מייל, ורשימות סגורות לבחירה.
import { el, api, button, field, input, select, gematria, hebrewParts, hebrewYearMonths, hebrewMonthName, todayIso } from '../ui.mjs';
import { usPhone, intlPhone, validEmail } from '../phones.mjs';
import { shortFirstName } from '../names.mjs';
import { parentSameAsStudent, PARENT_CONTACT } from '../contact-checks.mjs';

let lookupsCache = null;
/** רשימות לבחירה (קבוצות, ישיבות, פנימיות, שנות קבוצה). נטענות פעם אחת. */
export async function lookups(force = false) {
  if (!lookupsCache || force) lookupsCache = api('GET', '/api/lookups').catch(error => { lookupsCache = null; throw error; });
  return lookupsCache;
}

const GREG_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
/** שנה עברית בכתיב מקובל: 5766 -> תשס״ו */
export const hebrewYear = y => gematria(Number(y) % 1000);
/** תאריך לידה עברי לתצוגה, מתוך "יום|חודש|שנה" */
export function hebrewBirthText(value) {
  if (!value) return null;
  const [d, m, y] = String(value).split('|');
  return `${gematria(Number(d))} ב${hebrewMonthName(m)} ${hebrewYear(y)}`;        // a stored "חשוון" is written "מרחשון"
}

/** מספר אמריקאי: הקידומת ‎+1 קבועה ואי אפשר לשנות אותה. מקלידים רק את 10 הספרות. */
export function usPhoneInput(value, { disabled = false } = {}) {
  const digits = v => String(v ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').slice(0, 10);
  const pretty = d => [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join('-');
  const box = input({ type: 'tel', inputmode: 'numeric', autocomplete: 'off', dir: 'ltr', placeholder: '929-555-0123', maxlength: 12, disabled, value: pretty(digits(value)) });
  box.addEventListener('input', () => {
    const d = digits(box.value);
    box.value = pretty(d);
  });
  const wrap = el('div', { class: 'phone-field', dir: 'ltr' }, el('span', { class: 'phone-prefix', 'aria-hidden': 'true' }, '+1'), box);
  Object.defineProperty(wrap, 'value', { get: () => { const d = digits(box.value); return d ? `+1${d}` : ''; } });
  wrap.check = () => { const d = digits(box.value); return !d || usPhone(d) ? null : 'צריך 10 ספרות אחרי ‎+1 (קידומת אזור ומספר)'; };
  wrap.inner = box;
  return wrap;
}

/** מספר מכל מדינה, עם קידומת מדינה (‎+972 וכדומה). מספר אמריקאי בן 10 ספרות מקבל ‎+1 אוטומטית. */
export function intlPhoneInput(value, { disabled = false } = {}) {
  const box = input({ type: 'tel', autocomplete: 'off', dir: 'ltr', placeholder: '+972-50-123-4567', maxlength: 20, disabled, value: value ?? '' });
  box.addEventListener('blur', () => { const n = intlPhone(box.value); if (n) box.value = n; });
  box.check = () => (!box.value.trim() || intlPhone(box.value) ? null : 'מספר לא תקין. מספר שאינו אמריקאי צריך קידומת מדינה, למשל ‎+972');
  return box;
}

export function emailInput(value, { disabled = false } = {}) {
  const box = input({ type: 'email', autocomplete: 'off', dir: 'ltr', inputmode: 'email', maxlength: 254, disabled, value: value ?? '', placeholder: 'name@example.com' });
  box.check = () => (!box.value.trim() || validEmail(box.value.trim()) ? null : 'כתובת המייל לא תקינה');
  return box;
}

/** תאריך לידה לועזי: יום, חודש בשמו, שנה */
function gregBirth(value, disabled) {
  const [y, m, d] = value ? value.split('-').map(Number) : [null, null, null];
  const thisYear = new Date().getFullYear();
  const day = select([['', 'יום'], ...Array.from({ length: 31 }, (_, i) => [i + 1, String(i + 1)])], { value: d ?? '', disabled, 'aria-label': 'יום לועזי' });
  const month = select([['', 'חודש'], ...GREG_MONTHS.map((n, i) => [i + 1, n])], { value: m ?? '', disabled, 'aria-label': 'חודש לועזי' });
  const year = select([['', 'שנה'], ...Array.from({ length: 40 }, (_, i) => [thisYear - 12 - i, String(thisYear - 12 - i)])], { value: y ?? '', disabled, 'aria-label': 'שנה לועזית' });
  const wrap = el('div', { class: 'date-3', role: 'group' }, day, month, year);
  const any = () => day.value || month.value || year.value;
  Object.defineProperty(wrap, 'value', { get: () => (day.value && month.value && year.value ? `${year.value}-${String(month.value).padStart(2, '0')}-${String(day.value).padStart(2, '0')}` : '') });
  wrap.check = () => {
    if (!any()) return null;
    if (!wrap.value) return 'צריך לבחור יום, חודש ושנה (או להשאיר הכל ריק)';
    return new Date(wrap.value + 'T12:00:00Z').toISOString().slice(0, 10) === wrap.value ? null : 'התאריך לא קיים בלוח';
  };
  return wrap;
}

// the calendar writes "מרחשון" (public/hebrew.mjs) and a stored date may hold "חשוון": the same month
const monthKey = name => String(name ?? '').replace(/[׳״'"\s]/g, '').replace(/^(מר)?חשוו?ן$/, 'חשון');
/**
 * תאריך לידה עברי, עם בורר שמכיר את לוח השנה (כמו באזור האישי): אחרי שנבחרה שנה מוצגים רק החודשים שהיו באותה שנה
 * (אדר א׳ ואדר ב׳ רק בשנה מעוברת), ואחרי שנבחר חודש מוצגים רק הימים שהיו בו (29 או 30).
 * התאריך נבחר בנפרד מהלועזי. כשהלועזי מולא והעברי ריק, מוצעת השלמה בלחיצה (מי שנולד אחרי השקיעה: היום שאחריו).
 */
function hebBirth(value, months, disabled, gregorian) {
  const [d0, m0, y0] = value ? String(value).split('|') : ['', '', ''];
  const thisHebYear = hebrewParts(todayIso()).year;
  const canon = name => months.find(n => monthKey(n) === monthKey(name)) ?? name;
  const day = select([], { disabled, 'aria-label': 'יום עברי' });
  const month = select([], { disabled, 'aria-label': 'חודש עברי' });
  const year = select([['', 'שנה'], ...Array.from({ length: 45 }, (_, i) => [thisHebYear - 10 - i, hebrewYear(thisHebYear - 10 - i)])], { value: y0, disabled, 'aria-label': 'שנה עברית' });
  const fill = (sel, options, keep) => {
    sel.replaceChildren(...options.map(([v, t]) => el('option', { value: v }, t)));
    sel.value = options.some(([v]) => String(v) === String(keep)) ? keep : '';
  };
  const sync = () => {
    const list = year.value ? hebrewYearMonths(Number(year.value)).map(m => ({ name: canon(m.name), days: m.days })) : months.map(n => ({ name: n, days: 30 }));
    fill(month, [['', 'חודש'], ...list.map(m => [m.name, hebrewMonthName(m.name)])], month.value);
    const days = list.find(m => m.name === month.value)?.days ?? 30;
    fill(day, [['', 'יום'], ...Array.from({ length: days }, (_, i) => [i + 1, gematria(i + 1)])], day.value);
  };
  // the value stays as stored (the list of the server, src/people.mjs); the label is how the system writes it ("מרחשון")
  fill(month, [['', 'חודש'], ...months.map(n => [n, hebrewMonthName(n)])], m0);
  fill(day, [['', 'יום'], ...Array.from({ length: 30 }, (_, i) => [i + 1, gematria(i + 1)])], d0);
  sync();
  // אם התאריך השמור לא קיים בשנה שנבחרה (למשל "אדר" בשנה מעוברת), משאירים את מה שנשמר כדי לא לאבד מידע
  if (m0 && !month.value) { month.append(el('option', { value: m0 }, hebrewMonthName(m0))); month.value = m0; }
  if (d0 && !day.value) { day.append(el('option', { value: d0 }, gematria(Number(d0)))); day.value = d0; }
  year.addEventListener('change', sync);
  month.addEventListener('change', sync);
  const suggest = el('button', { type: 'button', class: 'link-btn', hidden: true });
  const wrap = el('div', { style: { display: 'grid', gap: '6px' } }, el('div', { class: 'date-3', role: 'group' }, day, month, year), suggest);
  Object.defineProperty(wrap, 'value', { get: () => (day.value && month.value && year.value ? `${day.value}|${month.value}|${year.value}` : '') });
  wrap.check = () => ((day.value || month.value || year.value) && !wrap.value ? 'צריך לבחור יום, חודש ושנה (או להשאיר הכל ריק)' : null);
  // הצעה לפי התאריך הלועזי, רק כשהעברי עדיין ריק
  const offer = () => {
    const iso = gregorian?.value;
    if (disabled || wrap.value || !iso || gregorian.check?.()) { suggest.hidden = true; return; }
    const h = hebrewParts(iso);
    suggest.textContent = `לפי התאריך הלועזי: ${h.dayText} ב${h.month} ${h.yearText}. למילוי (מי שנולד אחרי השקיעה: היום שאחריו)`;
    suggest.hidden = false;
    suggest.onclick = () => {
      year.value = String(h.year); sync(); month.value = canon(h.month); sync(); day.value = String(h.day);
      suggest.hidden = true;
      wrap.dispatchEvent(new Event('change', { bubbles: true }));
    };
  };
  gregorian?.addEventListener('change', offer);
  wrap.addEventListener('change', e => { if (e.target !== wrap) offer(); });
  offer();
  return wrap;
}

/**
 * בונה את הטופס המלא. מחזיר { node, changes(), validate(), dirty(), commit() }.
 * student: האובייקט מ־/api/student. sections: אילו חלקים להציג.
 */
export function studentForm(student, look, { canEdit = true, sections = ['student', 'contact', 'dorm', 'family'] } = {}) {
  const s = student; const f = s.family ?? {};
  const off = !canEdit;
  const c = {};   // פקדי התלמיד
  const p = {};   // פקדי המשפחה
  const fields = new Map();
  const reg = (bag, key, control, label, opts = {}) => { bag[key] = control; const wrap = field(label, control.inner ?? control, opts); fields.set(control, wrap); return wrap; };
  const text = (value, attrs = {}) => input({ value: value ?? '', disabled: off, ...attrs });
  const opt = (rows, empty = 'לא נבחר') => [['', empty], ...rows.map(r => [r.id, r.name])];

  const greg = gregBirth(s.birthDate, off);
  const wide = node => { node.classList.add('field-wide'); return node; };
  const parts = {
    student: () => el('fieldset', { class: 'form-section' }, el('legend', {}, 'התלמיד'), el('div', { class: 'form-grid' },
      reg(c, 'lastName', text(s.lastName, { maxlength: 60 }), 'שם משפחה', { required: true }),
      reg(c, 'firstNameFull', text(s.firstNameFull, { maxlength: 80 }), 'שם פרטי מלא', { required: true, hint: 'מוצג בכרטיס התלמיד, למשל: מנחם מענדל' }),
      reg(c, 'firstName', text(s.firstName, { maxlength: 80 }), 'שם פרטי לתצוגה', { required: true, hint: 'מוצג במסד התלמידים ובמסך הרישום. מחושב מהשם המלא (מנחם מענדל ← מ״מ), ואפשר לשנות ידנית.' }),
      reg(c, 'nickname', text(s.nickname, { maxlength: 60 }), 'כינוי מבדיל'),
      reg(c, 'lastNameEn', text(s.lastNameEn, { dir: 'ltr', maxlength: 60 }), 'שם משפחה באנגלית'),
      reg(c, 'firstNameEn', text(s.firstNameEn, { dir: 'ltr', maxlength: 80 }), 'שם פרטי באנגלית'),
      reg(c, 'groupId', select(opt(look.groups), { value: s.groupId ?? '', disabled: off }), 'קבוצת רישום'),
      reg(c, 'yeshivaId', select(opt(look.yeshivot), { value: s.yeshivaId ?? '', disabled: off }), 'ישיבת המוצא'),
      reg(c, 'kvutzaYear', select([['', 'לא נבחר'], ...look.kvutzaYears.map(y => [y, y])], { value: s.kvutzaYear ?? '', disabled: off }), 'שנת קבוצה'),
      wide(reg(c, 'birthHebrew', hebBirth(s.birthHebrewManual, look.hebrewMonths, off, greg), 'תאריך לידה עברי', { hint: 'בוחרים שנה, ואז מוצגים רק החודשים והימים שהיו באותה שנה.' })),
      wide(reg(c, 'birthDate', greg, 'תאריך לידה לועזי')))),
    contact: () => el('fieldset', { class: 'form-section' }, el('legend', {}, 'פרטי קשר של התלמיד'), el('div', { class: 'form-grid' },
      reg(c, 'phone', usPhoneInput(s.phone, { disabled: off }), 'פלאפון אמריקאי', { hint: 'הקידומת ‎+1 קבועה' }),
      reg(c, 'phoneAlt', intlPhoneInput(s.phoneAlt, { disabled: off }), 'פלאפון נוסף', { hint: 'עם קידומת מדינה, למשל ‎+972' }),
      reg(c, 'email', emailInput(s.email, { disabled: off }), 'מייל'))),
    dorm: () => el('fieldset', { class: 'form-section' }, el('legend', {}, 'פנימייה'), el('div', { class: 'form-grid' },
      reg(c, 'dormId', select(opt(look.dorms.filter(d => d.is_active || d.id === s.dormId), 'ללא שיבוץ'), { value: s.dormId ?? '', disabled: off }), 'שיבוץ פנימייה'),
      reg(c, 'dormRoom', text(s.dormRoom, { maxlength: 40 }), 'חדר / יחידה'))),
    family: () => el('fieldset', { class: 'form-section' }, el('legend', {}, 'הורים'), el('div', { class: 'form-grid' },
      reg(p, 'father', text(f.father, { maxlength: 80 }), 'שם האב'),
      reg(p, 'fatherPhone', intlPhoneInput(f.fatherPhone, { disabled: off }), 'טלפון האב'),
      reg(p, 'fatherEmail', emailInput(f.fatherEmail, { disabled: off }), 'מייל האב'),
      reg(p, 'fatherOccupation', text(f.fatherOccupation, { maxlength: 120 }), 'עיסוק האב'),
      reg(p, 'mother', text(f.mother, { maxlength: 80 }), 'שם האם'),
      reg(p, 'motherPhone', intlPhoneInput(f.motherPhone, { disabled: off }), 'טלפון האם'),
      reg(p, 'motherEmail', emailInput(f.motherEmail, { disabled: off }), 'מייל האם'),
      reg(p, 'motherOccupation', text(f.motherOccupation, { maxlength: 120 }), 'עיסוק האם'),
      reg(p, 'parentsPhoneAlt', intlPhoneInput(f.parentsPhoneAlt, { disabled: off }), 'טלפון נוסף של ההורים', { hint: 'למשל טלפון הבית' }),
      reg(p, 'address', text(f.address, { maxlength: 160 }), 'כתובת'),
      reg(p, 'city', text(f.city, { maxlength: 80 }), 'עיר'),
      reg(p, 'country', text(f.country, { maxlength: 60 }), 'מדינה'),
      reg(p, 'postalCode', text(f.postalCode, { dir: 'ltr', maxlength: 16 }), 'מיקוד'))),
  };
  const node = el('div', { class: 'page' }, sections.map(key => parts[key]()));
  // task 6.10: a parent's e-mail or phone that is the student's own, marked under the field, also while typing (the staff's form only)
  const marks = new Map();
  const markSame = () => {
    const same = parentSameAsStudent({ email: c.email?.value ?? s.email, phone: c.phone?.value ?? s.phone, phoneAlt: c.phoneAlt?.value ?? s.phoneAlt },
      Object.fromEntries(PARENT_CONTACT.map(([k]) => [k, p[k]?.value ?? f[k]])));
    for (const [k] of PARENT_CONTACT) {
      const wrap = p[k] ? fields.get(p[k]) : null;
      if (!wrap) continue;
      const hit = same.find(x => x.field === k);
      if (!marks.has(k)) { const m = el('p', { class: 'field-hint', style: { color: 'var(--late)', fontWeight: '700' }, hidden: true }); wrap.insertBefore(m, wrap.querySelector('.field-error')); marks.set(k, m); }
      marks.get(k).textContent = hit?.text ?? '';
      marks.get(k).hidden = !hit;
    }
  };
  if (sections.includes('family')) { markSame(); node.addEventListener('input', markSame); node.addEventListener('change', markSame); }
  // השם לתצוגה עוקב אחרי השם המלא לפי הקיצורים הנהוגים, כל עוד לא שינו אותו ידנית
  if (c.firstNameFull && c.firstName) {
    let auto = shortFirstName(c.firstNameFull.value);
    c.firstNameFull.addEventListener('input', () => {
      const next = shortFirstName(c.firstNameFull.value);
      if (!c.firstName.value.trim() || c.firstName.value.trim() === auto) { c.firstName.value = next; c.firstName.dispatchEvent(new Event('input', { bubbles: true })); }
      auto = next;
    });
  }
  const read = bag => Object.fromEntries(Object.entries(bag).map(([k, control]) => [k, typeof control.value === 'string' ? control.value.trim() : control.value]));
  let snapC = read(c); let snapP = read(p);
  const diff = (now, snap) => Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== snap[k]));
  return {
    node,
    /** כל הערכים בטופס (לתלמיד חדש): { student, family } */
    values: () => ({ student: read(c), family: read(p) }),
    dirty: () => Object.keys(diff(read(c), snapC)).length + Object.keys(diff(read(p), snapP)).length > 0,
    /** בודק את כל השדות, מציג שגיאה ליד כל שדה שגוי, וממקד בראשון */
    validate() {
      let first = null;
      for (const [control, wrap] of fields) {
        let message = control.check?.() ?? null;
        if (!message && (control === c.lastName || control === c.firstName || control === c.firstNameFull) && !control.value.trim()) message = 'שדה חובה';
        wrap.setError(message);
        if (message && !first) first = control.inner ?? control;
      }
      if (first) { (first.querySelector?.('select, input') ?? first).focus?.(); return false; }
      return true;
    },
    async save(id) {
      const sc = diff(read(c), snapC); const pc = diff(read(p), snapP);
      if (Object.keys(sc).length) await api('POST', '/api/student/save', { id, changes: sc });
      if (Object.keys(pc).length) await api('POST', '/api/family/save', { studentId: id, changes: pc });
      snapC = read(c); snapP = read(p);
      return Object.keys(sc).length + Object.keys(pc).length;
    },
  };
}
