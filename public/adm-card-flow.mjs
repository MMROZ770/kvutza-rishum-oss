// קבלת תלמידים, חלק D: מה שתיק המועמד מציג על הדירוג, אסיפת ההיכרות וההעברה למסד התלמידים (cardSection),
// והרכיבים שמשותפים לו ולמסכי הדירוג והאסיפה: תמונה, פס ההערכות, ההצעה המחושבת עם ההסבר, לוח תשע הדרגות,
// חלונית הסימון באסיפה, העלאת טופס סרוק, וחלונית ההעברה למסד התלמידים.
import { el, api, icon, button, dialog, toast, field, input, select, hebrewDateTime, hebrewDatePicker, phoneLink, formatPhone, fileToDataUrl, fileSize, todayIso } from './ui.mjs';
import { ctx } from './ctx.mjs';
import { href } from './nav.mjs';
import { GRADES, gradeFamily, applicantName, decisionLabel } from './adm-shared.mjs';

// הרכיבים המשותפים של המודול (public/adm-ui.mjs). אם חסר אחד מהם, יש כאן תחליף פשוט.
const admUi = await import('./adm-ui.mjs').catch(() => ({}));
const family = gradeFamily;
export const gradeChip = (grade, options = {}) => admUi.gradeChip?.(grade, options)
  ?? (grade ? el('span', { class: `admd-grade admd-grade-${family(grade)}${options.hint ? ' is-hint' : ''}` }, grade) : options.empty ? el('span', { class: 'admd-grade admd-grade-none' }, options.empty) : null);
export const stageChip = (stage, options = {}) => admUi.stageChip?.(stage, options) ?? el('span', { class: 'tag' }, stage ?? '');

// משפטי ההיסטוריה של האירועים שהחלק הזה רושם (מוצגים בתיק המועמד)
admUi.registerEventTexts?.({
  'grade.note': d => (d.note ? `הערת המדרג: ${d.note}` : 'הערת המדרג נמחקה'),
  assembly: d => (d.value === false ? 'סימון ההשתתפות באסיפה בוטל'
    : `השתתף באסיפת ההיכרות${d.phoneDiffers && d.phone ? `, ומסר מספר טלפון אחר מזה שבתיק: ${formatPhone(d.phone)}` : ''}`),
  'intro.scanned': d => `טופס ההיכרות נסרק לתיק${d.by === 'number' ? ' (שויך לפי המספר שבשם הקובץ)' : d.by === 'name' ? ' (שויך לפי השם שבשם הקובץ)' : ''}`,
  'intro.removed': () => 'הטופס הסרוק הוסר מהתיק',
  handover: d => (d.linked ? 'התיק קושר לתלמיד קיים במסד התלמידים' : d.auto ? 'נפתח כתלמיד במסד התלמידים (אוטומטית)' : 'נפתח כתלמיד במסד התלמידים'),
  'handover.blocked': d => `לא נפתח כתלמיד אוטומטית: נמצא תלמיד דומה${d.name ? ` (${d.name}${d.text ? `, ${d.text}` : ''})` : ''}`,
});

