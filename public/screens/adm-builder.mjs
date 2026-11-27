// קבלת תלמידים: הטפסים ובונה השאלות.
//   /admissions/forms          רשימת הטפסים: מצב, קישור ציבורי, פתיחה וסגירה   ·   ?new=1 טופס חדש   ·   ?paper=<מזהה טופס> הקלדת טופס שהגיע על נייר
//   /admissions/forms/<id>     עריכת טופס   ·   ?tab=questions|texts|settings|versions   ·   ?q=<מזהה שאלה> השאלה הפתוחה
//                              ?preview=1 תצוגה מקדימה (במסך צר)   ·   ?publish=1 חלון הפרסום   ·   ?v=<מספר> צפייה בגרסה שפורסמה
// העיקרון: עורכים טיוטה. הציבור רואה רק מה שפורסם, ופרסום הוא צעד נפרד שמציג קודם בדיוק מה ישתנה.
// שאלה שכבר ענו עליה לא נמחקת (רק נכבית), מזהה של שאלה לא משתנה, וכל גרסה שפורסמה נשמרת.
import { el, api, icon, button, dialog, confirmDialog, toast, input, textarea, select, field, tabs, menuButton, emptyState, errorState, skeleton, hebrewDateTime } from '../ui.mjs';
import { go, href, setParams, param } from '../nav.mjs';
import { ITEM_TYPES, ROLES, typeOf, isInput, pagesOf, newItemId, LIMITS, inputItems, phoneAllowed } from '../adm-form-core.mjs';
import { diffDefinitions, sameDefinition, definitionProblems, typeShort, typesFor, itemTitle, newSubId, conditionText, dependentsOf, itemChanges } from '../adm-form-diff.mjs';
import { formInputs, openSubmissionEditor } from '../adm-form-view.mjs';

const KIND = { applicant: 'שאלון המועמד', recommendation: 'טופס ההמלצה', other: 'טופס נוסף' };
const TYPE_ICON = { section: 'layout', info: 'info', text: 'edit', longtext: 'rows', number: 'sort', choice: 'checkCircle', select: 'list', multi: 'check', grid: 'grid',
  date: 'calendar', phone: 'phone', email: 'mail', photo: 'image', file: 'paperclip', consent: 'shield' };
const TYPE_HINT = {
  text: 'שורה אחת: שם, עיר, ישיבה', longtext: 'כמה שורות של טקסט חופשי', number: 'מספר בלבד, אפשר להגביל טווח',
  choice: 'בוחרים תשובה אחת מכמה אפשרויות', select: 'תשובה אחת מרשימה שנפתחת. טוב לרשימה ארוכה', multi: 'אפשר לסמן כמה תשובות',
  grid: 'כמה שורות, ובכל אחת בוחרים ערך מאותו סולם', date: 'בוחרים תאריך לועזי, והעברי מוצג לצידו', phone: 'המספר נבדק, ואפשר לאמת אותו בקוד',
  email: 'הכתובת נבדקת, ואפשר לאמת אותה בקוד', photo: 'תמונה אחת, מוקטנת לפני ההעלאה', file: 'תמונה או PDF', consent: 'תיבה אחת שמסמנים כדי לאשר',
  section: 'מתחיל עמוד חדש, עם כותרת והסבר', info: 'פסקה שמוצגת בין השאלות, בלי תשובה',
};
const TABS = [['questions', 'שאלות'], ['texts', 'פתיח וסיום'], ['settings', 'הגדרות'], ['versions', 'גרסאות']];
const clone = v => JSON.parse(JSON.stringify(v ?? null));
const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

let currentScreen = null;        // המסך הפתוח: { key, sync() } (לעדכון במקום כשרק הפרמטרים בכתובת השתנו)

/** @param {HTMLElement} host @param {{ segments: string[], params: URLSearchParams, adm: object }} context */
export async function render(host, { segments, adm }) {
  currentScreen = null;
  host.classList.add('admb');
  return segments[0] ? editorScreen(host, segments[0], adm) : listScreen(host, adm);
}
export function update({ segments }) {
  const key = segments[0] ?? '';
  if (!currentScreen || currentScreen.key !== key || !currentScreen.host.isConnected) return false;
  currentScreen.sync();
  return true;
}

