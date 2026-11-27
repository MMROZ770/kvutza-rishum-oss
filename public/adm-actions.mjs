// קבלת תלמידים: חלוניות הפעולה שמשותפות לרשימת המועמדים ולתיק המועמד (חלק C).
// כל חלונית עובדת על מועמד אחד או על רבים (ids), מציגה שגיאות בתוך עצמה, ומפרטת מי לא עודכן ולמה.
//   openDecision · openByGrade · openCondition · openRequest · openMilestone · openAssign · openTags · openTrack · openNote · openStage · openNewApplicant
import { el, api, icon, button, dialog, toast, field, input, select, textarea, hebrewDate } from './ui.mjs';
import { href } from './nav.mjs';
import { DECISIONS, TRACKS, CONDITION_KINDS, STAGES, decisionLabel, trackLabel } from './adm-shared.mjs';
import { gradeChip, conditionWords } from './adm-ui.mjs';

const KIND_TEXT = { terms: 'חתימה על התנאים המיוחדים', deposit: 'משכון', other: '' };
const KIND_NAME = { terms: 'תנאים (חתימה)', deposit: 'משכון', other: 'תנאי אחר' };
const count = n => (n === 1 ? 'מועמד אחד' : `${n} מועמדים`);

/** שורה שאומרת על מי הפעולה: שם אחד, או "לוי יוסף, כהן דוד ועוד 10" */
function whoLine(ids, labelOf) {
  if (!labelOf) return el('p', { class: 'adm-who' }, count(ids.length));
  const names = ids.slice(0, 3).map(labelOf).filter(Boolean);
  const rest = ids.length - names.length;
  return el('p', { class: 'adm-who' }, icon('users', { size: 16 }), el('span', {}, ids.length === 1 ? names[0] ?? count(1) : `${count(ids.length)}: ${names.join(', ')}${rest > 0 ? ` ועוד ${rest}` : ''}`));
}
/** שורת כפתורי בחירה (אחת מתוך כמה). מחזיר אלמנט עם value. */
function choice(options, value, { label, onChange } = {}) {
  const box = el('div', { class: 'chips adm-choice', role: 'group', 'aria-label': label });
  box.value = value;
  const paint = () => { for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset.value === String(box.value ?? ''))); };
  for (const [v, text] of options) box.append(el('button', { type: 'button', class: 'chip', 'data-value': v ?? '', onclick: () => { box.value = v; paint(); onChange?.(v); } }, text));
  paint();
  return box;
}
const checkbox = (label, checked, attrs = {}) => { const box = el('input', { type: 'checkbox', checked, ...attrs }); return Object.assign(el('label', { class: 'check' }, box, el('span', {}, label)), { box }); };

/**
 * חלונית פעולה: כפתור אישור אחד, שגיאה בתוך החלונית, ואם חלק מהמועמדים לא עודכנו: הרשימה שלהם עם הסיבה (והחלונית נשארת פתוחה).
 * run() מחזיר את תשובת השרת ({ results, ok, failed }) או false כדי להישאר בחלונית.
 */
function actionDialog({ title, body, confirm = 'שמירה', run, size = 'md', labelOf, onDone, doneText, danger = false, iconName = 'check' }) {
  const err = el('p', { class: 'field-error', role: 'alert' });
  const failures = el('div', { class: 'adm-failures', hidden: true });
  let changed = false;
  const d = dialog({ title, size, body: el('div', { class: 'adm-form' }, body, failures, err),
    actions: [
      button(confirm, async () => {
        err.textContent = '';
        try {
          const r = await run();
          if (r === false) return;
          changed = true;
          if (r?.failed) {
            failures.hidden = false;
            failures.replaceChildren(el('p', { class: 'adm-failures-title' }, r.ok ? `${r.ok} עודכנו. ${r.failed} לא עודכנו:` : `אף מועמד לא עודכן (${r.failed}):`),
              el('ul', { class: 'plain-list' }, r.results.filter(x => !x.ok).slice(0, 60).map(x => el('li', {}, el('strong', {}, labelOf?.(x.id) ?? ''), labelOf?.(x.id) ? ': ' : '', x.error))));
            onDone?.(r, { partial: true });
            return;
          }
          d.close();
          toast(doneText?.(r) ?? (r?.ok > 1 ? `עודכנו ${r.ok} מועמדים` : 'נשמר'));
          onDone?.(r, {});
        } catch (e) { err.textContent = e.message; }
      }, { variant: danger ? 'danger' : 'primary', iconName }),
      button('סגירה', () => d.close(), { variant: 'quiet' }),
    ] });
  d.changed = () => changed;
  return d;
}

