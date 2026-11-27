// קבלת תלמידים, חלק G: המשרד הגשמי והאיגוד. שתי לשוניות (?tab=office | union), הכל בכתובת.
//   משרד:  כרטיס החיבור (מתאם, נורת מצב, סנכרון אחרון, "סנכרן עכשיו", הגדרות לאדמין), טבלת הרשומות עם השיוך
//          והמצב אצלם מול אצלנו, ורשימות החריגים (התקבל אצלנו ולא סומן אצלם — עם כפתור הסימון; מסומן אצלם Accepted
//          ואצלנו עוד לא הוחלט; נרשמו במשרד ולא מילאו שאלון; התקבלו אצלנו ועוד לא נרשמו במשרד).
//   איגוד: הרשימה, מה חדש מאז הדיווח האחרון, ייצוא, "סמן שדווח".
import { el, api, icon, button, dialog, toast, input, select, textarea, field, emptyState, errorState, skeleton, confirmDialog,
  hebrewDate, hebrewDateTime, phoneLink, fitViewport, fileToDataUrl, fileSize } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { setParams, param, go } from '../nav.mjs';
import { TRACKS, trackLabel, decisionLabel, applicantName } from '../adm-shared.mjs';
import { applicantPhoto, applicantHref, stageChip } from '../adm-ui.mjs';

const TABS = [['office', 'המשרד הגשמי'], ['union', 'איגוד תלמידי הקבוצה']];
const HEALTH = {
  ok: { cls: 'ok', label: 'מחובר ותקין' },
  warn: { cls: 'warn', label: 'תקלה בסנכרון האחרון' },
  down: { cls: 'down', label: 'החיבור נכשל' },
  signin: { cls: 'warn', label: 'נדרשת כניסה מחדש בשרת הגשר' },
  new: { cls: 'new', label: 'הוגדר, עוד לא סונכרן' },
  off: { cls: 'off', label: 'לא מחובר' },
};
const LINK_LABELS = { auto: 'שויך אוטומטית', confirmed: 'שיוך מאושר', manual: 'שויך ידנית', pending: 'ממתין לאישור התאמה', unmatched: 'לא שויך' };
const STATE_TONES = { accepted: 'ok', applied: 'open', waitlisted: 'warn', hold: 'warn', pending: 'warn', rejected: 'out', backedout: 'out', unknown: 'open' };
const UNION_STATUS = {
  new: { label: 'חדש, עוד לא דווח', tone: 'new' },
  'approved-since': { label: 'אושר לשיבוץ מאז הדיווח', tone: 'new' },
  'unapproved-since': { label: 'האישור בוטל מאז הדיווח', tone: 'warn' },
  reported: { label: 'דווח', tone: 'done' },
};

const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(c => c != null && c !== false && c !== ''));
const dayIso = v => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(v));
const fmtDay = v => (v ? hebrewDate(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : dayIso(v)) : '');
const fmtWhen = v => (v ? hebrewDateTime(v) : '');

let S = null;

export async function render(host, { params, adm }) {
  S?.abort?.abort();
  S = { host, adm, abort: new AbortController(), parts: {} };
  buildFrame();
  await drawTab();
}

/** אותה כתובת עם פרמטרים אחרים (לשונית, סינון, אחורה/קדימה): מעדכן במקום */
export async function update({ adm }) {
  if (!S || !S.host.isConnected) return false;
  S.adm = adm;
  syncTabs();
  await drawTab();
  return true;
}

const tabNow = () => (TABS.some(([k]) => k === param('tab')) ? param('tab') : 'office');

