// קבלת תלמידים: הגדרות המודול. כל מה שב־DEFAULT_SETTINGS עם הסבר (מחזורים, אישור אוטומטי, מתי נפתח כתלמיד, ימי המתנה,
// תזכורת יומית, מה המועמד רואה באזור האישי, תקרת SMS, ספי ההתאמה), ו"החלטה לפי הדרגה" (הכללים לכל אחת מתשע הדרגות).
// הממליצים בניהול חלק ההתאמות (E). שינוי כללי הדירוג (grade hint) נמצא במסך הדירוג (D).
import { el, api, button, toast, field, input, select, skeleton } from '../ui.mjs';
import { param, href } from '../nav.mjs';
import { GRADES, gradeFamily, CONDITION_KINDS } from '../adm-shared.mjs';

const DECISION_OPTS = [['accepted', 'התקבל'], ['conditional', 'התקבל בתנאי'], ['none', 'בלי הצעה']];
const KIND_OPTS = CONDITION_KINDS.map(k => [k.key, k.label]);
const KIND_TEXT = { terms: 'חתימה על התנאים המיוחדים', deposit: 'משכון', other: '' };
const num = (value, attrs = {}) => input({ type: 'number', dir: 'ltr', class: 'input adm-num', value: String(value ?? ''), ...attrs });
function check(label, checked, hint) {
  const box = el('input', { type: 'checkbox', checked: !!checked });
  const node = el('label', { class: 'check adm-set-check' }, box, el('span', {}, el('strong', {}, label), hint ? el('span', { class: 'field-hint' }, hint) : null));
  node.box = box;
  return node;
}

let S = null;

export async function render(host, { adm }) {
  S = { host, adm, settings: { ...adm.settings } };
  host.replaceChildren(el('div', { class: 'adm-settings' }, skeleton(6)));
  await draw();
}

async function draw() {
  let rules = null;
  try { rules = await api('GET', '/api/admissions/rules'); } catch { rules = null; }
  if (!S.host.isConnected) return;
  const general = generalSection();
  const page = el('div', { class: 'adm-settings' },
    el('p', { class: 'muted adm-intro' }, 'ההגדרות חלות על כל צוות קבלת התלמידים. שינוי כללי הדירוג המחושב נמצא ', el('a', { href: href('/admissions/grade') }, 'במסך הדירוג'),
      ', וניהול הממליצים ', el('a', { href: href('/admissions/match') }, 'בלשונית ההתאמות'), '.'),
    general.node,
    rules ? rulesSection(rules) : el('section', { class: 'card adm-sec' }, el('div', { class: 'card-body' }, el('p', { class: 'field-error' }, 'לא הצלחנו לטעון את כללי ההחלטה לפי הדרגה.'))));
  S.host.replaceChildren(page);
  if (param('tab') === 'rules') { const r = page.querySelector('#adm-rules'); if (r) { r.scrollIntoView({ block: 'start' }); r.classList.add('adm-flash'); } }
}

