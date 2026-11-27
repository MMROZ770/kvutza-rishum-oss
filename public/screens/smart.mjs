// מעקב מכשירים חכמים: מה כל תלמיד הצהיר, אישור ההורים, התקנת החסימה, בדיקות טכניות ודירוג הסבירות.
// שלב הטיפול מחושב מהנתונים עצמם, ולכן הוא תמיד תואם לשדות.
import { el, api, load, icon, button, field, input, select, textarea, toast, dialog, emptyState, hebrewDatePicker, hebrewDate, avatar, phoneLink, menuButton, todayIso, foldButton, loadPref, savePref } from '../ui.mjs';
import { exportRows } from '../export.mjs';
import { ctx } from '../ctx.mjs';
import { screen } from './common.mjs';
import { setParams, param, href, go } from '../nav.mjs';
import { COMMON_COMPANIES, modelSuggestions } from './smart-models.mjs';
import { nameMatches } from '../names.mjs';
import { openFilterDialog, filterSummary, matchFilter, filterLookups } from '../filter-builder.mjs';
import { normalizeFilter } from '../filter-core.mjs';
import { waBadge, waText } from '../wa-badge.mjs';

export const STAGES = {
  suspect: ['חשד למכשיר לא מוצהר', 'pill-absent'], ask: ['צריך לבקש אישור הורים', 'pill-absent'], approval: ['מחכה לאישור הורים', 'pill-late'],
  refused: ['ההורים סירבו', 'pill-absent'], filter: ['מחכה להתקנת חסימה', 'pill-late'],
  done: ['מאושר וחסום', 'pill-present'], ok: ['בלי מכשיר חכם', 'pill-none'], unknown: ['לא ידוע', 'pill-unmarked'],
};
const HAS = [['unknown', 'לא ידוע'], ['no', 'אין מכשיר'], ['simple', 'מכשיר פשוט'], ['smart', 'מכשיר חכם']];
const APPROVAL = [['none', 'לא התבקש'], ['requested', 'התבקש, מחכים'], ['received', 'התקבל'], ['refused', 'ההורים סירבו']];
const CHECKS = [['imessage', 'iMessage'], ['rcs', 'RCS'], ['whatsapp', 'WhatsApp'], ['other', 'אחר']];
const RESULT = { positive: ['חיובי', 'pill-absent'], negative: ['שלילי', 'pill-present'], unknown: ['לא ברור', 'pill-none'] };
const stagePill = stage => el('span', { class: `pill ${STAGES[stage]?.[1] ?? 'pill-none'}` }, STAGES[stage]?.[0] ?? stage);
/** שלושת הדירוגים: מה כל אחד מודד. מוצג במסך הראשי ובכרטיס המעקב. */
export const SCORE_HELP = [
  ['scoreDeclared', 'explainDeclared', 'לפי הצהרות', 'כמה סביר שיש לתלמיד מכשיר חכם לפי מה שנאמר עליו: מה סימן בטופס ההיכרות, מה ענה בשאלון התלמיד, ומה כתבה הנהלת הישיבה הקודמת בטופס ההמלצה. לכל מקור יש משקל, והסכום הוא הדירוג.'],
  ['scoreTechnical', 'explainTechnical', 'לפי בדיקות טכניות', 'כמה סביר שיש מכשיר חכם לפי בדיקת המספרים של התלמיד: האם המספר רשום ב־iMessage, ב־RCS או ב־WhatsApp. רישום ב־RCS או ב־iMessage הוא ראיה חזקה. רישום ב־WhatsApp מחזק את ההערכה.'],
  ['scoreWeighted', 'explainWeighted', 'משוקלל', 'שילוב של שני הדירוגים למספר אחד, שלפיו נקבע סדר הבירור. כשאין בדיקה טכנית (אין מספר), הוא נשען על ההצהרות בלבד. תלמיד שלא הצהיר על מכשיר חכם ויש לו דירוג גבוה מסומן "חשד".'],
];
const scoreHelp = () => el('details', { class: 'help-box' }, el('summary', {}, icon('info', { size: 16 }), 'איך לקרוא את שלושת הדירוגים'),
  el('dl', { class: 'help-list' }, SCORE_HELP.flatMap(([, , title, text]) => [el('dt', {}, title), el('dd', {}, text)])),
  el('p', { class: 'muted', style: { margin: 0 } }, 'כל דירוג הוא מספר בין 0 ל־100. הדירוגים הם הערכה בלבד: תוצאה חיובית אינה הוכחה לבעלות על מכשיר, לסוג המכשיר, או לכך שאין בו סינון. בכרטיס המעקב של כל תלמיד מופיע הפירוט שעליו מבוסס כל דירוג.'));
