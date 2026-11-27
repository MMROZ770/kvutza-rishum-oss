// קבלת תלמידים: המועמדים. סיכום לפי שלב, תורי החריגים עם המונים שלהם, חיפוש, סינון, טבלה (או כרטיסים בטלפון) ופעולות על רבים.
// הכל בכתובת: /admissions?stage=&queue=&q=&grade=&track=&missing=&decision=&assigned=&tag=&yeshiva=&season=&sort=&group=&view=&sel=&item=
//   item: חלונית פתוחה (new = מועמד חדש · filter = סינון · cols = עמודות · export = ייצוא)
// הסינון האחרון של כל משתמש נשמר, וחוזר כשנכנסים למסך בלי סינון בכתובת.
import { el, api, icon, button, dialog, toast, input, select, field, emptyState, errorState, skeleton, menuButton, loadPref, savePref, hebrewDate, phoneLink, fitViewport,
  canSetPrefDefaults, savePrefAsDefault } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param, paramList, go, href } from '../nav.mjs';
import { STAGES, GRADES, DECISIONS, TRACKS, MISSING, stageLabel, decisionLabel, missingLabel } from '../adm-shared.mjs';
import { stageChip, gradeChip, missingChips, waitingBadge, applicantPhoto, applicantHref, conditionChip, ageText } from '../adm-ui.mjs';
import { openDecision, openByGrade, openCondition, openRequest, openMilestone, openAssign, openTags, openTrack, openNote, openNewApplicant } from '../adm-actions.mjs';

const FILTERS = ['season', 'stage', 'queue', 'q', 'grade', 'track', 'missing', 'decision', 'assigned', 'tag', 'yeshiva'];
const LISTS = ['stage', 'grade', 'track', 'missing', 'decision'];
const KEPT = [...FILTERS.filter(k => k !== 'q'), 'sort', 'group', 'view'];      // מה שנשמר כ"סינון האחרון שלי"
const PAGE = 120;
const TRACK_SHORT = { office: 'משרד', union: 'איגוד', both: 'משרד ואיגוד', none: 'בלי לינה' };
const GROUPS = [['', 'בלי קיבוץ'], ['yeshiva', 'לפי ישיבה'], ['stage', 'לפי שלב'], ['grade', 'לפי דרגה'], ['assigned', 'לפי אחראי']];
const dayIso = v => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(v));
const hebShort = v => (v ? hebrewDate(dayIso(v), { style: 'short' }) : '');
const isAccepted = r => r.decision === 'accepted' || r.decision === 'conditional';

let S = null;
/** replaceChildren בלי null (הדפדפן היה כותב את המילה null) */
const put = (node, ...children) => node.replaceChildren(...children.flat(Infinity).filter(c => c != null && c !== false && c !== ''));

// ===== העמודות של הטבלה =====
const COLS = [
  { key: 'no', label: 'מס׳', sort: 'no', def: true, cell: r => String(r.no) },
  { key: 'yeshiva', label: 'ישיבה', sort: 'yeshiva', def: true, cell: r => r.yeshiva ?? '' },
  { key: 'stage', label: 'שלב', sort: 'stage', def: true, cell: r => [stageChip(r.stage, { manual: r.stageManual }), r.hold ? el('span', { class: 'adm-chip adm-cond adm-cond-open adm-cond-blocks', title: 'האישור לשיבוץ נעצר ידנית' }, icon('lock', { size: 12 }), 'נעצר') : null] },
  { key: 'grade', label: 'דרגה', sort: 'grade', def: true, cell: r => gradeChip(r.grade) ?? (r.gradeHint ? gradeChip(r.gradeHint, { hint: true }) : '') },
  { key: 'decided', label: 'תאריך קבלה', sort: 'decided', def: true, cell: r => (isAccepted(r) && r.decidedAt ? el('time', { datetime: r.decidedAt, title: hebrewDate(dayIso(r.decidedAt)) }, hebShort(r.decidedAt)) : '') },
  { key: 'conditions', label: 'תנאים', def: true, cell: r => (r.conditions.length ? el('span', { class: 'adm-chips' }, r.conditions.map(conditionChip)) : '') },
  { key: 'missing', label: 'חסר', def: true, cell: r => missingChips(r, { max: 3 }) ?? '' },
  { key: 'waiting', label: 'ממתין לתשובה', sort: 'waiting', def: true, cell: r => waitingBadge(r, { slaDays: S.data.slaDays, short: true }) ?? '' },
  { key: 'assigned', label: 'אחראי', def: true, cell: r => S.names[r.assignedTo] ?? '' },
  { key: 'track', label: 'מסלול', cell: r => TRACK_SHORT[r.track] ?? '' },
  { key: 'tags', label: 'תגיות', cell: r => (r.tags.length ? el('span', { class: 'adm-chips' }, r.tags.map(t => el('span', { class: 'tag' }, t))) : '') },
  { key: 'forms', label: 'טפסים', cell: r => [r.counts.questionnaires ? (r.counts.questionnaires > 1 ? `${r.counts.questionnaires} שאלונים` : 'שאלון') : null, r.counts.recommendations ? (r.counts.recommendations > 1 ? `${r.counts.recommendations} המלצות` : 'המלצה') : null].filter(Boolean).join(' · ') },
  { key: 'created', label: 'נרשם', sort: 'created', cell: r => el('time', { datetime: r.createdAt, title: hebrewDate(dayIso(r.createdAt)) }, hebShort(r.createdAt)) },
  { key: 'city', label: 'עיר', cell: r => r.city ?? '' },
  { key: 'phone', label: 'טלפון', cell: r => (r.phone ? phoneLink(r.phone) : '') },
];
const COL = Object.fromEntries(COLS.map(c => [c.key, c]));
const defaultCols = () => COLS.filter(c => c.def).map(c => c.key);
const shownCols = () => { const saved = loadPref('admListCols', null); const keys = (Array.isArray(saved) ? saved : defaultCols()).filter(k => COL[k]); return keys.length ? keys : defaultCols(); };

