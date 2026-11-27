// ציור שאלות של טופס מתוך ההגדרה (public/adm-form-core.mjs): כל סוגי השאלות, שאלות מותנות, בדיקה ליד השדה, וסיכום לקריאה.
// הקובץ לא יודע דבר על שמירה או על השרת: הוא מקבל env ומודיע לו על כל שינוי.
//
// env = {
//   def, answers,                                  ההגדרה, והתשובות (אובייקט חי: השדות קוראים ממנו וכותבים אליו דרך set)
//   set(id, value, { final }),                     שינוי תשובה. final: המשתמש סיים עם השדה (יצא ממנו, בחר אפשרות)
//   strict(),                                      האם להציג גם "שאלת חובה" (אחרי ניסיון להמשיך לעמוד הבא)
//   files: { src(id), meta(id), upload(item, { filename, dataUrl, blob }) → { value }, remove(item, fileId) → { value } },
//   contacts: { isVerified(kind, value), verify(kind, value, done) } | null,
// }
import { T } from './strings.mjs';
import { el, clear, icon, lines, uid, button, linkButton } from './dom.mjs';
import { preparePhoto, fileToDataUrl } from './photo.mjs';
import { cleanAnswer, isEmpty, isVisible, isInput, isOther, otherText, answerText, emailSuggestion, stripInvisible, pagesOf, LIMITS } from '/adm-form-core.mjs';
import { intlPhone, formatPhone } from '/phones.mjs';
import { hebrewDate } from '/hebrew.mjs';

const FILE_MAX = 8_000_000;
const pad = n => String(n).padStart(2, '0');

/** הודעת השגיאה של תשובה, או ''. strict: גם שאלת חובה שלא נענתה היא שגיאה. */
export function itemError(item, value, env, { strict = true } = {}) {
  if (!isVisible(item, env.answers, env.def)) return '';
  const r = cleanAnswer(item, value);
  if (r.error) return r.error;
  if (item.type === 'grid') return strict && item.required && (item.rows ?? []).some(row => !r.value?.[row.id]) ? T.form.gridPick : '';
  if (strict && item.required && isEmpty(item, r.value)) return item.type === 'consent' ? T.form.mustConsent : T.form.required;
  return '';
}

// ===== סוגי השאלות =====
function text(item, env, f) {
  const input = el('input', { class: 'input', id: f.id, type: 'text', maxlength: item.maxLength || LIMITS.text, placeholder: item.placeholder, autocomplete: 'off', 'aria-describedby': f.describedBy, enterkeyhint: 'next' });
  input.addEventListener('input', () => f.change(input.value));
  input.addEventListener('blur', () => { const clean = input.value.trim().replace(/\s+/g, ' '); if (clean !== input.value) input.value = clean; f.commit(clean); });
  return { control: input, inputs: [input], labelFor: f.id, focus: () => input.focus(), sync: () => { input.value = env.answers[item.id] ?? ''; } };
}