const TERMS_MAX = 6000;
/**
 * השדות של תנאי: סוג, נוסח, האם מעכב את האישור לשיבוץ, והחתימה באתר: מי חותם (הורה / תלמיד) והנוסח המלא לחתימה.
 * "תנאים" נחתמים באתר כשיש נוסח; "תנאי אחר" רק כשמסמנים "לחתימה באתר"; משכון לעולם לא (מסמנים "נתן משכון"), ויש לו סכום ומטבע.
 */
function conditionFields(initial = {}) {
  const text = input({ value: initial.text ?? KIND_TEXT[initial.kind ?? 'terms'], maxlength: 300 });
  let touched = !!initial.text;
  text.addEventListener('input', () => { touched = true; });
  const blocks = checkbox('מעכב את האישור לשיבוץ עד שימולא', initial.blocks !== 'none' && initial.blocks !== false);
  // החתימה באתר
  const signable = checkbox('לחתימה באתר (באזור האישי של המועמד)', initial.signable === true);
  const signer = choice([['parent', 'ההורים'], ['student', 'התלמיד']], initial.signer === 'student' ? 'student' : 'parent', { label: 'מי חותם' });
  const terms = textarea({ rows: 8, maxlength: TERMS_MAX, value: initial.terms ?? '', class: 'input adm-terms-input', dir: 'auto', placeholder: 'הנוסח המלא של התנאים, כפי שהחותם יקרא אותו באתר.' });
  const chars = el('span', { class: 'field-hint adm-terms-count' });
  const paintCount = () => { chars.textContent = `${terms.value.length} מתוך ${TERMS_MAX} תווים`; };
  terms.addEventListener('input', paintCount);
  paintCount();
  const signBox = el('div', { class: 'adm-cond-sign-fields' },
    field('מי חותם', signer),
    field('נוסח התנאים לחתימה באתר', terms, { hint: 'כשהנוסח כתוב, המועמד רואה אותו באזור האישי באתר: החותם כותב את שמו המלא, מסמן "קראתי ואני מסכים/ה", והתנאי מסומן "חתם תנאים" לבד. בלי נוסח: מסמנים ידנית (למשל אחרי חתימה על נייר).' }), chars,
    initial.signed ? el('p', { class: 'field-hint adm-cond-signed-hint' }, icon('check', { size: 14 }), `נחתם באתר על ידי ${initial.signed.name}. שינוי הנוסח כאן לא משנה את מה שנחתם; הנוסח שנחתם שמור בתיק.`) : null);
  const signableRow = el('div', {}, signable);
  // משכון: הסכום והמטבע. לא נחתם באתר: מסמנים "נתן משכון" כשהתקבל (התאריך נשמר לבד).
  const amount = input({ type: 'text', inputmode: 'decimal', dir: 'ltr', maxlength: 12, value: initial.amount ?? '', class: 'input adm-amount', placeholder: '5,000' });
  const currency = choice([['ILS', '₪ שקל'], ['USD', '$ דולר']], initial.currency === 'USD' ? 'USD' : 'ILS', { label: 'מטבע' });
  const depositBox = el('div', { class: 'adm-deposit-fields' },
    el('div', { class: 'adm-deposit-row' }, field('סכום המשכון', amount), field('מטבע', currency)),
    el('p', { class: 'field-hint' }, 'הסכום מוצג בתיק ובאזור האישי של המועמד. על משכון לא חותמים באתר: מסמנים "נתן משכון" כשהתקבל.'));
  const sync = () => {
    const k = kind.value;
    signableRow.hidden = k !== 'other';
    signBox.hidden = k === 'deposit' || (k === 'other' && !signable.box.checked);
    depositBox.hidden = k !== 'deposit';
  };
  const kind = choice(CONDITION_KINDS.map(k => [k.key, KIND_NAME[k.key] ?? k.label]), initial.kind ?? 'terms', { label: 'סוג התנאי', onChange: v => { if (!touched || !text.value.trim()) { text.value = KIND_TEXT[v] ?? ''; touched = false; } sync(); } });
  signable.box.addEventListener('change', sync);
  sync();
  const root = el('fieldset', { class: 'form-section adm-cond-fields' }, el('legend', {}, 'התנאי'), kind, field('מה התנאי', text), blocks,
    el('p', { class: 'field-hint' }, 'תנאי שמעכב: גם אם המועמד כבר סומן Accepted במשרד והשתתף באסיפה, הוא לא יהיה "מאושר לשיבוץ" עד שהתנאי ימולא.'),
    signableRow, signBox, depositBox);
  root.read = () => {
    const k = kind.value;
    const out = { kind: k, text: text.value.trim(), blocks: blocks.box.checked, signer: signer.value === 'student' ? 'student' : 'parent' };
    if (k === 'other') out.signable = signable.box.checked;
    if (k !== 'deposit') out.terms = terms.value;
    else { out.amount = amount.value.trim() || null; out.currency = currency.value === 'USD' ? 'USD' : 'ILS'; }
    return out;
  };
  return root;
}