// ===== מצב המסך מתוך הכתובת =====
const filterNow = () => Object.fromEntries(FILTERS.map(k => [k, param(k)]).filter(([, v]) => v != null && v !== ''));
const filterKey = () => JSON.stringify(filterNow());
function remember() { savePref('admListLast', Object.fromEntries(KEPT.map(k => [k, param(k)]).filter(([, v]) => v != null && v !== ''))); }
function viewMode() {
  const v = param('view') ?? 'auto';
  return v === 'table' || v === 'cards' ? v : (matchMedia('(min-width: 760px)').matches ? 'table' : 'cards');
}
/** שינוי בסינון או בתצוגה: מעדכן את הכתובת וטוען מחדש את הרשימה, בלי לצייר את המסך מחדש ובלי להזיז את הגלילה */
function apply(changes, { push = false } = {}) {
  setParams(changes, { push });
  syncControls();
  return refresh();
}
const labelOf = id => S?.byId.get(id)?.name ?? '';
const selectedIds = () => [...S.selected].filter(id => S.byId.has(id) || S.data.ids.includes(id));

export async function render(host, { adm }) {
  S?.abort?.abort();
  S = { host, adm, data: null, byId: new Map(), names: {}, selected: new Set(paramList('sel')), collapsed: new Set(), limit: PAGE, limitKey: '', seq: 0, at: 0, parts: {}, abort: new AbortController() };
  // הסינון האחרון של המשתמש חוזר כשנכנסים בלי סינון בכתובת
  if (![...FILTERS, 'sort', 'group', 'view'].some(k => param(k) != null)) {
    const last = loadPref('admListLast', null);
    if (last && typeof last === 'object' && Object.keys(last).length) setParams(Object.fromEntries(KEPT.filter(k => last[k]).map(k => [k, last[k]])));
  }
  buildFrame();
  const mine = S;
  matchMedia('(min-width: 760px)').addEventListener('change', () => { if (S === mine && host.isConnected && S.data && !['table', 'cards'].includes(param('view'))) drawRows(); }, { signal: S.abort.signal });
  document.addEventListener('visibilitychange', () => {
    if (S === mine && host.isConnected && document.visibilityState === 'visible' && Date.now() - S.at > 60_000 && !document.querySelector('dialog[open]')) refresh();
  }, { signal: S.abort.signal });
  await refresh();
  openFromUrl();
}

/** אותו מסך עם כתובת אחרת (אחורה / קדימה, תצוגה שמורה): מעדכן במקום */
export async function update({ adm }) {
  if (!S || !S.host.isConnected) return false;
  S.adm = adm;
  S.selected = new Set(paramList('sel').length ? paramList('sel') : [...S.selected]);
  syncControls();
  await refresh();
  if (!param('item') && S.dialog?.root.isConnected) S.dialog.close();
  openFromUrl();
  return true;
}

// ===== שלד המסך (נבנה פעם אחת; החלקים מתעדכנים במקום) =====
function buildFrame() {
  const P = S.parts;
  const manage = !!S.adm.can.manage;
  P.funnel = el('div', { class: 'adm-funnel', role: 'group', 'aria-label': 'סיכום לפי שלב' });
  P.funnelToggle = foldToggle('funnel', 'סיכום לפי שלב', P.funnel, { narrowClosed: true });
  P.queues = el('div', { class: 'adm-queues-list' });
  P.queuesToggle = foldToggle('queues', 'תורים לטיפול', P.queues);
  P.search = input({ type: 'search', 'aria-label': 'חיפוש מועמד', placeholder: 'חיפוש: שם, טלפון, מייל, מספר פנייה או ישיבה', value: param('q') ?? '', enterkeyhint: 'search' });
  let timer = null;
  P.search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => apply({ q: P.search.value.trim() || null }), 260); });
  P.filterBtn = button('סינון', () => openItem('filter'), { iconName: 'filter' });
  P.yeshiva = select([['', 'כל הישיבות']], { 'aria-label': 'סינון לפי ישיבה', class: 'input adm-compact' });
  P.yeshiva.addEventListener('change', () => apply({ yeshiva: P.yeshiva.value || null }, { push: true }));
  P.group = select(GROUPS, { 'aria-label': 'קיבוץ הרשימה', class: 'input adm-compact', value: param('group') ?? '' });
  P.group.addEventListener('change', () => { setParams({ group: P.group.value || null }); S.collapsed.clear(); remember(); drawRows(); });
  P.view = el('div', { class: 'segmented view-switch', role: 'group', 'aria-label': 'תצוגת הרשימה' },
    [['table', 'טבלה', 'table'], ['cards', 'כרטיסים', 'rows']].map(([k, label, ic]) => el('button', { type: 'button', 'data-view': k, title: label, 'aria-label': label, onclick: () => { setParams({ view: viewMode() === k && param('view') ? null : k }); remember(); syncControls(); drawRows(); } }, icon(ic))));
  P.active = el('div', { class: 'active-filters' });
  P.queueInfo = el('div', { class: 'adm-queue-info', hidden: true });
  P.selection = el('div', {});
  P.rows = el('div', { class: 'adm-rows' }, skeleton(8));
  const options = el('div', { class: 'toolbar adm-options' }, P.yeshiva, P.group, P.view, ctx.savedViews?.({ screen: 'admissions', label: 'תצוגות' }),
    manage && ctx.can('export') ? button('ייצוא', () => openItem('export'), { iconName: 'download', variant: 'quiet' }) : null);
  S.host.replaceChildren(el('div', { class: 'adm-list' },
    el('section', { class: 'adm-fold' }, P.funnelToggle, P.funnel),
    el('div', { class: 'adm-list-body' },
      el('aside', { class: 'adm-side adm-fold', 'aria-label': 'תורים לטיפול' }, P.queuesToggle, P.queues),
      el('div', { class: 'adm-main' },
        el('div', { class: 'toolbar' }, el('div', { class: 'search search-wide' }, icon('search'), P.search), P.filterBtn,
          manage ? button('מועמד חדש', () => openItem('new'), { variant: 'primary', iconName: 'plus' }) : null),
        options, P.active, P.queueInfo, P.selection, P.rows))));
  syncControls();
}
/** כותרת שמקפלת חלק (נזכר לכל משתמש). narrowClosed: במסך צר החלק סגור כברירת מחדל. במסך רחב החלקים תמיד פתוחים (CSS). */
function foldToggle(key, label, target, { narrowClosed = false } = {}) {
  const saved = (loadPref('admFold', {}) ?? {})[key];
  const open = saved ?? !(narrowClosed && !matchMedia('(min-width: 760px)').matches);
  target.hidden = !open;
  const count = el('span', { class: 'adm-fold-count' });
  const b = el('button', { type: 'button', class: 'adm-fold-head', 'aria-expanded': String(open), onclick: () => {
    const now = target.hidden;
    target.hidden = !now; b.setAttribute('aria-expanded', String(now));
    savePref('admFold', { ...(loadPref('admFold', {}) ?? {}), [key]: now });
  } }, icon('chevronDown', { size: 16 }), el('span', {}, label), count);
  b.count = count;
  return b;
}
function syncControls() {
  const P = S.parts;
  if (document.activeElement !== P.search) P.search.value = param('q') ?? '';
  P.group.value = param('group') ?? '';
  const n = FILTERS.filter(k => !['q', 'season'].includes(k) && param(k)).length;
  P.filterBtn.querySelector('.btn-label').textContent = n ? `סינון (${n})` : 'סינון';
  const mode = viewMode();
  for (const b of P.view.children) b.setAttribute('aria-pressed', String(b.dataset.view === mode));
}

