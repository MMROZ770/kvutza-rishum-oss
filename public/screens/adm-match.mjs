// קבלת תלמידים, חלק E: מסך ההתאמות והכפילויות. מועמד אחד מתוך הרבה רשומות.
//   /admissions/match?tab=submissions   טפסים (בעיקר המלצות) שממתינים לשיוך למועמד
//   ?tab=office                          רשומות מהמשרד הגשמי בלי מועמד
//   ?tab=duplicates                      חשד לכפילות: שני תיקים שנראים אותו תלמיד
//   ?tab=recommenders                    רשימת הממליצים, הזמנות, ובקשת המלצות לפי ישיבה
//   ?tab=import                          ייבוא גיליון של טפסים שמולאו (פענוח ← תצוגה מקדימה ← הרצה)
// כל הצעה מוצגת כהשוואה זו מול זו (הרשומה מול המועמד), עם השדות השונים מודגשים והסיבות בעברית, וכפתורי
// "זה אותו תלמיד" / "לא אותו תלמיד" / "חפש מועמד אחר" / "פתח תיק חדש". יש גם אישור מרוכז מעל סף שנבחר בסרגל.
import { el, api, icon, button, dialog, toast, field, input, select, textarea, emptyState, errorState, skeleton, confirmDialog, phoneLink, formatPhone, hebrewDate, hebrewDateTime, fileToDataUrl } from '../ui.mjs';
import { href, setParams, go } from '../nav.mjs';
import { applicantName } from '../adm-shared.mjs';
import { applicantLine, stageChip, gradeChip } from '../adm-ui.mjs';

const TABS = [
  ['submissions', 'טפסים לשיוך', true],
  ['office', 'רשומות המשרד', true],
  ['duplicates', 'כפילויות', true],
  ['recommenders', 'ממליצים והזמנות', false],
  ['import', 'ייבוא', false],
];
const KIND_OF = { submissions: 'submission', office: 'office', duplicates: 'duplicate' };

let screen = null;

export async function render(host, { params, adm }) {
  const state = { tab: 'submissions', season: '' };
  const counts = { submissions: null, office: null, duplicates: null };
  const bar = el('nav', { class: 'admm-subtabs', role: 'tablist', 'aria-label': 'סוגי התאמה' });
  const body = el('div', { class: 'admm-body' });
  host.replaceChildren(el('div', { class: 'admm' }, bar, body));

  const read = p => {
    const t = p.get('mtab');
    state.tab = TABS.some(x => x[0] === t) ? t : 'submissions';
    state.season = p.get('season') || '';
  };
  const syncUrl = () => setParams({ mtab: state.tab === 'submissions' ? null : state.tab, season: state.season || null });

  function drawBar() {
    bar.replaceChildren(...TABS.map(([key, label, isQueue]) => {
      const b = el('button', { type: 'button', role: 'tab', class: 'admm-subtab', 'aria-selected': String(key === state.tab), 'data-tab': key,
        onclick: () => { if (state.tab === key) return; state.tab = key; syncUrl(); drawBar(); drawTab(); } }, label);
      if (isQueue) b.append(el('span', { class: 'admm-subtab-count', 'data-count': key }, counts[key] == null ? '' : String(counts[key])));
      return b;
    }));
  }
  function setCounts(c) {
    if (!c) return;
    Object.assign(counts, c);
    for (const k of ['submissions', 'office', 'duplicates']) {
      const n = bar.querySelector(`[data-count="${k}"]`);
      if (n) n.textContent = counts[k] == null ? '' : String(counts[k]);
    }
  }

  function drawTab() {
    body.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'card-body' }, skeleton(5))));
    const season = state.season || null;
    if (KIND_OF[state.tab]) renderQueue(body, { kind: state.tab, season, adm, setCounts, reloadBar: () => {} });
    else if (state.tab === 'recommenders') renderRecommenders(body, { season, adm });
    else renderImport(body, { season, adm });
  }

  screen = { host, apply(p) { const before = state.tab, bs = state.season; read(p); if (before !== state.tab || bs !== state.season) { drawBar(); drawTab(); } } };
  read(params);
  drawBar();
  drawTab();
  syncUrl();
  // כשנכנסים ללשונית שאינה תור, נטען את מוני התורים ברקע כדי שהתגיות יראו מספרים
  if (!KIND_OF[state.tab]) api('GET', '/api/admissions/match/queue?kind=submissions').then(r => setCounts(r.counts)).catch(() => {});
}

export async function update({ params }) {
  if (!screen?.host.isConnected) return false;
  screen.apply(params);
  return true;
}

// ===== השוואה זו מול זו =====
const nz = v => (v == null || v === '' ? '' : String(v));
const withEn = (he, en) => [nz(he), nz(en)].filter(Boolean).join(' / ');
const joinContact = (phone, email) => [nz(phone) && formatPhone(phone), nz(email)].filter(Boolean).join(' · ');
function birthText(v) {
  if (!v) return '';
  try { return `${v} · ${hebrewDate(v)}`; } catch { return String(v); }
}
/** תאריך עברי מחותמת זמן מלאה או מתאריך ISO (hebrewDate מצפה ל־YYYY-MM-DD בלבד) */
const hebDay = v => { if (!v) return ''; try { return hebrewDate(String(v).slice(0, 10)); } catch { return ''; } };
const FIELD_ROWS = [
  { key: 'firstName', label: 'שם פרטי', get: r => withEn(r.firstName, r.firstNameEn) },
  { key: 'lastName', label: 'שם משפחה', get: r => withEn(r.lastName, r.lastNameEn) },
  { key: 'nickname', label: 'כינוי', get: r => nz(r.nickname), fields: [] },
  { key: 'birthDate', label: 'תאריך לידה', get: r => birthText(r.birthDate) },
  { key: 'phone', label: 'טלפון התלמיד', get: r => (nz(r.phone) ? formatPhone(r.phone) : '') },
  { key: 'email', label: 'מייל התלמיד', get: r => nz(r.email) },
  { key: 'fatherName', label: 'שם האב', get: r => nz(r.fatherName) },
  { key: 'father', label: 'קשר האב', get: r => joinContact(r.fatherPhone, r.fatherEmail), fields: ['parentPhone', 'parentEmail'] },
  { key: 'motherName', label: 'שם האם', get: r => nz(r.motherName) },
  { key: 'mother', label: 'קשר האם', get: r => joinContact(r.motherPhone, r.motherEmail), fields: ['parentPhone', 'parentEmail'] },
  { key: 'yeshiva', label: 'ישיבה', get: r => nz(r.yeshiva) },
  { key: 'city', label: 'עיר', get: r => nz(r.city) },
];
/** האם שדה מופיע בסיבה, ובאיזו דרגה (equal/close/differs) */
function fieldKind(row, reasons) {
  const fields = row.fields ?? [row.key];
  if (!fields.length) return null;
  const hit = (reasons ?? []).find(r => fields.includes(r.field));
  return hit ? hit.kind : null;
}
const TONE_CLASS = { equal: 'is-equal', close: 'is-close', differs: 'is-differ' };