/**
 * החלטה למועמד אחד או לרבים.
 * @param {string[]} ids @param {{ decision?: string, current?: string, note?: string, labelOf?: (id) => string, onDone?: Function }} options
 */
export function openDecision(ids, { decision = null, current = null, note = '', labelOf, onDone } = {}) {
  const cond = conditionFields();
  const addCond = checkbox('להוסיף תנאי עכשיו', true);
  const condBox = el('div', { class: 'adm-form', hidden: decision !== 'conditional' }, addCond, cond);
  addCond.box.addEventListener('change', () => { cond.hidden = !addCond.box.checked; });
  const pick = choice([...DECISIONS.map(d => [d.key, d.label]), ...(current ? [[null, 'בלי החלטה']] : [])], decision ?? current, { label: 'ההחלטה', onChange: v => { condBox.hidden = v !== 'conditional'; } });
  const noteBox = textarea({ rows: 2, value: note, maxlength: 1000, placeholder: 'לא חובה. נשמר בתיק, ואינו נשלח למועמד.' });
  return actionDialog({ title: ids.length === 1 ? 'החלטה' : `החלטה ל־${count(ids.length)}`, labelOf, onDone, confirm: 'שמירת ההחלטה',
    body: [whoLine(ids, labelOf), field('ההחלטה', pick), condBox, field('הערה להחלטה', noteBox),
      el('p', { class: 'field-hint' }, 'ההחלטה נשמרת בתיק בלבד. הודעה למועמד שולחים בנפרד, מ"הודעה".')],
    doneText: r => (r.ok > 1 ? `ההחלטה נשמרה ל־${r.ok} מועמדים` : 'ההחלטה נשמרה'),
    run: () => {
      if (pick.value === undefined || (pick.value == null && !current)) throw new Error('צריך לבחור החלטה');
      const body = { ids, decision: pick.value ?? null, note: noteBox.value.trim() };
      if (pick.value === 'conditional' && addCond.box.checked) body.condition = cond.read();
      return api('POST', '/api/admissions/decision', body);
    } });
}

const suggestionText = s => (!s ? '' : `${decisionLabel(s.decision)}${s.condition ? ` · ${conditionWords(s.condition).name}${s.condition.blocks === false ? '' : ' (מעכב שיבוץ)'}` : ''}`);
export { suggestionText };

/**
 * "החלטה לפי הדרגה": טבלה של מה שהכללים מציעים לכל מועמד שנבחר. רק מה שמסומן ומאושר נשמר.
 */