// ===== טעינה =====
async function refresh() {
  const mine = S;
  const seq = ++S.seq;
  const qs = new URLSearchParams(filterNow());
  if (param('sort')) qs.set('sort', param('sort'));
  qs.set('size', '1000');
  S.parts.rows.setAttribute('aria-busy', 'true');
  let data;
  try { data = await api('GET', `/api/admissions/list?${qs}`); } catch (error) {
    if (S !== mine || seq !== S.seq) return;
    S.parts.rows.removeAttribute('aria-busy');
    S.parts.rows.replaceChildren(errorState(error, () => refresh()));
    return;
  }
  if (S !== mine || seq !== S.seq || !S.host.isConnected) return;
  S.data = data; S.at = Date.now();
  S.byId = new Map(data.rows.map(r => [r.id, r]));
  S.names = Object.fromEntries(data.staff.map(u => [u.id, u.name]));
  const all = new Set(data.ids);
  for (const id of [...S.selected]) if (!all.has(id)) S.selected.delete(id);
  if (S.limitKey !== filterKey()) { S.limitKey = filterKey(); S.limit = PAGE; }
  try { sessionStorage.setItem('admListIds', JSON.stringify({ url: location.pathname + location.search, ids: data.ids.slice(0, 2000) })); } catch { /* מצב פרטי */ }
  remember();
  S.parts.rows.removeAttribute('aria-busy');
  drawFunnel(); drawQueues(); drawYeshivot(); drawActive(); drawQueueInfo(); drawSelection(); drawRows();
  S.onData?.(data);
}

// ===== סיכום לפי שלב =====
function drawFunnel() {
  const { counts } = S.data;
  const now = paramList('stage');
  const none = !now.length && !param('queue');
  const item = (key, label, n, cls, title) => el('button', { type: 'button', class: `adm-funnel-item ${cls}${n ? '' : ' is-zero'}`, 'aria-pressed': String(key ? now.includes(key) : none), title,
    onclick: e => {
      if (!key) return apply({ stage: null, queue: null }, { push: true });
      // לחיצה רגילה: רק השלב הזה (לחיצה שנייה מבטלת). עם Ctrl או Shift: מוסיף לשלבים שכבר נבחרו.
      const multi = e.ctrlKey || e.metaKey || e.shiftKey;
      const next = multi ? (now.includes(key) ? now.filter(k => k !== key) : [...now, key]) : (now.length === 1 && now[0] === key ? [] : [key]);
      return apply({ stage: next, queue: null }, { push: true });
    } }, el('strong', {}, String(n)), el('span', {}, label));
  S.parts.funnel.replaceChildren(item(null, 'כל המועמדים', counts.all, 'is-all', 'הצגת כל המועמדים של המחזור'),
    ...STAGES.map(s => item(s.key, s.label, counts.byStage[s.key] ?? 0, `adm-group-${s.group} adm-fs-${s.key}`, s.hint)));
  S.parts.funnelToggle.count.textContent = `${counts.all} מועמדים`;
}

// ===== תורי החריגים =====
function drawQueues() {
  const { queues, matchQueues } = S.data;
  const now = param('queue');
  const busy = queues.filter(q => q.count).length;
  const row = q => el('button', { type: 'button', class: `adm-queue${q.count ? '' : ' is-zero'}${q.tone ? ` adm-tone-${q.tone}` : ''}`, 'aria-pressed': String(now === q.key), title: q.hint,
    onclick: () => apply({ queue: now === q.key ? null : q.key, stage: null }, { push: true }) },
    el('span', { class: 'adm-queue-label' }, q.label, q.count && q.oldest && q.tone && q.tone !== 'fresh' ? el('small', {}, `הוותיק: ${ageText(q.oldest)}`) : null),
    el('span', { class: 'adm-queue-count' }, String(q.count)));
  const links = S.adm.can.manage ? matchQueues.filter(q => q.count).map(q => el('a', { class: 'adm-queue adm-queue-link', href: q.link, title: 'נפתח בלשונית "התאמות"' },
    el('span', { class: 'adm-queue-label' }, q.label), el('span', { class: 'adm-queue-count' }, String(q.count)))) : [];
  const zero = queues.filter(q => !q.count);
  put(S.parts.queues, queues.filter(q => q.count).map(row), links,
    zero.length ? el('details', { class: 'adm-queues-zero', open: !!(now && zero.some(q => q.key === now)) }, el('summary', {}, `${zero.length} תורים ריקים`), zero.map(row)) : null);
  S.parts.queuesToggle.count.textContent = busy ? `${busy} עם מועמדים` : 'הכל טופל';
}
function drawYeshivot() {
  const sel = S.parts.yeshiva;
  const now = param('yeshiva') ?? '';
  put(sel, el('option', { value: '' }, 'כל הישיבות'), S.data.yeshivot.map(y => el('option', { value: y.key, selected: y.key === now }, `${y.label} (${y.count})`)),
    now && !S.data.yeshivot.some(y => y.key === now) ? el('option', { value: now, selected: true }, now) : null);
  sel.value = now;
}