const score = v => (v == null ? el('span', { class: 'muted' }, '—') : el('span', { class: `score ${v >= 70 ? 'score-high' : v >= 40 ? 'score-mid' : 'score-low'}`, title: `${v} מתוך 100` }, el('span', { class: 'score-bar' }, el('span', { style: { width: `${v}%` } })), el('span', { class: 'num' }, String(v))));

export function render() {
  const st = { stage: param('stage') ?? '', group: param('group') ?? '', q: param('q') ?? '', sort: param('sort') ?? 'score', adv: loadPref('smartAdvFilter', null), advIds: null };
  return screen('מכשירים חכמים', async () => {
    const data = await load('/api/smart');
    if (normalizeFilter(st.adv)) st.advIds = await matchFilter(st.adv).catch(() => null);
    const host = el('div', {});
    const tilesHost = el('div', { class: 'stage-tiles' });
    const groups = [...new Map(data.students.filter(s => s.groupId).map(s => [s.groupId, s.group])).entries()];
    const filtered = () => data.students.filter(s => (!st.advIds || st.advIds.has(s.id)) && (!st.stage || s.stage === st.stage) && (!st.group || s.groupId === st.group) && (!st.q || nameMatches(s.name, st.q)))
      .sort(st.sort === 'name' ? (a, b) => a.name.localeCompare(b.name, 'he')
        : st.sort === 'follow' ? (a, b) => String(a.followUpOn ?? '9').localeCompare(String(b.followUpOn ?? '9'))
        // "בוואטסאפ" קודם (הנבדק האחרון למעלה), אחר כך לפי הדירוג
        : st.sort === 'whatsapp' ? (a, b) => Number(!!b.whatsapp?.on) - Number(!!a.whatsapp?.on) || String(b.whatsapp?.at ?? '').localeCompare(String(a.whatsapp?.at ?? '')) || (b.scoreWeighted ?? -1) - (a.scoreWeighted ?? -1)
        : (a, b) => (b.scoreWeighted ?? -1) - (a.scoreWeighted ?? -1) || a.name.localeCompare(b.name, 'he'));

    function draw() {
      setParams({ stage: st.stage, group: st.group, q: st.q, sort: st.sort === 'score' ? null : st.sort });
      tilesHost.replaceChildren(...Object.entries(STAGES).map(([key, [label]]) => el('button', { type: 'button', class: `stage-tile${st.stage === key ? ' active' : ''}`, 'aria-pressed': String(st.stage === key),
        onclick: () => { st.stage = st.stage === key ? '' : key; draw(); } }, el('strong', { class: 'num' }, String(data.students.filter(s => s.stage === key).length)), el('span', {}, label))));
      const list = filtered();
      if (!list.length) { host.replaceChildren(el('div', { class: 'card' }, emptyState('smartphone', 'אין תלמידים שמתאימים לסינון', null))); return; }
      const checkCell = c => CHECKS.slice(0, 3).map(([k, label]) => (c[k] ? el('span', { class: `pill ${RESULT[c[k]][1]}`, title: `${label}: ${RESULT[c[k]][0]}` }, label) : null));
      host.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['תלמיד', 'שלב', 'בוואטסאפ', 'הצהיר', 'אישור הורים', 'חסימה', 'דירוג: הצהרות', 'דירוג: טכני', 'דירוג: משוקלל', 'בדיקות', 'הפעולה הבאה', 'מעקב', ''].map(h => el('th', { scope: 'col', title: h === 'בוואטסאפ' ? 'הודעת וואטסאפ למספר של התלמיד נמסרה (חזק יותר מהבדיקות). המועד: מתי זה נבדק.' : null }, h)))),
        el('tbody', {}, list.map(s => el('tr', {},
          el('th', { scope: 'row', class: 'sticky-col' }, el('button', { type: 'button', class: 'link-btn name-cell', onclick: () => openSmartEditor(s.id, s.name, () => render()) }, avatar(s, { size: 30 }), el('span', {}, s.name))),
          el('td', {}, stagePill(s.stage)),
          el('td', { 'data-sort': s.whatsapp?.on ? `1${s.whatsapp.at}` : '0' }, waBadge(s.whatsapp, { off: true }) ?? el('span', { class: 'muted' }, '—')),
          el('td', {}, s.formChoice ?? HAS.find(h => h[0] === s.hasSmart)?.[1] ?? ''),
          el('td', { 'data-sort': s.parentApprovalOn ?? (APPROVAL.find(a => a[0] === s.parentApproval)?.[1] ?? '') }, APPROVAL.find(a => a[0] === s.parentApproval)?.[1] ?? '', s.parentApprovalOn ? el('div', { class: 'muted' }, hebrewDate(s.parentApprovalOn, { style: 'short' })) : null),
          el('td', {}, s.filterInstalled ? el('span', { class: 'pill pill-present' }, s.filterKind ?? 'הותקנה') : el('span', { class: 'muted' }, 'לא')),
          el('td', { title: s.explainDeclared ?? '' }, score(s.scoreDeclared)), el('td', { title: s.explainTechnical ?? '' }, score(s.scoreTechnical)), el('td', { title: s.explainWeighted ?? '' }, score(s.scoreWeighted)),
          el('td', {}, el('div', { class: 'row-actions' }, checkCell(s.checks))), el('td', {}, s.nextAction ?? ''),
          el('td', { 'data-sort': s.followUpOn ?? '' }, s.followUpOn ? el('span', { class: s.followUpOn <= todayIso() ? 'pill pill-absent' : '' }, hebrewDate(s.followUpOn, { style: 'short' })) : ''),
          el('td', {}, button(data.canManage ? 'עריכה' : 'פירוט', () => openSmartEditor(s.id, s.name, () => render()), { variant: 'quiet', size: 'sm', iconName: data.canManage ? 'edit' : 'eye' }))))))));
    }
    const groupSel = select([['', 'כל הקבוצות'], ...groups], { value: st.group, 'aria-label': 'קבוצה', onchange: e => { st.group = e.target.value; draw(); } });
    const sortSel = select([['score', 'לפי דירוג משוקלל'], ['follow', 'לפי מועד מעקב'], ['whatsapp', 'בוואטסאפ קודם'], ['name', 'לפי שם']], { value: st.sort, 'aria-label': 'מיון', onchange: e => { st.sort = e.target.value; draw(); } });
    const search = el('div', { class: 'search' }, icon('search'), input({ type: 'search', value: st.q, placeholder: 'חיפוש שם…', 'aria-label': 'חיפוש תלמיד', oninput: e => { st.q = e.target.value.trim(); draw(); } }));
    const advHost = el('div', {});
    const drawAdv = async () => {
      const lk = normalizeFilter(st.adv) ? await filterLookups().catch(() => ({})) : {};
      advHost.replaceChildren(filterSummary(st.adv, lk, { count: st.advIds?.size ?? null, onEdit: editAdv, onClear: () => { st.adv = null; st.advIds = null; savePref('smartAdvFilter', null); drawAdv(); draw(); } }));
      advBtn.classList.toggle('chip-on', !!normalizeFilter(st.adv));
    };
    const editAdv = () => openFilterDialog({ value: st.adv ?? { op: 'and', rules: [{ field: 'smartWeighted', cmp: 'gte', value: 50 }] }, onApply: async f => { st.adv = f; savePref('smartAdvFilter', f); st.advIds = f ? await matchFilter(f) : null; drawAdv(); draw(); } });
    const advBtn = el('button', { class: 'chip', type: 'button', title: 'למשל: דירוג 50 ומעלה וגם נוכחות נמוכה, או דירוג 80 ומעלה', onclick: editAdv }, icon('sliders', { size: 16 }), 'סינון מתקדם');
    const page = el('div', { class: 'page' },
      el('header', { class: 'page-head' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'מכשירים חכמים'),
        el('p', { class: 'page-sub' }, 'מי מבקש להחזיק מכשיר חכם, אישור ההורים, התקנת החסימה, ובדיקות לגבי מי שלא הצהיר. הדירוגים הם הערכה, לא הוכחה.')),
        el('div', { class: 'page-actions' },
          ctx.can('ai.use') ? menuButton('AI', [
            ['מי דורש בירור עכשיו', () => ctx.openAssistant({ context: { screen: 'מכשירים חכמים' }, autoSend: true, prompt: 'עבור על מעקב המכשירים החכמים: מי בשלב "חשד", מי מחכה לאישור הורים או לחסימה זמן רב, ומה הפעולה המוצעת לכל אחד. הצג לפי סדר עדיפות.' }), 'alert'],
            ['סיכום מצב כללי', () => ctx.openAssistant({ context: { screen: 'מכשירים חכמים' }, autoSend: true, prompt: 'תן סיכום מצב של מעקב המכשירים החכמים: כמה בכל שלב, מה השתנה, ואילו קבוצות או ישיבות בולטות.' }), 'table'],
          ], { iconName: 'sparkles' }) : null,
          ctx.can('settings.manage') ? button('ייבוא מהגיליון', () => openImport(), { iconName: 'upload' }) : null,
          ctx.can('export') ? button('ייצוא', () => exportRows('מעקב מכשירים חכמים.csv', [['שם', 'קבוצה', 'שלב', 'בוואטסאפ', 'הצהיר', 'אישור הורים', 'חסימה', 'סוג חסימה', 'דירוג הצהרות', 'דירוג טכני', 'דירוג משוקלל', 'הפעולה הבאה', 'מעקב'],
            ...filtered().map(s => [s.name, s.group, STAGES[s.stage]?.[0], waText(s.whatsapp), s.formChoice ?? s.hasSmart, s.parentApproval, s.filterInstalled ? 'כן' : 'לא', s.filterKind, s.scoreDeclared, s.scoreTechnical, s.scoreWeighted, s.nextAction, s.followUpOn])]), { iconName: 'download' }) : null)),
      el('div', { class: 'foldable', style: { display: 'grid', gap: 'var(--gap, 14px)' } }, scoreHelp(), tilesHost, el('div', { class: 'toolbar' }, search, groupSel, sortSel, advBtn), advHost), host);
    page.querySelector('.page-actions')?.append(foldButton('smartFolded', page));
    draw();
    drawAdv();
    if (param('student') && !ctx.refreshing) openSmartEditor(param('student'), null, () => render());
    return page;
  });
}