export async function openByGrade(ids, { labelOf, onDone, canEditRules = true } = {}) {
  let data;
  try { data = await api('POST', '/api/admissions/rules/preview', { ids }); } catch (e) { toast(e.message, { kind: 'error' }); return null; }
  const items = data.items;
  const overwrite = checkbox('להחליף גם החלטות שכבר נקבעו', false);
  const usable = i => !!i.suggestion && !!i.grade && (!i.decision || overwrite.box.checked);
  const checked = new Set(items.filter(usable).map(i => i.id));
  const summary = el('p', { class: 'adm-bygrade-sum', 'aria-live': 'polite' });
  const body = el('tbody');
  const paint = () => {
    for (const tr of body.rows) {
      const i = items.find(x => x.id === tr.dataset.id);
      const box = tr.querySelector('input');
      box.disabled = !usable(i);
      if (box.disabled) checked.delete(i.id);
      box.checked = checked.has(i.id);
      tr.classList.toggle('row-muted', box.disabled);
    }
    const chosen = items.filter(i => checked.has(i.id));
    const by = new Map();
    for (const i of chosen) { const k = suggestionText(i.suggestion); by.set(k, (by.get(k) ?? 0) + 1); }
    summary.textContent = chosen.length ? `יישמרו ${chosen.length} החלטות: ${[...by].map(([k, n]) => `${k}: ${n}`).join(' · ')}` : 'לא נבחר אף מועמד.';
  };
  for (const i of items) {
    body.append(el('tr', { 'data-id': i.id },
      el('td', { class: 'check-col' }, el('input', { type: 'checkbox', class: 'row-check', 'aria-label': `לאשר את ההצעה ל${i.name ?? ''}`, onchange: e => { if (e.target.checked) checked.add(i.id); else checked.delete(i.id); paint(); } })),
      el('th', { scope: 'row' }, i.name ?? labelOf?.(i.id) ?? '', i.yeshiva ? el('small', { class: 'adm-sub' }, i.yeshiva) : null),
      el('td', {}, gradeChip(i.grade, { empty: '—' })),
      el('td', {}, i.suggestion ? suggestionText(i.suggestion) : '—', i.suggestion?.condition && i.conditionExists ? el('small', { class: 'adm-sub' }, 'התנאי כבר רשום בתיק') : null),
      el('td', { class: 'adm-bygrade-note' }, i.skip ?? '')));
  }
  overwrite.box.addEventListener('change', () => { for (const i of items) if (i.decision && i.suggestion && overwrite.box.checked) checked.add(i.id); paint(); });
  paint();
  return actionDialog({ title: 'החלטה לפי הדרגה', size: 'lg', labelOf: id => items.find(i => i.id === id)?.name ?? labelOf?.(id), onDone, confirm: 'אישור ההחלטות שסומנו',
    body: [
      el('p', { class: 'adm-who' }, 'זו הצעה בלבד, לפי הכללים שנקבעו לכל דרגה. עבור על הרשימה, הסר את מי שצריך החלטה אחרת, ואשר.',
        canEditRules ? [' ', el('a', { href: href('/admissions/settings', { tab: 'rules' }) }, 'שינוי הכללים')] : null),
      el('div', { class: 'selection-bar' }, button('בחר הכל', () => { for (const i of items) if (usable(i)) checked.add(i.id); paint(); }, { variant: 'quiet', size: 'sm' }),
        button('נקה', () => { checked.clear(); paint(); }, { variant: 'quiet', size: 'sm' }), items.some(i => i.decision) ? overwrite : null),
      el('div', { class: 'table-wrap adm-bygrade' }, el('table', { class: 'data', 'data-plain': '' },
        el('thead', {}, el('tr', {}, el('th', { class: 'check-col' }, el('span', { class: 'sr-only' }, 'בחירה')), el('th', { scope: 'col' }, 'מועמד'), el('th', { scope: 'col' }, 'דרגה'), el('th', { scope: 'col' }, 'ההצעה'), el('th', { scope: 'col' }, 'הערה'))), body)),
      summary],
    doneText: r => `נשמרו ${r.ok} החלטות`,
    run: () => {
      if (!checked.size) throw new Error('לא נבחר אף מועמד');
      return api('POST', '/api/admissions/rules/apply', { ids: [...checked], overwrite: overwrite.box.checked });
    } });
}