// ===== תמונה =====
export const photoUrl = a => (a?.photoFile ? `/api/admissions/flow/photo?id=${encodeURIComponent(a.id)}&v=${encodeURIComponent(a.photoFile)}` : null);
export const scanUrl = (id, download = false) => `/api/admissions/assembly/scan?id=${encodeURIComponent(id)}${download ? '&download=1' : ''}`;
const initials = a => [a?.lastName, a?.firstName].map(w => String(w ?? '').trim()[0] ?? '').join('');
/** התמונה של מועמד (עגולה), או ראשי תיבות. zoom: לחיצה מגדילה. */
export function face(a, { size = 44, zoom = false, className = '' } = {}) {
  const style = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(11, Math.round(size * 0.34))}px` };
  const fallback = () => el('span', { class: `avatar avatar-initials admd-face ${className}`, style, 'aria-hidden': 'true' }, initials(a));
  const url = photoUrl(a);
  if (!url) return fallback();
  const img = el('img', { class: 'avatar-img', src: url, alt: '', loading: 'lazy', decoding: 'async', width: size, height: size });
  const name = applicantName(a);
  const wrap = zoom
    ? el('button', { type: 'button', class: `avatar avatar-zoom admd-face ${className}`, style, 'aria-label': `הגדלת התמונה של ${name}`,
      onclick: e => { e.stopPropagation(); dialog({ title: name, body: el('div', { class: 'photo-view' }, el('img', { class: 'photo-large', src: url, alt: `התמונה של ${name}` })) }); } }, img)
    : el('span', { class: `avatar admd-face ${className}`, style }, img);
  img.addEventListener('error', () => wrap.replaceWith(fallback()), { once: true });
  return wrap;
}
/** גיל בשנים מלאות, לפי תאריך לידה לועזי */
export function ageOf(birthDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate ?? '')) return null;
  const today = todayIso();
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (today.slice(5) < birthDate.slice(5) ? 1 : 0);
  return years > 0 && years < 100 ? years : null;
}

// ===== ההערכות שבהמלצה =====
const tone = r => Math.min(4, Math.round((r.p / Math.max(1, r.n - 1)) * 5));
/**
 * פס ההערכות: שורה לכל המלצה, תא צבוע לכל שורה בטבלת ההערכות (ירוק = הגבוה ביותר). mini: ריבועים קטנים בלבד (לטבלה).
 * @param {{ l: string, v: string, p: number, n: number, w: number }[][]} ratings
 */
export function ratingStrip(ratings, { mini = false } = {}) {
  const list = (ratings ?? []).filter(rows => rows?.length);
  if (!list.length) return mini ? el('span', { class: 'muted small' }, 'אין המלצה') : null;
  if (mini) {
    return el('span', { class: 'admd-dots', role: 'img', 'aria-label': list[0].map(r => `${r.l}: ${r.v}`).join(', ') },
      list[0].map(r => el('span', { class: `admd-dot admd-t${tone(r)}${r.w ? '' : ' is-off'}`, title: `${r.l}: ${r.v}${r.w ? '' : ' (לא נספר בציון)'}` })));
  }
  return el('div', { class: 'admd-strips' }, list.map((rows, i) => el('div', { class: 'admd-strip', role: 'list', 'aria-label': list.length > 1 ? `ההערכות בהמלצה ${i + 1}` : 'ההערכות בהמלצה' },
    rows.map(r => el('div', { class: `admd-cell admd-t${tone(r)}${r.w ? '' : ' is-off'}`, role: 'listitem', title: r.w ? null : 'מוצג לידיעה, לא נספר בציון' },
      el('span', { class: 'admd-cell-label' }, r.l), el('strong', { class: 'admd-cell-value' }, r.v))))));
}
/** הדגלים: מה שמוריד את ההצעה (אדום) ומה שרק לידיעה (צהוב) */
export function flagChips(flags) {
  if (!flags?.length) return null;
  return el('div', { class: 'admd-flags', role: 'list', 'aria-label': 'דגלים' }, flags.map(f => el('span', { class: `admd-flag${f.steps ? ' is-down' : ''}`, role: 'listitem' },
    icon(f.steps ? 'arrowDown' : 'info', { size: 14 }), f.text)));
}
/** ההצעה המחושבת, עם ההסבר איך חושבה */
export function hintBox(hint, { open = true } = {}) {
  if (!hint) return null;
  const head = hint.grade
    ? el('div', { class: 'admd-hint-head' }, el('span', {}, 'הצעת המערכת'), gradeChip(hint.grade, { hint: true }), hint.score != null ? el('span', { class: 'muted small' }, `ציון ההמלצה ${hint.score}`) : null)
    : el('div', { class: 'admd-hint-head' }, el('span', {}, 'אין הצעה'));
  return el('details', { class: 'admd-hint', open }, el('summary', {}, head, el('span', { class: 'admd-hint-why' }, 'איך חושב', icon('chevronDown', { size: 14 }))),
    el('ul', { class: 'admd-reasons' }, (hint.reasons ?? []).map(r => el('li', {}, r))),
    el('p', { class: 'muted small admd-hint-note' }, 'זו רק הצעה. הדרגה היא מה שאתה קובע.'));
}

// ===== לוח עשר הדרגות =====
/**
 * עשר הדרגות ככפתורים גדולים: 3×3 ו־ד בשורה משלה מתחת. ההצעה מסומנת. keys: להציג את מספר המקש (1–9, ו־0 לד) על כל כפתור.
 * לחיצה על הדרגה שכבר נבחרה אינה מוחקת אותה (למחיקה יש כפתור נפרד): כך לחיצה כפולה בטעות לא מאבדת דרגה.
 * @returns {HTMLElement & { set(value: string | null, hint?: string | null): void }}
 */
export function gradePad({ value = null, hint = null, onPick, keys = false, disabled = false, label = 'דרגה' } = {}) {
  const pad = el('div', { class: 'admd-pad', role: 'group', 'aria-label': label });
  const buttons = GRADES.map((g, i) => el('button', { type: 'button', class: `admd-pad-btn admd-pad-${family(g)}`, 'data-grade': g, disabled, onclick: () => onPick?.(g) },
    el('span', { class: 'admd-pad-grade' }, g), keys ? el('kbd', { class: 'admd-pad-key', 'aria-hidden': 'true' }, String((i + 1) % 10)) : null, el('span', { class: 'admd-pad-tip' }, 'הצעה')));
  pad.append(...buttons);
  pad.set = (v, h = hint) => {
    hint = h;
    for (const b of buttons) {
      const g = b.dataset.grade;
      b.setAttribute('aria-pressed', String(g === v));
      b.classList.toggle('is-hint', g === h);
      b.title = g === h ? `${g}: ההצעה המחושבת` : g;
    }
  };
  pad.set(value, hint);
  return pad;
}

// ===== סריקות =====
/** תמונה גדולה מוקטנת בדפדפן לפני ההעלאה (עד 2200 פיקסלים): הטופס נשאר קריא, וההעלאה מהירה גם בחיבור חלש. PDF נשלח כמו שהוא. */
async function prepareScan(file) {
  if (/^image\//.test(file.type) && file.size > 900_000 && window.createImageBitmap) {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height));
      const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return { filename: `${file.name.replace(/\.[a-z0-9]{1,6}$/i, '')}.jpg`, dataUrl: canvas.toDataURL('image/jpeg', 0.82) };
    } catch { /* נשלח כמו שהוא */ }
  }
  return { filename: file.name, dataUrl: await fileToDataUrl(file) };
}
/**
 * העלאת טופסי היכרות סרוקים, קובץ אחרי קובץ (כל קובץ בבקשה משלו, כדי שקובץ גדול או תקלה לא יעצרו את השאר).
 * applicantId: כל הקבצים לאותו מועמד; בלי זה השרת משייך לפי שם הקובץ. onProgress(done, total, name).
 * @returns {Promise<object[]>} תוצאה לכל קובץ, כמו שהשרת מחזיר, או { filename, ok: false, error }
 */
export async function uploadScans(files, { applicantId = null, onProgress } = {}) {
  const list = [...files];
  const results = [];
  for (const [i, file] of list.entries()) {
    onProgress?.(i, list.length, file.name);
    try {
      if (file.size > 15_000_000 && !/^image\//.test(file.type)) throw new Error('הקובץ גדול מדי (עד 15MB)');
      const r = await api('POST', '/api/admissions/assembly/scans', { files: [{ applicantId, ...(await prepareScan(file)) }] });
      results.push({ ...r.results[0], filename: file.name, tray: r.tray });
    } catch (error) { results.push({ filename: file.name, ok: false, error: error.message }); }
  }
  onProgress?.(list.length, list.length, '');
  return results;
}
/** כפתור שבוחר קובץ (או מצלם, בטלפון) ומחזיר אותו ל־onFiles. capture: לפתוח ישר את המצלמה. */
export function filePicker(label, onFiles, { multiple = false, capture = false, variant = 'secondary', iconName = 'upload', size } = {}) {
  const inputEl = el('input', { type: 'file', accept: 'image/*,application/pdf', multiple, capture: capture ? 'environment' : null, hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  const b = button(label, () => inputEl.click(), { variant, iconName, size });
  inputEl.addEventListener('change', async () => {
    const files = [...inputEl.files];
    inputEl.value = '';
    if (!files.length) return;
    b.disabled = true;
    try { await onFiles(files); } finally { b.disabled = false; }
  });
  return el('span', { class: 'admd-pick' }, b, inputEl);
}

// ===== סימון השתתפות באסיפה =====
const stateWords = a => (a.approvedAt ? 'מאושר לשיבוץ' : a.assemblyAt ? 'השתתף באסיפה' : a.arrivedAt ? 'הגיע' : 'עוד לא הגיע');
/**
 * חלונית הסימון באסיפה: מוודאים שזה התלמיד (תמונה ושם), מאשרים או מקלידים את הטלפון, ואפשר לצלם את טופס ההיכרות.
 * @param {object} a שורה מ־/api/admissions/assembly/list (או מועמד עם אותם שדות) · onDone(row, info): אחרי כל שינוי, עם השורה המעודכנת
 */
export function openCheckin(a, { onDone, onClose } = {}) {
  const name = applicantName(a);
  const attended = !!a.assemblyAt;
  const err = el('p', { class: 'field-error', role: 'alert' });
  const known = a.assemblyPhone ?? a.phone ?? '';
  const phone = input({ type: 'tel', inputmode: 'tel', dir: 'ltr', autocomplete: 'off', value: known ? formatPhone(known) : '', placeholder: 'למשל 929-555-0123', class: 'input admd-phone' });
  const phoneField = field('מספר הטלפון של התלמיד', phone, { hint: a.phone ? `בתיק רשום ${formatPhone(a.phone)}. אם הוא מוסר מספר אחר, מקלידים אותו כאן, ושני המספרים נשמרים.` : 'בתיק אין מספר. מה שיוקלד כאן יישמר בתיק.' });
  let scan = null;
  const scanNote = el('span', { class: 'muted small admd-scan-note' }, a.introFile ? 'כבר יש טופס סרוק בתיק. צילום חדש יחליף אותו.' : 'אפשר גם אחר כך, או בהעלאה של כל הסריקות יחד.');
  const pick = filePicker(a.introFile ? 'צילום טופס חדש' : 'צילום טופס ההיכרות', files => { scan = files[0]; scanNote.textContent = `נבחר: ${scan.name} (${fileSize(scan.size)}). יישמר עם האישור.`; }, { capture: true, iconName: 'image' });
  const warn = a.accepted === false
    ? el('div', { class: 'notice' }, icon('alert', { size: 18 }), el('span', {}, `${a.decision ? decisionLabel(a.decision) : 'עוד לא התקבל'}. ההשתתפות תירשם, והאישור לשיבוץ יחכה להחלטה.`)) : null;
  const done = (row, info) => { d.close(); onDone?.(row, info); };
  const save = async () => {
    err.textContent = '';
    try {
      const r = await api('POST', '/api/admissions/assembly/checkin', { id: a.id, phone: phone.value.trim() || null, arrived: true });
      let scanned = null;
      if (scan) {
        scanned = (await uploadScans([scan], { applicantId: a.id }))[0];
        if (!scanned.ok) { err.textContent = `ההשתתפות נרשמה, אבל הטופס לא נשמר: ${scanned.error}`; onDone?.(r.applicant, { keepOpen: true }); return; }
      }
      const row = scanned ? { ...r.applicant, introFile: scanned.fileId } : r.applicant;
      done(row, { first: r.first, approved: r.approved, blockers: r.blockers, phoneDiffers: r.phoneDiffers, scanned: !!scanned });
    } catch (error) { err.textContent = error.message; }
  };
  const undo = async () => {
    err.textContent = '';
    try {
      const r = await api('POST', '/api/admissions/assembly/checkin', { id: a.id, undo: true });
      done(r.applicant, { undone: true });
    } catch (error) { err.textContent = error.message; }
  };
  const d = dialog({ title: attended ? 'עדכון השתתפות באסיפה' : 'השתתפות באסיפת ההיכרות', size: 'sm', onClose,
    body: el('div', { class: 'admd-checkin' },
      el('div', { class: 'admd-who' }, face(a, { size: 84 }), el('div', { class: 'admd-who-text' }, el('strong', { class: 'admd-who-name' }, name, a.nickname ? el('span', { class: 'muted' }, ` (${a.nickname})`) : null),
        el('span', { class: 'muted' }, [a.no ? `מס׳ ${a.no}` : null, a.yeshiva].filter(Boolean).join(' · ')), el('span', { class: 'admd-who-state' }, stateWords(a)))),
      warn, phoneField, el('div', { class: 'admd-scan-row' }, pick, scanNote), err),
    actions: [
      button(attended ? 'שמירה' : 'השתתף באסיפה', save, { variant: 'primary', iconName: 'check', size: 'lg' }),
      attended ? button('ביטול ההשתתפות', undo, { variant: 'quiet', iconName: 'undo' }) : null,
      button('סגירה', () => d.close(), { variant: 'quiet' }),
    ].filter(Boolean) });
  return d;
}
/** ההודעה אחרי סימון: מה נרשם, והאם הוא מאושר לשיבוץ או מה מעכב */
export function checkinMessage(row, info = {}) {
  const name = applicantName(row);
  if (info.undone) return `ההשתתפות של ${name} בוטלה`;
  const tail = info.approved ? 'מאושר לשיבוץ' : info.blockers?.length ? `עוד לא מאושר לשיבוץ: ${info.blockers.join(', ')}` : '';
  return [`${name}: ${info.first === false ? 'הפרטים עודכנו' : 'השתתף באסיפה'}`, info.scanned ? 'הטופס נשמר' : null, tail || null].filter(Boolean).join(' · ');
}

// ===== העברה למסד התלמידים =====
let lookupsP = null;
const lookups = () => (lookupsP ??= api('GET', '/api/lookups').catch(error => { lookupsP = null; throw error; }));
/**
 * חלונית ההעברה למסד התלמידים, למועמד אחד או לכמה. קבוצה, שנת קבוצה, סטטוס ותאריך כניסה; כשנמצא תלמיד דומה שואלים מה לעשות.
 * @param {{ id: string, name: string }[]} list · defaults: { kvutzaYear } · onDone(results): אחרי שמשהו השתנה
 */
export async function openHandover(list, { defaults = {}, onDone, onClose } = {}) {
  const look = await lookups().catch(() => ({ groups: [], kvutzaYears: [] }));
  const err = el('p', { class: 'field-error', role: 'alert' });
  const group = select([['', 'בלי קבוצה בינתיים (ישובץ אחר כך)'], ...(look.groups ?? []).map(g => [g.id, g.name])], { value: '' });
  const year = select([['', 'לפי המחזור'], ...(look.kvutzaYears ?? []).map(y => [y, y])], { value: (look.kvutzaYears ?? []).includes(defaults.kvutzaYear) ? defaults.kvutzaYear : '' });
  let status = 'trial';
  const seg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'סטטוס התחלתי' }, [['trial', 'ניסיון'], ['active', 'פעיל']].map(([k, label]) =>
    el('button', { type: 'button', 'aria-pressed': String(k === status), onclick: e => { status = k; for (const b of seg.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); } }, label)));
  const date = hebrewDatePicker({ value: todayIso(), label: 'תאריך כניסה' });
  const outcome = el('div', { class: 'admd-outcome' });
  const names = new Map(list.map(a => [a.id, a.name]));
  let changed = false;
  const options = () => ({ groupId: group.value || null, kvutzaYear: year.value || null, status, enrolledOn: date.value });
  const send = async (ids, extra = {}) => {
    err.textContent = '';
    try {
      const r = await api('POST', '/api/admissions/handover', { ids, ...options(), ...extra });
      show(r.results);
      return r;
    } catch (error) { err.textContent = error.message; return null; }
  };
  const line = r => {
    const name = r.name ?? names.get(r.id) ?? '';
    if (r.ok) {
      changed = true;
      return el('li', { class: 'admd-out-ok' }, icon('checkCircle', { size: 18 }), el('span', {}, `${name}: `, r.already ? 'כבר תלמיד. ' : r.linked ? 'התיק קושר לתלמיד הקיים. ' : 'נפתח כתלמיד. ',
        el('a', { href: href(`/student/${encodeURIComponent(r.studentId)}`) }, 'לכרטיס התלמיד'), r.dropped?.length ? el('span', { class: 'muted small' }, ` (לא הועבר: ${r.dropped.join(' · ')})`) : null));
    }
    if (r.duplicateOf) {
      const row = el('li', { class: 'admd-out-dup' });
      row.append(icon('alert', { size: 18 }), el('div', { class: 'admd-dup' },
        el('span', {}, `${name}: כבר יש במסד תלמיד שנראה אותו אדם. `),
        el('ul', { class: 'plain-list admd-dup-list' }, (r.duplicates ?? [r.duplicateOf]).map(s => el('li', {},
          el('a', { href: href(`/student/${encodeURIComponent(s.id)}`), target: '_blank', rel: 'noopener' }, s.name || s.id), s.studentNo ? el('span', { class: 'muted ltr' }, ` ${s.studentNo}`) : null, el('span', { class: 'muted' }, ` · ${s.text}`),
          button('זה אותו תלמיד: לקשר אליו', async () => { const x = await send([r.id], { linkTo: s.id }); if (x) row.replaceWith(line(x.results[0])); }, { size: 'sm' })))),
        button('תלמיד אחר: לפתוח תלמיד חדש', async () => { const x = await send([r.id], { force: true }); if (x) row.replaceWith(line(x.results[0])); }, { size: 'sm', variant: 'quiet' })));
      return row;
    }
    return el('li', { class: 'admd-out-bad' }, icon('alert', { size: 18 }), el('span', {}, `${name}: ${r.error ?? 'ההעברה נכשלה'}`));
  };
  let shown = false;
  function show(results) {
    if (shown) return;                          // בפעולות המשך (קישור / פתיחה בכל זאת) השורה מחליפה את עצמה
    shown = true;
    outcome.replaceChildren(el('ul', { class: 'plain-list admd-out-list' }, results.map(line)));
    go.hidden = true;
    form.hidden = true;
  }
  const form = el('div', { class: 'form-grid' }, field('קבוצת רישום', group), field('שנת קבוצה', year), field('סטטוס התחלתי', seg, { hint: 'ניסיון מתנהג כמו פעיל בכל המערכת, ורק מסומן כך.' }), field('תאריך כניסה', date));
  const go = button(list.length === 1 ? 'פתיחה כתלמיד' : `פתיחת ${list.length} תלמידים`, async () => { await send(list.map(a => a.id)); }, { variant: 'primary', iconName: 'users' });
  const d = dialog({ title: 'העברה למסד התלמידים', size: 'md',
    onClose: () => { onClose?.(); if (changed) onDone?.(); },
    body: el('div', { class: 'admd-handover' },
      el('p', { class: 'admd-handover-who' }, list.length === 1 ? el('strong', {}, list[0].name) : `${list.length} מועמדים: ${list.slice(0, 6).map(a => a.name).join(', ')}${list.length > 6 ? ' ועוד' : ''}`),
      el('p', { class: 'muted small' }, 'נפתח תלמיד רגיל במסד התלמידים עם הפרטים שבתיק: שמות, תאריך לידה, טלפונים, מייל, פרטי ההורים והתמונה. הטופס הסרוק של ההיכרות מועתק למסמכים שלו. השאלון וההמלצה נשארים בתיק הקבלה, ואפשר להגיע אליהם מכרטיס התלמיד.'),
      form, outcome, err),
    actions: [go, button('סגירה', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== החלק בתיק המועמד =====
const when = (at, by) => (at ? `${hebrewDateTime(at)}${by ? ` · ${by}` : ''}` : null);
const fact = (label, value) => (value == null || value === '' ? null : [el('dt', {}, label), el('dd', {}, value)]);

/**
 * החלק הזה בתיק המועמד: דירוג (עם ההצעה וההסבר), אסיפת ההיכרות והטופס הסרוק, וההעברה למסד התלמידים.
 * @param {{ applicant: object, adm: object, reload: () => Promise<void> }} context reload: טוען מחדש את כל התיק אחרי שינוי
 * @returns {Promise<HTMLElement | null>}
 */
export async function cardSection({ applicant, adm, reload }) {
  const root = el('div', { class: 'admd-card' });
  const refresh = async () => { await draw(); await reload?.(); };
  async function draw() {
    let data;
    try { data = await api('GET', `/api/admissions/flow/card?id=${encodeURIComponent(applicant.id)}`); }
    catch (error) { root.replaceChildren(el('p', { class: 'field-error', role: 'alert' }, error.message)); return; }
    root.replaceChildren(...[gradePart(data, refresh), data.assembly ? assemblyPart({ ...applicant, ...data }, data, refresh) : null, data.handover ? handoverPart(data, refresh) : null].filter(Boolean));
  }
  await draw();
  return root;
}

function gradePart(data, refresh) {
  const g = data.grade;
  const err = el('p', { class: 'field-error', role: 'alert' });
  const state = el('p', { class: 'muted small admd-grade-state' });
  const paint = () => { state.textContent = g.grade ? [`נקבעה דרגה ${g.grade}`, when(g.at, g.by)].filter(Boolean).join(' · ') : g.ready ? 'עוד לא דורג.' : 'עוד לא דורג. התיק עוד לא שלם (חסר שאלון או המלצה).'; };
  paint();
  const save = async body => {
    err.textContent = '';
    try { await api('POST', '/api/admissions/grade', { id: data.id, ...body }); await refresh(); }
    catch (error) { err.textContent = error.message; }
  };
  const pad = gradePad({ value: g.grade, hint: g.hint?.grade, disabled: !data.can.grade, onPick: grade => { if (grade !== g.grade) return save({ grade }); } });
  const note = el('textarea', { class: 'input', rows: 2, maxlength: 1000, placeholder: 'הערה של המדרג (רשות)', disabled: !data.can.grade, 'aria-label': 'הערה של המדרג' });
  note.value = g.note ?? '';
  note.addEventListener('change', () => { if ((note.value.trim() || null) !== (g.note ?? null)) save({ note: note.value }); });
  return el('section', { class: 'card admd-part' }, el('header', { class: 'card-head' }, el('h2', {}, 'דירוג'),
    el('div', { class: 'card-actions' }, data.can.grade && g.grade ? button('מחיקת הדרגה', () => save({ grade: null }), { variant: 'quiet', size: 'sm', iconName: 'x' }) : null,
      data.can.grade ? el('a', { class: 'btn btn-quiet btn-sm', href: href('/admissions/grade', { filter: 'all', a: data.id }) }, icon('maximize', { size: 16 }), el('span', { class: 'btn-label' }, 'במסך הדירוג')) : null)),
  el('div', { class: 'card-body admd-part-body' }, state, ratingStrip(g.ratings), flagChips(g.hint?.flags), pad, note, err, hintBox(g.hint, { open: false })));
}

function assemblyPart(applicant, data, refresh) {
  const s = data.assembly;
  const row = { id: data.id, no: data.no, firstName: applicant.firstName, lastName: applicant.lastName, nickname: applicant.nickname, yeshiva: applicant.yeshiva, photoFile: applicant.photoFile,
    accepted: s.accepted, decision: s.decision, phone: s.phone, arrivedAt: s.arrivedAt, assemblyAt: s.assemblyAt, assemblyPhone: s.assemblyPhone, introFile: s.intro?.id ?? null, approvedAt: s.approvedAt };
  const err = el('p', { class: 'field-error', role: 'alert' });
  const manage = data.can.manage;
  const placement = s.approvedAt
    ? el('div', { class: 'notice notice-ok' }, icon('checkCircle', { size: 18 }), el('span', {}, 'מאושר לשיבוץ', when(s.approvedAt, s.approvedBy) ? ` · ${when(s.approvedAt, s.approvedBy)}` : ''))
    : el('div', { class: 'notice' }, icon('clock', { size: 18 }), el('span', {}, 'עוד לא מאושר לשיבוץ: ', (s.blockers ?? []).join(', ') || 'ממתין לאישור של מנהל'));
  const upload = async files => {
    err.textContent = '';
    const r = (await uploadScans(files.slice(0, 1), { applicantId: data.id }))[0];
    if (!r.ok) { err.textContent = r.error; return; }
    toast('הטופס הסרוק נשמר בתיק');
    await refresh();
  };
  const facts = el('dl', { class: 'facts' }, [
    fact('הגיע', when(s.arrivedAt, s.arrivedBy) ?? el('span', { class: 'muted' }, 'עוד לא')),
    fact('אסיפת ההיכרות', when(s.assemblyAt, s.assemblyBy) ?? el('span', { class: 'muted' }, 'עוד לא השתתף')),
    s.assemblyPhone ? fact('הטלפון שמסר באסיפה', el('span', {}, phoneLink(s.assemblyPhone), s.phoneDiffers ? el('span', { class: 'admd-differs' }, ' שונה מהמספר שבתיק: ', phoneLink(s.phone)) : null)) : null,
    fact('טופס היכרות', s.intro
      ? el('span', {}, el('a', { href: scanUrl(s.intro.id), target: '_blank', rel: 'noopener' }, icon('file', { size: 16 }), ' הטופס הסרוק'), el('span', { class: 'muted small' }, ` ${fileSize(s.intro.size)} · ${hebrewDateTime(s.intro.at)}`))
      : el('span', { class: s.assemblyAt ? 'admd-differs' : 'muted' }, s.assemblyAt ? 'השתתף, והטופס עוד לא נסרק לתיק' : 'עוד לא נסרק')),
  ].flat().filter(Boolean));
  const actions = manage ? el('div', { class: 'admd-actions' },
    button(s.assemblyAt ? 'עדכון ההשתתפות' : 'סימון השתתפות באסיפה', () => { openCheckin(row, { onDone: async (r, info) => { if (!info?.keepOpen) toast(checkinMessage(r, info)); await refresh(); } }); }, { variant: s.assemblyAt ? 'secondary' : 'primary', iconName: 'check' }),
    filePicker(s.intro ? 'החלפת הטופס הסרוק' : 'העלאת טופס סרוק', upload, { iconName: 'upload' })) : null;
  return el('section', { class: 'card admd-part' }, el('header', { class: 'card-head' }, el('h2', {}, 'אסיפת היכרות ואישור לשיבוץ')),
    el('div', { class: 'card-body admd-part-body' }, placement, facts, actions, err));
}

function handoverPart(data, refresh) {
  const h = data.handover;
  const modes = { manual: 'ההעברה נעשית כאן, בלחיצה.', arrived: 'מועמד שהתקבל נפתח כתלמיד לבד כשהוא מגיע.', approved: 'מועמד נפתח כתלמיד לבד כשהוא מאושר לשיבוץ.' };
  let body;
  if (h.student) {
    body = [el('div', { class: 'notice notice-ok' }, icon('checkCircle', { size: 18 }), el('span', {}, 'נפתח כתלמיד: ',
      h.student.deleted ? el('span', {}, `${h.student.name} (נמחק לסל המחזור)`) : el('a', { href: href(`/student/${encodeURIComponent(h.student.id)}`) }, h.student.name),
      h.student.studentNo ? el('span', { class: 'ltr muted' }, ` ${h.student.studentNo}`) : null)),
    el('p', { class: 'muted small' }, [when(h.handedAt, h.handedBy), h.introCopied ? 'טופס ההיכרות הסרוק נמצא גם במסמכים שלו' : null].filter(Boolean).join(' · '))];
  } else {
    const can = data.can.handover && data.assembly?.accepted;
    body = [
      h.blocked ? el('div', { class: 'notice' }, icon('alert', { size: 18 }), el('span', {}, 'לא נפתח לבד, כי כבר יש במסד תלמיד שנראה אותו אדם: ',
        el('a', { href: href(`/student/${encodeURIComponent(h.blocked.studentId)}`), target: '_blank', rel: 'noopener' }, h.blocked.name || 'התלמיד'), h.blocked.text ? ` (${h.blocked.text}). ` : '. ', 'לחיצה על הכפתור תשאל מה לעשות.')) : null,
      el('p', { class: 'muted small' }, data.assembly?.accepted ? `עוד לא נפתח כתלמיד. ${modes[h.mode] ?? ''}` : 'רק מועמד שהתקבל עובר למסד התלמידים.'),
      can ? el('div', { class: 'admd-actions' }, button('העברה למסד התלמידים', () => openHandover([{ id: data.id, name: data.name }], { defaults: { kvutzaYear: h.kvutzaYear }, onDone: refresh }), { variant: 'primary', iconName: 'users' })) : null,
      !data.can.handover && data.assembly?.accepted ? el('p', { class: 'muted small' }, ctx.can('students.create') ? 'ההעברה דורשת הרשאת ניהול של הקבלה.' : 'ההעברה דורשת הרשאת ניהול של הקבלה, וגם הרשאה להוסיף תלמידים.') : null,
    ];
  }
  return el('section', { class: 'card admd-part' }, el('header', { class: 'card-head' }, el('h2', {}, 'מסד התלמידים')), el('div', { class: 'card-body admd-part-body' }, body.filter(Boolean)));
}