// ===== הסינון הפעיל, כתוויות שאפשר להסיר =====
const FILTER_TEXT = {
  stage: v => stageLabel(v), grade: v => (v === 'none' ? 'בלי דרגה' : `דרגה ${v}`), track: v => (v === 'unset' ? 'מסלול לא ידוע' : `מסלול: ${TRACK_SHORT[v] ?? v}`),
  missing: v => `חסר: ${missingLabel(v)}`, decision: v => (v === 'none' ? 'בלי החלטה' : decisionLabel(v)),
};
function drawActive() {
  const chips = [];
  const chip = (text, clear) => chips.push(el('button', { type: 'button', class: 'filter-chip', title: 'הסרת הסינון הזה', onclick: clear }, text, icon('x', { size: 14 })));
  const queue = S.data.queues.find(q => q.key === param('queue'));
  if (queue) chip(`תור: ${queue.label}`, () => apply({ queue: null }, { push: true }));
  for (const k of LISTS) for (const v of paramList(k)) chip(FILTER_TEXT[k](v), () => apply({ [k]: paramList(k).filter(x => x !== v) }, { push: true }));
  if (param('yeshiva')) chip(`ישיבה: ${S.data.yeshivot.find(y => y.key === param('yeshiva'))?.label ?? param('yeshiva')}`, () => apply({ yeshiva: null }, { push: true }));
  if (param('assigned')) chip(`אחראי: ${param('assigned') === 'me' ? 'אני' : param('assigned') === 'none' ? 'בלי אחראי' : S.names[param('assigned')] ?? ''}`, () => apply({ assigned: null }, { push: true }));
  if (param('tag')) chip(`תגית: ${param('tag')}`, () => apply({ tag: null }, { push: true }));
  if (param('q')) chip(`חיפוש: ${param('q')}`, () => { S.parts.search.value = ''; apply({ q: null }); });
  if (param('season') && param('season') !== S.adm.settings.season) chip(`מחזור: ${S.data.seasons.find(s => s.id === param('season'))?.title ?? param('season')}`, () => apply({ season: null }, { push: true }));
  if (chips.length > 1) chips.push(el('button', { type: 'button', class: 'link-btn', onclick: clearAll }, 'נקה הכל'));
  S.parts.active.replaceChildren(...chips);
  S.parts.active.hidden = !chips.length;
}
function clearAll() { S.parts.search.value = ''; return apply(Object.fromEntries(FILTERS.map(k => [k, null])), { push: true }); }

// ===== מה עושים בתור הזה: הסבר קצר ופעולה מהירה =====
function drawQueueInfo() {
  const box = S.parts.queueInfo;
  const queue = S.data.queues.find(q => q.key === param('queue'));
  box.hidden = !queue;
  if (!queue) return;
  const manage = !!S.adm.can.manage;
  const ids = S.data.ids;
  const link = (to, text) => el('a', { class: 'btn btn-secondary btn-sm', href: to }, text);
  const acts = !ids.length ? [] : {
    waiting: [manage ? link('/admissions/messages?tab=waiting', 'מענה במסך התכתובת') : null],
    'to-grade': [S.adm.can.grade ? link('/admissions/grade', 'למסך הדירוג') : null],
    'to-decide': [manage ? button(`החלטה לפי הדרגה לכל התור (${ids.length})`, () => byGrade(ids), { size: 'sm', variant: 'primary', iconName: 'sparkles' }) : null],
    'office-pending': [manage ? link('/admissions/office', 'ללשונית המשרד הגשמי') : null],
    'union-pending': [manage ? link('/admissions/office?tab=union', 'ללשונית האיגוד') : null],
    'arrived-no-assembly': [manage ? link('/admissions/assembly', 'למסך האסיפה') : null],
    'no-recommendation': [manage ? button('הודעה לכל התור', () => message(ids), { size: 'sm', iconName: 'send' }) : null],
    'no-questionnaire': [manage ? button('הודעה לכל התור', () => message(ids), { size: 'sm', iconName: 'send' }) : null],
    requests: [manage ? button('תזכורת לכל התור', () => message(ids), { size: 'sm', iconName: 'send' }) : null],
    conditions: [manage ? button('הודעה לכל התור', () => message(ids), { size: 'sm', iconName: 'send' }) : null],
  }[queue.key] ?? [];
  put(box, el('p', {}, icon('info', { size: 16 }), el('span', {}, queue.hint)), acts);
}