/** תנאי קבלה: הוספה (למועמד אחד או לרבים), או עריכה של תנאי קיים (condition עם id) */
export function openCondition(ids, { condition = null, labelOf, onDone } = {}) {
  const fields = conditionFields(condition ?? {});
  const w = conditionWords(condition ?? { kind: 'terms' });
  const status = condition ? choice([['open', 'פתוח'], ['done', w.done], ['waived', 'ויתרנו']], condition.status, { label: 'מצב התנאי' }) : null;
  const note = textarea({ rows: 2, value: condition?.note ?? '', maxlength: 1000 });
  const d = actionDialog({ title: condition ? 'עריכת תנאי' : ids.length === 1 ? 'תנאי חדש' : `תנאי חדש ל־${count(ids.length)}`, labelOf, onDone, size: 'lg',
    body: [whoLine(ids, labelOf), fields, status ? field('מצב', status, condition.signed ? { hint: 'החזרה ל"פתוח" מבקשת חתימה חדשה באתר. החתימה הקודמת והנוסח שנחתם נשמרים בתיק.' } : {}) : null,
      field('הערה', note, { hint: 'פנימית: נשמרת בתיק ואינה מוצגת למועמד.' })],
    run: () => api('POST', '/api/admissions/condition', { ids, condition: { ...(condition ? { id: condition.id, status: status.value } : {}), ...fields.read(), note: note.value.trim() } }) });
  if (condition) {
    d.root.querySelector('.dialog-foot').append(button('הסרת התנאי', async () => {
      try { await api('POST', '/api/admissions/condition/remove', { id: ids[0], conditionId: condition.id }); d.close(); toast('התנאי הוסר'); onDone?.({ ok: 1 }, {}); } catch (e) { toast(e.message, { kind: 'error' }); }
    }, { variant: 'quiet', iconName: 'trash' }));
  }
  return d;
}

/**
 * "ביקשנו השלמה": טקסט חופשי ושאלות מהטופס. המועמד רואה את הבקשה באזור האישי שלו באתר.
 * questions: [{ id, label, section, empty }] (אם לא הועבר: נטענות מהטופס שפורסם)
 */
export async function openRequest(ids, { questions = null, labelOf, onDone } = {}) {
  if (!questions) {
    try { const r = await api('GET', '/api/admissions/form?id=applicant'); questions = (r.form?.published?.items ?? []).filter(i => !['section', 'info'].includes(i.type) && !i.off).map(i => ({ id: i.id, label: i.label })); } catch { questions = []; }
  }
  const text = textarea({ rows: 3, maxlength: 2000, placeholder: 'למשל: נא להעלות תמונה ברורה, ולכתוב את שם הישיבה הקטנה במלואו.' });
  const picked = new Set();
  const list = el('div', { class: 'adm-checklist' });
  const paint = () => { for (const b of list.querySelectorAll('input')) b.checked = picked.has(b.value); };
  for (const q of questions) list.append(el('label', { class: 'check' }, el('input', { type: 'checkbox', value: q.id, onchange: e => { if (e.target.checked) picked.add(q.id); else picked.delete(q.id); } }),
    el('span', {}, q.label, q.empty ? el('small', { class: 'adm-sub' }, ' (לא נענתה)') : null)));
  return actionDialog({ title: ids.length === 1 ? 'בקשת השלמה' : `בקשת השלמה מ־${count(ids.length)}`, labelOf, onDone, confirm: 'שמירת הבקשה',
    body: [whoLine(ids, labelOf), field('מה מבקשים', text, { hint: 'המועמד רואה את הבקשה באזור האישי שלו באתר. כדי שגם יקבל הודעה, שלח לו הודעה אחרי השמירה.' }),
      questions.length ? el('fieldset', { class: 'form-section' }, el('legend', {}, 'שאלות להשלמה מהטופס'),
        el('div', { class: 'selection-bar' }, button('בחר הכל', () => { for (const q of questions) picked.add(q.id); paint(); }, { variant: 'quiet', size: 'sm' }),
          button('נקה', () => { picked.clear(); paint(); }, { variant: 'quiet', size: 'sm' }),
          questions.some(q => q.empty) ? button('מה שלא נענה', () => { picked.clear(); for (const q of questions) if (q.empty) picked.add(q.id); paint(); }, { variant: 'quiet', size: 'sm' }) : null), list) : null],
    doneText: r => (r.ok > 1 ? `הבקשה נשמרה ל־${r.ok} מועמדים` : 'הבקשה נשמרה'),
    run: () => api('POST', '/api/admissions/request', { ids, text: text.value.trim(), items: [...picked] }) });
}