/**
 * טבלת השוואה בין שתי רשומות. left/right: אובייקטים עם שדות השם/קשר (recordOf או applicantOut). reasons: למה הם דומים.
 * @param {object} opts { leftTitle, rightTitle }
 */
export function identityCompare(left, right, reasons, { leftTitle = 'הרשומה', rightTitle = 'המועמד' } = {}) {
  const cmp = el('div', { class: 'admm-cmp' });
  cmp.append(el('div', { class: 'admm-row admm-head' }, el('span', { class: 'admm-field' }), el('span', { class: 'admm-v' }, leftTitle), el('span', { class: 'admm-v' }, rightTitle)));
  for (const row of FIELD_ROWS) {
    const a = row.get(left ?? {}), b = row.get(right ?? {});
    if (!a && !b) continue;
    const tone = TONE_CLASS[fieldKind(row, reasons)] ?? '';
    cmp.append(el('div', { class: `admm-row ${tone}`.trim() },
      el('span', { class: 'admm-field' }, row.label),
      el('span', { class: 'admm-v admm-va' }, a || el('span', { class: 'admm-empty' }, '—')),
      el('span', { class: 'admm-v admm-vb' }, b || el('span', { class: 'admm-empty' }, '—'))));
  }
  return cmp;
}

/** רשימת הסיבות בעברית, צבועות לפי דרגה */
export function reasonList(reasons) {
  const list = (reasons ?? []).filter(r => r && r.text);
  if (!list.length) return null;
  return el('ul', { class: 'admm-reasons' }, list.map(r => el('li', { class: `admm-reason admm-reason-${r.kind}` },
    icon(r.kind === 'differs' ? 'x' : r.kind === 'close' ? 'alert' : 'check', { size: 14 }), r.text)));
}

function scoreBadge(score, thresholds = {}) {
  if (score == null) return null;
  const pct = Math.round(score * 100);
  const band = score >= (thresholds.auto ?? 0.85) ? 'auto' : score >= (thresholds.suggest ?? 0.55) ? 'suggest' : 'low';
  return el('span', { class: `admm-score admm-score-${band}`, title: band === 'auto' ? 'ציון גבוה: סביר שזה אותו תלמיד' : band === 'suggest' ? 'ציון בינוני: כדאי לבדוק' : 'ציון נמוך' }, `${pct}%`);
}

// ===== התורים =====
async function renderQueue(host, { kind, season, adm, setCounts }) {
  const serverKind = KIND_OF[kind];
  let data;
  try { data = await api('GET', href('/api/admissions/match/queue', { kind, season })); }
  catch (error) { host.replaceChildren(errorState(error, () => renderQueue(host, { kind, season, adm, setCounts }))); return; }
  if (!host.isConnected) return;
  setCounts?.(data.counts);
  const reload = () => renderQueue(host, { kind, season, adm, setCounts });
  const thresholds = data.thresholds ?? {};

  const wrap = el('div', { class: 'admm-queue' });
  const toolbar = el('div', { class: 'admm-queue-tools' });
  const listEl = el('div', { class: 'admm-items' });
  wrap.append(toolbar, listEl);
  host.replaceChildren(wrap);

  const bumpCount = d => { const c = { ...data.counts }; c[kind] = Math.max(0, (c[kind] ?? 0) + d); data.counts = c; setCounts?.(c); };
  const items = data.items ?? [];
  if (!items.length) {
    const EMPTY = { submissions: ['אין טפסים שממתינים לשיוך', 'כל שאלון והמלצה שהגיעו שויכו למועמד.'], office: ['אין רשומות מהמשרד בלי מועמד', 'כל רשומות המשרד משויכות לתיק.'], duplicates: ['אין חשד לכפילות', 'לא נמצאו שני תיקים שנראים אותו תלמיד.'] }[kind];
    listEl.append(el('div', { class: 'card' }, emptyState('checkCircle', EMPTY[0], EMPTY[1])));
    return;
  }

  // אישור מרוכז מעל סף
  const topScoreOf = it => (kind === 'duplicates' ? it.score : Math.max(0, ...(it.candidates ?? []).map(c => c.score)));
  const slider = input({ type: 'range', min: Math.round((thresholds.suggest ?? 0.55) * 100), max: 100, step: 1, value: Math.round((thresholds.auto ?? 0.85) * 100), class: 'admm-thresh', 'aria-label': 'סף לאישור מרוכז' });
  const threshVal = el('span', { class: 'admm-thresh-val' }, `${slider.value}%`);
  const bulkBtn = button('', null, { variant: 'primary', iconName: 'check' });
  const refreshBulk = () => {
    const t = Number(slider.value) / 100;
    const above = items.filter(it => topScoreOf(it) >= t && !it._done);
    bulkBtn.querySelector('.btn-label').textContent = `אישור ${above.length} מעל ${slider.value}%`;
    bulkBtn.disabled = !above.length;
    threshVal.textContent = `${slider.value}%`;
  };
  slider.addEventListener('input', refreshBulk);
  bulkBtn.addEventListener('click', async () => {
    const t = Number(slider.value) / 100;
    const picks = items.filter(it => topScoreOf(it) >= t && !it._done);
    if (!picks.length) return;
    const ids = picks.map(it => (kind === 'duplicates' ? it.suggestionId : [...it.candidates].sort((a, b) => b.score - a.score)[0]?.suggestionId)).filter(v => v != null);
    const ok = await confirmDialog({ title: 'אישור מרוכז', message: `לשייך ${ids.length} הצעות שהציון שלהן ${slider.value}% ומעלה? אפשר לבטל כל אחת אחר כך מתוך התיק.`, confirmLabel: 'שייך', });
    if (!ok) return;
    try {
      const r = await api('POST', '/api/admissions/match/confirm', { suggestionIds: ids });
      toast(`שויכו ${r.confirmed ?? ids.length} הצעות`);
      reload();
    } catch (error) { toast(error.message, { kind: 'error', duration: 8000 }); }
  });
  toolbar.append(el('div', { class: 'admm-bulk' }, el('label', { class: 'admm-bulk-label' }, 'אישור מרוכז מעל', slider, threshVal), bulkBtn),
    button('רענון', () => reload(), { variant: 'quiet', size: 'sm', iconName: 'refresh' }));
  refreshBulk();

  const resolve = node => { node.classList.add('is-resolving'); setTimeout(() => node.remove(), 180); bumpCount(-1); refreshBulk(); if (!listEl.querySelector('.admm-item:not(.is-resolving)')) reload(); };

  for (const it of items) {
    const node = kind === 'duplicates'
      ? duplicateItem(it, { thresholds, adm, onDone: () => { it._done = true; resolve(node); }, reload })
      : recordItem(it, { kind: serverKind, thresholds, adm, onDone: () => { it._done = true; resolve(node); }, reload });
    listEl.append(node);
  }
}