// ===== בחירה ופעולות על רבים =====
function drawSelection() {
  const total = S.data.total;
  const n = S.selected.size;
  const manage = !!S.adm.can.manage;
  const ids = () => selectedIds();
  const done = () => refresh();
  const act = (fn, extra = {}) => () => fn(ids(), { labelOf, onDone: done, ...extra });
  const bulk = !n || !manage ? [] : [
    menuButton('החלטה', [...DECISIONS.map(d => [d.label, () => openDecision(ids(), { decision: d.key, labelOf, onDone: done })]), ['ביטול ההחלטה', () => clearDecision(ids())]], { iconName: 'checkCircle', className: 'btn-sm' }),
    button('לפי הדרגה', () => byGrade(ids()), { size: 'sm', iconName: 'sparkles', title: 'החלטה מוצעת לכל מועמד לפי הדרגה שלו, לאישור שלך' }),
    button('הודעה', () => message(ids()), { size: 'sm', iconName: 'send' }),
    menuButton('עוד', [
      ['אחראי', act(openAssign, { staff: S.data.staff, me: ctx.me?.id }), 'user'],
      ['תגיות', () => openTags(ids(), { known: S.data.tags.map(t => t.tag), present: [...new Set(ids().flatMap(id => S.byId.get(id)?.tags ?? []))], labelOf, onDone: done }), 'star'],
      ['מסלול לינה ותשלום', act(openTrack), 'layout'],
      ['תנאי קבלה', act(openCondition), 'lock'],
      ['בקשת השלמה', act(openRequest), 'reply'],
      ['הערה בתיק', act(openNote), 'edit'],
      ['סימון: הגיע', () => openMilestone(ids(), 'arrived', { labelOf, onDone: done }), 'check'],
      ['סימון: השתתף באסיפה', () => openMilestone(ids(), 'assembly', { labelOf, onDone: done }), 'users'],
      ['סימון: סומן במשרד הגשמי', () => openMilestone(ids(), 'officeAccepted', { labelOf, onDone: done }), 'checkCircle'],
      ['סימון: דווח לאיגוד', () => openMilestone(ids(), 'unionReported', { labelOf, onDone: done }), 'megaphone'],
      ['עצירה ידנית של האישור לשיבוץ', () => openMilestone(ids(), 'hold', { labelOf, onDone: done }), 'pause'],
      ctx.can('export') ? ['ייצוא הנבחרים', () => openItem('export'), 'download'] : null,
    ].filter(Boolean), { iconName: 'sliders', variant: 'quiet', className: 'btn-sm' }),
  ];
  S.parts.selection.replaceChildren(el('div', { class: 'selection-bar adm-selection', role: 'group', 'aria-label': 'בחירת מועמדים' },
    el('span', { class: 'selection-count', 'aria-live': 'polite' }, n ? `נבחרו ${n} מתוך ${total}` : total === 1 ? 'מועמד אחד' : `${total} מועמדים`),
    total ? button('בחר הכל', () => selectAll(true), { variant: 'quiet', size: 'sm' }) : null,
    n ? button('נקה בחירה', () => selectAll(false), { variant: 'quiet', size: 'sm' }) : null, bulk));
  setParams({ sel: n && n <= 40 ? [...S.selected] : null });
}
function selectAll(on) {
  S.selected = new Set(on ? S.data.ids : []);
  for (const node of S.parts.rows.querySelectorAll('[data-id]')) markRow(node);
  syncGroupChecks(); drawSelection();
}
function toggleRow(id, on) {
  if (on) S.selected.add(id); else S.selected.delete(id);
  for (const node of S.parts.rows.querySelectorAll(`[data-id="${CSS.escape(id)}"]`)) markRow(node);
  syncGroupChecks(); drawSelection();
}
function markRow(node) {
  const on = S.selected.has(node.dataset.id);
  node.classList.toggle('selected', on);
  const box = node.querySelector('.row-check');
  if (box) box.checked = on;
}
function syncGroupChecks() {
  for (const box of S.parts.rows.querySelectorAll('.adm-group-check')) {
    const ids = (box.dataset.ids ?? '').split(',').filter(Boolean);
    const n = ids.filter(id => S.selected.has(id)).length;
    box.checked = !!n && n === ids.length; box.indeterminate = !!n && n < ids.length;
  }
  const all = S.parts.rows.querySelector('.adm-all-check');
  if (all) { const n = S.selected.size; all.checked = !!n && n === S.data.ids.length; all.indeterminate = !!n && n < S.data.ids.length; }
}
const byGrade = ids => openByGrade(ids, { labelOf, onDone: () => refresh() });
async function clearDecision(ids) {
  try { const r = await api('POST', '/api/admissions/decision', { ids, decision: null }); toast(r.failed ? `${r.ok} עודכנו, ${r.failed} לא` : 'ההחלטה בוטלה', { kind: r.failed ? 'error' : 'ok' }); } catch (e) { toast(e.message, { kind: 'error' }); }
  refresh();
}
/** הודעה למועמדים שנבחרו: החלונית של חלק התכתובת */
async function message(ids) {
  try {
    const m = await import('./adm-messages.mjs');
    if (typeof m.openBulkMessage !== 'function') throw new Error('missing');
    await m.openBulkMessage(ids, { adm: S.adm, onDone: () => refresh() });
  } catch (error) {
    if (error.message !== 'missing') console.error(error);
    go('/admissions/messages', { send: ids.slice(0, 200) });
  }
}