// ===== ההגדרות הכלליות =====
function generalSection() {
  const s = S.settings;
  const seasons = seasonsEditor(s);
  const f = {
    autoApprove: check('אישור לשיבוץ אוטומטי', s.autoApprove, 'מי שהתקבל, השתתף באסיפת ההיכרות ואין לו תנאי פתוח שמעכב — יסומן "מאושר לשיבוץ" לבד. בלי זה, מנהל מאשר בלחיצה.'),
    slaRemind: check('תזכורת יומית על ממתינים', s.slaRemind, 'משימה יומית לכל אחראי על מועמדים שממתינים לתשובה שלנו יותר מהימים שנקבעו.'),
    showStatusToApplicant: check('האזור האישי מציג סטטוס', s.showStatusToApplicant, 'המועמד רואה באתר מה התקבל ומה חסר (בלי ההחלטה).'),
    showDecisionToApplicant: check('להציג גם את ההחלטה', s.showDecisionToApplicant, 'בנוסף לסטטוס, המועמד יראה באתר גם אם התקבל. בזהירות.'),
    sensitiveAnswers: check('לשמור תשובות לשאלות רגישות', s.sensitiveAnswers, 'תשובות לשאלות שסומנו "רגיש" יישמרו מוצפנות. כבוי כברירת מחדל.'),
    handover: select([['manual', 'ידנית בלבד'], ['arrived', 'כשהתקבל והגיע'], ['approved', 'כשמאושר לשיבוץ']], { value: s.handover }),
    slaDays: num(s.slaDays, { min: 1, max: 60 }),
    recommendationDays: num(s.recommendationDays, { min: 1, max: 120 }),
    smsDailyCap: num(s.smsDailyCap, { min: 0, max: 20000, step: 50 }),
    // round 15: the public site opens from here (the user: "so I can open it myself from the settings")
    publicSite: select([['maintenance', 'סגור (אף אחד לא נרשם)'], ['staff', 'צוות בלבד (לבדיקות)'], ['pilot', 'פיילוט (הצוות, הרשימה ומי שהוזמן)'], ['open', 'פתוח לכולם']],
      { value: ['maintenance', 'staff', 'pilot', 'open'].includes(s.publicSite) ? s.publicSite : 'staff' }),
    publicPilot: el('textarea', { rows: 3, dir: 'ltr', placeholder: 'name@example.com\n718-555-0100' }, (s.publicPilot ?? []).join('\n')),
    publicClosedAllow: el('textarea', { rows: 2, dir: 'ltr', placeholder: 'name@example.com' }, (s.publicClosedAllow ?? []).join('\n')),
    publicBlocked: el('textarea', { rows: 2, dir: 'ltr' }, (s.publicBlocked ?? []).join('\n')),
    matchAuto: num(s.matchAuto, { min: 0.5, max: 1, step: 0.01 }),
    matchSuggest: num(s.matchSuggest, { min: 0.2, max: 1, step: 0.01 }),
  };
  const err = el('p', { class: 'field-error', role: 'alert' });
  const node = el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'הגדרות כלליות')),
    el('div', { class: 'card-body adm-form' },
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'האתר הציבורי'),
        field('מי יכול להירשם באתר', f.publicSite, { hint: 'סגור: אף אחד לא מקבל קוד, וכל מי שנכנס רואה "האתר סגור כרגע". צוות בלבד: קוד נשלח רק למייל או לטלפון של איש צוות פעיל. פיילוט: הצוות, מי שברשימת הפיילוט, ומי שנכנס מקישור הזמנה. פתוח לכולם: כל מועמד, חוץ ממי שברשימת החסומים.' }),
        field('רשימת הפיילוט', f.publicPilot, { hint: 'מייל או טלפון בכל שורה. חלה רק במצב "פיילוט".' }),
        field('מי נכנס כשהאתר סגור', f.publicClosedAllow, { hint: 'מייל או טלפון בכל שורה. במצב "סגור" רק הם מקבלים קוד (למשל לבדיקה), ולא שאר אנשי הצוות.' }),
        field('חסומים', f.publicBlocked, { hint: 'מייל או טלפון בכל שורה. חלה במצב "פתוח לכולם": הם לא מקבלים קוד.' }),
        !S.adm.publicHost ? el('p', { class: 'field-hint' }, 'האתר עוד לא מחובר לכתובת שלו, ולכן הוא לא עונה עדיין בכלל.') : el('p', { class: 'field-hint' }, 'הכתובת: ', el('a', { href: S.adm.publicBase, target: '_blank', rel: 'noopener' }, S.adm.publicBase.replace(/^https?:\/\//, '')))),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'מחזורים'), seasons.node),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'התהליך'),
        f.autoApprove,
        field('מתי מועמד נפתח כתלמיד', f.handover, { hint: 'ברירת המחדל: כשהתקבל והגיע לישיבה. אפשר גם רק כשמאושר לשיבוץ, או ידנית.' }),
        el('div', { class: 'form-grid' },
          field('ימי המתנה עד אזהרה', f.slaDays, { hint: 'אחרי כמה ימים בלי תשובה מועמד מסומן "ממתין יותר מדי".' }),
          field('ימים עד "חסרה המלצה"', f.recommendationDays, { hint: 'אחרי כמה ימים משליחת השאלון, בלי המלצה, המועמד נכנס לתור.' })),
        f.slaRemind),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'האזור האישי באתר'), f.showStatusToApplicant, f.showDecisionToApplicant, f.sensitiveAnswers,
        field('תקרת SMS יומית', f.smsDailyCap, { hint: 'מספר קודי האימות המרבי שהאתר הציבורי ישלח ב־SMS ביום (על פני כל הפונים). גם קודי האזור האישי שנשלחים מכאן ב־SMS למספרים ישראליים נספרים בה.' })),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'ספי ההתאמה האוטומטית'),
        el('p', { class: 'field-hint' }, 'ציון של 0 עד 1. מעל "שיוך אוטומטי" — טופס משויך למועמד לבד. בין "הצעה" ל"שיוך" — מוצעת התאמה לבדיקה.'),
        el('div', { class: 'form-grid' }, field('שיוך אוטומטי מעל', f.matchAuto), field('הצעה לבדיקה מעל', f.matchSuggest))),
      err,
      el('div', { class: 'toolbar' }, button('שמירת ההגדרות', () => save(), { variant: 'primary', iconName: 'check' }))));
  async function save() {
    err.textContent = '';
    const seasonList = seasons.read();
    if (!seasonList.length) { err.textContent = 'צריך מחזור אחד לפחות, עם מזהה וכותרת.'; return; }
    const patch = {
      autoApprove: f.autoApprove.box.checked, slaRemind: f.slaRemind.box.checked, showStatusToApplicant: f.showStatusToApplicant.box.checked,
      showDecisionToApplicant: f.showDecisionToApplicant.box.checked, sensitiveAnswers: f.sensitiveAnswers.box.checked, handover: f.handover.value,
      slaDays: Number(f.slaDays.value), recommendationDays: Number(f.recommendationDays.value), smsDailyCap: Number(f.smsDailyCap.value),
      matchAuto: Number(f.matchAuto.value), matchSuggest: Number(f.matchSuggest.value), seasons: seasonList, season: seasons.current(), publicSite: f.publicSite.value, publicPilot: f.publicPilot.value, publicBlocked: f.publicBlocked.value, publicClosedAllow: f.publicClosedAllow.value,
    };
    try {
      const r = await api('POST', '/api/admissions/settings', { settings: patch });
      S.settings = { ...S.settings, ...r.settings };
      await S.adm.reload?.();
      toast('ההגדרות נשמרו');
    } catch (e) { err.textContent = e.message; }
  }
  return { node };
}