const MILESTONES = {
  arrived: ['סימון: הגיע לישיבה', 'ביטול הסימון "הגיע"'],
  assembly: ['סימון: השתתף באסיפת ההיכרות', 'ביטול הסימון "השתתף באסיפה"'],
  officeAccepted: ['סימון: סומן Accepted במשרד הגשמי', 'ביטול הסימון "סומן במשרד"'],
  unionReported: ['סימון: דווח לאיגוד', 'ביטול הסימון "דווח לאיגוד"'],
  approved: ['אישור לשיבוץ', 'ביטול האישור לשיבוץ'],
  hold: ['עצירה ידנית של האישור לשיבוץ', 'הסרת העצירה הידנית'],
};
const MILESTONE_HINT = {
  officeAccepted: 'כאן רק רושמים שסימנת Accepted באתר של המשרד הגשמי. הסימון עצמו נעשה אצלם (או מהלשונית "המשרד והאיגוד").',
  hold: 'מועמד שנעצר ידנית לא יהיה "מאושר לשיבוץ" עד שהעצירה תוסר, גם אם כל התנאים מולאו.',
  approved: 'האישור אפשרי רק כשאין מה שמעכב: המועמד התקבל, השתתף באסיפה, ואין תנאי פתוח שמעכב.',
};
/** אבן דרך: הגיע, אסיפה, סומן במשרד, דווח לאיגוד, אישור ידני, עצירה ידנית. value: false = ביטול. */
export function openMilestone(ids, what, { value = true, note = '', labelOf, onDone } = {}) {
  const noteBox = textarea({ rows: 2, value: note, maxlength: 500, placeholder: what === 'hold' && value ? 'למה נעצר (מוצג בתיק)' : 'לא חובה' });
  return actionDialog({ title: MILESTONES[what][value ? 0 : 1], labelOf, onDone, confirm: value ? 'סימון' : 'ביטול הסימון', danger: !value && what !== 'hold',
    body: [whoLine(ids, labelOf), field(what === 'hold' ? 'הסיבה' : 'הערה', noteBox), MILESTONE_HINT[what] && value ? el('p', { class: 'field-hint' }, MILESTONE_HINT[what]) : null],
    run: () => api('POST', '/api/admissions/milestone', { ids, what, value, note: noteBox.value.trim() }) });
}

/** אחראי: מי מטפל במועמד */
export function openAssign(ids, { staff = [], me = null, current = null, labelOf, onDone } = {}) {
  const options = [['', 'בלי אחראי'], ...staff.map(u => [u.id, u.id === me ? `${u.name} (אני)` : u.name])];
  const pick = select(options, { value: current ?? me ?? '' });
  return actionDialog({ title: ids.length === 1 ? 'אחראי' : `אחראי ל־${count(ids.length)}`, size: 'sm', labelOf, onDone,
    body: [whoLine(ids, labelOf), field('מי מטפל', pick)],
    run: () => api('POST', '/api/admissions/assign', { ids, userId: pick.value || null }) });
}

/** תגיות: הוספה והסרה. known: תגיות שכבר בשימוש (להצעה), present: תגיות שיש למועמדים שנבחרו (להסרה) */
export function openTags(ids, { known = [], present = [], labelOf, onDone } = {}) {
  const listId = `adm-tags-${Date.now()}`;
  const add = input({ list: listId, maxlength: 30, placeholder: 'תגית חדשה או קיימת' });
  const adding = new Set();
  const removing = new Set();
  const chosen = el('div', { class: 'chips' });
  const paint = () => chosen.replaceChildren(...[...adding].map(t => el('button', { type: 'button', class: 'filter-chip', title: 'הסרה מהרשימה', onclick: () => { adding.delete(t); paint(); } }, t, icon('x', { size: 14 }))));
  const push = () => { const t = add.value.trim(); if (t) { adding.add(t); add.value = ''; paint(); } };
  add.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); push(); } });
  const removeBox = el('div', { class: 'chips', role: 'group', 'aria-label': 'תגיות להסרה' }, present.map(t => el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false',
    onclick: e => { const on = !removing.has(t); if (on) removing.add(t); else removing.delete(t); e.currentTarget.setAttribute('aria-pressed', String(on)); } }, t)));
  return actionDialog({ title: ids.length === 1 ? 'תגיות' : `תגיות ל־${count(ids.length)}`, labelOf, onDone,
    body: [whoLine(ids, labelOf), el('datalist', { id: listId }, known.map(t => el('option', { value: t }))),
      el('div', { class: 'inline-row' }, field('הוספת תגית', add), button('הוסף', push, { iconName: 'plus' })), chosen,
      present.length ? field('הסרת תגיות (לחיצה מסמנת)', removeBox) : null],
    run: () => { push(); if (!adding.size && !removing.size) throw new Error('לא נבחרה תגית'); return api('POST', '/api/admissions/tags', { ids, add: [...adding], remove: [...removing] }); } });
}