// ===== הרשימה: טבלה או כרטיסים, עם קיבוץ =====
function grouped(rows) {
  const by = param('group');
  if (!by || !GROUPS.some(g => g[0] === by)) return [{ key: '', label: '', rows }];
  const keyOf = { yeshiva: r => r.yeshivaKey || '', stage: r => r.stage, grade: r => r.grade ?? '', assigned: r => r.assignedTo ?? '' }[by];
  const labelFor = { yeshiva: k => S.data.yeshivot.find(y => y.key === k)?.label ?? 'לא צוינה ישיבה', stage: k => stageLabel(k), grade: k => (k ? `דרגה ${k}` : 'עוד לא דורגו'), assigned: k => S.names[k] ?? 'בלי אחראי' }[by];
  const map = new Map();
  for (const r of rows) { const k = keyOf(r); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
  const order = { yeshiva: (a, b) => b[1].length - a[1].length, stage: (a, b) => STAGES.findIndex(s => s.key === a[0]) - STAGES.findIndex(s => s.key === b[0]),
    grade: (a, b) => (a[0] ? GRADES.indexOf(a[0]) : 99) - (b[0] ? GRADES.indexOf(b[0]) : 99), assigned: (a, b) => (a[0] ? 0 : 1) - (b[0] ? 0 : 1) || labelFor(a[0]).localeCompare(labelFor(b[0]), 'he') }[by];
  return [...map].sort(order).map(([key, list]) => ({ key: `${by}:${key}`, label: labelFor(key), rows: list }));
}
function drawRows() {
  const host = S.parts.rows;
  const rows = S.data.rows;
  if (!rows.length) {
    const filtered = Object.keys(filterNow()).some(k => k !== 'season');
    host.replaceChildren(emptyState(filtered ? 'search' : 'inbox', filtered ? 'אין מועמדים שמתאימים לסינון' : 'עוד אין מועמדים במחזור הזה',
      filtered ? 'אפשר לשנות את הסינון, או לנקות אותו.' : 'מועמד נפתח לבד כשתלמיד ממלא את הטופס באתר. אפשר גם לפתוח מועמד ידנית.',
      filtered ? button('נקה סינון', clearAll, { variant: 'primary' }) : S.adm.can.manage ? button('מועמד חדש', () => openItem('new'), { variant: 'primary', iconName: 'plus' }) : null));
    return;
  }
  const old = host.querySelector('.table-wrap');
  const scroll = old ? [old.scrollTop, old.scrollLeft] : null;
  const groups = grouped(rows);
  let left = S.limit;
  const parts = groups.map(g => { const open = !S.collapsed.has(g.key); const take = open ? g.rows.slice(0, Math.max(0, left)) : []; if (open) left -= take.length; return { ...g, open, take }; });
  const shown = parts.reduce((n, g) => n + g.take.length, 0);
  const hiddenByLimit = parts.reduce((n, g) => n + (g.open ? g.rows.length - g.take.length : 0), 0);
  const more = hiddenByLimit ? el('div', { class: 'adm-more' }, el('span', { class: 'muted' }, `מוצגים ${shown} מתוך ${rows.length}`),
    button(`הצג עוד ${Math.min(PAGE * 2, hiddenByLimit)}`, () => { S.limit += PAGE * 2; drawRows(); }, { size: 'sm' }), button('הצג הכל', () => { S.limit = 100_000; drawRows(); }, { size: 'sm', variant: 'quiet' })) : null;
  if (viewMode() === 'cards') put(host, cardsView(parts), more);
  else {
    const wrap = tableView(parts);
    put(host, wrap, more);
    fitViewport(wrap, { min: 320 })();
    if (scroll) { wrap.scrollTop = scroll[0]; wrap.scrollLeft = scroll[1]; }
  }
  syncGroupChecks();
}
function groupToggle(g) {
  return el('button', { type: 'button', class: 'adm-group-toggle', 'aria-expanded': String(g.open), onclick: () => { if (g.open) S.collapsed.add(g.key); else S.collapsed.delete(g.key); drawRows(); } },
    icon('chevronDown', { size: 16 }), el('span', {}, g.label), el('span', { class: 'adm-group-count' }, String(g.rows.length)));
}
const groupCheck = g => el('input', { type: 'checkbox', class: 'row-check adm-group-check', 'data-ids': g.rows.map(r => r.id).join(','), 'aria-label': `בחירת כל הקבוצה: ${g.label}`,
  onchange: e => { for (const r of g.rows) { if (e.target.checked) S.selected.add(r.id); else S.selected.delete(r.id); } for (const node of S.parts.rows.querySelectorAll('[data-id]')) markRow(node); syncGroupChecks(); drawSelection(); } });
const rowCheck = r => el('input', { type: 'checkbox', class: 'row-check', checked: S.selected.has(r.id), 'aria-label': `בחירת ${r.name}`, onchange: e => toggleRow(r.id, e.target.checked) });
const nameLink = (r, size = 34) => el('a', { class: 'adm-name', href: applicantHref(r) }, applicantPhoto(r, { size }),
  el('span', { class: 'adm-name-text' }, el('strong', {}, r.name), r.nickname ? el('span', { class: 'adm-sub' }, ` (${r.nickname})`) : null));

function tableView(parts) {
  const keys = shownCols();
  const queue = S.data.queues.find(q => q.key === param('queue'));
  const since = !!queue && S.data.rows.some(r => r.since);
  const sort = param('sort') ?? S.data.sort;
  const dir = key => (sort === key ? 'ascending' : sort === `-${key}` ? 'descending' : null);
  const head = (label, key) => {
    if (!key) return el('th', { scope: 'col' }, label);
    const d = dir(key);
    return el('th', { scope: 'col', 'aria-sort': d }, el('button', { type: 'button', class: 'th-sort', title: 'מיון לפי העמודה. לחיצה נוספת: מיון הפוך',
      onclick: () => apply({ sort: d === 'ascending' ? `-${key}` : d === 'descending' ? null : key }) }, label, d ? el('span', { class: 'sort-arrow', 'aria-hidden': 'true' }, d === 'descending' ? '▼' : '▲') : null));
  };
  const span = keys.length + 2 + (since ? 1 : 0);
  const body = el('tbody');
  for (const g of parts) {
    if (g.label) body.append(el('tr', { class: 'adm-group-row' }, el('th', { colspan: span, scope: 'colgroup' }, el('span', { class: 'adm-group-head' }, groupCheck(g), groupToggle(g)))));
    for (const r of g.take) {
      body.append(el('tr', { 'data-id': r.id, class: S.selected.has(r.id) ? 'selected' : null },
        el('td', { class: 'check-col' }, rowCheck(r)),
        el('th', { scope: 'row', class: 'sticky-col adm-name-cell' }, nameLink(r)),
        since ? el('td', {}, r.since ? el('span', { class: `adm-chip adm-wait adm-wait-${r.sinceTone ?? 'fresh'}`, 'data-sort': r.since }, ageText(r.since)) : '') : null,
        keys.map(k => el('td', { class: `adm-col-${k}` }, COL[k].cell(r)))));
    }
  }
  const table = el('table', { class: 'data adm-table', 'data-own-cols': '' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'check-col' }, el('input', { type: 'checkbox', class: 'row-check adm-all-check', 'aria-label': 'בחירת כל המועמדים ברשימה', onchange: e => selectAll(e.target.checked) })),
      head('שם', 'name'), since ? head('בתור כבר', 'since') : null, keys.map(k => head(COL[k].label, COL[k].sort)))), body);
  table.addEventListener('table-columns', () => openItem('cols'));
  table.addEventListener('table-column-move', e => {
    const order = shownCols();
    const from = order.findIndex(k => COL[k].label === e.detail.from), to = order.findIndex(k => COL[k].label === e.detail.to);
    if (from < 0 || to < 0) return;
    order.splice(to, 0, ...order.splice(from, 1));
    savePref('admListCols', order); drawRows();
  });
  return el('div', { class: 'table-wrap adm-table-wrap' }, table);
}
function cardsView(parts) {
  const out = el('div', { class: 'adm-cards' });
  for (const g of parts) {
    if (g.label) out.append(el('div', { class: 'adm-group-head adm-group-bar' }, groupCheck(g), groupToggle(g)));
    for (const r of g.take) {
      const wait = waitingBadge(r, { slaDays: S.data.slaDays, short: true });
      const chips = [r.since && !wait ? el('span', { class: `adm-chip adm-wait adm-wait-${r.sinceTone ?? 'fresh'}` }, icon('clock', { size: 13 }), ageText(r.since)) : null, wait,
        r.hold ? el('span', { class: 'adm-chip adm-cond adm-cond-open adm-cond-blocks' }, icon('lock', { size: 12 }), 'נעצר') : null, ...r.conditions.map(conditionChip), missingChips(r, { max: 3 })].filter(Boolean);
      out.append(el('article', { class: `adm-card${S.selected.has(r.id) ? ' selected' : ''}`, 'data-id': r.id },
        rowCheck(r),
        el('a', { class: 'adm-card-main', href: applicantHref(r) }, applicantPhoto(r, { size: 40 }),
          el('span', { class: 'adm-name-text' }, el('strong', {}, r.name), el('span', { class: 'adm-sub' }, [`מס׳ ${r.no}`, r.yeshiva].filter(Boolean).join(' · ')))),
        el('span', { class: 'adm-card-side' }, stageChip(r.stage, { manual: r.stageManual }), gradeChip(r.grade) ?? (r.gradeHint ? gradeChip(r.gradeHint, { hint: true }) : null)),
        chips.length ? el('div', { class: 'adm-card-chips' }, chips) : null));
    }
  }
  return out;
}