function longtext(item, env, f) {
  const max = Math.min(item.maxLength || LIMITS.longtext, LIMITS.longtext);
  const input = el('textarea', { class: 'input', id: f.id, rows: 3, maxlength: max, placeholder: item.placeholder, 'aria-describedby': f.describedBy });
  const count = el('p', { class: 'q-count', hidden: true });
  const fit = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(520, input.scrollHeight + 2)}px`;
    count.hidden = input.value.length < max * 0.8;
    count.textContent = count.hidden ? '' : T.form.chars(input.value.length, max);
  };
  input.addEventListener('input', () => { f.change(input.value); fit(); });
  input.addEventListener('blur', () => f.commit(input.value.trim()));
  return { control: el('div', { class: 'stack' }, input, count), inputs: [input], labelFor: f.id, focus: () => input.focus(), sync: () => { input.value = env.answers[item.id] ?? ''; requestAnimationFrame(fit); } };
}

function number(item, env, f) {
  const input = el('input', { class: 'input input-short ltr', id: f.id, type: 'text', inputmode: 'decimal', dir: 'ltr', autocomplete: 'off', 'aria-describedby': f.describedBy });
  input.addEventListener('input', () => f.change(input.value));
  input.addEventListener('blur', () => f.commit(input.value.trim()));
  return { control: input, inputs: [input], labelFor: f.id, focus: () => input.focus(), sync: () => { input.value = env.answers[item.id] ?? ''; } };
}

/** שדה "אחר": הטקסט שליד האפשרות */
const otherInput = () => el('input', { class: 'input other-text', type: 'text', maxlength: LIMITS.text, 'aria-label': T.form.otherText, placeholder: T.form.otherText, autocomplete: 'off' });

function choice(item, env, f) {
  const radios = [];
  const other = item.allowOther ? otherInput() : null;
  const clearBtn = item.required ? null : linkButton(T.form.clearChoice, () => { f.commit(''); sync(); });
  const option = (value, label) => {
    const radio = el('input', { type: 'radio', name: f.id, value });
    radio.addEventListener('change', () => {
      if (value === 'other') { f.change(`other:${other.value}`); sync(); other.focus(); } else { f.commit(value); sync(); }
    });
    radios.push(radio);
    return el('label', { class: 'opt' }, radio, el('span', { class: 'opt-text' }, label));
  };
  const list = (item.options ?? []).map(o => option(o.id, o.label));
  if (other) {
    list.push(option('other', T.form.other));
    other.addEventListener('input', () => f.change(`other:${other.value}`));
    other.addEventListener('blur', () => { if (isOther(env.answers[item.id])) f.commit(`other:${other.value.trim()}`); });
  }
  function sync() {
    const v = env.answers[item.id];
    for (const r of radios) r.checked = isOther(v) ? r.value === 'other' : r.value === v;
    if (other) { other.hidden = !isOther(v); if (document.activeElement !== other) other.value = otherText(v); }
    if (clearBtn) clearBtn.hidden = isEmpty(item, v);
  }
  return { control: el('div', { class: 'stack' }, el('div', { class: 'opts', role: 'radiogroup', 'aria-labelledby': `${f.id}-l`, 'aria-describedby': f.describedBy }, list), other, clearBtn),
    inputs: radios, focus: () => (radios.find(r => r.checked) ?? radios[0])?.focus(), sync };
}

function select(item, env, f) {
  const other = item.allowOther ? otherInput() : null;
  const input = el('select', { class: 'input', id: f.id, 'aria-describedby': f.describedBy },
    el('option', { value: '' }, T.form.choose), (item.options ?? []).map(o => el('option', { value: o.id }, o.label)), other ? el('option', { value: 'other' }, T.form.other) : null);
  input.addEventListener('change', () => {
    if (input.value === 'other') { f.change(`other:${other.value}`); sync(); other.focus(); } else { f.commit(input.value); sync(); }
  });
  if (other) {
    other.addEventListener('input', () => f.change(`other:${other.value}`));
    other.addEventListener('blur', () => { if (isOther(env.answers[item.id])) f.commit(`other:${other.value.trim()}`); });
  }
  function sync() {
    const v = env.answers[item.id];
    input.value = isOther(v) ? 'other' : v ?? '';
    if (other) { other.hidden = !isOther(v); if (document.activeElement !== other) other.value = otherText(v); }
  }
  return { control: el('div', { class: 'stack' }, input, other), inputs: [input], labelFor: f.id, focus: () => input.focus(), sync };
}

function multi(item, env, f) {
  const boxes = [];
  const other = item.allowOther ? otherInput() : null;
  let otherBox = null;
  const read = () => {
    const out = boxes.filter(b => b.checked && b.value !== 'other').map(b => b.value);
    if (otherBox?.checked) out.push(`other:${other.value.trim()}`);
    return out;
  };
  const option = (value, label) => {
    const box = el('input', { type: 'checkbox', value });
    box.addEventListener('change', () => { if (other) other.hidden = !otherBox.checked; f.commit(read()); if (value === 'other' && box.checked) other.focus(); });
    boxes.push(box);
    if (value === 'other') otherBox = box;
    return el('label', { class: 'opt' }, box, el('span', { class: 'opt-text' }, label));
  };
  const list = (item.options ?? []).map(o => option(o.id, o.label));
  if (other) {
    list.push(option('other', T.form.other));
    other.addEventListener('input', () => f.change(read()));
    other.addEventListener('blur', () => f.commit(read()));
  }
  // כל רשימת תיבות סימון מקבלת "בחר הכל" ו"נקה"
  const tools = el('div', { class: 'opt-tools' },
    linkButton(T.form.selectAll, () => { for (const b of boxes) if (b.value !== 'other') b.checked = true; f.commit(read()); }),
    linkButton(T.form.clear, () => { for (const b of boxes) b.checked = false; if (other) { other.value = ''; other.hidden = true; } f.commit(read()); }));
  function sync() {
    const v = Array.isArray(env.answers[item.id]) ? env.answers[item.id] : [];
    const extra = v.find(isOther);
    for (const b of boxes) b.checked = b.value === 'other' ? extra !== undefined : v.includes(b.value);
    if (other) { other.hidden = extra === undefined; if (document.activeElement !== other) other.value = otherText(extra); }
  }
  return { control: el('div', { class: 'stack' }, tools, el('div', { class: 'opts', role: 'group', 'aria-labelledby': `${f.id}-l`, 'aria-describedby': f.describedBy }, list), other),
    inputs: boxes, focus: () => boxes[0]?.focus(), sync };
}

/** טבלת דירוג: במסך רחב טבלה (שורה לכל נושא, עמודה לכל ערך), ובטלפון כרטיס לכל שורה */
function grid(item, env, f) {
  const scale = item.scale ?? [];
  const radios = [];
  const rowNodes = new Map();
  const current = () => (env.answers[item.id] && typeof env.answers[item.id] === 'object' ? env.answers[item.id] : {});
  const rows = (item.rows ?? []).map(row => {
    const rid = `${f.id}-${row.id}`;
    const node = el('div', { class: 'grid-row', role: 'radiogroup', 'aria-labelledby': `${rid}-l` }, el('div', { class: 'grid-row-label', id: `${rid}-l` }, row.label),
      el('div', { class: 'grid-cells' }, scale.map(s => {
        const radio = el('input', { type: 'radio', name: rid, value: s.id, dataset: { row: row.id } });
        radio.addEventListener('change', () => { f.commit({ ...current(), [row.id]: s.id }); mark(); });
        radios.push(radio);
        return el('label', { class: 'grid-cell' }, radio, el('span', { class: 'grid-cell-text' }, s.label));
      })));
    rowNodes.set(row.id, node);
    return node;
  });
  const mark = () => { const v = current(); for (const [id, node] of rowNodes) node.classList.toggle('grid-row-missing', control.classList.contains('grid-strict') && !v[id]); };
  const control = el('div', { class: 'grid-q', style: { '--cols': String(scale.length) }, role: 'group', 'aria-labelledby': `${f.id}-l`, 'aria-describedby': f.describedBy },
    el('div', { class: 'grid-head', 'aria-hidden': 'true' }, el('span', {}), el('div', { class: 'grid-cells' }, scale.map(s => el('span', { class: 'grid-head-cell' }, s.label)))), rows);
  return { control, inputs: [], focus: () => (radios.find(r => !current()[r.dataset.row]) ?? radios[0])?.focus(),
    sync: () => { const v = current(); for (const r of radios) r.checked = v[r.dataset.row] === r.value; mark(); },
    onError: message => { control.classList.toggle('grid-strict', !!message); mark(); } };
}

/** תאריך לועזי בשלוש רשימות (יום, חודש, שנה), והתאריך העברי לצידו */
function date(item, env, f) {
  const birth = item.role === 'birthDate';
  const thisYear = new Date().getFullYear();
  const years = birth ? Array.from({ length: 51 }, (_, i) => thisYear - 10 - i) : Array.from({ length: 104 }, (_, i) => thisYear + 3 - i);
  const pick = (label, options) => el('select', { class: 'input', 'aria-label': label }, el('option', { value: '' }, label), options.map(([v, t]) => el('option', { value: v }, t)));
  const day = pick(T.date.day, Array.from({ length: 31 }, (_, i) => [i + 1, String(i + 1)]));
  const month = pick(T.date.month, T.date.months.map((m, i) => [i + 1, m]));
  const year = pick(T.date.year, years.map(y => [y, String(y)]));
  const heb = el('p', { class: 'date-heb', role: 'status' });
  const showHebrew = iso => {
    let h = '';
    try { h = iso && !cleanAnswer({ type: 'date' }, iso).error ? hebrewDate(iso) : ''; } catch { h = ''; }
    heb.textContent = h ? T.date.hebrew(h) : '';
  };
  const changed = () => {
    if (!day.value || !month.value || !year.value) { f.change(''); showHebrew(''); return; }
    const iso = `${year.value}-${pad(month.value)}-${pad(day.value)}`;
    f.commit(iso);
    showHebrew(iso);
  };
  for (const s of [day, month, year]) s.addEventListener('change', changed);
  return { control: el('div', { class: 'stack' }, el('div', { class: 'date-row', role: 'group', 'aria-labelledby': `${f.id}-l`, 'aria-describedby': f.describedBy }, day, month, year), heb,
    birth ? el('p', { class: 'q-help' }, T.date.sunset) : null),
    inputs: [day, month, year], focus: () => day.focus(),
    sync: () => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(env.answers[item.id] ?? '');
      if (m && !years.includes(Number(m[1]))) year.append(el('option', { value: Number(m[1]) }, m[1]));
      year.value = m ? String(Number(m[1])) : ''; month.value = m ? String(Number(m[2])) : ''; day.value = m ? String(Number(m[3])) : '';
      showHebrew(m ? m[0] : '');
    } };
}

/** השורה שמתחת לשדה של טלפון או מייל: "מאומת", או קישור לאימות בקוד */
function contactNote(kind, env, note, value, redraw) {
  if (!value || !env.contacts) return;
  if (env.contacts.isVerified(kind, value)) note.append(el('span', { class: 'ok-chip' }, icon('check', { size: 16 }), T.contact.verified));
  else if (env.contacts.verify) note.append(linkButton(T.contact.verify, () => env.contacts.verify(kind, value, redraw)));
}

function phone(item, env, f) {
  const note = el('div', { class: 'q-note', id: `${f.id}-n` });
  const input = el('input', { class: 'input ltr', id: f.id, type: 'tel', inputmode: 'tel', dir: 'ltr', autocomplete: 'off', 'aria-describedby': `${f.describedBy} ${f.id}-n` });
  const draw = () => { clear(note); contactNote('phone', env, note, intlPhone(stripInvisible(env.answers[item.id] ?? '')), draw); };
  input.addEventListener('input', () => f.change(input.value));
  input.addEventListener('blur', () => {
    const raw = stripInvisible(input.value).trim();
    const value = intlPhone(raw);
    if (value) input.value = formatPhone(value);          // המספר חוזר לשדה בצורה שבה הוא נשמר
    f.commit(value ?? raw);
    draw();
  });
  return { control: el('div', { class: 'stack' }, input, note), inputs: [input], labelFor: f.id, focus: () => input.focus(),
    sync: () => { const v = env.answers[item.id] ?? ''; input.value = intlPhone(v) ? formatPhone(v) : v; draw(); } };
}

function email(item, env, f) {
  const note = el('div', { class: 'q-note', id: `${f.id}-n` });
  const input = el('input', { class: 'input ltr', id: f.id, type: 'email', inputmode: 'email', dir: 'ltr', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', 'aria-describedby': `${f.describedBy} ${f.id}-n` });
  const draw = () => {
    clear(note);
    const value = env.answers[item.id] ?? '';
    const fix = value ? emailSuggestion(value) : null;
    // הצעה בלבד: המשתמש מחליט אם לתקן
    if (fix && fix !== value) note.append(el('span', { class: 'suggest' }, T.contact.suggest(fix), ' ', linkButton(T.contact.accept, () => { input.value = fix; f.commit(fix); draw(); })));
    if (!cleanAnswer(item, value).error) contactNote('email', env, note, value, draw);
  };
  input.addEventListener('input', () => f.change(input.value));
  input.addEventListener('blur', () => {
    const value = stripInvisible(input.value).replace(/\s+/g, '').toLowerCase();
    input.value = value;
    f.commit(value);
    draw();
  });
  return { control: el('div', { class: 'stack' }, input, note), inputs: [input], labelFor: f.id, focus: () => input.focus(), sync: () => { input.value = env.answers[item.id] ?? ''; draw(); } };
}

function photo(item, env, f) {
  const frame = el('div', { class: 'photo-frame' });
  const status = el('p', { class: 'q-help', role: 'status' });
  const input = el('input', { class: 'file-input', type: 'file', accept: 'image/*', tabindex: '-1', 'aria-hidden': 'true' });
  const pick = button(T.upload.choosePhoto, () => input.click(), { iconName: 'upload' });
  pick.setAttribute('aria-describedby', f.describedBy);
  const draw = () => {
    const id = (Array.isArray(env.answers[item.id]) ? env.answers[item.id] : [])[0];
    clear(frame).append(id ? el('img', { class: 'photo-img', src: env.files.src(id), alt: T.upload.photoAlt }) : icon('user', { size: 48, className: 'photo-empty' }));
    pick.querySelector('.btn-text').textContent = id ? T.upload.replacePhoto : T.upload.choosePhoto;
  };
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    f.show('');
    if (file.type && !file.type.startsWith('image/')) { f.show(T.upload.notImage); return; }
    pick.disabled = true;
    try {
      status.textContent = T.upload.preparing;
      let ready;
      try { ready = await preparePhoto(file); } catch { f.show(T.upload.bad); return; }
      status.textContent = T.upload.uploading;
      const r = await env.files.upload(item, { filename: file.name || 'photo.jpg', ...ready });
      f.commit(r.value);
    } catch (e) { f.show(e.message); } finally { status.textContent = ''; pick.disabled = false; draw(); }
  });
  return { control: el('div', { class: 'photo' }, frame, el('div', { class: 'stack' }, pick, status, input)), inputs: [], focus: () => pick.focus(), sync: draw };
}

function file(item, env, f) {
  const max = Math.min(item.maxFiles || 1, LIMITS.files);
  const accept = item.accept === 'image' ? 'image/*' : item.accept === 'pdf' ? 'application/pdf' : 'image/*,application/pdf';
  const list = el('ul', { class: 'file-list' });
  const status = el('p', { class: 'q-help', role: 'status' });
  const input = el('input', { class: 'file-input', type: 'file', accept, tabindex: '-1', 'aria-hidden': 'true' });
  const add = button(T.upload.addFile, () => input.click(), { iconName: 'upload' });
  add.setAttribute('aria-describedby', f.describedBy);
  const ids = () => (Array.isArray(env.answers[item.id]) ? env.answers[item.id] : []);
  const draw = () => {
    clear(list).append(ids().map(id => {
      const meta = env.files.meta(id);
      const name = meta?.filename || T.upload.file;
      return el('li', { class: 'file-row' }, icon('file', { size: 18 }), el('a', { class: 'file-name', href: env.files.src(id), target: '_blank', rel: 'noopener' }, name),
        el('button', { type: 'button', class: 'icon-btn', 'aria-label': T.upload.removeNamed(name), onclick: async () => {
          try { const r = await env.files.remove(item, id); f.commit(r.value); } catch (e) { f.show(e.message); }
          draw();
        } }, icon('x', { size: 18 })));
    }));
    list.hidden = !ids().length;
    add.hidden = ids().length >= max;
  };
  input.addEventListener('change', async () => {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) return;
    f.show('');
    const isImage = chosen.type.startsWith('image/');
    const isPdf = chosen.type === 'application/pdf' || /\.pdf$/i.test(chosen.name);
    if (item.accept === 'image' && !isImage) { f.show(T.upload.notImage); return; }
    if (item.accept === 'pdf' && !isPdf) { f.show(T.upload.notPdf); return; }
    if (!isImage && !isPdf) { f.show(T.upload.types); return; }
    add.disabled = true;
    try {
      let ready;
      if (isImage) {
        status.textContent = T.upload.preparing;
        try { ready = await preparePhoto(chosen, { max: 2200, maxBytes: 3_500_000 }); } catch { f.show(T.upload.bad); return; }
      } else {
        if (chosen.size > FILE_MAX) { f.show(T.upload.tooBig(8)); return; }
        ready = { dataUrl: await fileToDataUrl(chosen), blob: chosen };
      }
      status.textContent = T.upload.uploading;
      const r = await env.files.upload(item, { filename: chosen.name || 'file', ...ready });
      f.commit(r.value);
    } catch (e) { f.show(e.message); } finally { status.textContent = ''; add.disabled = false; draw(); }
  });
  return { control: el('div', { class: 'stack' }, list, add, max > 1 ? el('p', { class: 'q-help' }, T.upload.max(max)) : null, status, input), inputs: [], focus: () => add.focus(), sync: draw };
}

function consent(item, env, f) {
  const box = el('input', { type: 'checkbox', id: f.id, 'aria-describedby': f.describedBy });
  box.addEventListener('change', () => f.commit(box.checked));
  const parts = String(item.label ?? '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  return { control: el('label', { class: 'consent', for: f.id }, box, el('span', { class: 'consent-text' }, parts.map(s => el('span', { class: 'block' }, s)), item.required ? null : el('span', { class: 'q-opt' }, T.common.optional))),
    inputs: [box], ownLabel: true, focus: () => box.focus(), sync: () => { box.checked = env.answers[item.id] === true; } };
}

const BUILD = { text, longtext, number, choice, select, multi, grid, date, phone, email, photo, file, consent };

/** טקסט הסבר בין השאלות: label = כותרת (לא חובה), help = הפסקה */
export function infoBlock(item) {
  return el('div', { class: 'q q-info', dataset: { item: item.id } }, item.label ? el('h3', { class: 'info-title' }, item.label) : null, lines(item.help));
}

/**
 * שדה של שאלה אחת. מחזיר בקר: { item, node, focus(), sync(), validate(strict) → הודעה, setVisible(on), setError(msg) }
 */
export function createField(item, env) {
  const id = uid('q');
  const error = el('p', { class: 'q-error', id: `${id}-e`, role: 'alert' });
  const help = item.help ? el('div', { class: 'q-help', id: `${id}-h` }, lines(item.help)) : null;
  const node = el('div', { class: `q q-${item.type}${item.half ? ' q-half' : ''}`, dataset: { item: item.id } });
  const ctl = { item, node, id };
  const show = message => {
    error.textContent = message || '';
    node.classList.toggle('q-bad', !!message);
    for (const input of ctl.inputs ?? []) { if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
    ctl.onError?.(message || '');
  };
  const f = { id, describedBy: [help ? `${id}-h` : null, `${id}-e`].filter(Boolean).join(' '), show,
    change: value => env.set(item.id, value, { final: false }),
    commit: value => { env.set(item.id, value, { final: true }); show(itemError(item, value, env, { strict: env.strict() })); } };
  Object.assign(ctl, (BUILD[item.type] ?? text)(item, env, f));
  const optional = item.required ? null : el('span', { class: 'q-opt' }, T.common.optional);
  const label = ctl.ownLabel ? null : ctl.labelFor ? el('label', { class: 'q-label', for: ctl.labelFor }, item.label, optional) : el('div', { class: 'q-label', id: `${id}-l` }, item.label, optional);
  for (const child of [label, help, ctl.control, error]) if (child) node.append(child);     // append מקומי מדלג על null (append מובנה היה כותב "null")
  ctl.validate = (strict = true) => { const message = itemError(item, env.answers[item.id], env, { strict }); show(message); return message; };
  ctl.setVisible = on => { node.hidden = !on; };
  ctl.setError = show;
  ctl.sync();
  return ctl;
}

/**
 * עמוד אחד של הטופס: השאלות לפי הסדר, שאלות מותנות מופיעות ונעלמות לפי התשובות.
 * @returns {{ node, fields, refresh(), validate() → בקרי השדות שיש בהם שגיאה }}
 */
export function renderPage(page, env) {
  const fields = [];
  const node = el('div', { class: 'q-grid' });
  for (const item of page.items) {
    if (!isInput(item)) { if (item.type === 'info') node.append(infoBlock(item)); continue; }
    const field = createField(item, env);
    fields.push(field);
    node.append(field.node);
  }
  const refresh = () => { for (const field of fields) field.setVisible(isVisible(field.item, env.answers, env.def)); };
  refresh();
  return { node, fields, refresh, validate: () => fields.filter(field => isVisible(field.item, env.answers, env.def) && field.validate(true)) };
}

/** תשובה לקריאה (בסיכום ובעותק של הטופס שנשלח) */
function answerNode(item, value, files) {
  const clean = cleanAnswer(item, value).value;
  if (isEmpty(item, clean)) return el('span', { class: 'muted' }, T.review.empty);
  if (item.type === 'photo') return el('span', { class: 'rv-photos' }, clean.map(id => el('img', { class: 'rv-photo', src: files.src(id), alt: T.upload.photoAlt })));
  if (item.type === 'file') return el('span', { class: 'stack' }, clean.map(id => el('a', { href: files.src(id), target: '_blank', rel: 'noopener' }, files.meta(id)?.filename || T.upload.file)));
  if (item.type === 'grid') return el('span', { class: 'stack' }, (item.rows ?? []).filter(r => clean[r.id]).map(r => el('span', {}, `${r.label}: ${(item.scale ?? []).find(s => s.id === clean[r.id])?.label ?? ''}`)));
  if (item.type === 'date') { let h = ''; try { h = hebrewDate(clean); } catch { h = ''; } return el('span', {}, el('span', { class: 'ltr-inline' }, clean.split('-').reverse().join('/')), h ? ` · ${h}` : ''); }
  if (item.type === 'phone' || item.type === 'email') return el('span', { class: 'ltr-inline' }, answerText(item, clean));
  if (item.type === 'longtext') return el('span', { class: 'stack' }, String(clean).split(/\n+/).map(s => el('span', {}, s)));
  return el('span', {}, answerText(item, clean));
}

/**
 * כל הטופס לקריאה, לפי העמודים. onEdit(pageIndex): כפתור "עריכה" לכל חלק (בלי זה: בלי כפתור).
 * only: אם נתון, רק השאלות האלה (Set של מזהים).
 */
export function reviewList(def, answers, { files, onEdit = null, only = null } = {}) {
  const env = { def, answers };
  return pagesOf(def).map((page, index) => {
    const rows = page.items.filter(i => isInput(i) && isVisible(i, answers, def) && (!only || only.has(i.id))).map(item => {
      const bad = itemError(item, answers[item.id], env, { strict: true });
      return el('div', { class: `rv-row${bad ? ' rv-bad' : ''}` }, el('dt', {}, item.type === 'consent' ? String(item.label ?? '').split(/\n+/)[0] : item.label), el('dd', {}, answerNode(item, answers[item.id], files), bad && onEdit ? el('span', { class: 'rv-flag' }, bad) : null));
    });
    if (!rows.length) return null;
    const title = page.title || T.review.general;
    return el('section', { class: 'rv-section' }, el('div', { class: 'rv-head' }, el('h3', { class: 'rv-title' }, title),
      onEdit ? button(T.review.edit, () => onEdit(index), { variant: 'quiet', size: 'sm', iconName: 'pen', ariaLabel: T.review.editNamed(title) }) : null), el('dl', { class: 'rv' }, rows));
  });
}