/** תוכן המעקב של תלמיד אחד: תצוגה ועריכה. משמש גם בכרטיס התלמיד. */
async function smartBody(studentId, onSaved) {
  const r = await api('GET', `/api/smart/student?id=${encodeURIComponent(studentId)}`);
  const d = r.record ?? { hasSmart: 'unknown', parentApproval: 'none', filterInstalled: false, stage: 'unknown' };
  const off = !r.canManage;
  const c = {
    hasSmart: select(HAS, { value: d.hasSmart, disabled: off }), formChoice: input({ value: d.formChoice ?? '', disabled: off, maxlength: 80 }), formNote: input({ value: d.formNote ?? '', disabled: off, maxlength: 600 }),
    questionnaire: input({ value: d.questionnaire ?? '', disabled: off, maxlength: 300 }), hanhalaNote: input({ value: d.hanhalaNote ?? '', disabled: off, maxlength: 600 }),
    parentApproval: select(APPROVAL, { value: d.parentApproval, disabled: off }), parentApprovalOn: hebrewDatePicker({ label: 'תאריך האישור', allowEmpty: true, value: d.parentApprovalOn ?? null }),
    parentApprovalRef: input({ value: d.parentApprovalRef ?? '', disabled: off, maxlength: 300, placeholder: 'קישור או הערה על מקור האישור' }),
    filterInstalled: el('input', { type: 'checkbox', checked: d.filterInstalled, disabled: off }), filterKind: select([['', 'לא נבחר'], ...r.lists.filterKinds.map(k => [k, k])], { value: d.filterKind ?? '', disabled: off }),
    filterOn: hebrewDatePicker({ label: 'תאריך ההתקנה', allowEmpty: true, value: d.filterOn ?? null }),
    company: input({ value: d.company ?? '', disabled: off, maxlength: 60, list: 'smart-companies', placeholder: 'בחירה או הקלדה' }), model: input({ value: d.model ?? '', disabled: off, maxlength: 80, list: 'smart-models', placeholder: 'התחל להקליד: iPhone 13, Galaxy A15…' }), imei: input({ value: d.imei ?? '', disabled: off, dir: 'ltr', maxlength: 40 }),
    phoneIl: input({ value: d.phoneIl ?? '', disabled: off, dir: 'ltr', placeholder: '+972-50-123-4567' }), phoneOther: input({ value: d.phoneOther ?? '', disabled: off, dir: 'ltr' }),
    nextAction: input({ value: d.nextAction ?? '', disabled: off, maxlength: 300 }), priority: select([['', '—'], ...Array.from({ length: 10 }, (_, i) => [i + 1, String(i + 1)])], { value: d.priority ?? '', disabled: off }),
    assignee: input({ value: d.assignee ?? '', disabled: off, maxlength: 80 }), followUpOn: hebrewDatePicker({ label: 'מועד מעקב', allowEmpty: true, value: d.followUpOn ?? null }),
    notes: textarea({ value: d.notes ?? '', disabled: off, rows: 3, maxlength: 4000 }),
    scoreDeclared: input({ type: 'number', min: 0, max: 100, inputmode: 'numeric', value: d.scoreDeclared ?? '', disabled: off }), explainDeclared: textarea({ value: d.explainDeclared ?? '', disabled: off, rows: 2, maxlength: 700 }),
    scoreTechnical: input({ type: 'number', min: 0, max: 100, inputmode: 'numeric', value: d.scoreTechnical ?? '', disabled: off }), explainTechnical: textarea({ value: d.explainTechnical ?? '', disabled: off, rows: 2, maxlength: 700 }),
    scoreWeighted: input({ type: 'number', min: 0, max: 100, inputmode: 'numeric', value: d.scoreWeighted ?? '', disabled: off }), explainWeighted: textarea({ value: d.explainWeighted ?? '', disabled: off, rows: 2, maxlength: 700 }),
  };
  // רשימות להשלמה אוטומטית: אפשר לבחור או להקליד. הדגמים של החברה שנבחרה מוצעים ראשונים.
  const companiesList = el('datalist', { id: 'smart-companies' }, [...new Set([...r.lists.companies, ...COMMON_COMPANIES])].map(x => el('option', { value: x })));
  const modelsList = el('datalist', { id: 'smart-models' });
  const fillModels = () => modelsList.replaceChildren(...modelSuggestions(c.company.value.trim(), r.lists.models ?? []).map(x => el('option', { value: x })));
  c.company.addEventListener('input', fillModels);
  fillModels();
  const read = () => Object.fromEntries(Object.entries(c).map(([k, x]) => [k, x.type === 'checkbox' ? x.checked : (x.value ?? '')]));
  let snapshot = read();
  const save = button('שמירה', async () => {
    const now = read();
    const changes = Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== snapshot[k]).map(([k, v]) => [k, /^score/.test(k) && v !== '' ? Number(v) : v]));
    if (!Object.keys(changes).length) { toast('אין שינויים לשמור'); return; }
    try { await api('POST', '/api/smart/save', { studentId, changes }); snapshot = now; toast('נשמר'); onSaved?.(); } catch (err) { toast(err.message, { kind: 'error' }); }
  }, { variant: 'primary' });

  const ck = { kind: select(CHECKS), result: select(Object.entries(RESULT).map(([k, v]) => [k, v[0]])), phone: input({ dir: 'ltr', placeholder: 'המספר שנבדק' }), source: input({ placeholder: 'כלי הבדיקה', maxlength: 80 }),
    on: hebrewDatePicker({ label: 'תאריך הבדיקה', value: todayIso() }) };
  const sec = (title, ...children) => el('fieldset', { class: 'form-section' }, el('legend', {}, title), el('div', { class: 'form-grid' }, children));
  return el('div', { class: 'page' },
    el('div', { class: 'toolbar' }, stagePill(d.stage), waBadge(r.whatsapp, { off: true }), d.scoreWeighted != null ? el('span', {}, 'דירוג משוקלל: ', score(d.scoreWeighted)) : null,
      ctx.can('ai.use') ? button('הערכת AI', () => ctx.openAssistant({ context: { screen: 'מכשירים חכמים', studentIds: [studentId] }, autoSend: true,
        prompt: 'מה ידוע על מכשיר חכם אצל התלמיד? הצג הצהרות, אישור הורים, חסימה, בדיקות טכניות ודירוגים, הסבר על מה ההערכה מבוססת ומה כדאי לברר.' }), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null,
      // פותח את כל ההתכתבות עם התלמיד והוריו, ומסמן בצהוב שרשורים שיש בהם מילים של אישור. שאר השרשורים נשארים מוצגים.
      ctx.can('mail.view') ? button('חיפוש אישור הורים במייל', () => go(`/student/${encodeURIComponent(studentId)}/mail`, { find: 'approval' }), { variant: 'quiet', size: 'sm', iconName: 'mail' }) : null,
      ctx.can('mail.view') && ctx.can('ai.use') ? button('חיפוש האישור עם AI', () => ctx.openAssistant({ context: { screen: 'מכשירים חכמים', studentIds: [studentId] }, autoSend: true,
        prompt: 'חפש בהתכתבות במייל עם התלמיד והוריו אישור של ההורים להחזקת מכשיר חכם. האישור יכול להיות מנוסח בכל צורה (גם באנגלית, וגם בלי המילה "אישור"). קרא את השרשורים עצמם. אם מצאת: צטט את המשפט, מי כתב ומתי. אם לא מצאת: כתוב זאת במפורש, וציין אילו שרשורים בדקת.' }), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null),
    companiesList, modelsList,
    el('section', { class: 'score-cards', 'aria-label': 'שלושת הדירוגים' }, SCORE_HELP.map(([key, explainKey, title, help]) => el('div', { class: 'score-card' },
      el('div', { class: 'score-card-head' }, el('strong', {}, `דירוג ${title}`), score(d[key])),
      el('p', { class: 'score-card-help' }, help),
      d[explainKey] ? el('p', { class: 'score-card-basis' }, el('span', { class: 'muted' }, 'על מה מבוסס אצל התלמיד הזה: '), d[explainKey]) : el('p', { class: 'score-card-basis muted' }, 'אין פירוט לתלמיד הזה.'),
      off ? null : el('details', { class: 'score-edit' }, el('summary', {}, 'עריכת הדירוג'),
        el('div', { class: 'form-grid' }, field('דירוג (0 עד 100)', c[key]), field('הסבר', c[explainKey])))))),
    sec('הצהרה', field('האם יש מכשיר חכם', c.hasSmart), field('מה סומן בטופס ההיכרות', c.formChoice), field('הערה מהטופס', c.formNote), field('תשובה בשאלון התלמיד', c.questionnaire), field('הערת הנהלת הישיבה הקודמת', c.hanhalaNote)),
    sec('אישור הורים', field('מצב האישור', c.parentApproval), field('תאריך האישור', c.parentApprovalOn), field('מקור האישור', c.parentApprovalRef)),
    sec('חסימה ומכשיר', field('הותקנה חסימה', el('label', { class: 'check' }, c.filterInstalled, 'כן, הותקנה')), field('סוג החסימה', c.filterKind), field('תאריך ההתקנה', c.filterOn),
      field('חברה', c.company), field('דגם', c.model), field('IMEI', c.imei), field('מספר ישראלי', c.phoneIl), field('מספר ממדינה אחרת', c.phoneOther)),
    sec('מעקב', field('הפעולה הבאה', c.nextAction), field('עדיפות (1 = הכי דחוף)', c.priority), field('אחראי', c.assignee), field('מועד מעקב', c.followUpOn)),
    field('הערות פנימיות', c.notes, { hint: 'לצוות בלבד. נשמרות מוצפנות.' }),
    r.canManage ? el('div', { class: 'form-actions' }, save) : el('p', { class: 'muted' }, 'אין לך הרשאה לעדכן את המעקב.'),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, 'בדיקות טכניות')), el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
      r.checks.length ? el('table', { class: 'data' }, el('thead', {}, el('tr', {}, ['בדיקה', 'תוצאה', 'מספר', 'כלי', 'תאריך'].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, r.checks.map(x => el('tr', {}, el('td', {}, CHECKS.find(k => k[0] === x.kind)?.[1] ?? x.kind), el('td', {}, el('span', { class: `pill ${RESULT[x.result][1]}` }, RESULT[x.result][0])),
          el('td', {}, x.phone ? phoneLink(x.phone) : ''), el('td', {}, x.source ?? ''), el('td', {}, x.checkedOn ? hebrewDate(x.checkedOn, { style: 'short' }) : ''))))) : el('p', { class: 'muted' }, 'עדיין לא תועדו בדיקות.'),
      r.canManage ? el('div', { class: 'form-grid' }, field('סוג הבדיקה', ck.kind), field('תוצאה', ck.result), field('המספר שנבדק', ck.phone), field('כלי', ck.source), field('תאריך', ck.on),
        el('div', { class: 'form-actions', style: { alignSelf: 'end' } }, button('הוספת בדיקה', async () => {
          try { await api('POST', '/api/smart/check', { studentId, kind: ck.kind.value, result: ck.result.value, phone: ck.phone.value, source: ck.source.value, checkedOn: ck.on.value }); toast('הבדיקה נוספה'); onSaved?.(); }
          catch (err) { toast(err.message, { kind: 'error' }); }
        }, { iconName: 'plus' }))) : null)));
}