/** מסלול הלינה והתשלום */
export function openTrack(ids, { current = null, labelOf, onDone } = {}) {
  const pick = choice([...TRACKS.map(t => [t.key, t.label]), [null, 'לא ידוע']], current, { label: 'מסלול' });
  return actionDialog({ title: ids.length === 1 ? 'מסלול לינה ותשלום' : `מסלול ל־${count(ids.length)}`, labelOf, onDone,
    body: [whoLine(ids, labelOf), field('דרך מי הלינה והתשלום', pick)],
    run: () => api('POST', '/api/admissions/track', { ids, track: pick.value ?? null }) });
}

/** הערה בהיסטוריה של התיק */
export function openNote(ids, { labelOf, onDone } = {}) {
  const text = textarea({ rows: 4, maxlength: 4000, placeholder: 'ההערה נשמרת בהיסטוריה של התיק, ואינה נשלחת למועמד.' });
  return actionDialog({ title: ids.length === 1 ? 'הערה בתיק' : `הערה בתיק של ${count(ids.length)}`, labelOf, onDone,
    body: [whoLine(ids, labelOf), field('הערה', text)],
    run: () => { if (!text.value.trim()) throw new Error('ההערה ריקה'); return api('POST', '/api/admissions/note', { ids, text: text.value.trim() }); } });
}

/** קביעת השלב ידנית, או חזרה לחישוב האוטומטי */
export function openStage(ids, { current = null, manual = false, labelOf, onDone } = {}) {
  const pick = choice([[null, 'אוטומטי (לפי העובדות שבתיק)'], ...STAGES.map(s => [s.key, s.label])], manual ? current : null, { label: 'השלב' });
  return actionDialog({ title: 'קביעת שלב ידנית', labelOf, onDone,
    body: [whoLine(ids, labelOf), field('השלב', pick),
      el('p', { class: 'field-hint' }, 'בדרך כלל השלב מחושב לבד ממה שיש בתיק (שאלון, המלצה, דרגה, החלטה, הגעה, אסיפה). קביעה ידנית מקפיאה אותו עד שתחזיר ל"אוטומטי". האישור לשיבוץ ממשיך להיקבע לפי הכללים.')],
    run: () => api('POST', '/api/admissions/stage', { ids, stage: pick.value ?? null }) });
}

/**
 * מועמד חדש, ידנית. הדרך הקצרה: שם, טלפון וישיבה. "עוד פרטים" פותח את השאר.
 * @param {{ yeshivot?: {label}[], onDone?: (applicant, { another }) => void, onClose?: () => void }} options
 */