/** כותרת לרשומת טופס / משרד */
function recordHead(it, kind) {
  const chips = [];
  if (kind === 'submission') {
    chips.push(el('span', { class: 'admm-kind' }, it.formKind === 'recommendation' ? 'המלצה' : it.formKind === 'applicant' ? 'שאלון' : (it.formTitle || 'טופס')));
    if (it.recommender) {
      const r = it.recommender;
      chips.push(el('span', { class: `admm-recommender${r.known ? '' : ' is-unknown'}`, title: r.known ? 'ממליץ מוכר' : 'הממליץ אינו ברשימת הממליצים' },
        icon(r.known ? 'user' : 'alert', { size: 13 }), [r.name, r.yeshiva].filter(Boolean).join(' · ') || 'ממליץ'));
      if (!r.known) chips.push(el('span', { class: 'admm-flag' }, 'ממליץ לא מוכר'));
    }
  } else {
    chips.push(el('span', { class: 'admm-kind' }, 'רשומת משרד'));
    if (it.state) chips.push(el('span', { class: 'admm-office-state' }, it.state));
  }
  if (it.at) chips.push(el('span', { class: 'muted small' }, hebrewDateTime(it.at)));
  const r = it.record ?? {};
  const name = [withEn(r.firstName, r.firstNameEn), withEn(r.lastName, r.lastNameEn)].filter(Boolean).join(' ') || 'ללא שם';
  return el('header', { class: 'admm-item-head' }, el('h3', { class: 'admm-item-name' }, name), el('div', { class: 'admm-item-tags' }, chips));
}