// ===== חלוניות שנפתחות מהכתובת =====
function openItem(name) {
  setParams({ item: name }, { push: true });
  openFromUrl();
}
function openFromUrl() {
  const name = param('item');
  if (!name || S.dialog?.root.isConnected) return;
  const open = { new: newDialog, filter: filterDialog, cols: colsDialog, export: exportDialog }[name];
  if (!open || ((name === 'new' || name === 'export') && !S.adm.can.manage)) { setParams({ item: null }); return; }
  const d = open();
  if (!d) { setParams({ item: null }); return; }
  S.dialog = d;
  d.root.addEventListener('close', () => { if (param('item') === name) setParams({ item: null }); S.onData = null; });
}
function newDialog() {
  return openNewApplicant({ yeshivot: S.data?.yeshivot ?? [], onDone: (a, { another }) => { if (another) refresh(); else go(`/admissions/a/${a.id}`); } });
}

/** סינון: כל הבחירות חלות מיד על הרשימה שמאחור, והמונה מתעדכן */
function filterDialog() {
  const d0 = S.data;
  const found = el('strong', { 'aria-live': 'polite' });
  const group = (key, title, options) => {
    const box = el('div', { class: 'chips', role: 'group', 'aria-label': title });
    const paint = () => { const now = paramList(key); for (const b of box.children) b.setAttribute('aria-pressed', String(now.includes(b.dataset.value))); };
    for (const [v, text] of options) box.append(el('button', { type: 'button', class: 'chip', 'data-value': v, onclick: () => { const now = paramList(key); apply({ [key]: now.includes(v) ? now.filter(x => x !== v) : [...now, v] }); paint(); } }, text));
    paint();
    box.paint = paint;
    return el('fieldset', { class: 'adm-filter-group' }, el('legend', {}, title,
      el('span', { class: 'adm-filter-tools' }, el('button', { type: 'button', class: 'link-btn', onclick: () => { apply({ [key]: options.map(o => o[0]) }); paint(); } }, 'בחר הכל'),
        el('button', { type: 'button', class: 'link-btn', onclick: () => { apply({ [key]: null }); paint(); } }, 'נקה'))), box);
  };
  const stage = group('stage', 'שלב', STAGES.map(s => [s.key, `${s.label} (${d0.counts.byStage[s.key] ?? 0})`]));
  const grade = group('grade', 'דרגה', [...GRADES.map(g => [g, g]), ['none', 'בלי דרגה']]);
  const decision = group('decision', 'החלטה', [...DECISIONS.map(x => [x.key, x.label]), ['none', 'בלי החלטה']]);
  const track = group('track', 'מסלול לינה ותשלום', [...TRACKS.map(t => [t.key, t.label]), ['unset', 'לא ידוע']]);
  const missing = group('missing', 'מה חסר בתיק (אחד מאלה)', MISSING.map(m => [m.key, m.label]));
  const pick = (key, options) => { const s = select(options, { value: param(key) ?? '' }); s.addEventListener('change', () => apply({ [key]: s.value || null })); return s; };
  const yeshiva = pick('yeshiva', [['', 'כל הישיבות'], ...d0.yeshivot.map(y => [y.key, `${y.label} (${y.count})`])]);
  const assigned = pick('assigned', [['', 'כולם'], ['me', 'אני'], ['none', 'בלי אחראי'], ...d0.staff.map(u => [u.id, u.name])]);
  const tag = pick('tag', [['', 'כל התגיות'], ...d0.tags.map(t => [t.tag, `${t.tag} (${t.count})`])]);
  const season = d0.seasons.length > 1 ? pick('season', d0.seasons.map(s => [s.id === S.adm.settings.season ? '' : s.id, s.title])) : null;
  const groups = [stage, grade, decision, track, missing];
  const say = data => { found.textContent = data.total === 1 ? 'נמצא מועמד אחד' : `נמצאו ${data.total} מועמדים`; };
  say(d0);
  S.onData = say;
  const d = dialog({ title: 'סינון', size: 'lg',
    body: el('div', { class: 'adm-form' }, stage, grade, decision,
      el('div', { class: 'form-grid' }, field('ישיבה', yeshiva), field('אחראי', assigned), d0.tags.length ? field('תגית', tag) : null, season ? field('מחזור', season) : null),
      track, missing),
    actions: [button('הצגה', () => d.close(), { variant: 'primary', iconName: 'check' }),
      button('נקה הכל', async () => { await clearAll(); for (const g of groups) g.querySelector('.chips').paint(); for (const s of [yeshiva, assigned, tag]) s.value = ''; }, { variant: 'quiet', iconName: 'undo' }),
      el('span', { class: 'adm-found' }, found)] });
  return d;
}