export function openNewApplicant({ yeshivot = [], onDone, onClose } = {}) {
  const f = {
    lastName: input({ autocomplete: 'off', maxlength: 80 }), firstName: input({ autocomplete: 'off', maxlength: 80 }), phone: input({ type: 'tel', dir: 'ltr', autocomplete: 'off', inputmode: 'tel' }),
    yeshiva: input({ list: 'adm-new-yeshivot', maxlength: 120 }), nickname: input({ maxlength: 60 }), birthDate: input({ type: 'date', dir: 'ltr' }), email: input({ type: 'email', dir: 'ltr', autocomplete: 'off' }),
    city: input({ maxlength: 80 }), fatherName: input({ maxlength: 80 }), motherName: input({ maxlength: 80 }), fatherPhone: input({ type: 'tel', dir: 'ltr', inputmode: 'tel' }), motherPhone: input({ type: 'tel', dir: 'ltr', inputmode: 'tel' }),
    fatherEmail: input({ type: 'email', dir: 'ltr' }), motherEmail: input({ type: 'email', dir: 'ltr' }), track: select([['', 'לא ידוע'], ...TRACKS.map(t => [t.key, t.label])]), note: textarea({ rows: 2, maxlength: 4000 }),
  };
  const hebrew = el('p', { class: 'field-hint' });
  f.birthDate.addEventListener('input', () => { hebrew.textContent = f.birthDate.value ? `בתאריך העברי: ${hebrewDate(f.birthDate.value)} (מי שנולד אחרי השקיעה: יום אחד אחר כך)` : ''; });
  const similar = el('div', { class: 'adm-similar', hidden: true });
  let timer = null;
  const look = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = `${f.lastName.value} ${f.firstName.value}`.trim();
      if (q.length < 3) { similar.hidden = true; return; }
      try {
        const r = await api('GET', `/api/admissions/list?size=5&q=${encodeURIComponent(q)}`);
        similar.hidden = !r.rows.length;
        similar.replaceChildren(el('strong', {}, 'כבר יש מועמדים דומים. אולי הוא אחד מהם?'),
          el('ul', { class: 'plain-list' }, r.rows.map(a => el('li', {}, el('a', { href: href(`/admissions/a/${a.id}`), target: '_blank', rel: 'noopener' }, `${a.name} · מס׳ ${a.no}${a.yeshiva ? ` · ${a.yeshiva}` : ''}`)))));
      } catch { similar.hidden = true; }
    }, 350);
  };
  f.lastName.addEventListener('input', look); f.firstName.addEventListener('input', look);
  const more = el('div', { class: 'form-grid', hidden: true }, field('כינוי', f.nickname), el('div', {}, field('תאריך לידה (לועזי)', f.birthDate), hebrew), field('מייל של התלמיד', f.email), field('עיר', f.city),
    field('שם האב', f.fatherName), field('שם האם', f.motherName), field('טלפון האב', f.fatherPhone), field('טלפון האם', f.motherPhone), field('מייל האב', f.fatherEmail), field('מייל האם', f.motherEmail),
    field('מסלול לינה ותשלום', f.track), el('div', { class: 'field-wide' }, field('הערה', f.note)));
  const toggle = button('עוד פרטים', () => { more.hidden = !more.hidden; toggle.querySelector('.btn-label').textContent = more.hidden ? 'עוד פרטים' : 'פחות פרטים'; }, { variant: 'quiet', iconName: 'chevronDown' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const save = async another => {
    err.textContent = '';
    const fields = Object.fromEntries(Object.entries(f).map(([k, node]) => [k, node.value.trim()]).filter(([, v]) => v !== ''));
    if (!fields.firstName && !fields.lastName) { err.textContent = 'צריך לכתוב לפחות שם פרטי או שם משפחה'; f.lastName.focus(); return; }
    try {
      const r = await api('POST', '/api/admissions/applicant/save', { fields });
      toast(`התיק נפתח: מס׳ ${r.applicant.no}`);
      if (another) { for (const node of Object.values(f)) node.value = ''; similar.hidden = true; hebrew.textContent = ''; f.lastName.focus(); onDone?.(r.applicant, { another: true }); return; }
      d.close();
      onDone?.(r.applicant, {});
    } catch (e) { err.textContent = e.message; }
  };
  const d = dialog({ title: 'מועמד חדש', size: 'lg', onClose,
    body: el('div', { class: 'adm-form' },
      el('p', { class: 'adm-who' }, 'לתלמיד שפנה בטלפון או על נייר. מי שממלא את הטופס באתר נפתח לבד.'),
      el('datalist', { id: 'adm-new-yeshivot' }, yeshivot.map(y => el('option', { value: y.label }))),
      el('div', { class: 'form-grid' }, field('שם משפחה', f.lastName, { required: true }), field('שם פרטי', f.firstName, { required: true }), field('טלפון', f.phone, { hint: 'ישראלי, אמריקאי, או עם קידומת מדינה (‎+44…)' }), field('ישיבה', f.yeshiva)),
      similar, toggle, more, err),
    actions: [button('שמירה ופתיחת התיק', () => save(false), { variant: 'primary', iconName: 'check' }), button('שמירה והוספת עוד אחד', () => save(true), { iconName: 'plus' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}