async function copyText(text, message = 'הועתק') {
  try { await navigator.clipboard.writeText(text); toast(message); }
  catch { toast('לא הצלחנו להעתיק. אפשר לסמן את הכתובת ולהעתיק ידנית.', { kind: 'error' }); }
}
function statePills(f, changes = 0) {
  const out = [];
  if (f.state === 'never') out.push(el('span', { class: 'pill pill-none' }, 'עוד לא פורסם'));
  else out.push(el('span', { class: 'pill pill-present' }, `מפורסם · גרסה ${f.version}`));
  if (f.state === 'changed') out.push(el('span', { class: 'pill pill-late' }, changes ? `${plural(changes, 'שינוי אחד', 'שינויים')} שעוד לא פורסמו` : 'יש שינויים שעוד לא פורסמו'));
  if (f.state !== 'never') out.push(el('span', { class: `pill ${f.isOpen ? 'pill-approved' : 'pill-absent'}` }, f.isOpen ? 'פתוח למילוי' : 'סגור למילוי'));
  return out;
}
function switchButton(label, on, onToggle, { disabled = false, title = null, k = null } = {}) {
  return el('button', { type: 'button', class: 'admb-switch', role: 'switch', 'aria-checked': String(!!on), disabled, title, 'data-k': k, onclick: () => onToggle(!on) },
    el('span', { class: 'admb-switch-track', 'aria-hidden': 'true' }, el('span', { class: 'admb-switch-knob' })), el('span', { class: 'admb-switch-label' }, label));
}
/** הקישור הציבורי של טופס: הכתובת, העתקה ופתיחה */
function linkRow(url) {
  return el('div', { class: 'admb-link' },
    el('a', { class: 'ltr admb-link-url', dir: 'ltr', href: url, target: '_blank', rel: 'noopener' }, url.replace(/^https?:\/\//, '')),
    button('העתקה', () => copyText(url, 'הקישור הועתק'), { iconName: 'copy', size: 'sm', variant: 'quiet', ariaLabel: 'העתקת הקישור לטופס' }));
}
/** פתיחה או סגירה של הטופס למילוי: תמיד באישור, כי זה משנה מיד את מה שהציבור רואה */
function openCloseDialog(f, done) {
  const opening = !f.isOpen;
  const text = textarea({ rows: 3, value: f.closedText ?? f.settings?.closedText ?? '', maxlength: 600 });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({
    title: opening ? 'לפתוח את הטופס למילוי?' : 'לסגור את הטופס למילוי?', size: 'sm',
    body: el('div', { class: 'admb-form' },
      el('p', { class: 'confirm-text' }, opening ? `מרגע הפתיחה, כל מי שנכנס לקישור של "${f.title}" יוכל למלא ולשלוח אותו.`
        : `מי שייכנס לאתר לא יוכל למלא או לשלוח את "${f.title}". טפסים שכבר נשלחו נשארים במערכת כמו שהם.`),
      opening ? null : field('מה יוצג באתר במקום הטופס', text, { hint: 'למשל: ההרשמה לשנה הזו הסתיימה. אפשר להשאיר ריק.' }), err),
    actions: [
      button(opening ? 'פתיחה למילוי' : 'סגירה למילוי', async () => {
        try {
          const r = await api('POST', '/api/admissions/form/open', { id: f.id, open: opening, ...(opening ? {} : { closedText: text.value }) });
          d.close(); toast(opening ? 'הטופס פתוח למילוי' : 'הטופס נסגר למילוי'); done(r.form);
        } catch (error) { err.textContent = error.message; }
      }, { variant: 'primary' }),
      button('ביטול', () => d.close(), { variant: 'quiet' })],
  });
  return d;
}

// ===================== רשימת הטפסים =====================
async function listScreen(host, adm) {
  host.replaceChildren(skeleton(5));
  let forms = [];
  const reload = async () => { forms = (await api('GET', '/api/admissions/forms')).forms; draw(); };

  const paper = async id => {
    setParams({ paper: id }, { push: true });
    const d = await openSubmissionEditor({ formId: id, onClose: () => setParams({ paper: null }),
      onSaved: r => { if (r.applicantId) toast('הטופס נכנס לתיק המועמד', { action: { label: 'לתיק', onClick: () => go(`/admissions/a/${r.applicantId}`) } }); reload().catch(() => {}); } });
    if (!d) setParams({ paper: null });
  };
  const remove = async f => {
    if (!(await confirmDialog({ title: 'מחיקת הטופס', message: `למחוק את "${f.title}"? אי אפשר לשחזר. (טופס שכבר מילאו אותו לא נמחק.)`, confirmLabel: 'מחיקה', danger: true }))) return;
    try { await api('POST', '/api/admissions/form/delete', { id: f.id }); toast('הטופס נמחק'); await reload(); } catch (error) { toast(error.message, { kind: 'error', duration: 9000 }); }
  };
  const newForm = () => {
    setParams({ new: 1 }, { push: true });
    const title = input({ maxlength: 120, placeholder: 'למשל: טופס פרטי טיסה' });
    const slug = input({ maxlength: 40, dir: 'ltr', placeholder: 'tisa', autocapitalize: 'off', spellcheck: 'false' });
    const err = el('p', { class: 'field-error', role: 'alert' });
    const base = adm.publicBase.replace(/^https?:\/\//, '');
    const d = dialog({ title: 'טופס חדש', size: 'sm', onClose: () => setParams({ new: null }),
      body: el('div', { class: 'admb-form' },
        el('p', { class: 'muted admb-lead' }, 'טופס נוסף באתר, מלבד שאלון המועמד וההמלצה. הוא נוצר כטיוטה, והציבור לא רואה אותו עד שתפרסם.'),
        field('שם הטופס', title, { required: true }),
        field('הכתובת באתר', slug, { required: true, hint: `אותיות קטנות באנגלית, ספרות ומקף. הקישור יהיה ${base}/…` }), err),
      actions: [button('יצירה ועריכת השאלות', async () => {
        try { const r = await api('POST', '/api/admissions/form/create', { kind: 'other', title: title.value, slug: slug.value }); d.close(); go(`/admissions/forms/${r.form.id}`); }
        catch (error) { err.textContent = error.message; }
      }, { variant: 'primary', iconName: 'plus' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  };

  function card(f) {
    const published = f.state !== 'never';
    const more = [
      published ? ['הקלדת טופס שהגיע על נייר', () => paper(f.id), 'edit'] : null,
      ['גרסאות קודמות', () => go(`/admissions/forms/${f.id}`, { tab: 'versions' }), 'history'],
      ['הגדרות הטופס', () => go(`/admissions/forms/${f.id}`, { tab: 'settings' }), 'settings'],
      f.builtin ? null : ['מחיקת הטופס', () => remove(f), 'trash'],
    ].filter(Boolean);
    return el('section', { class: 'card admb-card', 'data-form': f.id },
      el('div', { class: 'admb-card-head' },
        el('div', { class: 'admb-card-title' }, el('h2', {}, f.title), el('span', { class: 'tag' }, KIND[f.kind] ?? KIND.other)),
        el('div', { class: 'admb-pills' }, statePills(f, f.changes))),
      el('p', { class: 'admb-facts' },
        el('span', {}, plural(f.questions, 'שאלה אחת', 'שאלות')),
        el('span', {}, `${f.counts.submitted} טפסים נשלחו`),
        f.counts.drafts ? el('span', {}, `${f.counts.drafts} באמצע מילוי`) : null,
        f.updatedAt ? el('span', {}, `עודכן ${hebrewDateTime(f.updatedAt)}${f.updatedBy ? `, ${f.updatedBy}` : ''}`) : null),
      linkRow(f.url),
      !published ? el('p', { class: 'notice admb-note' }, icon('info', { size: 18 }), el('span', {}, 'הטופס עוד לא פורסם, ולכן הקישור עוד לא מציג אותו. עוברים על השאלות, ואז לוחצים "פרסום".')) : null,
      el('div', { class: 'admb-card-actions' },
        el('a', { class: 'btn btn-primary', href: href(`/admissions/forms/${f.id}`) }, icon('edit'), el('span', { class: 'btn-label' }, 'עריכת השאלות')),
        switchButton('פתוח למילוי באתר', f.isOpen, () => openCloseDialog(f, () => reload().catch(() => {})), { disabled: !published, title: published ? null : 'אפשר לפתוח למילוי אחרי הפרסום הראשון' }),
        menuButton('עוד', more, { variant: 'quiet' })));
  }
  function draw() {
    host.replaceChildren(
      el('div', { class: 'admb-top' },
        el('p', { class: 'admb-lead' }, 'כאן קובעים מה שואלים בטפסים שבאתר. כל שינוי נשמר כטיוטה, והציבור רואה אותו רק אחרי שלוחצים "פרסום".'),
        button('טופס חדש', newForm, { iconName: 'plus' })),
      forms.length ? el('div', { class: 'admb-cards' }, forms.map(card)) : el('div', { class: 'card' }, emptyState('file', 'אין טפסים', 'צור טופס חדש כדי להתחיל.')));
  }
  const sync = () => {
    if (param('new') === '1' && !document.querySelector('dialog[open]')) newForm();
    else if (param('paper') && !document.querySelector('dialog[open]')) paper(param('paper'));
  };
  try { await reload(); } catch (error) { host.replaceChildren(errorState(error, () => listScreen(host, adm))); return; }
  currentScreen = { key: '', host, sync };
  setTimeout(sync, 0);
}

// ===================== עריכת טופס =====================
async function editorScreen(host, id, adm) {
  host.replaceChildren(skeleton(8));
  let data;
  try { data = await api('GET', `/api/admissions/form?id=${encodeURIComponent(id)}`); }
  catch (error) {
    host.replaceChildren(error.status === 404 || error.status === 400
      ? el('div', { class: 'card' }, emptyState('file', 'הטופס לא נמצא', 'אולי נמחק.', el('a', { class: 'btn btn-primary', href: '/admissions/forms' }, 'לכל הטפסים')))
      : errorState(error, () => editorScreen(host, id, adm)));
    return;
  }

  // ----- המצב -----
  const S = {
    form: data.form, def: clone(data.form.draft), saved: clone(data.form.draft),
    used: new Set(data.usedIds), usedSub: Object.fromEntries(Object.entries(data.usedSubIds ?? {}).map(([k, v]) => [k, new Set(v)])),
    publishedTypes: data.publishedTypes ?? {}, answered: data.answered ?? {}, versions: data.versions ?? [], counts: data.counts ?? { submitted: 0, drafts: 0 },
    sel: param('q'), tab: TABS.some(t => t[0] === param('tab')) ? param('tab') : 'questions', showPreview: param('preview') === '1',
    problems: [], pv: {}, pp: 0, leaving: false,
    settings: { title: data.form.title, ...clone(data.form.settings) },
  };
  const backupKey = `admb:${id}`;
  const isDirty = () => !sameDefinition(S.def, S.saved);
  const settingsDirty = () => S.settings.title !== S.form.title || !sameDefinition({ ...S.settings, title: undefined }, { ...S.form.settings, title: undefined });
  const publishedItem = itemId => (S.form.published?.items ?? []).find(i => i.id === itemId) ?? null;
  const applyServer = (form, { keepWork = false } = {}) => {
    S.form = form;
    S.saved = clone(form.draft);
    if (!keepWork) S.def = clone(form.draft);
    S.settings = { title: form.title, ...clone(form.settings) };
    for (const item of form.draft.items) S.used.add(item.id);
  };
  const refetchMeta = async () => {
    const d2 = await api('GET', `/api/admissions/form?id=${encodeURIComponent(id)}`);
    S.versions = d2.versions; S.answered = d2.answered; S.publishedTypes = d2.publishedTypes; S.counts = d2.counts;
    for (const x of d2.usedIds) S.used.add(x);
    return d2;
  };

  // ----- שלד המסך -----
  const head = el('div', { class: 'admb-head' });
  const notices = el('div', { class: 'admb-notices' });
  const tabBar = el('div', { class: 'admb-tabs' });
  const panel = el('div', { class: 'admb-panel' });
  const previewPane = el('aside', { class: 'admb-preview', 'aria-label': 'תצוגה מקדימה של הטופס' });
  const cols = el('div', { class: 'admb-cols' }, panel, previewPane);
  const saveBar = el('div', { class: 'admb-savebar', hidden: true, role: 'status' });
  const root = el('div', { class: 'admb-editor' }, head, notices, tabBar, cols, saveBar);
  host.replaceChildren(root);

  // ----- שמירה מקומית (רשת ביטחון): שינויים שלא נשמרו בשרת נשמרים במכשיר, ומוצעים שוב בכניסה הבאה -----
  let backupTimer = null;
  const writeBackup = () => {
    clearTimeout(backupTimer);
    backupTimer = setTimeout(() => {
      try { if (isDirty()) localStorage.setItem(backupKey, JSON.stringify({ rev: S.form.rev, at: Date.now(), def: S.def })); else localStorage.removeItem(backupKey); } catch { /* אחסון חסום */ }
    }, 600);
  };
  const dropBackup = () => { clearTimeout(backupTimer); try { localStorage.removeItem(backupKey); } catch { /* אחסון חסום */ } };
  function offerBackup() {
    let b = null;
    try { b = JSON.parse(localStorage.getItem(backupKey) ?? 'null'); } catch { b = null; }
    if (!b?.def?.items || sameDefinition(b.def, S.saved)) { if (b) dropBackup(); return; }
    const stale = b.rev !== S.form.rev;
    const box = el('div', { class: 'notice admb-backup', role: 'alert' }, icon('history', { size: 18 }),
      el('div', {}, el('strong', {}, `במכשיר הזה נשארו שינויים שלא נשמרו (${hebrewDateTime(b.at)}).`),
        stale ? el('div', {}, 'שים לב: הטופס נשמר מאז בשרת. אם תשחזר ותשמור, השינויים שלך יחליפו את מה שנשמר שם.') : null),
      el('div', { class: 'admb-backup-actions' },
        button('שחזור השינויים', () => { S.def = clone(b.def); for (const i of S.def.items) S.used.add(i.id); box.remove(); touch({ structure: true }); toast('השינויים שוחזרו. הם עוד לא נשמרו בשרת.'); }, { size: 'sm', variant: 'primary' }),
        button('מחיקה', () => { dropBackup(); box.remove(); }, { size: 'sm', variant: 'quiet' })));
    notices.append(box);
  }

  // ----- שינוי במודל -----
  let previewTimer = null;
  function touch({ structure = false } = {}) {
    S.problems = definitionProblems(S.def);
    drawHead();
    drawSaveBar();
    writeBackup();
    if (structure && S.tab === 'questions') drawQuestions();
    else markProblems();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(drawPreview, structure ? 0 : 350);
  }
  const cardOf = itemId => panel.querySelector(`[data-item="${CSS.escape(itemId)}"]`);
  /** ציור מחדש בלי שהמסך יקפוץ: הפריט שנגעו בו נשאר באותו מקום, והמיקוד חוזר לשדה שבו היה */
  function steady(anchorId, fn, focusKey = null) {
    const active = document.activeElement;
    const holder = active?.closest?.('[data-item]')?.dataset.item;
    const key = focusKey ?? active?.dataset?.k;
    let caret = null;
    try { if (active && 'selectionStart' in active && active.selectionStart != null) caret = [active.selectionStart, active.selectionEnd]; } catch { caret = null; }
    const before = anchorId ? cardOf(anchorId)?.getBoundingClientRect().top : null;
    fn();
    const after = anchorId ? cardOf(anchorId)?.getBoundingClientRect().top : null;
    if (before != null && after != null && Math.abs(after - before) > 1) scrollBy(0, after - before);
    const target = focusKey && anchorId ? cardOf(anchorId)?.querySelector(`[data-k="${focusKey}"]`) : holder && key ? cardOf(holder)?.querySelector(`[data-k="${key}"]`) : null;
    if (target) { target.focus({ preventScroll: true }); if (caret && !focusKey) { try { target.setSelectionRange(caret[0], caret[1]); } catch { /* שדה בלי סימון */ } } }
  }

  // ----- שמירה, פרסום, ביטול -----
  function showProblems() {
    const first = S.problems[0];
    if (!first) return;
    if (S.tab !== 'questions') setTab('questions');
    S.sel = first.id; setParams({ q: first.id });
    drawQuestions();
    cardOf(first.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    toast(S.problems.length === 1 ? `צריך לתקן לפני השמירה: ${first.message}` : `יש ${S.problems.length} דברים לתקן לפני השמירה. הראשון: ${first.message}`, { kind: 'error', duration: 8000 });
  }
  async function saveDraft({ quiet = false } = {}) {
    S.problems = definitionProblems(S.def);
    if (S.problems.length) { showProblems(); return false; }
    try {
      const r = await api('POST', '/api/admissions/form/save', { id, draft: S.def, rev: S.form.rev });
      steady(S.sel, () => { applyServer(r.form); dropBackup(); touch({ structure: true }); });
      if (!quiet) toast('הטיוטה נשמרה. הציבור יראה את השינויים רק אחרי פרסום.');
      return true;
    } catch (error) { toast(error.message, { kind: 'error', duration: 10000 }); return false; }
  }
  async function revertUnsaved() {
    if (!(await confirmDialog({ title: 'ביטול השינויים שלא נשמרו', message: 'הטופס יחזור לטיוטה האחרונה שנשמרה. מה ששינית מאז יימחק.', confirmLabel: 'ביטול השינויים', danger: true }))) return;
    S.def = clone(S.saved); dropBackup(); touch({ structure: true });
  }
  async function discardToPublished() {
    const lost = diffDefinitions(S.form.published, S.def);
    if (!(await confirmDialog({ title: 'חזרה לגרסה המפורסמת', confirmLabel: 'מחיקת השינויים', danger: true,
      message: `כל השינויים שעוד לא פורסמו יימחקו (${plural(lost.total, 'שינוי אחד', 'שינויים')}), והטיוטה תחזור להיות בדיוק מה שהציבור רואה עכשיו.` }))) return;
    try { const r = await api('POST', '/api/admissions/form/discard', { id }); applyServer(r.form); dropBackup(); touch({ structure: true }); toast('הטיוטה חזרה לגרסה המפורסמת'); }
    catch (error) { toast(error.message, { kind: 'error', duration: 9000 }); }
  }

  /** הסיכום שמוצג לפני פרסום: בדיוק מה ישתנה באתר */
  function changesSummary(ch) {
    const box = el('div', { class: 'admb-changes' });
    const group = (title, cls, rows) => { if (rows.length) box.append(el('section', { class: `admb-change ${cls}` }, el('h3', {}, `${title} (${rows.length})`), el('ul', {}, rows))); };
    const name = i => [el('strong', {}, i.label), el('span', { class: 'admb-change-type' }, typeShort(i.type))];
    group('יתווספו לטופס', 'is-added', ch.added.filter(i => !i.off).map(i => el('li', {}, name(i), i.required ? el('span', { class: 'tag tag-internal' }, 'חובה') : null)));
    group('נוספו כבויות (לא יוצגו)', 'is-quiet', ch.added.filter(i => i.off).map(i => el('li', {}, name(i))));
    group('יוסרו מהטופס', 'is-removed', ch.removed.map(i => el('li', {}, name(i))));
    group('ישתנו', 'is-changed', ch.changed.map(c => el('li', {}, name(c), el('ul', { class: 'admb-change-what' }, c.what.map(w => el('li', {}, w))))));
    const other = [ch.moved ? 'סדר השאלות שונה' : null, ...ch.texts.map(t => `${t} שונה`)].filter(Boolean);
    group('עוד', 'is-quiet', other.map(t => el('li', {}, t)));
    return box;
  }
  async function publishFlow() {
    if (document.querySelector('dialog[open]')) return;
    S.problems = definitionProblems(S.def);
    if (S.problems.length) { showProblems(); return; }
    if (isDirty() && !(await saveDraft({ quiet: true }))) return;
    const first = !S.form.version;
    const ch = diffDefinitions(S.form.published, S.def);
    if (!first && !ch.total) { toast('אין מה לפרסם: הטיוטה זהה למה שמפורסם עכשיו.'); setParams({ publish: null }); return; }
    setParams({ publish: 1 }, { push: true });
    const err = el('p', { class: 'field-error', role: 'alert' });
    const openBox = el('input', { type: 'checkbox', checked: first ? true : S.form.isOpen });
    const questions = inputItems(S.def).length;
    const body = el('div', { class: 'admb-publish' },
      first ? el('p', { class: 'confirm-text' }, `זה הפרסום הראשון של "${S.form.title}": ${plural(questions, 'שאלה אחת', 'שאלות')} ב־${plural(pagesOf(S.def).length, 'עמוד אחד', 'עמודים')}.`)
        : el('p', { class: 'confirm-text' }, `אלה השינויים לעומת גרסה ${S.form.version}, שמפורסמת עכשיו:`),
      first ? null : changesSummary(ch),
      !first && ch.added.some(i => i.required && !i.off) ? el('p', { class: 'notice' }, icon('info', { size: 18 }), el('span', {}, 'נוספה שאלת חובה. מי שכבר שלח את הטופס לא יתבקש לענות עליה לבד: אם צריך, מבקשים ממנו השלמה מתיק המועמד.')) : null,
      el('p', { class: 'admb-publish-safe' }, icon('shield', { size: 18 }), el('span', {}, S.counts.submitted
        ? `${S.counts.submitted} הטפסים שכבר נשלחו לא משתנים: כל אחד נשאר עם השאלות והתשובות כפי שמולא.`
        : 'טפסים שיישלחו מעכשיו ימולאו בגרסה החדשה. כל גרסה נשמרת, ואפשר לחזור אליה.')),
      first ? el('label', { class: 'check admb-publish-open' }, openBox, el('span', {}, 'לפתוח את הטופס למילוי באתר מיד עם הפרסום'))
        : el('p', { class: 'muted' }, S.form.isOpen ? 'הטופס פתוח למילוי: השינויים יופיעו באתר מיד.' : 'הטופס סגור למילוי כרגע. השינויים יופיעו כשתפתח אותו.'),
      err);
    const d = dialog({ title: first ? 'פרסום הטופס' : 'פרסום: מה ישתנה באתר', size: first ? 'md' : 'lg', body, onClose: () => setParams({ publish: null }),
      actions: [button(first ? 'פרסום' : `פרסום גרסה ${S.form.version + 1}`, async () => {
        try {
          const r = await api('POST', '/api/admissions/form/publish', { id, rev: S.form.rev, ...(first ? { open: openBox.checked } : {}) });
          applyServer(r.form); dropBackup();
          await refetchMeta().catch(() => {});
          d.close(); touch({ structure: true });
          toast(`גרסה ${r.version} פורסמה${r.form.isOpen ? ', והטופס פתוח למילוי' : ''}`);
        } catch (error) { err.textContent = error.message; }
      }, { variant: 'primary', iconName: 'send' }), button('עוד לא', () => d.close(), { variant: 'quiet' })] });
  }
  async function previewOnSite() {
    S.problems = definitionProblems(S.def);
    if (S.problems.length) { showProblems(); return; }
    if (isDirty() && !(await saveDraft({ quiet: true }))) return;
    try {
      const r = await api('POST', '/api/admissions/form/preview', { id });
      const d = dialog({ title: 'תצוגה מקדימה באתר', size: 'sm',
        body: el('div', { class: 'admb-form' },
          el('p', { class: 'confirm-text' }, 'הקישור מציג את הטיוטה כפי שהיא תיראה באתר, כולל שינויים שעוד לא פורסמו. הוא תקף לשעתיים, ואי אפשר לשלוח דרכו טופס.'),
          el('a', { class: 'btn btn-primary', href: r.url, target: '_blank', rel: 'noopener', onclick: () => setTimeout(() => d.close(), 50) }, icon('external'), el('span', { class: 'btn-label' }, 'פתיחת התצוגה המקדימה'))),
        actions: [button('העתקת הקישור', () => copyText(r.url, 'הקישור הועתק'), { iconName: 'copy' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
    } catch (error) { toast(error.message, { kind: 'error', duration: 9000 }); }
  }

  // ----- כותרת המסך -----
  function drawHead() {
    const dirty = isDirty();
    const ch = S.form.version ? diffDefinitions(S.form.published, S.def).total : 0;
    const shown = { ...S.form, state: !S.form.version ? 'never' : ch ? 'changed' : 'published' };
    const more = [
      ['תצוגה מקדימה באתר', previewOnSite, 'external'],
      S.form.version ? ['הקלדת טופס שהגיע על נייר', () => openSubmissionEditor({ formId: id, onSaved: () => refetchMeta().then(() => touch({ structure: true })).catch(() => {}) }), 'edit'] : null,
      S.form.version && ch ? ['חזרה לגרסה המפורסמת (מחיקת השינויים)', discardToPublished, 'undo'] : null,
    ].filter(Boolean);
    head.replaceChildren(
      el('a', { class: 'btn btn-quiet admb-back', href: '/admissions/forms' }, icon('chevronRight'), el('span', { class: 'btn-label' }, 'לכל הטפסים')),
      el('div', { class: 'admb-head-main' },
        el('div', { class: 'admb-head-title' }, el('h2', {}, S.form.title), el('span', { class: 'tag' }, KIND[S.form.kind] ?? KIND.other)),
        el('div', { class: 'admb-pills' }, statePills(shown, ch), dirty ? el('span', { class: 'pill pill-unmarked' }, 'יש שינויים שלא נשמרו') : null)),
      el('div', { class: 'admb-head-actions' },
        el('button', { type: 'button', class: 'btn btn-secondary admb-preview-toggle', 'aria-pressed': String(S.showPreview), onclick: () => { S.showPreview = !S.showPreview; setParams({ preview: S.showPreview ? 1 : null }); layout(); drawHead(); } },
          icon('eye'), el('span', { class: 'btn-label' }, S.showPreview ? 'חזרה לעריכה' : 'תצוגה מקדימה')),
        button('שמירת טיוטה', () => saveDraft(), { iconName: 'check', variant: dirty ? 'secondary' : 'quiet' }),
        button(S.form.version ? 'פרסום…' : 'פרסום', publishFlow, { variant: 'primary', iconName: 'send' }),
        menuButton('עוד', more, { variant: 'quiet' })));
  }
  function drawSaveBar() {
    const dirty = isDirty();
    saveBar.hidden = !dirty;
    if (!dirty) { saveBar.replaceChildren(); return; }
    if (saveBar.children.length) { saveBar.querySelector('.admb-savebar-problems').textContent = S.problems.length ? `${plural(S.problems.length, 'דבר אחד', 'דברים')} לתקן לפני השמירה` : ''; return; }
    saveBar.replaceChildren(
      el('span', { class: 'admb-savebar-text' }, icon('edit', { size: 16 }), 'יש שינויים שלא נשמרו'),
      el('button', { type: 'button', class: 'link-btn admb-savebar-problems', onclick: showProblems }, S.problems.length ? `${plural(S.problems.length, 'דבר אחד', 'דברים')} לתקן לפני השמירה` : ''),
      el('span', { class: 'admb-savebar-actions' },
        button('ביטול השינויים', revertUnsaved, { variant: 'quiet', size: 'sm' }),
        button('שמירת טיוטה', () => saveDraft(), { variant: 'primary', size: 'sm', iconName: 'check' })));
  }
  function layout() {
    cols.classList.toggle('show-preview', S.showPreview);
    cols.classList.toggle('no-preview', !['questions', 'texts'].includes(S.tab));
  }
  function setTab(tab) {
    S.tab = tab;
    setParams({ tab: tab === 'questions' ? null : tab });
    drawTabs(); drawPanel(); layout();
  }
  function drawTabs() { tabBar.replaceChildren(tabs(TABS, S.tab, setTab)); }
  function drawPanel() {
    if (S.tab === 'questions') drawQuestions();
    else if (S.tab === 'texts') drawTexts();
    else if (S.tab === 'settings') drawSettings();
    else drawVersions();
  }

  // ===== לשונית: שאלות =====
  /** העמודים של הטיוטה, כולל שאלות כבויות: [{ section (או null לשאלות שלפני הכותרת הראשונה), index, items: [{ item, index }] }] */
  function groups() {
    const out = [];
    let g = null;
    S.def.items.forEach((item, index) => {
      if (item.type === 'section') { g = { section: item, index, items: [] }; out.push(g); return; }
      if (!g) { g = { section: null, index: -1, items: [] }; out.push(g); }
      g.items.push({ item, index });
    });
    return out;
  }
  const subIds = (item, list) => [...(S.usedSub[item.id] ?? []), ...list.map(o => o.id)];
  function newItem(type) {
    const itemId = newItemId(S.def, [...S.used]);
    S.used.add(itemId);
    const item = { id: itemId, type, label: '' };
    if (type === 'section') item.label = 'עמוד חדש';
    if (typeOf(item).options) item.options = [{ id: 'o1', label: 'אפשרות 1' }, { id: 'o2', label: 'אפשרות 2' }];
    if (type === 'grid') { item.rows = [{ id: 'r1', label: 'שורה 1' }, { id: 'r2', label: 'שורה 2' }]; item.scale = [{ id: 's1', label: 'מצוין' }, { id: 's2', label: 'טוב' }, { id: 's3', label: 'בינוני' }, { id: 's4', label: 'חלש' }]; }
    if (type === 'consent') item.required = true;
    if (type === 'file') { item.accept = 'any'; item.maxFiles = 1; }
    return item;
  }
  /** חלון בחירת סוג השאלה. at: המקום בטופס שבו הפריט החדש ייכנס */
  function addDialog(at) {
    const pick = type => {
      const item = newItem(type);
      S.def.items.splice(at, 0, item);
      S.sel = item.id; setParams({ q: item.id });
      d.close();
      touch({ structure: true });
      const node = cardOf(item.id);
      node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const first = node?.querySelector('[data-k="label"]');
      first?.focus({ preventScroll: true }); first?.select?.();
    };
    const tile = t => el('button', { type: 'button', class: 'admb-type', onclick: () => pick(t.key) }, icon(TYPE_ICON[t.key] ?? 'file', { size: 22 }),
      el('span', { class: 'admb-type-text' }, el('strong', {}, t.label), el('small', {}, TYPE_HINT[t.key] ?? '')));
    const d = dialog({ title: 'מה להוסיף?', size: 'lg', body: el('div', { class: 'admb-types-wrap' },
      el('div', { class: 'admb-types' }, ITEM_TYPES.filter(t => t.input).map(tile)),
      el('h3', { class: 'admb-types-h' }, 'מבנה הטופס'),
      el('div', { class: 'admb-types' }, ITEM_TYPES.filter(t => !t.input).map(tile))) });
  }
  function selectItem(itemId) {
    const next = S.sel === itemId ? null : itemId;
    steady(itemId, () => { S.sel = next; setParams({ q: next }); drawQuestions(); });
    if (next) { const pages = pagesOf(S.def); const p = pages.findIndex(pg => pg.id === next || pg.items.some(i => i.id === next)); if (p >= 0 && p !== S.pp) { S.pp = p; drawPreview(); } }
  }
  function moveItem(index, delta) {
    const to = index + delta;
    if (to < 0 || to >= S.def.items.length) return;
    const [item] = S.def.items.splice(index, 1);
    S.def.items.splice(to, 0, item);
    steady(item.id, () => touch({ structure: true }), delta < 0 ? 'up' : 'down');
  }
  /** העברת שאלה לסוף עמוד אחר. gi: מספר העמוד ברשימת העמודים (groups) */
  function moveToPage(index, gi) {
    const target = groups()[gi];
    if (!target) return;
    const [item] = S.def.items.splice(index, 1);
    let end = target.section ? S.def.items.findIndex(i => i.id === target.section.id) + 1 : 0;
    while (end < S.def.items.length && S.def.items[end].type !== 'section') end++;
    S.def.items.splice(end, 0, item);
    touch({ structure: true });
    cardOf(item.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function duplicateItem(index) {
    const src = S.def.items[index];
    const copy = clone(src);
    copy.id = newItemId(S.def, [...S.used]);
    S.used.add(copy.id);
    copy.label = src.label ? `${src.label} (עותק)` : '';
    delete copy.role;
    S.def.items.splice(index + 1, 0, copy);
    S.sel = copy.id; setParams({ q: copy.id });
    touch({ structure: true });
    cardOf(copy.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  async function deleteItem(index) {
    const item = S.def.items[index];
    const deps = dependentsOf(S.def, item.id);
    if (deps.length && !(await confirmDialog({ title: 'מחיקת השאלה', confirmLabel: 'מחיקה', danger: true,
      message: `${plural(deps.length, 'שאלה אחת מוצגת', 'שאלות מוצגות')} רק לפי התשובה על השאלה הזו (${deps.map(itemTitle).join(' · ')}). אחרי המחיקה ${deps.length === 1 ? 'היא תוצג' : 'הן יוצגו'} תמיד.` }))) return;
    const before = clone(S.def);
    for (const d of deps) delete d.showIf;
    S.def.items.splice(index, 1);
    if (S.sel === item.id) { S.sel = null; setParams({ q: null }); }
    touch({ structure: true });
    toast(item.type === 'section' ? 'כותרת העמוד נמחקה. השאלות שלו עברו לעמוד הקודם.' : 'השאלה נמחקה', { duration: 8000, action: { label: 'בטל', onClick: () => { S.def = before; S.sel = item.id; setParams({ q: item.id }); touch({ structure: true }); } } });
  }
  function movePage(g, delta) {
    const list = groups();
    const i = list.findIndex(x => x.section?.id === g.section.id);
    const j = i + delta;
    if (j < 0 || j >= list.length || !list[j].section) return;
    const block = k => [list[k].section, ...list[k].items.map(x => x.item)];
    const order = list.map((_, k) => k);
    [order[i], order[j]] = [order[j], order[i]];
    S.def.items = order.flatMap(k => (list[k].section ? block(k) : list[k].items.map(x => x.item)));
    steady(g.section.id, () => touch({ structure: true }), delta < 0 ? 'up' : 'down');
  }
  function changeType(item, type) {
    const t = ITEM_TYPES.find(x => x.key === type);
    if (!t) return;
    item.type = type;
    if (t.options) item.options ??= [{ id: 'o1', label: 'אפשרות 1' }, { id: 'o2', label: 'אפשרות 2' }]; else { delete item.options; delete item.allowOther; }
    if (type === 'grid') { item.rows ??= [{ id: 'r1', label: 'שורה 1' }]; item.scale ??= [{ id: 's1', label: 'מצוין' }, { id: 's2', label: 'טוב' }, { id: 's3', label: 'בינוני' }]; } else { delete item.rows; delete item.scale; }
    if (!t.upload) { delete item.accept; delete item.maxFiles; } else if (type === 'file') { item.accept ??= 'any'; item.maxFiles ??= 1; } else { delete item.accept; delete item.maxFiles; }
    if (type !== 'number') { delete item.min; delete item.max; }
    if (!['text', 'longtext'].includes(type)) delete item.maxLength;
    if (item.role && !ROLES.find(r => r.key === item.role)?.types.includes(type)) delete item.role;
    // שאלות שתלויות בתשובה מסוימת: אם כבר אין אפשרויות לבחור מהן, התנאי נהיה "יש תשובה"
    if (!t.options && type !== 'consent') for (const dep of dependentsOf(S.def, item.id)) dep.showIf = { item: item.id, op: 'filled' };
  }

  /** עורך של רשימה: אפשרויות, שורות של טבלת דירוג, או ערכי הסולם */
  function listEditor(item, key, { prefix, addLabel, placeholder }) {
    const box = el('div', { class: 'admb-list' });
    const list = () => (item[key] ??= []);
    const draw = (focusIndex = null) => {
      box.replaceChildren(...list().map((o, i) => {
        const text = input({ value: o.label, maxlength: LIMITS.text, placeholder, 'aria-label': `${placeholder} ${i + 1}`, 'data-k': `${key}-${i}` });
        text.addEventListener('input', () => { o.label = text.value; touch(); });
        text.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(i + 1); } });
        // הדבקה של כמה שורות: כל שורה נהיית אפשרות
        text.addEventListener('paste', e => {
          const lines = (e.clipboardData?.getData('text') ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          if (lines.length < 2) return;
          e.preventDefault();
          const room = (key === 'scale' ? 12 : key === 'rows' ? LIMITS.rows : LIMITS.options) - list().length + 1;
          const fresh = lines.slice(0, Math.max(1, room));
          o.label = fresh[0];
          const extra = [];
          for (const label of fresh.slice(1)) extra.push({ id: newSubId(prefix, [...subIds(item, list()), ...extra.map(x => x.id)]), label });
          for (const x of extra) (S.usedSub[item.id] ??= new Set()).add(x.id);
          list().splice(i + 1, 0, ...extra);
          touch(); draw(i + fresh.length - 1);
        });
        const mv = (d, name, label) => el('button', { type: 'button', class: `icon-btn admb-mini${d < 0 ? ' admb-up' : ''}`, 'aria-label': label, title: label, disabled: i + d < 0 || i + d >= list().length,
          onclick: () => { const l = list(); [l[i], l[i + d]] = [l[i + d], l[i]]; touch(); draw(i + d); } }, icon(name, { size: 16 }));
        return el('div', { class: 'admb-list-row' }, el('span', { class: 'admb-list-n', 'aria-hidden': 'true' }, `${i + 1}.`), text,
          mv(-1, 'chevronDown', 'העבר למעלה'), mv(1, 'chevronDown', 'העבר למטה'),
          el('button', { type: 'button', class: 'icon-btn admb-mini', 'aria-label': 'הסרה', title: 'הסרה', disabled: list().length <= 1, onclick: () => { list().splice(i, 1); touch(); draw(Math.min(i, list().length - 1)); } }, icon('x', { size: 16 })));
      }), button(addLabel, () => add(list().length), { iconName: 'plus', size: 'sm', variant: 'quiet' }));
      if (focusIndex != null) box.querySelector(`[data-k="${key}-${focusIndex}"]`)?.focus();
    };
    const add = at => {
      const max = key === 'scale' ? 12 : key === 'rows' ? LIMITS.rows : LIMITS.options;
      if (list().length >= max) { toast(`אפשר עד ${max}`, { kind: 'error' }); return; }
      const sid = newSubId(prefix, subIds(item, list()));
      (S.usedSub[item.id] ??= new Set()).add(sid);
      list().splice(at, 0, { id: sid, label: '' });
      touch(); draw(at);
    };
    draw();
    return box;
  }

  /** "הצג רק אם…": שאלה קודמת, היא / אינה / יש תשובה, ואילו תשובות */
  function conditionEditor(item, index, rebuild) {
    const sources = S.def.items.slice(0, index).filter(i => isInput(i) && !i.off);
    const on = el('input', { type: 'checkbox', checked: !!item.showIf, 'data-k': 'cond', disabled: !sources.length && !item.showIf });
    const body = el('div', { class: 'admb-cond-body' });
    on.addEventListener('change', () => {
      if (on.checked) { const src = [...sources].reverse().find(s => s.options || s.type === 'consent') ?? sources.at(-1); item.showIf = src.options || src.type === 'consent' ? { item: src.id, op: 'is', value: [] } : { item: src.id, op: 'filled' }; }
      else delete item.showIf;
      touch(); rebuild('cond');
    });
    if (item.showIf) {
      const c = item.showIf;
      const src = S.def.items.find(i => i.id === c.item);
      const hasValues = !!(src?.options || src?.type === 'consent');
      const pickSrc = select(sources.map(s => [s.id, itemTitle(s)]).concat(!src ? [[c.item, '(שאלה שנמחקה)']] : !sources.includes(src) ? [[src.id, `${itemTitle(src)} (לא נמצאת לפני השאלה הזו)`]] : []), { value: c.item, 'aria-label': 'לפי איזו שאלה', 'data-k': 'cond-src' });
      pickSrc.addEventListener('change', () => { const s = S.def.items.find(i => i.id === pickSrc.value); if (!s) return; item.showIf = s.options || s.type === 'consent' ? { item: s.id, op: 'is', value: [] } : { item: s.id, op: 'filled' }; touch(); rebuild('cond-src'); });
      const ops = [...(hasValues ? [['is', 'התשובה היא'], ['not', 'התשובה אינה']] : []), ['filled', 'יש תשובה כלשהי']];
      const pickOp = select(ops, { value: c.op, 'aria-label': 'התנאי', 'data-k': 'cond-op' });
      pickOp.addEventListener('change', () => { c.op = pickOp.value; if (c.op === 'filled') delete c.value; else c.value ??= []; touch(); rebuild('cond-op'); });
      body.append(el('div', { class: 'admb-cond-row' }, el('span', {}, 'אם על השאלה'), pickSrc, pickOp));
      if (c.op !== 'filled' && hasValues) {
        const choices = src.type === 'consent' ? [['yes', 'סומן'], ['no', 'לא סומן']] : [...src.options.map(o => [o.id, o.label || '(בלי נוסח)']), ...(src.allowOther ? [['other', 'אחר']] : [])];
        const values = () => (Array.isArray(c.value) ? c.value : (c.value = c.value ? [c.value] : []));
        const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'אילו תשובות' }, choices.map(([v, label]) => el('button', { type: 'button', class: 'chip chip-sm', 'aria-pressed': String(values().includes(v)),
          onclick: e => { const list = values(); const at = list.indexOf(v); if (at < 0) list.push(v); else list.splice(at, 1); e.currentTarget.setAttribute('aria-pressed', String(at < 0)); touch(); } }, label)));
        const all = flag => { c.value = flag ? choices.map(x => x[0]) : []; for (const b of chips.children) b.setAttribute('aria-pressed', String(flag)); touch(); };
        body.append(...[chips, choices.length > 3 ? el('div', { class: 'admi-tools' }, el('button', { type: 'button', class: 'link-btn', onclick: () => all(true) }, 'בחר הכל'), el('button', { type: 'button', class: 'link-btn', onclick: () => all(false) }, 'נקה')) : null].filter(Boolean));
      }
    }
    return el('div', { class: 'admb-cond' },
      el('label', { class: 'check', title: sources.length ? null : 'אין שאלה קודמת שאפשר להתנות בה' }, on, el('span', {}, 'להציג את השאלה רק בתנאי (לפי תשובה על שאלה קודמת)')), body);
  }

  function itemEditor(item, index, problems) {
    const type = typeOf(item);
    const rebuild = focusKey => steady(item.id, () => drawQuestions(), focusKey);
    const box = el('div', { class: 'admb-edit' });
    if (problems.length) box.append(el('div', { class: 'notice admb-problem', role: 'alert' }, icon('alert', { size: 18 }), el('div', {}, problems.map(p => el('div', {}, p.message)))));

    const label = textarea({ rows: 2, value: item.label ?? '', maxlength: LIMITS.label, 'data-k': 'label' });
    label.addEventListener('input', () => { item.label = label.value; touch(); });
    const help = textarea({ rows: item.type === 'info' ? 4 : 1, value: item.help ?? '', maxlength: LIMITS.help, 'data-k': 'help' });
    help.addEventListener('input', () => { if (help.value) item.help = help.value; else delete item.help; touch(); });
    if (item.type === 'info') {
      box.append(field('כותרת (לא חובה)', label), field('הטקסט', help, { hint: 'מוצג בין השאלות, בלי שדה לתשובה.' }));
    } else {
      box.append(field('נוסח השאלה', label, { required: true }));
      const types = typesFor(S.publishedTypes[item.id]).filter(t => t.input);
      const pickType = select(types.map(t => [t.key, t.label]), { value: item.type, 'data-k': 'type', disabled: types.length < 2 });
      pickType.addEventListener('change', () => { changeType(item, pickType.value); touch(); rebuild('type'); });
      box.append(el('div', { class: 'admb-two' },
        field('סוג התשובה', pickType, { hint: S.publishedTypes[item.id] ? 'השאלה כבר פורסמה, ולכן אפשר להחליף רק לסוג דומה. לסוג אחר: מכבים אותה ומוסיפים שאלה חדשה.' : null }),
        field('הסבר מתחת לשאלה (לא חובה)', help)));
    }

    if (type.options) {
      const other = el('input', { type: 'checkbox', checked: !!item.allowOther, 'data-k': 'other' });
      other.addEventListener('change', () => { if (other.checked) item.allowOther = true; else delete item.allowOther; touch(); });
      box.append(el('fieldset', { class: 'admb-fs' }, el('legend', {}, 'האפשרויות'),
        listEditor(item, 'options', { prefix: 'o', addLabel: 'הוספת אפשרות', placeholder: 'אפשרות' }),
        el('label', { class: 'check' }, other, el('span', {}, 'להוסיף "אחר", עם מקום לכתוב')),
        el('p', { class: 'field-hint' }, 'Enter מוסיף אפשרות. אפשר להדביק רשימה שלמה: כל שורה נהיית אפשרות.')));
    }
    if (item.type === 'grid') {
      box.append(el('div', { class: 'admb-two' },
        el('fieldset', { class: 'admb-fs' }, el('legend', {}, 'השורות (על מה מדרגים)'), listEditor(item, 'rows', { prefix: 'r', addLabel: 'הוספת שורה', placeholder: 'שורה' })),
        el('fieldset', { class: 'admb-fs' }, el('legend', {}, 'הסולם (מהגבוה לנמוך)'), listEditor(item, 'scale', { prefix: 's', addLabel: 'הוספת ערך', placeholder: 'ערך' }))));
    }
    const num = (key, text, attrs = {}) => {
      const c = input({ type: 'number', value: item[key] ?? '', 'data-k': key, dir: 'ltr', ...attrs });
      c.addEventListener('input', () => { if (c.value === '' || !Number.isFinite(Number(c.value))) delete item[key]; else item[key] = Number(c.value); touch(); });
      return field(text, c);
    };
    if (item.type === 'number') box.append(el('div', { class: 'admb-two' }, num('min', 'המספר הקטן ביותר (לא חובה)'), num('max', 'המספר הגדול ביותר (לא חובה)')));
    if (item.type === 'file') {
      const accept = select([['any', 'תמונה או PDF'], ['image', 'תמונה בלבד'], ['pdf', 'PDF בלבד']], { value: item.accept ?? 'any', 'data-k': 'accept' });
      accept.addEventListener('change', () => { item.accept = accept.value; touch(); });
      box.append(el('div', { class: 'admb-two' }, field('איזה קובץ מותר', accept), num('maxFiles', 'כמה קבצים לכל היותר', { min: 1, max: LIMITS.files })));
    }

    if (type.input) {
      const check = (key, text, { disabled = false } = {}) => {
        const c = el('input', { type: 'checkbox', checked: !!item[key], disabled, 'data-k': key });
        c.addEventListener('change', () => { if (c.checked) item[key] = true; else delete item[key]; touch(); rebuild(key); });
        return el('label', { class: 'check' }, c, el('span', {}, text));
      };
      const canSensitive = !!adm.settings?.sensitiveAnswers;
      box.append(el('div', { class: 'admb-checks' },
        check('required', item.type === 'consent' ? 'חובה לסמן כדי לשלוח' : 'שאלת חובה'),
        check('half', 'חצי רוחב (שתי שאלות בשורה במסך רחב)'),
        check('sensitive', 'תשובה רגישה', { disabled: !canSensitive })),
      canSensitive
        ? (item.sensitive ? el('p', { class: 'field-hint' }, 'התשובה נשמרת מוצפנת, ומוצגת רק למי שמנהל את הקבלה.') : null)
        : el('p', { class: 'field-hint' }, item.sensitive
          ? 'השאלה מסומנת רגישה, ושמירת תשובות רגישות כבויה בהגדרות קבלת התלמידים: כל עוד היא כבויה, התשובות לשאלה הזו לא נשמרות בכלל.'
          : 'אי אפשר לסמן "רגיש" כל עוד שמירת תשובות רגישות כבויה. מדליקים אותה בלשונית "הגדרות" של קבלת התלמידים.'));

      // איזה פרט מזהה המערכת קוראת מהתשובה
      const fits = ROLES.filter(r => r.types.includes(item.type) && (S.form.kind !== 'applicant' || r.who === 'student'));
      if (fits.length || item.role) {
        const usedBy = new Map(S.def.items.filter(i => i.role && !i.off && i.id !== item.id).map(i => [i.role, i]));
        const pickRole = select([['', 'שאלה רגילה'], ...fits.map(r => el('option', { value: r.key, selected: item.role === r.key, disabled: usedBy.has(r.key) }, usedBy.has(r.key) ? `${r.label} (כבר בשאלה "${itemTitle(usedBy.get(r.key))}")` : r.label))], { value: item.role ?? '', 'data-k': 'role' });
        pickRole.addEventListener('change', () => { if (pickRole.value) item.role = pickRole.value; else delete item.role; touch(); rebuild('role'); });
        box.append(field('המערכת קוראת מהתשובה', pickRole, { hint: 'כך המערכת יודעת מה השם, תאריך הלידה, הטלפון וכו׳: לפי זה נפתח תיק המועמד, ולפי זה מתאימים בין השאלון, ההמלצה והרישום במשרד.' }));
      }
      box.append(conditionEditor(item, index, rebuild));
    }

    const deps = dependentsOf(S.def, item.id);
    if (item.off && deps.length) box.append(el('p', { class: 'notice' }, icon('info', { size: 18 }), el('span', {}, `כל עוד השאלה כבויה, גם ${plural(deps.length, 'השאלה שתלויה בה לא תוצג', 'השאלות שתלויות בה לא יוצגו')}: ${deps.map(itemTitle).join(' · ')}`)));
    const answers = S.answered[item.id] ?? 0;
    const pageSelect = select([['', 'העברה לעמוד…'], ...groups().map((g, gi) => [String(gi), g.section ? itemTitle(g.section) : 'תחילת הטופס'])], { 'aria-label': 'העברה לעמוד אחר', 'data-k': 'page' });
    pageSelect.addEventListener('change', () => { if (pageSelect.value !== '') moveToPage(index, Number(pageSelect.value)); });
    const mini = (name, text, onClick, { disabled = false, k = null, cls = '' } = {}) => el('button', { type: 'button', class: `btn btn-quiet btn-sm ${cls}`, disabled, 'data-k': k, 'aria-label': text, title: text, onclick: onClick }, icon(name, { size: 18 }));
    box.append(el('div', { class: 'admb-item-foot' },
      el('div', { class: 'admb-item-moves' },
        mini('chevronDown', 'העבר למעלה', () => moveItem(index, -1), { disabled: index === 0, k: 'up', cls: 'admb-up' }),
        mini('chevronDown', 'העבר למטה', () => moveItem(index, 1), { disabled: index === S.def.items.length - 1, k: 'down' }),
        groups().length > 1 ? pageSelect : null,
        button('שכפול', () => duplicateItem(index), { iconName: 'copy', size: 'sm', variant: 'quiet' })),
      el('div', { class: 'admb-item-danger' },
        type.input ? switchButton('מוצגת בטופס', !item.off, flag => { if (flag) delete item.off; else item.off = true; touch(); rebuild('off'); }, { k: 'off' }) : null,
        answers
          ? el('span', { class: 'admb-locked', title: 'שאלה שכבר ענו עליה לא נמחקת, כדי שהתשובות לא יאבדו. אפשר לכבות אותה.' }, icon('lock', { size: 15 }), `${plural(answers, 'תשובה אחת', 'תשובות')}: אפשר לכבות, לא למחוק`)
          : button('מחיקה', () => deleteItem(index), { iconName: 'trash', size: 'sm', variant: 'quiet' }))),
      el('p', { class: 'admb-meta' }, `מזהה קבוע: ${item.id}`));
    return box;
  }

  function itemCard(item, index, number) {
    const open = S.sel === item.id;
    const problems = S.problems.filter(p => p.id === item.id);
    const pub = publishedItem(item.id);
    const fresh = S.form.version ? (!pub ? 'חדש' : itemChanges(pub, item).length ? 'שונה' : null) : null;
    const chips = [
      fresh ? el('span', { class: `admb-chip is-${fresh === 'חדש' ? 'new' : 'changed'}` }, fresh) : null,
      item.required ? el('span', { class: 'admb-chip is-req' }, 'חובה') : null,
      item.role ? el('span', { class: 'admb-chip is-role', title: `המערכת קוראת מהתשובה: ${ROLES.find(r => r.key === item.role)?.label ?? ''}` }, icon('user', { size: 13 }), ROLES.find(r => r.key === item.role)?.label ?? '') : null,
      item.showIf ? el('span', { class: 'admb-chip', title: conditionText(S.def, item) }, 'מותנית') : null,
      item.sensitive ? el('span', { class: 'admb-chip is-sens' }, icon('lock', { size: 13 }), 'רגיש') : null,
      item.off ? el('span', { class: 'admb-chip is-off' }, 'כבויה') : null,
      problems.length ? el('span', { class: 'admb-chip is-bad' }, icon('alert', { size: 13 }), 'לתקן') : null,
    ];
    const headBtn = el('button', { type: 'button', class: 'admb-item-head', 'aria-expanded': String(open), 'data-k': 'head', onclick: () => selectItem(item.id) },
      el('span', { class: 'admb-item-n' }, number ? String(number) : icon(TYPE_ICON[item.type] ?? 'file', { size: 16 })),
      el('span', { class: 'admb-item-main' },
        el('span', { class: `admb-item-label${item.label || item.help ? '' : ' is-blank'}` }, item.label || (item.type === 'info' ? itemTitle(item) : '(עוד אין נוסח)')),
        el('span', { class: 'admb-item-sub' }, el('span', { class: 'admb-item-type' }, icon(TYPE_ICON[item.type] ?? 'file', { size: 14 }), typeShort(item.type)), chips)),
      icon('chevronDown', { size: 18, className: open ? 'admb-chev flip' : 'admb-chev' }));
    return el('article', { class: `admb-item${open ? ' is-open' : ''}${item.off ? ' is-off' : ''}${problems.length ? ' has-problem' : ''}`, 'data-item': item.id },
      headBtn, open ? itemEditor(item, index, problems) : null);
  }

  function pageCard(g, gi, list, counter) {
    const s = g.section;
    const open = s && S.sel === s.id;
    const end = g.items.length ? g.items.at(-1).index + 1 : g.index + 1;
    const problems = s ? S.problems.filter(p => p.id === s.id) : [];
    const title = s ? input({ value: s.label ?? '', maxlength: LIMITS.label, 'aria-label': 'כותרת העמוד', class: 'input admb-page-title', 'data-k': 'label', placeholder: 'כותרת העמוד' }) : null;
    title?.addEventListener('input', () => { s.label = title.value; touch(); });
    const help = s ? input({ value: s.help ?? '', maxlength: LIMITS.help, 'aria-label': 'הסבר בראש העמוד', 'data-k': 'help', placeholder: 'הסבר בראש העמוד (לא חובה)' }) : null;
    help?.addEventListener('input', () => { if (help.value) s.help = help.value; else delete s.help; touch(); });
    const mini = (name, text, onClick, { disabled = false, k = null, cls = '' } = {}) => el('button', { type: 'button', class: `icon-btn admb-mini ${cls}`, disabled, 'data-k': k, 'aria-label': text, title: text, onclick: onClick }, icon(name, { size: 18 }));
    return el('section', { class: `admb-page${open ? ' is-open' : ''}${problems.length ? ' has-problem' : ''}`, ...(s ? { 'data-item': s.id } : {}) },
      el('header', { class: 'admb-page-head' },
        el('span', { class: 'admb-page-n' }, `עמוד ${gi + 1}`),
        s ? el('div', { class: 'admb-page-fields' }, title, help) : el('p', { class: 'admb-page-fields muted' }, 'שאלות בתחילת הטופס, לפני כותרת העמוד הראשונה.'),
        s ? el('div', { class: 'admb-page-actions' },
          mini('chevronDown', 'העברת העמוד למעלה', () => movePage(g, -1), { disabled: gi === 0 || !list[gi - 1].section, k: 'up', cls: 'admb-up' }),
          mini('chevronDown', 'העברת העמוד למטה', () => movePage(g, 1), { disabled: gi === list.length - 1, k: 'down' }),
          mini('trash', 'מחיקת כותרת העמוד (השאלות עוברות לעמוד הקודם)', () => deleteItem(g.index))) : null),
      problems.length ? el('div', { class: 'notice admb-problem', role: 'alert' }, icon('alert', { size: 18 }), el('div', {}, problems.map(p => el('div', {}, p.message)))) : null,
      el('div', { class: 'admb-items' }, g.items.length ? g.items.map(({ item, index }) => itemCard(item, index, isInput(item) ? ++counter.n : 0)) : el('p', { class: 'muted admb-empty' }, 'אין שאלות בעמוד הזה עדיין.')),
      el('div', { class: 'admb-page-foot' }, button('הוספת שאלה', () => addDialog(end), { iconName: 'plus', size: 'sm' })));
  }

  function drawQuestions() {
    if (S.tab !== 'questions') return;
    const list = groups();
    const counter = { n: 0 };
    const nav = list.length > 1 ? el('nav', { class: 'admb-pagenav', 'aria-label': 'העמודים בטופס' }, list.map((g, gi) => el('button', { type: 'button', class: 'chip chip-sm',
      onclick: () => panel.querySelectorAll('.admb-page')[gi]?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }, `${gi + 1}. ${g.section ? itemTitle(g.section) : 'תחילת הטופס'}`, el('span', { class: 'admb-pagenav-n' }, String(g.items.filter(x => isInput(x.item)).length))))) : null;
    panel.replaceChildren(nav,
      ...list.map((g, gi) => pageCard(g, gi, list, counter)),
      el('div', { class: 'admb-end' },
        list.length ? null : el('p', { class: 'muted' }, 'הטופס ריק. מתחילים בהוספת שאלה.'),
        button('הוספת שאלה', () => addDialog(S.def.items.length), { iconName: 'plus' }),
        button('הוספת עמוד', () => { const item = newItem('section'); S.def.items.push(item); touch({ structure: true }); const n = cardOf(item.id); n?.scrollIntoView({ block: 'center', behavior: 'smooth' }); const t = n?.querySelector('[data-k="label"]'); t?.focus({ preventScroll: true }); t?.select(); }, { iconName: 'layout', variant: 'quiet' })));
  }
  /** סימון הבעיות על הכרטיסים בלי לצייר מחדש (בזמן הקלדה) */
  function markProblems() {
    if (S.tab !== 'questions') return;
    const bad = new Set(S.problems.map(p => p.id));
    for (const node of panel.querySelectorAll('[data-item]')) node.classList.toggle('has-problem', bad.has(node.dataset.item));
  }

  // ===== לשונית: פתיח וסיום =====
  function drawTexts() {
    const bind = (obj, key, control) => { control.addEventListener('input', () => { obj[key] = control.value; touch(); }); return control; };
    S.def.intro ??= { title: '', text: '' }; S.def.done ??= { title: '', text: '' };
    panel.replaceChildren(
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הפתיח')), el('div', { class: 'card-body admb-form' },
        el('p', { class: 'muted admb-lead' }, 'מה שרואים לפני השאלה הראשונה.'),
        field('כותרת', bind(S.def.intro, 'title', input({ value: S.def.intro.title ?? '', maxlength: 200 }))),
        field('טקסט', bind(S.def.intro, 'text', textarea({ rows: 9, value: S.def.intro.text ?? '', maxlength: 4000 })), { hint: 'שורה ריקה מפרידה בין פסקאות.' }))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הודעת הסיום')), el('div', { class: 'card-body admb-form' },
        el('p', { class: 'muted admb-lead' }, 'מה שרואים אחרי שהטופס נשלח.'),
        field('כותרת', bind(S.def.done, 'title', input({ value: S.def.done.title ?? '', maxlength: 200 }))),
        field('טקסט', bind(S.def.done, 'text', textarea({ rows: 7, value: S.def.done.text ?? '', maxlength: 2000 }))))),
      el('p', { class: 'muted admb-lead' }, 'גם הטקסטים האלה הם חלק מהטיוטה: הציבור רואה אותם אחרי פרסום.'));
  }

  // ===== לשונית: הגדרות (נכנסות לתוקף מיד עם השמירה, בלי פרסום) =====
  function drawSettings() {
    const st = S.settings;
    const err = el('p', { class: 'field-error', role: 'alert' });
    const title = input({ value: st.title, maxlength: 120 });
    title.addEventListener('input', () => { st.title = title.value; mark(); });
    const radios = (key, options) => el('div', { class: 'admb-radios', role: 'radiogroup' }, options.map(([v, label, hint]) => {
      const r = el('input', { type: 'radio', name: `admb-${key}`, value: v, checked: st[key] === v });
      r.addEventListener('change', () => { st[key] = v; mark(); });
      return el('label', { class: 'admb-radio' }, r, el('span', {}, el('strong', {}, label), el('small', {}, hint)));
    }));
    // round 22: one box for the phone (how the code goes to a phone is the one switch "קודי אימות גם בוואטסאפ", for every form).
    // A form saved with sms or whatsapp (or both) allows a phone; ticking the box saves sms, clearing it removes both.
    const has = k => (st.channels ?? []).includes(k);
    const channelBoxes = [['phone', 'טלפון'], ['email', 'מייל']].map(([k, label]) => {
      const c = el('input', { type: 'checkbox', checked: k === 'phone' ? phoneAllowed(st.channels) : has('email') });
      c.addEventListener('change', () => {
        const phone = k === 'phone' ? c.checked : phoneAllowed(st.channels);
        const email = k === 'email' ? c.checked : has('email');
        st.channels = [...(phone ? (phoneAllowed(st.channels) ? (st.channels ?? []).filter(x => x !== 'email') : ['sms']) : []), ...(email ? ['email'] : [])];
        mark();
      });
      return [k, c, el('label', { class: 'check' }, c, el('span', {}, label))];
    });
    const closed = textarea({ rows: 3, value: st.closedText ?? '', maxlength: 600 });
    closed.addEventListener('input', () => { st.closedText = closed.value; mark(); });
    const saveBtn = button('שמירת ההגדרות', async () => {
      err.textContent = '';
      try {
        const { title: t, ...settings } = st;
        const r = await api('POST', '/api/admissions/form/save', { id, draft: S.saved, title: t, settings, rev: S.form.rev });
        applyServer(r.form, { keepWork: true });
        toast('ההגדרות נשמרו, והן בתוקף מעכשיו');
        drawHead(); drawSettings();
      } catch (error) { err.textContent = error.message; }
    }, { variant: 'primary', iconName: 'check' });
    const mark = () => { saveBtn.disabled = !settingsDirty(); };
    const published = !!S.form.version;
    panel.replaceChildren(...[
      el('p', { class: 'notice notice-info' }, icon('info', { size: 18 }), el('span', {}, 'ההגדרות שבעמוד הזה אינן חלק מהטיוטה: הן נכנסות לתוקף מיד כששומרים אותן, בלי פרסום.')),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'הטופס באתר')), el('div', { class: 'card-body admb-form' },
        field('שם הטופס', title, { hint: 'כך הוא נקרא ברשימה כאן ובדף הבית של האתר.' }),
        el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'הקישור לטופס'), linkRow(S.form.url)),
        el('div', { class: 'admb-openrow' },
          switchButton('פתוח למילוי באתר', S.form.isOpen, () => openCloseDialog({ ...S.form, closedText: S.form.settings.closedText }, form => { applyServer(form, { keepWork: true }); drawHead(); drawSettings(); }),
            { disabled: !published, title: published ? null : 'אפשר לפתוח למילוי אחרי הפרסום הראשון' }),
          published ? null : el('span', { class: 'muted' }, 'אפשר לפתוח למילוי אחרי הפרסום הראשון.')),
        field('מה מוצג באתר כשהטופס סגור', closed, { hint: 'למשל: ההרשמה לשנה הזו הסתיימה.' }))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'אימות של טלפון או מייל')), el('div', { class: 'card-body admb-form' },
        radios('verify', [
          ['start', 'לפני שמתחילים למלא', 'ממלא הטופס מאמת טלפון או מייל בקוד, ורק אז רואה את השאלות. כך גם אפשר לחזור לטופס אחר כך.'],
          ['submit', 'לפני השליחה', 'אפשר להתחיל למלא מיד, והאימות נדרש רק כדי לשלוח.'],
          ['none', 'בלי אימות', 'כל אחד שולח בלי לאמת. לא מומלץ: אי אפשר לדעת שהטלפון והמייל נכונים.']]),
        el('fieldset', { class: 'admb-fs' }, el('legend', {}, 'מה אפשר לאמת'),
          el('div', { class: 'admb-checks' }, channelBoxes.map(x => x[2]))))),
      el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'אחרי שהטופס נשלח')), el('div', { class: 'card-body admb-form' },
        radios('editAfter', [
          ['missing', 'אפשר רק להשלים', 'ממלא הטופס יכול לענות על מה שהשאיר ריק ועל מה שביקשנו ממנו להשלים. תשובות שכבר נשלחו לא משתנות.'],
          ['all', 'אפשר לשנות כל תשובה', 'כל שינוי נרשם בהיסטוריה של המועמד, עם הערך הקודם.'],
          ['none', 'אי אפשר לשנות', 'מה שנשלח נשאר כמו שהוא. תיקון נעשה רק בידי הצוות.']]))),
      el('div', { class: 'form-actions' }, saveBtn, err),
      S.form.builtin ? null : el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'מחיקת הטופס')), el('div', { class: 'card-body admb-form' },
        el('p', { class: 'muted admb-lead' }, 'אפשר למחוק רק טופס שאף אחד עוד לא מילא. טופס שכבר מילאו אותו סוגרים למילוי.'),
        el('div', {}, button('מחיקת הטופס', async () => {
          if (!(await confirmDialog({ title: 'מחיקת הטופס', message: `למחוק את "${S.form.title}"? אי אפשר לשחזר.`, confirmLabel: 'מחיקה', danger: true }))) return;
          try { await api('POST', '/api/admissions/form/delete', { id }); dropBackup(); S.leaving = true; toast('הטופס נמחק'); go('/admissions/forms'); } catch (error) { toast(error.message, { kind: 'error', duration: 9000 }); }
        }, { variant: 'danger', iconName: 'trash' }))))].filter(Boolean));
    mark();
  }

  // ===== לשונית: גרסאות =====
  async function viewVersion(version) {
    if (document.querySelector('dialog[open]')) return;
    let v;
    try { v = await api('GET', `/api/admissions/form/version?id=${encodeURIComponent(id)}&version=${version}`); }
    catch (error) { toast(error.message, { kind: 'error' }); setParams({ v: null }); return; }
    const view = formInputs(v.definition, {}, {});
    dialog({ title: `גרסה ${v.version}`, size: 'lg', onClose: () => setParams({ v: null }), body: el('div', { class: 'admb-version' },
      el('p', { class: 'muted' }, `פורסמה ${hebrewDateTime(v.publishedAt)}${v.by ? `, בידי ${v.by}` : ''}.`),
      v.changes.first ? null : el('details', { class: 'admb-version-changes', open: true }, el('summary', {}, `מה השתנה בה לעומת גרסה ${v.version - 1}`), v.changes.total ? changesSummary(v.changes) : el('p', { class: 'muted' }, 'בלי שינוי בשאלות.')),
      el('h3', {}, 'הטופס כפי שהיה'),
      el('div', { class: 'admb-phone is-static' }, v.definition.intro?.title ? el('h3', { class: 'admb-phone-title' }, v.definition.intro.title) : null, view.root)) });
  }
  async function restoreVersion(version) {
    const dirty = isDirty();
    if (!(await confirmDialog({ title: `שחזור גרסה ${version}`, confirmLabel: 'שחזור כטיוטה',
      message: `השאלות של גרסה ${version} יהפכו לטיוטה. שום דבר לא מתפרסם עד שתלחץ "פרסום". שאלות שנוספו מאז ויש עליהן תשובות יישארו בטופס, כבויות.${dirty ? ' השינויים שלא נשמרו יימחקו.' : ''}` }))) return;
    try { const r = await api('POST', '/api/admissions/form/restore', { id, version }); applyServer(r.form); dropBackup(); setTab('questions'); touch({ structure: true }); toast(`גרסה ${version} שוחזרה כטיוטה. בדוק אותה, ואז פרסם.`); }
    catch (error) { toast(error.message, { kind: 'error', duration: 9000 }); }
  }
  function drawVersions() {
    const rows = [...S.versions].reverse();
    panel.replaceChildren(
      el('p', { class: 'muted admb-lead' }, 'כל פרסום יוצר גרסה. טופס שמולא מוצג תמיד עם השאלות של הגרסה שבה מולא.'),
      rows.length ? el('ul', { class: 'admb-versions' }, rows.map(v => el('li', { class: 'card admb-ver' },
        el('div', { class: 'admb-ver-main' },
          el('strong', {}, `גרסה ${v.version}`), v.version === S.form.version ? el('span', { class: 'pill pill-present' }, 'מפורסמת עכשיו') : null,
          el('span', { class: 'muted' }, `${hebrewDateTime(v.publishedAt)}${v.by ? ` · ${v.by}` : ''}`),
          el('span', { class: 'muted' }, `${plural(v.questions, 'שאלה אחת', 'שאלות')} · ${v.submissions} טפסים מולאו בה`)),
        el('div', { class: 'admb-ver-actions' },
          button('הצגה', () => { setParams({ v: v.version }, { push: true }); viewVersion(v.version); }, { iconName: 'eye', size: 'sm' }),
          v.version === S.form.version ? null : button('שחזור כטיוטה', () => restoreVersion(v.version), { iconName: 'undo', size: 'sm', variant: 'quiet' })))))
        : el('div', { class: 'card' }, emptyState('history', 'עוד אין גרסאות', 'הגרסה הראשונה נוצרת בפרסום הראשון.')));
  }

  // ===== תצוגה מקדימה (מקורבת; המדויקת היא "תצוגה מקדימה באתר") =====
  function drawPreview() {
    if (!previewPane.isConnected) return;
    const pages = pagesOf(S.def);
    S.pp = Math.min(Math.max(S.pp, -1), pages.length);
    const step = d => { S.pp += d; drawPreview(); };
    const where = S.pp < 0 ? 'פתיח' : S.pp >= pages.length ? 'סיום' : `עמוד ${S.pp + 1} מתוך ${pages.length}`;
    let body;
    if (S.pp < 0) body = el('div', { class: 'admb-phone-text' }, el('h3', { class: 'admb-phone-title' }, S.def.intro?.title || S.form.title), el('p', {}, S.def.intro?.text ?? ''));
    else if (S.pp >= pages.length) body = el('div', { class: 'admb-phone-text' }, el('h3', { class: 'admb-phone-title' }, S.def.done?.title || 'הטופס התקבל'), el('p', {}, S.def.done?.text ?? ''));
    else { const view = formInputs(S.def, S.pv, { page: S.pp, onChange: () => { S.pv = view.values(); } }); body = view.root; }
    previewPane.replaceChildren(
      el('div', { class: 'admb-preview-head' }, el('strong', {}, 'כך זה ייראה'),
        el('div', { class: 'admb-preview-step' },
          el('button', { type: 'button', class: 'icon-btn admb-mini', 'aria-label': 'העמוד הקודם', disabled: S.pp < 0, onclick: () => step(-1) }, icon('chevronRight', { size: 18 })),
          el('span', { 'aria-live': 'polite' }, where),
          el('button', { type: 'button', class: 'icon-btn admb-mini', 'aria-label': 'העמוד הבא', disabled: S.pp >= pages.length, onclick: () => step(1) }, icon('chevronLeft', { size: 18 })))),
      el('div', { class: 'admb-phone' }, body),
      el('p', { class: 'field-hint' }, 'תצוגה מקורבת, כולל שאלות מותנות (נסה לענות). לתצוגה המדויקת: "עוד" ← "תצוגה מקדימה באתר".'));
  }

  // ===== יציאה עם שינויים שלא נשמרו =====
  function askLeave(proceed) {
    const d = dialog({ title: 'יש שינויים שלא נשמרו', size: 'sm', body: el('p', { class: 'confirm-text' }, 'מה לעשות עם השינויים בטופס לפני שיוצאים מהמסך?'),
      actions: [
        button('שמירה ויציאה', async () => { if (await saveDraft({ quiet: true })) { d.close(); S.leaving = true; proceed(); } else d.close(); }, { variant: 'primary' }),
        button('יציאה בלי לשמור', () => { dropBackup(); d.close(); S.leaving = true; proceed(); }, { variant: 'danger' }),
        button('להישאר', () => d.close(), { variant: 'quiet' })] });
  }
  function onNavClick(e) {
    if (!root.isConnected) { document.removeEventListener('click', onNavClick, true); return; }
    if (S.leaving || !isDirty() || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.target.closest?.('dialog')) return;
    const a = e.target.closest?.('a[href]');
    const tab = e.target.closest?.('.adm-page > .tabs [role="tab"]');
    let proceed = null;
    if (a && !a.hasAttribute('download') && a.target !== '_blank') {
      const url = new URL(a.href, location.href);
      if (url.origin === location.origin && !url.pathname.startsWith('/api/') && url.pathname !== location.pathname) proceed = () => go(url.pathname + url.search);
    } else if (tab && tab.getAttribute('aria-selected') !== 'true') proceed = () => tab.click();
    if (!proceed) return;
    e.preventDefault(); e.stopPropagation();
    askLeave(proceed);
  }
  document.addEventListener('click', onNavClick, true);
  const onUnload = e => {
    if (!root.isConnected) { removeEventListener('beforeunload', onUnload); return; }
    if (isDirty() && !S.leaving) { e.preventDefault(); e.returnValue = ''; }
  };
  addEventListener('beforeunload', onUnload);

  // ----- ציור ראשון, ופתיחה לפי הכתובת -----
  const sync = () => {
    const tab = TABS.some(t => t[0] === param('tab')) ? param('tab') : 'questions';
    const q = param('q');
    const showPreview = param('preview') === '1';
    if (tab !== S.tab || q !== S.sel || showPreview !== S.showPreview) { S.tab = tab; S.sel = q; S.showPreview = showPreview; drawTabs(); drawPanel(); layout(); drawHead(); }
    if (param('publish') === '1') publishFlow();
    else if (param('v') && /^\d+$/.test(param('v'))) viewVersion(Number(param('v')));
  };
  S.problems = definitionProblems(S.def);
  drawHead(); drawTabs(); drawPanel(); layout(); drawSaveBar(); drawPreview();
  offerBackup();
  currentScreen = { key: id, host, sync };
  if (S.sel) setTimeout(() => cardOf(S.sel)?.scrollIntoView({ block: 'center' }), 0);
  setTimeout(() => { if (param('publish') === '1') publishFlow(); else if (param('v') && /^\d+$/.test(param('v'))) viewVersion(Number(param('v'))); }, 0);
}