// ===== עורך המחזורים =====
function seasonsEditor(s) {
  const list = el('div', { class: 'adm-seasons' });
  const rows = [];
  const currentPick = select([], { 'aria-label': 'המחזור הנוכחי' });
  const repaintCurrent = () => {
    const opts = rows.filter(r => r.id.value.trim()).map(r => [r.id.value.trim(), r.title.value.trim() || r.id.value.trim()]);
    const cur = currentPick.value || s.season;
    currentPick.replaceChildren(...opts.map(([v, t]) => el('option', { value: v, selected: v === cur }, t)));
  };
  const addRow = (season = { id: '', title: '', kvutzaYear: '' }) => {
    const id = input({ value: season.id, maxlength: 12, dir: 'ltr', placeholder: '5788', 'aria-label': 'מזהה המחזור' });
    const title = input({ value: season.title, maxlength: 60, placeholder: 'קבוצה תשפ״ח', 'aria-label': 'כותרת' });
    const kvutzaYear = input({ value: season.kvutzaYear, maxlength: 12, placeholder: 'תשפ״ח', 'aria-label': 'שנת הקבוצה' });
    const row = { id, title, kvutzaYear };
    id.addEventListener('input', repaintCurrent); title.addEventListener('input', repaintCurrent);
    const node = el('div', { class: 'adm-season-row' }, id, title, kvutzaYear,
      button('', () => { const i = rows.indexOf(row); if (i >= 0) { rows.splice(i, 1); node.remove(); repaintCurrent(); } }, { variant: 'quiet', size: 'sm', iconName: 'x', title: 'הסרת המחזור', 'aria-label': 'הסרת המחזור' }));
    rows.push(row);
    list.append(node);
  };
  for (const season of (s.seasons ?? [])) addRow(season);
  if (!rows.length) addRow({ id: s.season ?? '', title: '', kvutzaYear: '' });
  repaintCurrent();
  const node = el('div', {},
    el('div', { class: 'adm-season-row adm-season-head' }, el('span', {}, 'מזהה'), el('span', {}, 'כותרת'), el('span', {}, 'שנת הקבוצה'), el('span', {})),
    list,
    el('div', { class: 'toolbar' }, button('מחזור נוסף', () => { addRow(); repaintCurrent(); }, { variant: 'quiet', size: 'sm', iconName: 'plus' })),
    field('המחזור הנוכחי', currentPick, { hint: 'אליו נכנסים טפסים חדשים. הרשימות והסיכומים מציגים אותו כברירת מחדל.' }));
  return { node, read: () => rows.map(r => ({ id: r.id.value.trim(), title: r.title.value.trim(), kvutzaYear: r.kvutzaYear.value.trim() })).filter(x => /^[\w-]{1,12}$/.test(x.id) && x.title),
    current: () => currentPick.value || s.season };
}