/** פריט בתור הטפסים / המשרד: הרשומה, ומולה המועמדים המועמדים לשיוך */
function recordItem(it, { kind, thresholds, adm, onDone, reload }) {
  const node = el('section', { class: 'card admm-item' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const candWrap = el('div', { class: 'admm-cands' });
  const addRec = it.recommender && !it.recommender.known
    ? el('label', { class: 'check admm-addrec' }, el('input', { type: 'checkbox' }), 'הוסף את הממליץ לרשימת הממליצים בעת השיוך') : null;

  const act = async (fn) => { err.textContent = ''; try { await fn(); } catch (error) { err.textContent = error.message; } };
  const confirmCand = c => act(async () => {
    await api('POST', '/api/admissions/match/confirm', { suggestionId: c.suggestionId, addRecommender: !!(addRec && addRec.querySelector('input').checked) });
    toast('שויך למועמד'); onDone();
  });
  const rejectCand = (c, block) => act(async () => {
    await api('POST', '/api/admissions/match/reject', { suggestionId: c.suggestionId });
    block.remove();
    if (!candWrap.querySelector('.admm-cand')) showUnmatched();
  });

  function candBlock(c) {
    const block = el('div', { class: 'admm-cand' });
    block.append(
      el('div', { class: 'admm-cand-top' }, applicantLine(c.applicant, { stage: true }), scoreBadge(c.score, thresholds), countsChip(c.applicant.counts)),
      identityCompare(it.record, c.applicant, c.reasons, { leftTitle: 'ברשומה', rightTitle: 'בתיק' }),
      reasonList(c.reasons),
      el('div', { class: 'admm-cand-acts' },
        button('זה אותו תלמיד', () => confirmCand(c), { variant: 'primary', iconName: 'check', size: 'sm' }),
        button('לא אותו תלמיד', () => rejectCand(c, block), { variant: 'quiet', iconName: 'x', size: 'sm' })));
    return block;
  }
  function showUnmatched() {
    candWrap.replaceChildren(el('div', { class: 'admm-none' }, icon('search', { size: 16 }),
      el('span', {}, 'לא נמצא מועמד מתאים ברשימה. אפשר לחפש מועמד אחר, או לפתוח תיק חדש.')));
  }

  if (it.candidates?.length) candWrap.append(...it.candidates.map(candBlock));
  else showUnmatched();

  node.append(recordHead(it, kind), candWrap, addRec,
    el('div', { class: 'admm-item-foot' },
      button('חפש מועמד אחר', () => openLinkSearch({ kind, sourceId: it.id, title: 'שיוך הרשומה למועמד', onLinked: () => { toast('שויך למועמד'); onDone(); } }), { variant: 'secondary', size: 'sm', iconName: 'search' }),
      button('פתח תיק חדש', () => act(async () => {
        const ok = await confirmDialog({ title: 'פתיחת תיק חדש', message: 'לפתוח מהרשומה הזאת תיק מועמד חדש?', confirmLabel: 'פתח תיק' });
        if (!ok) return;
        const r = await api('POST', '/api/admissions/match/create', { kind, sourceId: it.id });
        toast('נפתח תיק חדש', { action: { label: 'לתיק', onClick: () => go(`/admissions/a/${r.applicantId}`) } });
        onDone();
      }), { variant: 'quiet', size: 'sm', iconName: 'plus' })),
    err);
  return node;
}

/** פריט בתור הכפילויות: שני תיקים שנראים אותו תלמיד */
function duplicateItem(it, { thresholds, adm, onDone }) {
  const node = el('section', { class: 'card admm-item admm-dup' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  node.append(
    el('header', { class: 'admm-item-head' }, el('h3', { class: 'admm-item-name' }, 'חשד לכפילות'), el('div', { class: 'admm-item-tags' }, scoreBadge(it.score, thresholds), el('span', { class: 'muted small' }, it.at ? hebrewDateTime(it.at) : ''))),
    el('div', { class: 'admm-dup-lines' }, applicantLine(it.a, { stage: true, extra: countsChip(it.a.counts) }), applicantLine(it.b, { stage: true, extra: countsChip(it.b.counts) })),
    identityCompare(it.a, it.b, it.reasons, { leftTitle: `${applicantName(it.a)} (מס׳ ${it.a.no})`, rightTitle: `${applicantName(it.b)} (מס׳ ${it.b.no})` }),
    reasonList(it.reasons),
    el('div', { class: 'admm-cand-acts' },
      button('זה אותו תלמיד: מיזוג', () => openMergeDialog({ a: it.a, b: it.b, reasons: it.reasons, onDone: () => { toast('התיקים מוזגו'); onDone(); } }), { variant: 'primary', iconName: 'users', size: 'sm' }),
      button('שני תלמידים שונים', () => { err.textContent = ''; api('POST', '/api/admissions/match/reject', { suggestionId: it.suggestionId }).then(() => { toast('סומן ששניהם תלמידים שונים'); onDone(); }).catch(e => { err.textContent = e.message; }); }, { variant: 'quiet', iconName: 'x', size: 'sm' })),
    err);
  return node;
}

function countsChip(c) {
  if (!c) return null;
  const parts = [c.questionnaires ? `${c.questionnaires} שאלון` : null, c.recommendations ? `${c.recommendations} המלצה` : null, c.office ? `${c.office} משרד` : null].filter(Boolean);
  return parts.length ? el('span', { class: 'admm-counts', title: 'מה כבר משויך לתיק' }, parts.join(' · ')) : null;
}

// ===== חיפוש מועמד לשיוך ידני =====
/** @param {{ kind: 'submission'|'office', sourceId: string, title?: string, onLinked: (applicantId: string) => void }} opts */
export function openLinkSearch({ kind, sourceId, title = 'חיפוש מועמד', onLinked }) {
  const err = el('p', { class: 'field-error', role: 'alert' });
  const results = el('div', { class: 'admm-search-results' });
  const search = input({ type: 'search', placeholder: 'שם, טלפון, מייל או מספר פנייה', 'aria-label': 'חיפוש מועמד', autofocus: true });
  let timer = null, seq = 0;
  const run = async () => {
    const term = search.value.trim();
    if (term.length < 2) { results.replaceChildren(el('p', { class: 'muted' }, 'כותבים לפחות שתי אותיות.')); return; }
    const mine = ++seq;
    results.replaceChildren(skeleton(3));
    try {
      const r = await api('GET', href('/api/admissions/match/search', { q: term, kind, sourceId }));
      if (mine !== seq) return;
      if (!r.rows.length) { results.replaceChildren(el('p', { class: 'muted' }, 'לא נמצא מועמד מתאים.')); return; }
      results.replaceChildren(...r.rows.map(row => el('div', { class: 'admm-search-row' },
        el('div', { class: 'admm-search-who' }, applicantLine(row.applicant, { link: false }), scoreBadge(row.score, {})),
        row.summary ? el('p', { class: 'muted small' }, row.summary) : null,
        button('שייך לזה', async () => {
          err.textContent = '';
          try { const res = await api('POST', '/api/admissions/match/link', { kind, sourceId, applicantId: row.applicant.id }); d.close(); onLinked(res.applicantId); }
          catch (error) { err.textContent = error.message; }
        }, { variant: 'primary', size: 'sm' }))));
    } catch (error) { if (mine === seq) results.replaceChildren(el('p', { class: 'field-error' }, error.message)); }
  };
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 280); });
  const d = dialog({ title, size: 'md', body: el('div', { class: 'admm-search' }, el('div', { class: 'search' }, icon('search'), search), err, results) });
  return d;
}

// ===== מיזוג שני תיקים =====
const MERGE_FIELDS = [
  ['firstName', 'שם פרטי'], ['lastName', 'שם משפחה'], ['nickname', 'כינוי'], ['birthDate', 'תאריך לידה'],
  ['phone', 'טלפון התלמיד'], ['email', 'מייל התלמיד'], ['fatherName', 'שם האב'], ['fatherPhone', 'טלפון האב'], ['fatherEmail', 'מייל האב'],
  ['motherName', 'שם האם'], ['motherPhone', 'טלפון האם'], ['motherEmail', 'מייל האם'], ['city', 'עיר'], ['country', 'מדינה'], ['yeshiva', 'ישיבה'],
];
/**
 * חלונית מיזוג: בוחרים איזה תיק נשאר, ולכל שדה שונה — איזה ערך גובר. המיזוג הפיך (אפשר לבטל מתוך התיק).
 * @param {{ a: object, b: object, reasons?: object[], defaultKeepId?: string, onDone: (keepId: string) => void }} opts
 */
export function openMergeDialog({ a, b, reasons, defaultKeepId, onDone }) {
  // ברירת המחדל: התיק הוותיק (מספר קטן) נשאר
  let keepId = defaultKeepId ?? (Number(a.no) <= Number(b.no) ? a.id : b.id);
  const err = el('p', { class: 'field-error', role: 'alert' });
  const fieldsBox = el('div', { class: 'admm-merge-fields' });
  const byId = id => (id === a.id ? a : b);

  function drawFields() {
    const keep = byId(keepId), merge = byId(keepId === a.id ? b.id : a.id);
    const rows = [];
    for (const [key, label] of MERGE_FIELDS) {
      const kv = nz(keep[key]), mv = nz(merge[key]);
      if (!kv && !mv) continue;
      if (!kv && mv) { rows.push(el('div', { class: 'admm-merge-row is-fill' }, el('span', { class: 'admm-field' }, label), el('span', {}, mv), el('span', { class: 'muted small' }, '(יתווסף)'))); continue; }
      if (kv === mv) continue;
      // שני ערכים שונים: בחירה
      const name = `mf-${key}`;
      rows.push(el('div', { class: 'admm-merge-row' }, el('span', { class: 'admm-field' }, label),
        el('label', { class: 'admm-merge-pick' }, el('input', { type: 'radio', name, value: 'keep', checked: true, 'data-key': key }), el('span', {}, kv || '—')),
        el('label', { class: 'admm-merge-pick' }, el('input', { type: 'radio', name, value: 'merge', 'data-key': key }), el('span', {}, mv || '—'))));
    }
    fieldsBox.replaceChildren(rows.length ? el('div', { class: 'admm-merge-grid' }, ...rows) : el('p', { class: 'muted small' }, 'אין שדות סותרים. הערכים החסרים יושלמו מהתיק השני.'));
  }

  const keepPick = el('div', { class: 'admm-merge-keep', role: 'radiogroup', 'aria-label': 'איזה תיק נשאר' }, [a, b].map(x =>
    el('label', { class: 'admm-merge-keepopt' },
      el('input', { type: 'radio', name: 'keep-which', checked: x.id === keepId, onchange: () => { keepId = x.id; paintKeep(); drawFields(); } }),
      el('span', {}, applicantName(x), el('span', { class: 'muted small' }, ` · מס׳ ${x.no}`, x.counts ? ` · ${[x.counts.questionnaires && `${x.counts.questionnaires} שאלון`, x.counts.recommendations && `${x.counts.recommendations} המלצה`].filter(Boolean).join(' · ')}` : '')))));
  const paintKeep = () => { for (const [i, x] of [a, b].entries()) keepPick.querySelectorAll('input')[i].checked = x.id === keepId; };
  drawFields();

  const merge = async () => {
    err.textContent = '';
    const fields = {};
    for (const r of fieldsBox.querySelectorAll('input[type=radio][value=merge]:checked')) fields[r.dataset.key] = 'merge';
    const mergeId = keepId === a.id ? b.id : a.id;
    try { await api('POST', '/api/admissions/match/merge', { keepId, mergeId, fields }); d.close(); onDone(keepId); }
    catch (error) { err.textContent = error.message; }
  };
  const d = dialog({ title: 'מיזוג שני תיקים', size: 'md',
    body: el('div', { class: 'admm-merge' },
      el('p', { class: 'muted small' }, 'המיזוג מעביר את כל הטפסים, הרשומות, ההודעות וההיסטוריה לתיק שנשאר, והתיק השני נסגר. אפשר לבטל את המיזוג אחר כך מתוך התיק.'),
      reasonList(reasons),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'איזה תיק נשאר'), keepPick),
      el('fieldset', { class: 'form-section' }, el('legend', {}, 'ערכים סותרים'), fieldsBox), err),
    actions: [button('מיזוג', merge, { variant: 'primary', iconName: 'users' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== ממליצים והזמנות =====
async function renderRecommenders(host, { season, adm }) {
  let plan, recs, invites;
  try { [plan, recs, invites] = await Promise.all([
    api('GET', href('/api/admissions/invite/plan', { season })),
    api('GET', href('/api/admissions/recommenders', { season })),
    api('GET', href('/api/admissions/invites', { season })),
  ]); }
  catch (error) { host.replaceChildren(errorState(error, () => renderRecommenders(host, { season, adm }))); return; }
  if (!host.isConnected) return;
  const reload = () => renderRecommenders(host, { season, adm });
  host.replaceChildren(el('div', { class: 'admm-recs' },
    invitePlanCard(plan, recs.recommenders, { reload }),
    recommendersCard(recs.recommenders, { reload }),
    invitesCard(invites.invites, { reload })));
}

function invitePlanCard(plan, allRecs, { reload }) {
  const groups = plan.groups ?? [];
  const body = !groups.length
    ? emptyState('checkCircle', 'לכולם יש המלצה', 'אין מועמד שחסרה לו המלצה.')
    : el('div', { class: 'admm-plan' }, groups.map(g => {
      const lacking = g.applicants.filter(a => !a.invited);
      return el('details', { class: 'admm-plan-group', open: groups.length <= 3 },
        el('summary', {}, el('span', { class: 'admm-plan-yeshiva' }, g.yeshiva || 'בלי ישיבה רשומה'),
          el('span', { class: 'admm-plan-num' }, `${g.applicants.length} ללא המלצה`), icon('chevronDown', { size: 16 })),
        el('div', { class: 'admm-plan-body' },
          el('ul', { class: 'admm-plan-list' }, g.applicants.map(a => el('li', {}, el('a', { href: href(`/admissions/a/${a.id}`) }, applicantName(a)),
            a.invited ? el('span', { class: 'admm-invited', title: `הוזמן אצל ${a.invited.recommender}` }, icon('check', { size: 12 }), 'הוזמן') : null))),
          g.recommenders.length
            ? el('div', { class: 'admm-plan-recs' }, el('span', { class: 'muted small' }, 'ממליצים לישיבה זו:'),
              g.recommenders.map(r => button(`הזמן את ${r.name}`, () => openInvite({ recommender: r, applicants: lacking.length ? lacking : g.applicants, reload }), { size: 'sm' })))
            : el('p', { class: 'muted small' }, 'אין ממליץ לישיבה הזו ברשימה. ',
              el('button', { type: 'button', class: 'linklike', onclick: () => openRecommender({ recommender: { yeshiva: g.yeshiva }, reload }) }, 'הוספת ממליץ')),
          lacking.length && g.recommenders.length ? button('בחירת ממליץ והזמנה', () => openInvitePick({ group: g, allRecs, reload }), { variant: 'quiet', size: 'sm', iconName: 'send' }) : null));
    }));
  return el('section', { class: 'card admm-sec' }, el('header', { class: 'card-head' }, el('h2', {}, 'בקשת המלצות לפי ישיבה'),
    el('p', { class: 'muted small' }, 'מי שאין לו המלצה, מקובץ לפי הישיבה שכתב, עם הממליץ המתאים.')), el('div', { class: 'card-body' }, body));
}

function recommendersCard(list, { reload }) {
  const rows = (list ?? []).map(r => el('div', { class: 'admm-rec' },
    el('div', { class: 'admm-rec-main' },
      el('strong', {}, r.name, r.trusted ? null : el('span', { class: 'admm-flag', title: 'לא מסומן כמהימן: המלצה ממנו לא תשויך אוטומטית' }, 'לא מהימן')),
      el('span', { class: 'muted small' }, [r.role, r.yeshiva].filter(Boolean).join(' · ')),
      el('div', { class: 'admm-rec-contacts' }, (r.phones ?? []).map(p => phoneLink(p)), (r.emails ?? []).map(e => el('span', { class: 'ltr muted small' }, e)))),
    el('div', { class: 'admm-rec-stats' }, el('span', { class: 'muted small' }, `${r.received || 0} המלצות`), r.openInvites ? el('span', { class: 'muted small' }, `${r.openInvites} הזמנות פתוחות`) : null),
    el('div', { class: 'admm-rec-acts' },
      button('הזמנה', () => openInvitePick({ recommender: r, reload }), { size: 'sm', variant: 'secondary', iconName: 'send' }),
      button('עריכה', () => openRecommender({ recommender: r, reload }), { size: 'sm', variant: 'quiet', iconName: 'edit' }),
      button('מחיקה', async () => {
        if (!await confirmDialog({ title: 'מחיקת ממליץ', message: `למחוק את ${r.name}? ההמלצות שלו יישארו, וההזמנות הפתוחות יבוטלו.`, confirmLabel: 'מחק', danger: true })) return;
        try { await api('POST', '/api/admissions/recommenders/delete', { id: r.id }); toast('הממליץ נמחק'); reload(); } catch (error) { toast(error.message, { kind: 'error' }); }
      }, { size: 'sm', variant: 'quiet', iconName: 'trash' }))));
  return el('section', { class: 'card admm-sec' }, el('header', { class: 'card-head' }, el('h2', {}, 'רשימת הממליצים'),
    el('div', { class: 'card-actions' }, button('ממליץ חדש', () => openRecommender({ reload }), { size: 'sm', iconName: 'plus' }))),
    el('div', { class: 'card-body' }, rows.length ? el('div', { class: 'admm-rec-list' }, rows) : el('p', { class: 'muted' }, 'עוד אין ממליצים. מוסיפים ידנית, או שהם נוספים מתוך ההמלצות שמגיעות.')));
}

function invitesCard(list, { reload }) {
  const STATE = { open: ['פתוחה', 'ok'], done: ['הושלמה', 'ok'], expired: ['פג תוקף', 'warn'], revoked: ['בוטלה', 'off'] };
  const rows = (list ?? []).map(i => {
    const [label, tone] = STATE[i.state] ?? [i.state, ''];
    return el('div', { class: `admm-invite admm-invite-${tone}` },
      el('div', { class: 'admm-invite-main' }, el('strong', {}, i.recommender.name), el('span', { class: 'muted small' }, i.recommender.yeshiva || ''),
        el('span', { class: 'muted small' }, `${i.done}/${i.total} הושלמו`)),
      el('div', { class: 'admm-invite-meta' }, el('span', { class: `admm-chip-state admm-state-${tone}` }, label), i.expiresAt ? el('span', { class: 'muted small' }, `בתוקף עד ${hebDay(i.expiresAt)}`) : null),
      el('div', { class: 'admm-invite-acts' },
        i.state === 'open' || i.state === 'expired' ? button('קישור חדש', () => openInviteLink(i.id, reload), { size: 'sm', variant: 'quiet', iconName: 'link' }) : null,
        i.state === 'open' ? button('ביטול', async () => { if (!await confirmDialog({ title: 'ביטול הזמנה', message: 'לבטל את ההזמנה? הקישור יפסיק לעבוד.', confirmLabel: 'בטל הזמנה', danger: true })) return; try { await api('POST', '/api/admissions/invite/revoke', { id: i.id }); toast('ההזמנה בוטלה'); reload(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'x' }) : null));
  });
  return el('section', { class: 'card admm-sec' }, el('header', { class: 'card-head' }, el('h2', {}, 'הזמנות שנשלחו')),
    el('div', { class: 'card-body' }, rows.length ? el('div', { class: 'admm-invite-list' }, rows) : el('p', { class: 'muted' }, 'עוד לא נשלחו הזמנות.')));
}

/** חלונית עריכה / הוספה של ממליץ */
function openRecommender({ recommender = {}, reload }) {
  const err = el('p', { class: 'field-error', role: 'alert' });
  const name = input({ value: recommender.name ?? '', placeholder: 'שם הממליץ' });
  const role = input({ value: recommender.role ?? '', placeholder: 'ראש ישיבה, משפיע…' });
  const yeshiva = input({ value: recommender.yeshiva ?? '', placeholder: 'שם הישיבה' });
  const phones = textarea({ value: (recommender.phones ?? []).join('\n'), rows: 2, placeholder: 'מספר טלפון בכל שורה', dir: 'ltr' });
  const emails = textarea({ value: (recommender.emails ?? []).join('\n'), rows: 2, placeholder: 'כתובת מייל בכל שורה', dir: 'ltr' });
  const trusted = el('input', { type: 'checkbox', checked: recommender.trusted !== false });
  const note = textarea({ value: recommender.note ?? '', rows: 2, placeholder: 'הערה (רשות)' });
  const save = async () => {
    err.textContent = '';
    try {
      await api('POST', '/api/admissions/recommenders/save', { id: recommender.id ?? null, name: name.value.trim(), role: role.value.trim(), yeshiva: yeshiva.value.trim(),
        phones: phones.value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean), emails: emails.value.split(/[\n,;\s]+/).map(s => s.trim()).filter(Boolean), trusted: trusted.checked, note: note.value.trim() });
      d.close(); toast('נשמר'); reload();
    } catch (error) { err.textContent = error.message; }
  };
  const d = dialog({ title: recommender.id ? 'עריכת ממליץ' : 'ממליץ חדש', size: 'md',
    body: el('div', { class: 'form-grid' }, field('שם', name, { required: true }), field('תפקיד', role), field('ישיבה', yeshiva),
      field('טלפונים', phones), field('כתובות מייל', emails), field('מהימן', el('label', { class: 'check' }, trusted, 'המלצה ממנו יכולה להשתייך אוטומטית')), field('הערה', note), err),
    actions: [button('שמירה', save, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
}

/** בחירת ממליץ (מהרשימה) ושליחת הזמנה לקבוצת מועמדים */
function openInvitePick({ recommender = null, group = null, allRecs = [], reload }) {
  const applicants = group ? (group.applicants.filter(a => !a.invited).length ? group.applicants.filter(a => !a.invited) : group.applicants) : [];
  if (recommender && !group) { openInvite({ recommender, applicants: [], reload, needApplicants: true }); return; }
  const recs = group ? (group.recommenders.length ? group.recommenders : allRecs) : allRecs;
  openInvite({ recommender: recommender ?? recs[0], applicants, reload, recs });
}

/** חלונית הזמנה: ממליץ, בחירת תלמידים, ערוץ שליחה; מראה את הקישור והטקסט */
function openInvite({ recommender, applicants = [], recs = null, reload, needApplicants = false }) {
  const err = el('p', { class: 'field-error', role: 'alert' });
  const picked = new Set(applicants.map(a => a.id));
  const recSel = recs ? select(recs.map(r => [r.id, `${r.name}${r.yeshiva ? ` · ${r.yeshiva}` : ''}`]), { value: recommender?.id ?? recs[0]?.id }) : null;
  const channel = select([['', 'רק קישור (בלי שליחה)'], ['sms', 'SMS'], ['whatsapp', 'וואטסאפ'], ['email', 'מייל']], { value: '' });
  const listBox = el('div', { class: 'admm-invite-pick' }, applicants.map(a => el('label', { class: 'check' },
    el('input', { type: 'checkbox', checked: true, 'data-id': a.id, onchange: e => { e.target.checked ? picked.add(a.id) : picked.delete(a.id); } }), applicantName(a))));
  const out = el('div', { class: 'admm-invite-out' });

  const send = async () => {
    err.textContent = '';
    const recommenderId = recSel ? recSel.value : recommender?.id;
    const ids = applicants.length ? [...picked] : [];
    if (!recommenderId) { err.textContent = 'בוחרים ממליץ'; return; }
    if (!ids.length && !needApplicants) { err.textContent = 'בוחרים לפחות תלמיד אחד'; return; }
    if (needApplicants) { err.textContent = 'ההזמנה לממליץ נעשית ממסך "בקשת המלצות לפי ישיבה" או מכרטיס המועמד'; return; }
    try {
      const r = await api('POST', '/api/admissions/invite', { recommenderId, applicantIds: ids, send: channel.value ? { channel: channel.value } : undefined });
      out.replaceChildren(inviteResult(r));
      if (r.sent) toast(`ההזמנה נשלחה ב${channel.value === 'email' ? 'מייל' : channel.value === 'whatsapp' ? 'וואטסאפ' : 'SMS'}`);
      reload();
    } catch (error) { err.textContent = error.message; }
  };
  const d = dialog({ title: 'הזמנת ממליץ', size: 'md',
    body: el('div', { class: 'admm-invite-form' },
      recSel ? field('ממליץ', recSel) : el('p', {}, el('strong', {}, recommender?.name ?? ''), recommender?.yeshiva ? el('span', { class: 'muted small' }, ` · ${recommender.yeshiva}`) : null),
      applicants.length ? field(`תלמידים (${applicants.length})`, listBox) : el('p', { class: 'muted small' }, 'בוחרים את התלמידים ממסך "בקשת המלצות לפי ישיבה".'),
      field('שליחה', channel, { hint: 'אפשר רק ליצור קישור ולשלוח אותו בעצמך.' }), out, err),
    actions: [button('יצירת הזמנה', send, { variant: 'primary', iconName: 'send' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
}
function inviteResult(r) {
  const linkRow = el('div', { class: 'admm-link-row' }, input({ value: r.url, readonly: true, dir: 'ltr', class: 'input admm-link' }),
    button('העתק', async () => { try { await navigator.clipboard.writeText(r.url); toast('הקישור הועתק'); } catch { toast('העתק ידנית', { kind: 'error' }); } }, { size: 'sm', variant: 'secondary', iconName: 'copy' }));
  return el('div', { class: 'admm-invite-result' }, el('p', { class: 'admm-ok' }, icon('checkCircle', { size: 16 }), 'ההזמנה נוצרה. הקישור בתוקף להצגה פעם אחת:'),
    linkRow, r.sendError ? el('p', { class: 'field-error' }, r.sendError) : null,
    r.text ? el('details', { class: 'admm-invite-text' }, el('summary', {}, 'הצגת נוסח ההודעה'), el('pre', { class: 'admm-pre' }, r.text?.body ?? r.text)) : null);
}
function openInviteLink(id, reload) {
  const out = el('div', {});
  const channel = select([['', 'רק קישור'], ['sms', 'SMS'], ['whatsapp', 'וואטסאפ'], ['email', 'מייל']], { value: '' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const make = async () => {
    err.textContent = '';
    try { const r = await api('POST', '/api/admissions/invite/link', { id, send: channel.value ? { channel: channel.value } : undefined }); out.replaceChildren(inviteResult(r)); reload(); }
    catch (error) { err.textContent = error.message; }
  };
  const d = dialog({ title: 'קישור חדש להזמנה', size: 'md', body: el('div', {}, el('p', { class: 'muted small' }, 'קישור חדש מבטל את הקישור הקודם.'), field('שליחה', channel), out, err),
    actions: [button('יצירת קישור', make, { variant: 'primary', iconName: 'link' }), button('סגירה', () => d.close(), { variant: 'quiet' })] });
}

// ===== ייבוא גיליון =====
async function renderImport(host, { season, adm }) {
  let forms;
  try { forms = (await api('GET', '/api/admissions/forms')).forms.filter(f => f.version); }
  catch (error) { host.replaceChildren(el('div', { class: 'card' }, el('div', { class: 'card-body' }, emptyState('alert', 'הייבוא אינו זמין כרגע', error.message)))); return; }
  if (!host.isConnected) return;
  const stepBox = el('div', { class: 'admm-import' });
  host.replaceChildren(el('section', { class: 'card admm-sec' }, el('header', { class: 'card-head' }, el('h2', {}, 'ייבוא גיליון טפסים'),
    el('p', { class: 'muted small' }, 'מייבאים גיליון של שאלונים או המלצות שכבר מולאו (Excel או CSV, או קישור לגיליון Google). השורות נבדקות מול ההתאמה ולא נשמרות בקוד.')), el('div', { class: 'card-body' }, stepBox)));
  if (!forms.length) { stepBox.append(el('p', { class: 'muted' }, 'אין טופס שפורסם לייבא אליו. מפרסמים טופס בלשונית "טפסים", ואז מייבאים.')); return; }
  stepUpload(stepBox, { forms, season });
}

function stepUpload(box, { forms, season }) {
  const err = el('p', { class: 'field-error', role: 'alert' });
  const formSel = select(forms.map(f => [f.id, `${f.title} (${f.kind === 'applicant' ? 'שאלון' : f.kind === 'recommendation' ? 'המלצה' : 'אחר'})`]), { value: forms[0].id });
  const dateOrder = select([['dmy', 'יום/חודש/שנה'], ['mdy', 'חודש/יום/שנה (ארה״ב)']], { value: 'dmy' });
  const fileInput = el('input', { type: 'file', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', class: 'input' });
  const sheetUrl = input({ type: 'url', placeholder: 'או: קישור לגיליון Google משותף', dir: 'ltr' });
  const parse = async () => {
    err.textContent = '';
    const file = fileInput.files?.[0];
    if (!file && !sheetUrl.value.trim()) { err.textContent = 'בוחרים קובץ, או מדביקים קישור לגיליון.'; return; }
    try {
      const payload = { formId: formSel.value, dateOrder: dateOrder.value };
      if (file) { payload.name = file.name; payload.dataUrl = await fileToDataUrl(file); }
      else payload.sheetUrl = sheetUrl.value.trim();
      box.replaceChildren(skeleton(4));
      const parsed = await api('POST', '/api/admissions/import/parse', payload);
      stepMap(box, { parsed, season, dateOrder: dateOrder.value, formId: formSel.value, forms });
    } catch (error) { err.textContent = error.message; if (!box.querySelector('.field')) stepUpload(box, { forms, season }); else err.scrollIntoView?.({ block: 'nearest' }); }
  };
  box.replaceChildren(el('div', { class: 'admm-import-form' },
    field('לאיזה טופס', formSel), field('קובץ Excel או CSV', fileInput), field('קישור לגיליון', sheetUrl),
    field('סדר התאריכים בגיליון', dateOrder), el('div', { class: 'admm-import-acts' }, button('פענוח הגיליון', parse, { variant: 'primary', iconName: 'upload' })), err));
}

function stepMap(box, { parsed, season, dateOrder, formId, forms }) {
  const err = el('p', { class: 'field-error', role: 'alert' });
  const targets = parsed.targets ?? [];
  const mapping = { ...parsed.mapping };
  const options = [['', '— אל תייבא —'], ...targets.map(t => [t.key, t.label])];
  const previewBox = el('div', { class: 'admm-import-preview' });
  const stats = el('p', { class: 'muted small', role: 'status' });

  const refreshPreview = async () => {
    try {
      const r = await api('POST', '/api/admissions/import/preview', { importId: parsed.importId, mapping, dateOrder });
      stats.textContent = `${r.total} שורות · ${r.unnamed} בלי שם (לא ייובאו) · ${r.warnings} אזהרות`;
      drawPreview(r.preview);
    } catch (error) { err.textContent = error.message; }
  };
  function drawPreview(rows) {
    if (!rows?.length) { previewBox.replaceChildren(el('p', { class: 'muted' }, 'אין שורות לתצוגה.')); return; }
    previewBox.replaceChildren(el('div', { class: 'admm-preview-scroll' }, rows.map(row => el('div', { class: 'admm-preview-row' },
      el('div', { class: 'admm-preview-cells' }, (row.values ?? []).filter(v => v.raw).map(v => el('span', { class: 'admm-preview-cell' }, el('span', { class: 'admm-preview-k' }, `${v.label}: `), v.raw))),
      row.warnings?.length ? el('div', { class: 'admm-preview-warn' }, icon('alert', { size: 13 }), row.warnings.map(w => w.why || w).join(' · ')) : null))));
  }
  const header = el('div', { class: 'admm-map' }, (parsed.headers ?? []).map((h, col) => el('label', { class: 'admm-map-col' },
    el('span', { class: 'admm-map-h' }, h || `עמודה ${col + 1}`),
    select(options, { value: mapping[col] ?? '', onchange: e => { if (e.target.value) mapping[col] = e.target.value; else delete mapping[col]; refreshPreview(); } }))));

  const run = async () => {
    err.textContent = '';
    try {
      const announce = announceBox.querySelector('input').checked;
      box.replaceChildren(skeleton(4));
      const r = await api('POST', '/api/admissions/import/run', { importId: parsed.importId, mapping, dateOrder, announce });
      stepResult(box, { job: r.job, forms, season });
    } catch (error) { err.textContent = error.message; stepMap(box, { parsed, season, dateOrder, formId, forms }); err.scrollIntoView?.({ block: 'nearest' }); }
  };
  const announceBox = el('label', { class: 'check' }, el('input', { type: 'checkbox' }), 'לשלוח הודעות אוטומטיות (כמו טופס שהתקבל) על מי שייובא');
  box.replaceChildren(el('div', { class: 'admm-import-map' },
    el('p', {}, el('strong', {}, parsed.name || 'הקובץ'), el('span', { class: 'muted small' }, ` · ${parsed.total} שורות · ${parsed.form?.title ?? ''}`)),
    el('h3', { class: 'admm-import-sub' }, 'התאמת עמודות לשאלות'), header,
    el('h3', { class: 'admm-import-sub' }, 'תצוגה מקדימה'), stats, previewBox, announceBox,
    el('div', { class: 'admm-import-acts' }, button('ייבוא השורות', run, { variant: 'primary', iconName: 'check' }), button('חזרה', () => stepUpload(box, { forms, season }), { variant: 'quiet' })), err));
  drawPreview(parsed.preview);
  stats.textContent = `${parsed.total} שורות`;
}

function stepResult(box, { job, forms, season }) {
  const STATE_LABEL = { auto: 'שויכו אוטומטית', new: 'תיקים חדשים', pending: 'ממתינים להחלטה', confirmed: 'שויכו' };
  const states = Object.entries(job.states ?? {}).map(([k, n]) => el('span', { class: 'admm-stat' }, `${STATE_LABEL[k] ?? k}: ${n}`));
  const problem = (job.rows ?? []).filter(r => ['skipped', 'failed', 'duplicate'].includes(r.result) || r.warnings?.length);
  box.replaceChildren(el('div', { class: 'admm-import-result' },
    el('div', { class: 'notice notice-ok' }, icon('checkCircle', { size: 18 }), el('span', {}, `הייבוא ${job.state === 'done' ? 'הסתיים' : job.state === 'stopped' ? 'נעצר' : 'רץ'}: נוצרו ${job.created}, דולגו ${job.skipped}, כפולות ${job.duplicates}, נכשלו ${job.failed}.`)),
    states.length ? el('div', { class: 'admm-stats' }, states) : null,
    problem.length ? el('details', { class: 'admm-import-problems', open: true }, el('summary', {}, `שורות לתשומת לב (${problem.length})`),
      el('div', { class: 'admm-preview-scroll' }, problem.slice(0, 200).map(r => el('div', { class: 'admm-problem-row' },
        el('span', { class: 'admm-problem-line' }, `שורה ${r.line}`),
        el('span', { class: `admm-problem-res admm-res-${r.result}` }, { skipped: 'דולגה', failed: 'נכשלה', duplicate: 'כפולה', auto: 'שויכה', new: 'תיק חדש', pending: 'ממתינה', confirmed: 'שויכה' }[r.result] ?? r.result),
        r.why ? el('span', { class: 'muted small' }, r.why) : null,
        r.warnings?.length ? el('span', { class: 'admm-preview-warn' }, r.warnings.join(' · ')) : null)))) : null,
    el('div', { class: 'admm-import-acts' }, button('ייבוא נוסף', () => stepUpload(box, { forms, season }), { variant: 'secondary', iconName: 'upload' }),
      el('a', { class: 'btn btn-quiet', href: href('/admissions') }, el('span', { class: 'btn-label' }, 'לרשימת המועמדים')))));
}