export async function openSmartEditor(studentId, name, onSaved) {
  const content = el('div', {}, el('div', { class: 'skeleton' }, Array.from({ length: 6 }, () => el('span', { class: 'sk-line' }))));
  const d = dialog({ title: name ? `מעקב מכשיר: ${name}` : 'מעקב מכשיר', size: 'lg', body: content, onClose: () => setParams({ student: null }) });
  setParams({ student: studentId }, { push: true });
  const refresh = async () => {
    try { content.replaceChildren(await smartBody(studentId, () => { refresh(); onSaved?.(); }),
      el('div', {}, el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(studentId)}`) }, icon('user', { size: 16 }), 'לכרטיס התלמיד'))); }
    catch (err) { content.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון', err.message)); }
  };
  await refresh();
  return d;
}

/** הלוח בכרטיס התלמיד */
export async function studentSmartPanel(student, onSaved) {
  return smartBody(student.id, onSaved);
}

/** ייבוא מגיליון המעקב: שני קובצי CSV (File ← Download ← CSV בכל אחד משני הגיליונות) */
function openImport() {
  const pick = () => el('input', { type: 'file', class: 'input', accept: '.csv,text/csv' });
  const track = pick(); const control = pick();
  const onlyMissing = el('input', { type: 'checkbox', checked: true });
  const result = el('div', { 'aria-live': 'polite' });
  const d = dialog({ title: 'ייבוא מגיליון המעקב', size: 'md', body: el('div', { style: { display: 'grid', gap: '14px' } },
    el('p', { class: 'muted', style: { margin: 0 } }, 'בגיליון Google "מעקב מכשירים חכמים": בכל אחד משני הגיליונות בוחרים קובץ ← הורדה ← ערכים מופרדים בפסיקים (CSV), ומצרפים כאן.'),
    field('הגיליון "מעקב"', track), field('הגיליון "בקרת הצהרות ונתונים"', control),
    el('label', { class: 'check' }, onlyMissing, 'רק תלמידים שעוד אין להם רשומת מעקב (עריכות שנעשו במערכת לא נדרסות)'), result),
    actions: [button('ייבוא', async () => {
      if (!track.files[0] || !control.files[0]) { toast('צריך לצרף את שני הקבצים', { kind: 'error' }); return; }
      try {
        const r = await api('POST', '/api/smart/import', { track: await track.files[0].text(), audit: await control.files[0].text(), onlyMissing: onlyMissing.checked });
        result.replaceChildren(...[el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('checkCircle'),
          `נקלטו ${r.tracked} רשומות מעקב, ${r.audited} רשומות בקרה ו־${r.checks} בדיקות טכניות. ${r.skipped} תלמידים דולגו כי כבר יש להם רשומה.`),
          r.unmatched.length ? el('details', { open: true }, el('summary', {}, `${r.unmatched.length} שורות שהשם בהן לא זוהה`), el('ul', {}, r.unmatched.map(u => el('li', {}, u)))) : null].filter(Boolean));
        toast('הייבוא הסתיים');
      } catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
    }, { variant: 'primary', iconName: 'upload', busyLabel: 'מייבא…' }), button('סגירה', () => { d.close(); ctx.softReload?.(); }, { variant: 'quiet' })] });
}