// ===== "החלטה לפי הדרגה" =====
function rulesSection(data) {
  const rules = { ...data.rules };
  const rows = GRADES.map(g => ruleRow(g, rules[g] ?? data.defaults[g]));
  const err = el('p', { class: 'field-error', role: 'alert' });
  const section = el('section', { class: 'card adm-sec', id: 'adm-rules' },
    el('header', { class: 'card-head' }, el('h2', {}, 'החלטה לפי הדרגה')),
    el('div', { class: 'card-body adm-form' },
      el('p', { class: 'adm-who' }, 'לכל אחת מתשע הדרגות אפשר להגדיר החלטה מוצעת. היא רק מוצעת: מנהל מאשר כל החלטה. שום כלל אינו דוחה מועמד לבד.'),
      el('div', { class: 'table-wrap' }, el('table', { class: 'data adm-rules-table', 'data-plain': '' },
        el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, 'דרגה'), el('th', { scope: 'col' }, 'החלטה מוצעת'), el('th', { scope: 'col' }, 'תנאי (כש"התקבל בתנאי")'))),
        el('tbody', {}, rows.map(r => r.node)))),
      err,
      el('div', { class: 'toolbar' }, button('שמירת הכללים', () => save(), { variant: 'primary', iconName: 'check' }),
        button('ברירת המחדל', () => { for (const r of rows) r.reset(data.defaults[r.grade]); }, { variant: 'quiet', iconName: 'undo' }))));
  async function save() {
    err.textContent = '';
    const out = {};
    for (const r of rows) out[r.grade] = r.read();
    try { await api('POST', '/api/admissions/rules', { rules: out }); toast('הכללים נשמרו'); }
    catch (e) { err.textContent = e.message; }
  }
  return section;
}
function ruleRow(grade, rule) {
  const decision = select(DECISION_OPTS, { value: rule?.decision ?? 'accepted' });
  const kind = select(KIND_OPTS, { value: rule?.condition?.kind ?? 'terms' });
  const text = input({ value: rule?.condition?.text ?? KIND_TEXT[rule?.condition?.kind ?? 'terms'], maxlength: 300 });
  const blocks = el('input', { type: 'checkbox', checked: rule?.condition ? rule.condition.blocks !== false : true });
  const condWrap = el('div', { class: 'adm-rule-cond' }, kind, text, el('label', { class: 'check' }, blocks, el('span', {}, 'מעכב שיבוץ')));
  const sync = () => { condWrap.hidden = decision.value !== 'conditional'; };
  decision.addEventListener('change', sync);
  let touched = !!rule?.condition?.text;
  text.addEventListener('input', () => { touched = true; });
  kind.addEventListener('change', () => { if (!touched) text.value = KIND_TEXT[kind.value] ?? ''; });
  sync();
  const node = el('tr', {}, el('th', { scope: 'row' }, el('span', { class: 'adm-grade adm-grade-' + gradeFamily(grade) }, grade)),
    el('td', {}, decision), el('td', {}, condWrap));
  return {
    grade, node,
    read: () => (decision.value === 'conditional' ? { decision: 'conditional', condition: { kind: kind.value, text: text.value.trim(), blocks: blocks.checked } } : { decision: decision.value }),
    reset: def => { decision.value = def?.decision ?? 'accepted'; kind.value = def?.condition?.kind ?? 'terms'; text.value = def?.condition?.text ?? KIND_TEXT[def?.condition?.kind ?? 'terms']; blocks.checked = def?.condition ? def.condition.blocks !== false : true; touched = !!def?.condition?.text; sync(); },
  };
}