function buildFrame() {
  const P = S.parts;
  P.tabbar = el('div', { class: 'tabs adm-office-tabs', role: 'tablist', 'aria-label': 'המשרד והאיגוד' },
    TABS.map(([key, label]) => el('button', { type: 'button', role: 'tab', class: 'tab', 'data-tab': key,
      onclick: () => selectTab(key) }, label)));
  P.tabbar.addEventListener('keydown', e => {
    const btns = [...P.tabbar.querySelectorAll('[role=tab]')];
    const i = btns.indexOf(document.activeElement);
    if (i < 0 || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    btns[(i + (e.key === 'ArrowLeft' ? 1 : -1) + btns.length) % btns.length].focus();
  });
  P.body = el('div', { class: 'adm-office-body' }, skeleton(6));
  S.host.replaceChildren(el('div', { class: 'adm-office' }, P.tabbar, P.body));
  syncTabs();
}
function syncTabs() {
  const now = tabNow();
  for (const b of S.parts.tabbar.children) {
    const on = b.dataset.tab === now;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
}
function selectTab(key) {
  if (tabNow() === key) return;
  setParams({ tab: key === 'office' ? null : key, filter: null }, { push: true });
  syncTabs();
  drawTab();
}

async function drawTab() {
  syncTabs();
  return tabNow() === 'union' ? drawUnion() : drawOffice();
}

// ===== לשונית המשרד =====
async function drawOffice() {
  const body = S.parts.body;
  const mine = S;
  body.setAttribute('aria-busy', 'true');
  let status, records;
  try {
    const qs = seasonQs();
    [status, records] = await Promise.all([
      api('GET', `/api/admissions/office/status${qs}`),
      api('GET', `/api/admissions/office/records${qs}`),
    ]);
  } catch (error) {
    if (S !== mine || !body.isConnected) return;
    body.removeAttribute('aria-busy');
    put(body, errorState(error, () => drawOffice()));
    return;
  }
  if (S !== mine || !body.isConnected) return;
  S.status = status; S.records = records;
  body.removeAttribute('aria-busy');

  const rows = records.rows;
  const acceptPending = rows.filter(r => r.flags.acceptPending && r.applicant);
  const ahead = rows.filter(r => r.flags.ahead);
  const noQuest = rows.filter(r => r.flags.noQuestionnaire && r.applicant);
  const notRegistered = records.notRegistered ?? [];

  put(body,
    connectionCard(status),
    seasonBar(status),
    acceptPending.length ? acceptPendingSection(acceptPending) : null,
    ahead.length ? aheadSection(ahead) : null,
    noQuest.length ? noQuestionnaireSection(noQuest) : null,
    notRegistered.length ? notRegisteredSection(notRegistered) : null,
    liveCard('office'),
    recordsCard(records));
}

const seasonQs = () => (param('season') ? `?season=${encodeURIComponent(param('season'))}` : '');

function seasonBar(status) {
  const seasons = status.seasons ?? [];
  if (seasons.length <= 1) return null;
  const cur = param('season') || status.season;
  const sel = select(seasons.map(s => [s.id, s.title]), { value: cur, 'aria-label': 'מחזור', class: 'input adm-compact' });
  sel.addEventListener('change', () => { setParams({ season: sel.value === (S.adm.settings?.season ?? status.season) ? null : sel.value }); drawTab(); });
  return el('div', { class: 'toolbar admg-season' }, field('מחזור', sel));
}

function connectionCard(status) {
  const h = HEALTH[status.health] ?? HEALTH.off;
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const info = el('div', { class: 'admg-conn-info' });
  const drawInfo = (extra = null) => {
    const r = status.report;
    put(info,
      el('p', { class: 'admg-conn-line' },
        el('span', { class: 'muted' }, 'סוג חיבור: '),
        el('strong', {}, status.adapterLabel),
        status.adapter === 'endpoint' ? el('span', { class: 'muted' }, ` · ${status.behindLabel}`) : null),
      el('p', { class: 'admg-conn-line admg-health' },
        el('span', { class: `admg-dot admg-dot-${h.cls}`, 'aria-hidden': 'true' }),
        el('span', {}, h.label)),
      status.adapter === 'endpoint' && status.configured ? el('p', { class: 'admg-conn-line muted' },
        'כתובת: ', status.configured.url ? el('span', {}, 'מוגדר', status.configured.urlHost ? el('span', { class: 'ltr admg-host' }, ` (${status.configured.urlHost})`) : null) : el('em', {}, 'לא הוגדר'),
        ' · מפתח: ', status.configured.key ? 'מוגדר' : el('em', {}, 'לא הוגדר')) : null,
      status.adapter === 'file' && status.sheetUrl ? el('p', { class: 'admg-conn-line muted' }, 'גיליון־מראה מוגדר') : null,
      el('p', { class: 'admg-conn-line muted' },
        'סנכרון אחרון: ', status.lastOkAt ? el('time', { datetime: status.lastOkAt }, fmtWhen(status.lastOkAt)) : el('em', {}, 'עוד לא סונכרן'),
        r ? el('span', {}, ` · חדשות ${r.new}, עודכנו ${r.changed}, ללא שינוי ${r.unchanged}${r.dropped ? `, ${r.dropped} שדות רגישים נזרקו` : ''}`) : null,
        r?.byName ? el('span', {}, ` · ${r.byName}`) : null),
      status.auto ? el('p', { class: 'admg-conn-line muted' }, `סנכרון אוטומטי כל ${status.everyHours} שעות.`) : null,
      status.lastError ? el('p', { class: 'admg-conn-err' }, icon('alert', { size: 15 }), el('span', {}, status.lastError.message, status.lastError.theirs ? ` (הודעת המשרד: ${status.lastError.theirs})` : '')) : null,
      extra);
  };
  drawInfo();

  const canSync = status.adapter !== 'none' && !(status.adapter === 'file' && !status.sheetUrl);
  const sync = button('סנכרן עכשיו', async () => {
    err.hidden = true;
    try {
      const r = await api('POST', '/api/admissions/office/sync', {});
      toast(`הסנכרון הסתיים: ${r.report.new} חדשות, ${r.report.changed} עודכנו${r.report.dropped ? `, ${r.report.dropped} שדות רגישים נזרקו` : ''}`);
      await drawOffice();
    } catch (error) { err.hidden = false; err.textContent = error.message; }
  }, { variant: 'primary', iconName: 'refresh' });

  const test = button('בדיקת חיבור', async () => {
    err.hidden = true;
    try {
      const r = await api('POST', '/api/admissions/office/test', {});
      if (r.ok) { drawInfo(el('p', { class: 'admg-conn-ok' }, icon('checkCircle', { size: 15 }), el('span', {}, `החיבור תקין${r.info?.service ? ` · ${r.info.service}` : ''}${r.info?.years?.length ? ` · שנים: ${r.info.years.join(', ')}` : ''}`))); toast('החיבור תקין'); }
      else { drawInfo(el('p', { class: 'admg-conn-err' }, icon('alert', { size: 15 }), el('span', {}, r.error, r.theirs ? ` (${r.theirs})` : ''))); }
    } catch (error) { err.hidden = false; err.textContent = error.message; }
  }, { iconName: 'link', variant: 'quiet' });

  const upload = status.adapter === 'file' || status.canEditSecret
    ? button('העלאת קובץ ייצוא / גיליון', () => openUpload({ status, onDone: () => drawOffice() }), { iconName: 'upload', variant: 'quiet' }) : null;
  const settings = button('הגדרות החיבור', () => openSettings({ status, onDone: () => drawOffice() }), { iconName: 'sliders', variant: 'quiet' });

  const actions = el('div', { class: 'admg-conn-acts toolbar' },
    canSync ? sync : null, test, upload, settings);
  return el('section', { class: 'card admg-conn' },
    el('header', { class: 'card-head' }, el('h2', {}, 'החיבור למשרד הגשמי')),
    el('div', { class: 'card-body' }, info, actions, err));
}

// ===== רשימות החריגים =====
function miniRow(r, extra) {
  const a = r.applicant;
  const main = a
    ? el('a', { class: 'admg-mini-main', href: applicantHref(a) }, applicantPhoto(a, { size: 32 }),
      el('span', { class: 'admg-mini-text' }, el('strong', {}, a.name), el('span', { class: 'muted' }, [a.no ? `מס׳ ${a.no}` : null, a.yeshiva].filter(Boolean).join(' · '))))
    : el('span', { class: 'admg-mini-main' }, el('span', { class: 'admg-mini-text' }, el('strong', {}, r.name || r.nameEn || '(בלי שם)'),
      el('span', { class: 'muted' }, [r.yeshiva, `מס׳ משרד ${r.officeId}`].filter(Boolean).join(' · '))));
  return el('li', { class: 'admg-mini' }, main, extra);
}

function acceptPendingSection(rows) {
  const list = rows.map(r => ({ id: r.applicant.id, name: r.applicant.name }));
  const canAccept = !!S.status?.canAccept || S.status?.acceptManual;
  const head = el('div', { class: 'card-actions' },
    canAccept ? button(`סמן את כולם (${rows.length})`, () => openOfficeAccept(list, { adm: S.adm, onDone: () => drawOffice() }), { variant: 'primary', iconName: 'checkCircle', size: 'sm' }) : null);
  const items = rows.map(r => miniRow(r, el('span', { class: 'admg-mini-side' },
    stateBadge(r),
    canAccept ? button('סמן Accepted', () => openOfficeAccept([{ id: r.applicant.id, name: r.applicant.name }], { adm: S.adm, onDone: () => drawOffice() }), { size: 'sm' }) : null)));
  return section('התקבלו אצלנו ועוד לא סומנו Accepted במשרד', 'alert', 'warn',
    'התלמידים האלה התקבלו אצלנו, ובמשרד הם עדיין לא מסומנים Accepted. הסימון נעשה בלחיצה מפורשת, עם אישור.',
    el('ul', { class: 'admg-mini-list' }, items), head);
}

function aheadSection(rows) {
  const items = rows.map(r => miniRow(r, el('span', { class: 'admg-mini-side' }, stateBadge(r),
    r.applicant ? el('span', { class: 'muted small' }, r.applicant.decision ? decisionLabel(r.applicant.decision) : 'עוד לא הוחלט')
      : el('a', { class: 'link-btn', href: '/admissions/match' }, 'למסך ההתאמות'))));
  return section('מסומנים אצלם Accepted ואצלנו עוד לא הוחלט', 'alert', 'warn',
    'במשרד הם כבר מסומנים Accepted, אבל אצלנו עוד לא התקבלה החלטה. כדאי לבדוק ולהחליט.',
    el('ul', { class: 'admg-mini-list' }, items));
}

function noQuestionnaireSection(rows) {
  const ids = rows.map(r => r.applicant.id);
  const head = S.adm.can.manage ? el('div', { class: 'card-actions' },
    button(`הודעה לכולם (${rows.length})`, () => bulkMessage(ids), { variant: 'secondary', iconName: 'send', size: 'sm' })) : null;
  const items = rows.map(r => miniRow(r, el('span', { class: 'admg-mini-side' },
    S.adm.can.manage ? button('הודעה', () => bulkMessage([r.applicant.id]), { size: 'sm', variant: 'quiet', iconName: 'send' }) : null)));
  return section('נרשמו במשרד ולא מילאו שאלון', 'file', 'open',
    'נרשמו במשרד הגשמי, ואצלנו אין להם עדיין שאלון. אפשר לשלוח להם בקשה למלא את הטופס.',
    el('ul', { class: 'admg-mini-list' }, items), head);
}

function notRegisteredSection(list) {
  const items = list.map(a => el('li', { class: 'admg-mini' },
    el('a', { class: 'admg-mini-main', href: applicantHref(a) }, applicantPhoto(a, { size: 32 }),
      el('span', { class: 'admg-mini-text' }, el('strong', {}, a.name), el('span', { class: 'muted' }, [a.no ? `מס׳ ${a.no}` : null, a.yeshiva].filter(Boolean).join(' · ')))),
    el('span', { class: 'admg-mini-side' }, el('span', { class: 'muted small' }, a.decision ? decisionLabel(a.decision) : ''))));
  return section('התקבלו אצלנו ועדיין לא נרשמו במשרד', 'clock', 'open',
    'התקבלו אצלנו ומסלולם המשרד הגשמי, אבל עדיין לא נמצא להם רישום שם. כדאי להזכיר להם להירשם.',
    el('ul', { class: 'admg-mini-list' }, items));
}

function section(title, iconName, tone, hint, body, headExtra = null) {
  return el('section', { class: `card admg-section admg-tone-${tone}` },
    el('header', { class: 'card-head' }, el('h2', {}, icon(iconName, { size: 18 }), el('span', {}, title)), headExtra),
    el('div', { class: 'card-body' }, hint ? el('p', { class: 'muted small admg-section-hint' }, hint) : null, body));
}

// ===== טבלת הרשומות =====
const stateBadge = r => el('span', { class: `adm-chip admg-state admg-state-${STATE_TONES[r.state] ?? 'open'}`, title: r.statusNote || null },
  r.stateLabel, r.stateDate ? el('span', { class: 'muted' }, ` · ${fmtDay(r.stateDate)}`) : null);
const linkBadge = r => {
  if (r.applicant) return el('a', { class: 'admg-link admg-link-on', href: applicantHref(r.applicant) }, icon('link', { size: 13 }), LINK_LABELS[r.linkState] ?? 'שויך');
  const toMatch = r.linkState === 'pending' || r.linkState === 'unmatched';
  return toMatch ? el('a', { class: 'admg-link admg-link-off', href: '/admissions/match' }, icon('link', { size: 13 }), LINK_LABELS[r.linkState] ?? 'לא שויך')
    : el('span', { class: 'admg-link admg-link-off' }, LINK_LABELS[r.linkState] ?? 'לא שויך');
};

function recordsCard(records) {
  const rows = records.rows;
  const c = records.counts;
  const counts = el('div', { class: 'admg-counts' },
    countChip('רשומות', c.records),
    countChip('שויכו', c.linked),
    countChip('לא שויכו', c.unlinked, c.unlinked ? 'warn' : null),
    countChip('Accepted אצלם', c.acceptedThere),
    countChip('ממתינים לסימון', c.acceptPending, c.acceptPending ? 'warn' : null));
  if (!rows.length) {
    return el('section', { class: 'card admg-records' },
      el('header', { class: 'card-head' }, el('h2', {}, 'הרשומות במשרד')),
      el('div', { class: 'card-body' }, counts,
        emptyState('inbox', 'אין עדיין רשומות מהמשרד', S.status?.adapter === 'none' ? 'צריך לבחור סוג חיבור בהגדרות, ואז לסנכרן.' : 'אפשר ללחוץ "סנכרן עכשיו" כדי לקרוא את הרשומות מהמשרד.')));
  }
  const body = el('tbody', {}, rows.map(r => el('tr', {},
    el('th', { scope: 'row', class: 'admg-rec-name' },
      el('span', { class: 'admg-rec-he' }, r.name || '—'),
      r.nameEn ? el('span', { class: 'ltr muted small' }, r.nameEn) : null),
    el('td', { class: 'ltr' }, r.officeId || ''),
    el('td', {}, r.birthDate ? fmtDay(r.birthDate) : ''),
    el('td', {}, stateBadge(r)),
    el('td', {}, linkBadge(r)),
    el('td', {}, r.applicant ? el('span', { class: 'admg-ours' }, r.applicant.stage ? stageChip(r.applicant.stage) : null,
      r.applicant.decision ? el('span', { class: 'muted small' }, decisionLabel(r.applicant.decision)) : null) : el('span', { class: 'muted' }, '—')))));
  const table = el('table', { class: 'data admg-rec-table' },
    el('thead', {}, el('tr', {}, ['שם', 'מס׳ משרד', 'תאריך לידה', 'המצב אצלם', 'שיוך', 'המצב אצלנו'].map(h => el('th', { scope: 'col' }, h)))), body);
  const wrap = el('div', { class: 'table-wrap admg-rec-wrap' }, table);
  const sec = el('section', { class: 'card admg-records' },
    el('header', { class: 'card-head' }, el('h2', {}, 'הרשומות במשרד'), el('span', { class: 'muted small' }, `${rows.length} רשומות`)),
    el('div', { class: 'card-body' }, counts, wrap));
  queueMicrotask(() => { if (wrap.isConnected) fitViewport(wrap, { min: 240 })(); });
  return sec;
}
const countChip = (label, n, tone) => el('span', { class: `admg-count${tone ? ` admg-count-${tone}` : ''}` }, el('strong', {}, String(n ?? 0)), el('span', {}, label));

// ===== חלונית הסימון Accepted (רגישה) =====
/**
 * אישור מפורש לסימון Accepted במשרד הגשמי, על תלמידים בשמם. לא מפעיל שום דבר לבד.
 * @param {{ id: string, name: string }[]} list · onDone(): אחרי שמשהו סומן
 */
export function openOfficeAccept(list, { adm, onDone } = {}) {
  const people = (list ?? []).filter(x => x?.id);
  if (!people.length) return null;
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const results = el('div', { class: 'admg-accept-results' });
  const note = textarea({ rows: 2, maxlength: 300, placeholder: 'הערה לרישום (רשות)', 'aria-label': 'הערה' });
  const warn = el('div', { class: 'notice admg-accept-warn' }, icon('alert', { size: 18 }),
    el('div', {},
      el('p', {}, 'המשרד ירשום את הקבלה של התלמידים האלה.'),
      el('p', {}, el('strong', {}, 'הפעולה אינה הפיכה מכאן.')),
      el('p', {}, 'מייל הקבלה של המשרד לא יישלח — את שליחת המייל המנהל מבטל תמיד בפורטל של המשרד.')));
  const names = el('ul', { class: 'admg-accept-names' }, people.map(p => el('li', {}, p.name)));
  const confirmBtn = button(`סמן Accepted במשרד (${people.length})`, async () => {
    err.hidden = true;
    try {
      const r = await api('POST', '/api/admissions/office/accept', { ids: people.map(p => p.id), note: note.value.trim() || undefined, confirm: true });
      showResults(r);
      if (r.done && !r.failed) { toast(r.manual ? 'סומן אצלם ידנית' : `${r.done} סומנו Accepted במשרד`); d.close(); onDone?.(); }
      else if (r.done) { toast(`${r.done} סומנו, ${r.failed} לא`, { kind: 'error' }); onDone?.(); }
    } catch (error) { err.hidden = false; err.textContent = error.message; }
  }, { variant: 'danger', iconName: 'checkCircle' });
  function showResults(r) {
    if (!r?.results?.length) return;
    put(results, el('ul', { class: 'admg-accept-out plain-list' }, r.results.map(x => el('li', { class: x.ok ? 'admg-out-ok' : 'admg-out-bad' },
      icon(x.ok ? 'checkCircle' : 'alert', { size: 16 }), el('span', {}, `${x.name ?? x.id}: `, x.ok ? (x.manual ? 'נרשם שסומן אצלם ידנית' : 'סומן Accepted במשרד') : (x.error ?? 'לא סומן'))))));
    // מי שכבר סומן — אין טעם לנסות שוב; מסתירים את כפתור הסימון כשהכל כבר טופל
    if (!r.results.some(x => !x.ok)) confirmBtn.hidden = true;
  }
  const d = dialog({ title: 'סימון Accepted במשרד הגשמי', size: 'md',
    body: el('div', { class: 'admg-accept' },
      el('p', {}, 'התלמידים הבאים יסומנו כ־Accepted במשרד הגשמי:'), names, warn,
      field('הערה לרישום', note, { hint: 'נשמרת ביומן אצלנו, ואם המשרד תומך — נשלחת גם אליו.' }), results, err),
    actions: [confirmBtn, button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== הודעה דרך חלק התכתובת (F) =====
async function bulkMessage(ids) {
  try {
    const m = await import('./adm-messages.mjs');
    if (typeof m.openBulkMessage !== 'function') throw new Error('missing');
    await m.openBulkMessage(ids, { adm: S.adm, onDone: () => drawOffice() });
  } catch (error) {
    if (error.message !== 'missing') console.error(error);
    go('/admissions/messages', { send: ids.slice(0, 200) });
  }
}

// ===== הגדרות החיבור =====
function openSettings({ status, onDone }) {
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const testOut = el('p', { class: 'admg-test-out', hidden: true });
  let adapter = status.adapter;
  const adapterSel = select((status.adapters ?? []).map(a => [a.key, a.label]), { value: adapter, 'aria-label': 'סוג החיבור' });
  const behindSel = select((status.behinds ?? []).map(b => [b.key, b.label]), { value: status.behind, 'aria-label': 'מה עומד מאחורי הכתובת' });
  const urlInput = input({ type: 'url', dir: 'ltr', autocomplete: 'off', placeholder: status.configured?.url ? 'מוגדר — הקלד כדי להחליף' : 'https://…', 'aria-label': 'כתובת נקודת הגישה' });
  const keyInput = input({ type: 'password', dir: 'ltr', autocomplete: 'new-password', placeholder: status.configured?.key ? 'מוגדר — הקלד כדי להחליף' : 'המפתח הסודי', 'aria-label': 'המפתח' });
  const yearInput = input({ type: 'text', inputmode: 'numeric', dir: 'ltr', value: status.yearSet ? status.year : '', placeholder: 'אוטומטי לפי המחזור', 'aria-label': 'שנת הלימודים במשרד' });
  const dateSel = select([['mdy', 'חודש/יום/שנה (ארה״ב)'], ['dmy', 'יום/חודש/שנה']], { value: status.dateOrder, 'aria-label': 'סדר התאריך' });
  const sheetInput = input({ type: 'url', dir: 'ltr', autocomplete: 'off', value: status.sheetUrl ?? '', placeholder: 'https://docs.google.com/spreadsheets/d/…', 'aria-label': 'קישור לגיליון־מראה' });

  const canSecret = !!status.canEditSecret;
  const endpointFields = el('div', { class: 'admg-fields' });
  const fileFields = el('div', { class: 'admg-fields' });
  const draw = () => {
    endpointFields.hidden = adapter !== 'endpoint';
    fileFields.hidden = adapter !== 'file';
    put(endpointFields,
      field('מה עומד מאחורי הכתובת', behindSel),
      canSecret ? field('כתובת נקודת הגישה', urlInput, { hint: 'https בלבד. המפתח לא נכנס לכתובת.' }) : el('p', { class: 'muted small' }, `כתובת: ${status.configured?.url ? 'מוגדר' : 'לא הוגדר'}. רק אדמין יכול לשנות אותה.`),
      canSecret ? field('המפתח הסודי', keyInput, { hint: 'נשמר מוצפן, ולא מוצג לעולם.' }) : el('p', { class: 'muted small' }, `מפתח: ${status.configured?.key ? 'מוגדר' : 'לא הוגדר'}.`));
    put(fileFields,
      field('קישור לגיליון־מראה (רשות)', sheetInput, { hint: 'גיליון Google ששותף עם חשבון המערכת. אפשר גם להעלות קובץ ייצוא בכפתור נפרד.' }));
  };
  adapterSel.addEventListener('change', () => { adapter = adapterSel.value; draw(); });
  draw();

  const save = async () => {
    err.hidden = true;
    const body = { adapter, year: yearInput.value.trim(), dateOrder: dateSel.value };
    if (adapter === 'endpoint') { body.behind = behindSel.value; if (canSecret) { if (urlInput.value.trim()) body.url = urlInput.value.trim(); if (keyInput.value) body.key = keyInput.value; } }
    if (adapter === 'file') body.sheetUrl = sheetInput.value.trim();
    try { await api('POST', '/api/admissions/office/settings', body); toast('ההגדרות נשמרו'); d.close(); onDone?.(); }
    catch (error) { err.hidden = false; err.textContent = error.message; }
  };
  const test = async () => {
    err.hidden = true; testOut.hidden = false; testOut.className = 'admg-test-out'; testOut.textContent = 'בודק…';
    // שומרים קודם, כדי שהבדיקה תשתמש בהגדרות החדשות
    try {
      const body = { adapter, year: yearInput.value.trim(), dateOrder: dateSel.value };
      if (adapter === 'endpoint') { body.behind = behindSel.value; if (canSecret) { if (urlInput.value.trim()) body.url = urlInput.value.trim(); if (keyInput.value) body.key = keyInput.value; } }
      if (adapter === 'file') body.sheetUrl = sheetInput.value.trim();
      await api('POST', '/api/admissions/office/settings', body);
      urlInput.value = ''; keyInput.value = '';
      const r = await api('POST', '/api/admissions/office/test', {});
      testOut.className = `admg-test-out ${r.ok ? 'admg-ok' : 'admg-bad'}`;
      testOut.textContent = r.ok ? `החיבור תקין${r.info?.service ? ` · ${r.info.service}` : ''}` : (r.error + (r.theirs ? ` (${r.theirs})` : ''));
    } catch (error) { testOut.className = 'admg-test-out admg-bad'; testOut.textContent = error.message; }
  };
  const d = dialog({ title: 'הגדרות החיבור למשרד', size: 'md',
    body: el('div', { class: 'adm-form admg-settings' },
      field('סוג החיבור', adapterSel),
      endpointFields, fileFields,
      el('div', { class: 'form-grid' }, field('שנת הלימודים במשרד', yearInput, { hint: 'שמונה ספרות, למשל 20272028. ריק = אוטומטי.' }), field('סדר התאריך בקבצים', dateSel)),
      testOut, err),
    actions: [button('שמירה', save, { variant: 'primary', iconName: 'check' }), button('בדיקת חיבור', test, { variant: 'secondary', iconName: 'link' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== העלאת קובץ ייצוא / גיליון =====
function openUpload({ status, onDone }) {
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const stage = el('div', { class: 'admg-upload-stage' });
  let file = null, sheetUrl = '', preview = null;
  const fileInput = el('input', { type: 'file', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', hidden: true, tabindex: '-1' });
  const chosen = el('span', { class: 'muted small' }, 'לא נבחר קובץ');
  fileInput.addEventListener('change', () => { file = fileInput.files[0] ?? null; chosen.textContent = file ? `${file.name} (${fileSize(file.size)})` : 'לא נבחר קובץ'; });
  const sheetBox = input({ type: 'url', dir: 'ltr', value: status.sheetUrl ?? '', placeholder: 'https://docs.google.com/spreadsheets/d/…', 'aria-label': 'קישור לגיליון־מראה' });
  const dateSel = select([['mdy', 'חודש/יום/שנה (ארה״ב)'], ['dmy', 'יום/חודש/שנה']], { value: status.dateOrder });

  const pick = async () => {
    err.hidden = true;
    const body = { dateOrder: dateSel.value };
    if (sheetBox.value.trim()) { body.sheetUrl = sheetBox.value.trim(); sheetUrl = body.sheetUrl; }
    else if (file) { body.dataUrl = await fileToDataUrl(file); body.filename = file.name; sheetUrl = ''; }
    else { err.hidden = false; err.textContent = 'צריך לבחור קובץ או להדביק קישור לגיליון'; return; }
    try { preview = await api('POST', '/api/admissions/office/upload', body); drawPreview(); }
    catch (error) { err.hidden = false; err.textContent = error.message; }
  };

  const fieldOptions = () => [['', '— לא לייבא —'], ...(preview.fields ?? []).map(f => [f.key, f.label])];
  const mapping = {};
  function drawPreview() {
    for (const c of preview.columns ?? []) if (!c.sensitive) mapping[c.header] = c.field ?? '';
    const mapRows = (preview.columns ?? []).map(c => {
      if (c.sensitive) return el('tr', { class: 'admg-map-deny' }, el('th', { scope: 'row' }, c.header), el('td', { colspan: 2 }, el('span', { class: 'muted' }, 'שדה רגיש — נזרק אוטומטית')));
      const sel = select(fieldOptions(), { value: c.field ?? '', 'aria-label': `העמודה ${c.header}` });
      sel.addEventListener('change', () => { mapping[c.header] = sel.value; });
      return el('tr', {}, el('th', { scope: 'row' }, c.header), el('td', {}, sel), el('td', { class: 'muted small' }, (c.sample ?? '') || ''));
    });
    const sample = (preview.sample ?? []).map(s => el('li', {}, el('strong', {}, s.name || s.nameEn || '(בלי שם)'),
      el('span', { class: 'muted small' }, [s.nameEn, s.birthDate, s.phone, s.yeshiva, s.state].filter(Boolean).join(' · '))));
    put(stage,
      el('p', { class: 'muted small' }, `${preview.title ?? 'קובץ'}: ${preview.total} שורות, מתוכן ${preview.readable} ייקלטו.`,
        preview.dropped ? ` ${preview.dropped} שדות רגישים נזרקו.` : '', preview.noId ? ' אין עמודת מזהה — ייווצר מזהה יציב מהשם ותאריך הלידה.' : ''),
      preview.droppedFields?.length ? el('p', { class: 'muted small' }, `שדות שנזרקו: ${preview.droppedFields.join(', ')}`) : null,
      el('div', { class: 'table-wrap' }, el('table', { class: 'data admg-map-table' },
        el('thead', {}, el('tr', {}, ['עמודה בקובץ', 'יובא לשדה', 'דוגמה'].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, mapRows))),
      sample.length ? el('details', { class: 'admg-upload-sample' }, el('summary', {}, 'תצוגה מקדימה של רשומות'), el('ul', { class: 'plain-list' }, sample)) : null,
      preview.problems?.length ? el('p', { class: 'muted small' }, `בעיות: ${preview.problems.map(p => `שורה ${p.row}: ${p.message}`).join(' · ')}`) : null);
    commitBtn.hidden = false;
  }
  const commitBtn = button('קליטה', async () => {
    err.hidden = true;
    const body = { dateOrder: dateSel.value, mapping, commit: true };
    if (sheetUrl) body.sheetUrl = sheetUrl;
    else if (file) { body.dataUrl = await fileToDataUrl(file); body.filename = file.name; }
    try {
      const r = await api('POST', '/api/admissions/office/upload', body);
      toast(`נקלטו: ${r.report.new} חדשות, ${r.report.changed} עודכנו${r.report.dropped ? `, ${r.report.dropped} שדות רגישים נזרקו` : ''}`);
      d.close(); onDone?.();
    } catch (error) { err.hidden = false; err.textContent = error.message; }
  }, { variant: 'primary', iconName: 'check' });
  commitBtn.hidden = true;

  const d = dialog({ title: 'העלאת רשומות מהמשרד', size: 'lg',
    body: el('div', { class: 'adm-form admg-upload' },
      el('p', { class: 'muted small' }, 'מעלים קובץ ייצוא (Excel או CSV) מהפורטל של המשרד, או מדביקים קישור לגיליון־מראה ששותף עם חשבון המערכת. שדות רגישים (מספר סושיאל, דרכון, תשלום) נזרקים אוטומטית.'),
      el('div', { class: 'form-grid' },
        field('קובץ ייצוא', el('span', { class: 'admg-pick' }, button('בחירת קובץ', () => fileInput.click(), { iconName: 'upload', variant: 'secondary' }), fileInput, chosen)),
        field('או קישור לגיליון־מראה', sheetBox),
        field('סדר התאריך', dateSel)),
      el('div', { class: 'toolbar' }, button('תצוגה מקדימה והתאמה', pick, { variant: 'secondary', iconName: 'search' })),
      stage, err),
    actions: [commitBtn, button('סגירה', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== לשונית האיגוד =====
async function drawUnion() {
  const body = S.parts.body;
  const mine = S;
  body.setAttribute('aria-busy', 'true');
  const filter = ['new', 'all', 'approved'].includes(param('filter')) ? param('filter') : 'new';
  let data;
  try { data = await api('GET', `/api/admissions/union/list?filter=${filter}${param('season') ? `&season=${encodeURIComponent(param('season'))}` : ''}`); }
  catch (error) { if (S !== mine || !body.isConnected) return; body.removeAttribute('aria-busy'); put(body, errorState(error, () => drawUnion())); return; }
  if (S !== mine || !body.isConnected) return;
  S.union = data; S.unionSel = new Set();
  body.removeAttribute('aria-busy');

  const c = data.counts;
  const seg = el('div', { class: 'segmented admg-union-filter', role: 'group', 'aria-label': 'סינון' },
    [['new', `חדשים (${c.new})`], ['all', `הכל (${c.all})`], ['approved', `מאושרים לשיבוץ (${c.approved})`]].map(([k, label]) =>
      el('button', { type: 'button', 'aria-pressed': String(k === filter), onclick: () => { setParams({ filter: k === 'new' ? null : k }); drawUnion(); } }, label)));

  const last = data.lastReport;
  const reportLine = el('p', { class: 'muted small' }, last
    ? `הדיווח האחרון: ${fmtWhen(last.at)}${last.byName ? ` · ${last.byName}` : ''} · ${last.count} תלמידים`
    : 'עדיין לא נשלח דיווח לאיגוד.');

  const tools = el('div', { class: 'toolbar admg-union-tools' },
    S.adm.can.manage && c.new ? button(`סמן את כל החדשים כדווחו (${c.new})`, () => reportUnion(data.rows.filter(r => r.status !== 'reported').map(r => r.id)), { variant: 'primary', iconName: 'megaphone' }) : null,
    button('ייצוא', () => exportUnion(data.rows), { variant: 'quiet', iconName: 'download' }),
    button('העתק נוסח הודעה', () => copyUnionText(data.rows), { variant: 'quiet', iconName: 'send' }));

  const content = el('div', { class: 'admg-union-content' });
  put(body,
    el('section', { class: 'card admg-union' },
      el('header', { class: 'card-head' }, el('h2', {}, 'איגוד תלמידי הקבוצה'), reportLine),
      el('div', { class: 'card-body' }, seg, tools, content)),
    liveCard('union'),
    data.removed?.length ? removedCard(data.removed) : null);
  drawUnionList(content);
}

function drawUnionList(content) {
  const data = S.union;
  const rows = data.rows;
  if (!rows.length) { put(content, emptyState('inbox', 'אין תלמידים בתצוגה הזו', 'אין כרגע תלמידים במסלול האיגוד שמתאימים לסינון.')); return; }
  const manage = !!S.adm.can.manage;
  const selBar = el('div', { class: 'selection-bar admg-union-sel' });
  const drawSel = () => {
    const n = S.unionSel.size;
    put(selBar, el('span', { class: 'selection-count', 'aria-live': 'polite' }, n ? `נבחרו ${n}` : `${rows.length} ברשימה`),
      rows.length ? button('בחר הכל', () => toggleAll(true), { variant: 'quiet', size: 'sm' }) : null,
      n ? button('נקה', () => toggleAll(false), { variant: 'quiet', size: 'sm' }) : null,
      n && manage ? button(`סמן שדווח (${n})`, () => reportUnion([...S.unionSel]), { variant: 'primary', size: 'sm', iconName: 'megaphone' }) : null);
  };
  const toggleAll = on => { S.unionSel = new Set(on ? rows.map(r => r.id) : []); for (const box of content.querySelectorAll('.admg-union-check')) box.checked = on; drawSel(); };
  const rowCheck = r => el('input', { type: 'checkbox', class: 'row-check admg-union-check', 'aria-label': `בחירת ${r.name}`,
    onchange: e => { if (e.target.checked) S.unionSel.add(r.id); else S.unionSel.delete(r.id); drawSel(); } });
  const body = el('tbody', {}, rows.map(r => {
    const us = UNION_STATUS[r.status] ?? UNION_STATUS.reported;
    return el('tr', {},
      manage ? el('td', { class: 'check-col' }, rowCheck(r)) : null,
      el('th', { scope: 'row' }, el('a', { class: 'adm-name', href: applicantHref(r) }, el('strong', {}, r.name))),
      el('td', {}, r.yeshiva ?? ''),
      el('td', {}, r.phone ? phoneLink(r.phone) : ''),
      el('td', {}, r.decidedAt ? fmtDay(r.decidedAt) : ''),
      el('td', {}, r.approved ? el('span', { class: 'adm-chip admg-approved' }, icon('checkCircle', { size: 13 }), 'מאושר') : el('span', { class: 'muted' }, 'לא')),
      el('td', {}, el('span', { class: `adm-chip admg-ustatus admg-tone-${us.tone}` }, us.label)));
  }));
  const table = el('table', { class: 'data admg-union-table' },
    el('thead', {}, el('tr', {}, [manage ? el('th', { class: 'check-col' }, el('span', { class: 'sr-only' }, 'בחירה')) : null,
      ...['שם', 'ישיבה', 'טלפון', 'תאריך החלטה', 'מאושר לשיבוץ', 'מצב הדיווח'].map(h => el('th', { scope: 'col' }, h))].filter(Boolean))), body);
  const wrap = el('div', { class: 'table-wrap admg-union-wrap' }, table);
  put(content, manage ? selBar : null, wrap);
  drawSel();
  queueMicrotask(() => { if (wrap.isConnected) fitViewport(wrap, { min: 240 })(); });
}

function removedCard(removed) {
  const manage = !!S.adm.can.manage;
  const items = removed.map(r => el('li', { class: 'admg-mini' },
    el('a', { class: 'admg-mini-main', href: applicantHref(r) }, el('span', { class: 'admg-mini-text' }, el('strong', {}, r.name),
      el('span', { class: 'muted' }, [r.yeshiva, r.why].filter(Boolean).join(' · ')))),
    manage ? el('span', { class: 'admg-mini-side' }, button('בטל דיווח', () => reportUnion([r.id], true), { size: 'sm', variant: 'quiet' })) : null));
  return section('דווחו בעבר וירדו מהרשימה', 'alert', 'warn',
    'דיווחנו עליהם לאיגוד, ומאז ההחלטה או המסלול שלהם השתנו. כדאי לעדכן את האיגוד.',
    el('ul', { class: 'admg-mini-list' }, items));
}

async function reportUnion(ids, undo = false) {
  if (!ids.length) return;
  try {
    const r = await api('POST', '/api/admissions/union/report', { ids, undo });
    toast(undo ? `בוטל דיווח (${r.cleared})` : r.failed ? `${r.reported} סומנו, ${r.failed} לא` : `${r.reported} סומנו כדווחו`, { kind: r.failed ? 'error' : 'ok' });
    await drawUnion();
  } catch (error) { toast(error.message, { kind: 'error' }); }
}

async function exportUnion(rows) {
  const columns = [{ header: 'שם', width: 22 }, { header: 'ישיבה', width: 18 }, { header: 'טלפון', width: 16 }, { header: 'מייל', width: 24 },
    { header: 'תאריך החלטה', width: 14 }, { header: 'מאושר לשיבוץ', width: 12 }, { header: 'מצב הדיווח', width: 16 }];
  const out = rows.map(r => [r.name, r.yeshiva ?? '', r.phone ?? '', r.email ?? '', r.decidedAt ? fmtDay(r.decidedAt) : '',
    r.approved ? 'כן' : 'לא', (UNION_STATUS[r.status] ?? UNION_STATUS.reported).label]);
  try { const { exportTable } = await import('../export.mjs'); exportTable('איגוד תלמידי הקבוצה', { sheetName: 'איגוד', columns, rows: out }); }
  catch (error) { toast(error.message, { kind: 'error' }); }
}

async function copyUnionText(rows) {
  const names = rows.map(r => `${r.name}${r.yeshiva ? ` (${r.yeshiva})` : ''}`);
  const text = `רשימת תלמידי האיגוד שאושרו:\n${names.map((n, i) => `${i + 1}. ${n}`).join('\n')}\n\nסה״כ ${names.length} תלמידים.`;
  try { await navigator.clipboard.writeText(text); toast('הנוסח הועתק'); }
  catch { toast('לא הצלחנו להעתיק. אפשר לייצא לקובץ במקום.', { kind: 'error' }); }
}

// ===== רשימה חיה: קישור מוגן לקריאה בלבד, במקום לשלוח רשימות (src/adm-live.mjs) =====
const LIVE_DAYS = [['30', 'חודש'], ['90', 'שלושה חודשים'], ['180', 'חצי שנה'], ['365', 'שנה']];
const LIVE_STATE = { active: { label: 'פעיל', tone: 'done' }, expired: { label: 'פג תוקף', tone: 'warn' }, revoked: { label: 'בוטל', tone: 'off' } };
const LIVE_WHO = {
  union: { to: 'לאיגוד', full: 'לאיגוד תלמידי הקבוצה', name: 'איגוד תלמידי הקבוצה', track: 'האיגוד', example: 'למשל: מזכיר האיגוד' },
  office: { to: 'למשרד', full: 'למשרד הגשמי', name: 'המשרד הגשמי', track: 'המשרד הגשמי', example: 'למשל: מנהל המשרד' },
};

/** כרטיס "רשימה חיה" בלשונית: יצירת קישור, הקישורים שנוצרו (נוצר, בתוקף עד, נפתח לאחרונה, כמה פעמים) וביטול */
function liveCard(audience) {
  if (!S.adm.can.manage) return null;
  const who = LIVE_WHO[audience];
  const mine = S;
  const err = el('p', { class: 'field-error', role: 'alert', hidden: true });
  const fields = el('p', { class: 'muted small admg-live-fields' });
  const list = el('div', { class: 'admg-live-links' }, skeleton(2));
  const label = input({ maxlength: 80, placeholder: who.example });
  const days = select(LIVE_DAYS, { value: '180' });
  const create = button('יצירת קישור', async () => {
    err.hidden = true;
    try {
      const r = await api('POST', '/api/admissions/live/create', { audience, label: label.value.trim(), days: Number(days.value) });
      label.value = '';
      showLiveUrl(r, audience);
      await loadLinks();
    } catch (error) { err.hidden = false; err.textContent = error.message; }
  }, { variant: 'primary', iconName: 'link' });

  async function loadLinks() {
    let data;
    try { data = await api('GET', `/api/admissions/live/links?audience=${audience}`); }
    catch (error) { if (S !== mine) return; put(list, errorState(error, () => loadLinks())); return; }
    if (S !== mine) return;
    const shown = data.audiences?.find(a => a.key === audience)?.fields ?? [];
    put(fields, el('strong', {}, 'מה רואים בקישור: '), shown.join(' · '), '. שום פרט רגיש: לא ת״ז או דרכון, לא תשובות לשאלון, לא הערות ודרגות, ולא פרטי ההורים.');
    drawLiveLinks(list, data.links, loadLinks);
  }
  loadLinks();

  return el('section', { class: 'card admg-live' },
    el('header', { class: 'card-head' }, el('h2', {}, icon('link', { size: 18 }), el('span', {}, `רשימה חיה ${who.to}`))),
    el('div', { class: 'card-body admg-live-body' },
      el('p', { class: 'muted small admg-section-hint' }, `במקום לשלוח רשימות: קישור מוגן לקריאה בלבד, שמציג תמיד את התלמידים שאושרו לשיבוץ במסלול ${who.track} (וגם במסלול "המשרד והאיגוד"). לא צריך כניסה למערכת: מי שמחזיק בקישור רואה את הרשימה. לכן שולחים אותו רק למי שצריך, ומבטלים קישור שכבר לא בשימוש.`),
      fields,
      el('div', { class: 'admg-live-form' },
        field('למי הקישור', label, { hint: 'רק לזיהוי אצלנו. לא מוצג בדף.' }),
        field('תוקף', days),
        el('div', { class: 'admg-live-go' }, create)),
      err,
      list));
}

function drawLiveLinks(list, links, reload) {
  const active = links.filter(l => l.state === 'active');
  const old = links.filter(l => l.state !== 'active');
  const revoke = async l => {
    if (!(await confirmDialog({ title: 'ביטול הקישור', message: `${l.label ? `הקישור "${l.label}"` : 'הקישור הזה'} יפסיק לעבוד מיד, ומי שיפתח אותו יראה "הקישור אינו פעיל". אי אפשר להחזיר אותו לפעולה; אפשר ליצור קישור חדש.`, confirmLabel: 'ביטול הקישור', danger: true }))) return;
    try { await api('POST', '/api/admissions/live/revoke', { id: l.id }); toast('הקישור בוטל'); await reload(); }
    catch (error) { toast(error.message, { kind: 'error' }); }
  };
  const item = l => {
    const st = LIVE_STATE[l.state] ?? LIVE_STATE.expired;
    return el('li', { class: `admg-live-item admg-live-${l.state}` },
      el('div', { class: 'admg-live-top' },
        el('strong', { class: 'admg-live-label' }, l.label || 'קישור בלי שם'),
        el('span', { class: `adm-chip admg-live-state admg-live-state-${st.tone}` }, st.label)),
      el('ul', { class: 'admg-live-meta plain-list muted small' },
        el('li', {}, `נוצר ${fmtWhen(l.createdAt)}${l.createdByName ? ` · ${l.createdByName}` : ''}`),
        el('li', {}, l.state === 'revoked' ? `בוטל ${fmtWhen(l.revokedAt)}${l.revokedByName ? ` · ${l.revokedByName}` : ''}` : `${l.state === 'expired' ? 'פג תוקף ב־' : 'בתוקף עד '}${fmtDay(l.expiresAt)}`),
        el('li', {}, l.openCount ? `נפתח ${l.openCount === 1 ? 'פעם אחת' : `${l.openCount} פעמים`} · לאחרונה ${fmtWhen(l.lastOpenedAt)}` : 'עוד לא נפתח')),
      l.state === 'active' ? el('div', { class: 'admg-live-acts' }, button('ביטול הקישור', () => revoke(l), { size: 'sm', variant: 'quiet', iconName: 'x' })) : null);
  };
  put(list,
    active.length ? el('ul', { class: 'admg-live-list plain-list' }, active.map(item)) : el('p', { class: 'muted small admg-live-none' }, 'אין עדיין קישור פעיל.'),
    old.length ? el('details', { class: 'admg-live-old' }, el('summary', {}, `קישורים שבוטלו או שפג תוקפם (${old.length})`),
      el('ul', { class: 'admg-live-list plain-list' }, old.map(item))) : null);
}

/** הקישור החדש: מוצג פעם אחת בלבד, עם העתקה (גם עם נוסח הודעה מוכן) ופתיחה בלשונית חדשה */
function showLiveUrl(r, audience) {
  const who = LIVE_WHO[audience];
  const box = input({ value: r.url, readonly: true, dir: 'ltr', class: 'input admg-live-url', 'aria-label': 'הקישור החדש' });
  box.addEventListener('focus', () => box.select());
  const copy = async (text, done) => {
    try { await navigator.clipboard.writeText(text); toast(done); }
    catch { box.focus(); box.select(); toast('לא הצלחנו להעתיק. הקישור מסומן: אפשר להעתיק אותו ידנית.', { kind: 'error' }); }
  };
  const message = `שלום,\nזה קישור קבוע לרשימת התלמידים שאושרו לשיבוץ (${who.name}). הרשימה מתעדכנת מעצמה בכל פתיחה, ואפשר גם להוריד אותה כקובץ.\n${r.url}\nהקישור אישי: נא לא להעביר אותו הלאה.`;
  const d = dialog({ title: 'הקישור נוצר', size: 'md',
    body: el('div', { class: 'admg-live-new' },
      el('p', {}, `זה הקישור ${who.full}. `, el('strong', {}, 'הוא מוצג עכשיו פעם אחת בלבד:'),
        ' העתק אותו ושלח למי שצריך. במסד נשמר רק גיבוב שלו, ואי אפשר לשחזר אותו. אם הוא אבד: מבטלים אותו ויוצרים חדש.'),
      box,
      el('p', { class: 'muted small' }, `בתוקף עד ${fmtDay(r.link.expiresAt)}.`),
      el('a', { class: 'link-btn admg-live-open', href: r.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external', { size: 15 }), el('span', {}, 'פתיחת הרשימה בלשונית חדשה'))),
    actions: [button('העתקת הקישור', () => copy(r.url, 'הקישור הועתק'), { variant: 'primary', iconName: 'copy' }),
      button('העתקה עם נוסח הודעה', () => copy(message, 'הקישור והנוסח הועתקו'), { variant: 'secondary', iconName: 'send' }),
      button('סגירה', () => d.close(), { variant: 'quiet' })] });
  return d;
}