/** בחירת העמודות של הטבלה (נשמר לכל משתמש) */
function colsDialog() {
  let order = shownCols();
  const list = el('div', { class: 'cols-grid' });
  const save = () => { savePref('admListCols', order); drawRows(); };
  const paint = () => list.replaceChildren(...COLS.map(c => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: order.includes(c.key),
    onchange: e => { order = e.target.checked ? [...order, c.key] : order.filter(k => k !== c.key); save(); } }), c.label)));
  paint();
  const d = dialog({ title: 'עמודות בטבלה', size: 'md',
    body: el('div', { class: 'adm-form' }, el('p', { class: 'adm-who' }, 'השם מוצג תמיד. אפשר גם לגרור כותרת בטבלה אל מקום אחר, ולשנות רוחב בגרירת קצה הכותרת.'),
      el('div', { class: 'selection-bar' }, button('בחר הכל', () => { order = [...order, ...COLS.map(c => c.key).filter(k => !order.includes(k))]; paint(); save(); }, { variant: 'quiet', size: 'sm' }),
        button('נקה', () => { order = ['stage']; paint(); save(); }, { variant: 'quiet', size: 'sm' }),
        button('ברירת המחדל', () => { order = defaultCols(); paint(); save(); }, { variant: 'quiet', size: 'sm', iconName: 'undo' })), list),
    actions: [button('סגירה', () => d.close(), { variant: 'primary' }),
      canSetPrefDefaults() ? button('קבע כברירת מחדל לכולם', async () => { await savePrefAsDefault('admListCols', order); toast('נקבע כברירת מחדל לכל המשתמשים'); }, { variant: 'quiet' }) : null].filter(Boolean) });
  return d;
}

/** ייצוא: הכל, למשרד הגשמי או לאיגוד; הסינון הנוכחי או הנבחרים; עם בחירת עמודות */
function exportDialog() {
  const kinds = [['all', 'כל הפרטים'], ['office', 'למשרד הגשמי'], ['union', 'לאיגוד']];
  let kind = loadPref('admExportKind', 'all');
  if (!kinds.some(k => k[0] === kind)) kind = 'all';
  let data = null;
  let off = new Set();
  const err = el('p', { class: 'field-error', role: 'alert' });
  const cols = el('div', { class: 'cols-grid' });
  const info = el('p', { class: 'adm-who' });
  const picked = S.selected.size;
  const scope = picked ? select([['sel', `רק הנבחרים (${picked})`], ['all', `כל הרשימה לפי הסינון (${S.data.total})`]], {}) : null;
  const seg = el('div', { class: 'chips', role: 'group', 'aria-label': 'סוג הייצוא' });
  const paintCols = () => cols.replaceChildren(...(data?.columns ?? []).map(c => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: !off.has(c.key),
    onchange: e => { if (e.target.checked) off.delete(c.key); else off.add(c.key); savePref('admExportOff', { ...(loadPref('admExportOff', {}) ?? {}), [kind]: [...off] }); } }), c.header)));
  const loadKind = async () => {
    for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.value === kind));
    err.textContent = ''; info.textContent = 'טוען…';
    try {
      const qs = new URLSearchParams(filterNow()); qs.set('kind', kind); if (param('sort')) qs.set('sort', param('sort'));
      data = await api('GET', `/api/admissions/export?${qs}`);
      off = new Set((loadPref('admExportOff', {}) ?? {})[kind] ?? []);
      paintCols();
      info.textContent = kind === 'all' ? `${data.rows.length} מועמדים לפי הסינון הנוכחי.` : `${data.rows.length} מועמדים שהתקבלו ונמצאים במסלול הזה, מתוך הסינון הנוכחי.`;
    } catch (e) { data = null; info.textContent = ''; err.textContent = e.message; }
  };
  for (const [k, label] of kinds) seg.append(el('button', { type: 'button', class: 'chip', 'data-value': k, onclick: () => { kind = k; savePref('admExportKind', k); loadKind(); } }, label));
  const d = dialog({ title: 'ייצוא', size: 'md',
    body: el('div', { class: 'adm-form' }, field('מה לייצא', seg), scope ? field('את מי', scope) : null, info,
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'עמודות'),
        el('div', { class: 'selection-bar' }, button('בחר הכל', () => { off.clear(); paintCols(); }, { variant: 'quiet', size: 'sm' }), button('נקה', () => { off = new Set((data?.columns ?? []).map(c => c.key)); paintCols(); }, { variant: 'quiet', size: 'sm' })), cols), err),
    actions: [button('ייצוא', async () => {
      if (!data) return;
      const keep = data.columns.map((c, i) => [c, i]).filter(([c]) => !off.has(c.key));
      if (!keep.length) { err.textContent = 'צריך לבחור לפחות עמודה אחת'; return; }
      const only = scope?.value === 'sel' ? S.selected : null;
      const rows = data.rows.filter(r => !only || only.has(r.id)).map(r => keep.map(([, i]) => r.cells[i]));
      if (!rows.length) { err.textContent = 'אין מועמדים לייצוא בבחירה הזו'; return; }
      const { exportTable } = await import('../export.mjs');
      d.close();
      exportTable(data.filename, { sheetName: data.sheetName, columns: keep.map(([c]) => ({ header: c.header, type: c.type })), rows });
    }, { variant: 'primary', iconName: 'download' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  loadKind();
  return d;
}
