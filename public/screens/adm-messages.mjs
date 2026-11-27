// קבלת תלמידים: מסך התכתובת.
//   /admissions/messages?tab=waiting   ממתינים לתשובה שלנו: מי, מאז מתי (בצבע לפי הגיל מול ה־SLA), ההודעה האחרונה, מענה במקום, "לא דורש תשובה", אחראי
//   ?tab=outbox                        היוצאות: מה נשלח, מה נכשל ולמה, וניסיון חוזר
//   ?tab=templates                     ניהול התבניות, עם תצוגה מקדימה על מועמד לדוגמה
// פעולות משותפות שחלק C מייבא: openBulkMessage(ids, { adm }) ו־openMessage(applicant, { adm }).
// הכל בכתובת. שגיאות מוצגות בתוך החלונית הפתוחה. בלי style= במחרוזות ובלי סקריפט מוטבע (CSP).
import { el, api, icon, button, dialog, confirmDialog, toast, tabs, field, input, select, textarea, emptyState, errorState, skeleton, hebrewDateTime, newKey } from '../ui.mjs';
import { setParams, param, go, href } from '../nav.mjs';
import { applicantName } from '../adm-shared.mjs';
import { applicantPhoto, waitingBadge, gradeChip, missingChips, stageChip } from '../adm-ui.mjs';
import { CHANNEL, channelIcon, channelLabel, whoText, loadMsgMeta, clearMsgMeta, buildComposer, threadItem } from '../adm-card-thread.mjs';

const TABS = [['waiting', 'ממתינים לתשובה'], ['outbox', 'יוצאות'], ['templates', 'תבניות']];
const OUTBOX_STATUS = [['all', 'הכל'], ['failed', 'נכשלו'], ['queued', 'בשליחה'], ['sent', 'נשלחו']];
const AUDIENCES = [['reach', 'התלמיד, ואם אין לו כתובת: ההורים'], ['student', 'התלמיד בלבד'], ['parents', 'ההורים'], ['all', 'התלמיד וההורים'], ['verified', 'רק פרטי קשר שאומתו']];
const snippet = (s, n = 160) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(c => c != null && c !== false && c !== ''));

let S = null;

export async function render(host, { params, adm }) {
  S = { host, adm, active: null };
  const body = el('div', { class: 'admf-tab-body' });
  S.body = body;
  const tabBar = tabs(TABS, currentTab(params), key => { if (key === currentTab(new URL(location.href).searchParams)) return; setParams({ tab: key === 'waiting' ? null : key, who: null, q: null, late: null, obstatus: null, tpl: null }); showTab(key); });
  const settings = adm.can.manage ? button('הגדרות התכתובת', () => openSettings(), { variant: 'quiet', size: 'sm', iconName: 'settings' }) : null;
  host.replaceChildren(el('div', { class: 'admf-screen' },
    el('header', { class: 'page-head admf-head' },
      el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'תכתובת עם המועמדים'),
        el('p', { class: 'page-sub' }, 'מענה למי שממתין, מעקב אחרי מה שנשלח, וניהול התבניות.')),
      el('div', { class: 'page-actions' }, settings)),
    tabBar, body));
  showTab(currentTab(params));
}

export async function update({ params }) {
  if (!S || !S.host.isConnected) return false;
  const tab = currentTab(params);
  for (const b of S.host.querySelectorAll('.tabs [role=tab]')) b.setAttribute('aria-selected', String(b.dataset.key === tab));
  if (S.active?.tab === tab && S.active.apply) await S.active.apply(params);
  else showTab(tab);
  return true;
}

const currentTab = p => (TABS.some(t => t[0] === p.get('tab')) ? p.get('tab') : 'waiting');

function showTab(tab) {
  if (tab === 'outbox') drawOutbox();
  else if (tab === 'templates') drawTemplates();
  else drawWaiting();
}

// ===== ממתינים לתשובה =====
function drawWaiting() {
  const body = S.body;
  const state = { who: param('who') ?? '', q: param('q') ?? '', late: param('late') === '1' };
  S.active = { tab: 'waiting', apply: p => { state.who = p.get('who') ?? ''; state.q = p.get('q') ?? ''; state.late = p.get('late') === '1'; syncToolbar(); return refresh(); } };
  let data = null;
  const list = el('div', { class: 'admf-queue' }, skeleton(6));
  const chips = el('div', { class: 'admf-wq-chips', role: 'group', 'aria-label': 'סינון התור' });
  const search = input({ type: 'search', value: state.q, placeholder: 'חיפוש: שם, מספר או ישיבה', 'aria-label': 'חיפוש בתור', enterkeyhint: 'search' });
  const lateBox = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: state.late, onchange: e => { state.late = e.target.checked; setParams({ late: state.late ? '1' : null }); refresh(); } }), el('span', {}, 'רק חורגים מה־SLA'));
  const failedLink = el('div', { class: 'admf-wq-failed', hidden: true });
  let timer = null;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.q = search.value.trim(); setParams({ q: state.q || null }); refresh(); }, 280); });
  const toolbar = el('div', { class: 'admf-wq-toolbar' }, el('div', { class: 'search admf-wq-search' }, icon('search'), search), lateBox, chips);
  body.replaceChildren(toolbar, failedLink, list);

  const syncToolbar = () => { search.value = state.q; lateBox.querySelector('input').checked = state.late; paintChips(); };
  function paintChips() {
    if (!data) return;
    const c = data.counts;
    const opts = [['', `הכל (${c.total})`], ['mine', `שלי (${c.mine})`], ['none', `בלי אחראי (${c.unassigned})`]];
    chips.replaceChildren(...opts.map(([k, label]) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.who === k),
      onclick: () => { if (state.who === k) return; state.who = k; setParams({ who: k || null }); refresh(); } }, label)));
  }
  async function refresh() {
    try { data = await api('GET', href('/api/admissions/message/waiting', { who: state.who || null, q: state.q || null, late: state.late ? '1' : null })); }
    catch (error) { list.replaceChildren(errorState(error, refresh)); return; }
    paintChips();
    failedLink.hidden = !data.failed;
    if (data.failed) failedLink.replaceChildren(icon('alert', { size: 15 }),
      el('span', {}, `${data.failed} הודעות שנשלחו נכשלו. `), el('a', { href: href('/admissions/messages', { tab: 'outbox', obstatus: 'failed' }) }, 'למסך היוצאות'));
    renderRows();
  }
  function renderRows() {
    if (!data.rows.length) {
      list.replaceChildren(el('div', { class: 'card' }, emptyState('checkCircle', state.q || state.who || state.late ? 'אין מי שמתאים לסינון' : 'אין מי שממתין לתשובה', state.q || state.who || state.late ? 'אפשר לנקות את הסינון.' : 'כל מי שכתב לנו קיבל מענה.')));
      return;
    }
    list.replaceChildren(...data.rows.map(r => waitingRow(r, data, refresh)));
  }
  refresh();
}

function waitingRow(r, data, refresh) {
  const manage = !!S.adm.can.manage;
  const last = r.last;
  const lastLine = last ? el('div', { class: 'admf-wq-last' },
    channelIcon(last.channel, 14), el('span', { class: 'admf-wq-last-who' }, whoText(last.who) || ''),
    el('span', { class: 'admf-wq-last-text' }, snippet(last.text)),
    el('span', { class: 'admf-wq-last-time muted' }, last.at ? hebrewDateTime(last.at) : '')) : el('div', { class: 'admf-wq-last muted' }, 'ממתין (בלי הודעה נכנסת)');
  const acts = manage ? el('div', { class: 'admf-wq-acts' },
    button('השב', () => openAnswer(r, { adm: S.adm, onDone: refresh }), { size: 'sm', variant: 'primary', iconName: 'reply' }),
    button('לא דורש תשובה', async () => { try { await api('POST', '/api/admissions/message/handled', { applicantId: r.id }); toast('סומן שאינו דורש תשובה'); refresh(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet' }),
    button(r.assignedTo ? 'אחראי' : 'שיוך', () => openAssign([r.id], { staff: data.staff, me: data.me, current: r.assignedTo, onDone: refresh }), { size: 'sm', variant: 'quiet', iconName: 'user' })) : null;
  return el('div', { class: `card admf-wq-row admf-tone-${r.tone}` },
    el('div', { class: 'admf-wq-main' },
      el('a', { class: 'admf-wq-who', href: href(`/admissions/a/${encodeURIComponent(r.id)}`) }, applicantPhoto(r, { size: 40 }),
        el('span', { class: 'admf-wq-id' }, el('span', { class: 'admf-wq-name' }, applicantName(r)),
          el('span', { class: 'adm-sub' }, [r.no ? `מס׳ ${r.no}` : null, r.yeshiva].filter(Boolean).join(' · ')))),
      el('div', { class: 'admf-wq-side' }, waitingBadge(r, { slaDays: data.slaDays }), r.open > 1 ? el('span', { class: 'admf-tag' }, `${r.open} פתוחות`) : null,
        r.assignedTo && data.staff ? el('span', { class: 'adm-sub' }, data.staff.find(s => s.id === r.assignedTo)?.name ?? '') : null)),
    lastLine,
    acts);
}

// ===== מענה במקום (מתוך התור) =====
async function openAnswer(applicant, { adm, onDone } = {}) {
  const bodyWrap = el('div', { class: 'admf-answer' }, skeleton(4));
  const d = dialog({ title: `מענה ל${applicantName(applicant)}`, size: 'lg', body: bodyWrap,
    actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  let data, meta;
  try { [data, meta] = await Promise.all([api('GET', `/api/admissions/thread?id=${encodeURIComponent(applicant.id)}`), loadMsgMeta().catch(() => null)]); }
  catch (error) { bodyWrap.replaceChildren(el('p', { class: 'field-error' }, error.message)); return d; }
  const recent = (data.items ?? []).filter(m => m.channel !== 'note').slice(-4);
  const composer = buildComposer({ applicant, adm, channels: data.channels, meta, onSent: () => { onDone?.(); toast('נשלח'); } });
  put(bodyWrap,
    recent.length ? el('div', { class: 'admf-answer-recent' }, el('h3', { class: 'admf-answer-title' }, 'ההודעות האחרונות'), el('div', { class: 'admf-chat admf-chat-mini' }, recent.map(m => threadItem(m)))) : null,
    data.waitingSince ? el('p', { class: 'admf-answer-note muted' }, 'שליחת תשובה כאן גם תסיר את "ממתין לתשובה".') : null,
    composer);
  return d;
}

function openAssign(ids, { staff = [], me = null, current = null, onDone } = {}) {
  const pick = select([['', 'בלי אחראי'], ...staff.map(u => [u.id, u.id === me ? `${u.name} (אני)` : u.name])], { value: current ?? '' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: ids.length === 1 ? 'אחראי' : `אחראי ל־${ids.length} מועמדים`, size: 'sm',
    body: el('div', { class: 'adm-form' }, field('מי מטפל', pick), err),
    actions: [button('שמירה', async () => { err.textContent = ''; try { await api('POST', '/api/admissions/assign', { ids, userId: pick.value || null }); d.close(); toast('האחראי עודכן'); onDone?.(); } catch (e) { err.textContent = e.message; } }, { variant: 'primary', iconName: 'check' }),
      button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== היוצאות =====
function drawOutbox() {
  const body = S.body;
  const state = { status: OUTBOX_STATUS.some(s => s[0] === param('obstatus')) ? param('obstatus') : 'all' };
  S.active = { tab: 'outbox', apply: p => { state.status = OUTBOX_STATUS.some(s => s[0] === p.get('obstatus')) ? p.get('obstatus') : 'all'; return refresh(); } };
  let data = null;
  const chips = el('div', { class: 'admf-wq-chips', role: 'group', 'aria-label': 'סינון היוצאות' });
  const retryAll = el('div', { class: 'admf-ob-retry' });
  const list = el('div', { class: 'admf-outbox' }, skeleton(6));
  body.replaceChildren(el('div', { class: 'admf-ob-toolbar' }, chips, retryAll), list);
  function paintChips() {
    if (!data) return;
    const c = data.counts;
    const labels = { all: `הכל (${c.total})`, failed: `נכשלו (${c.failed})`, queued: `בשליחה (${c.queued})`, sent: `נשלחו (${c.sent})` };
    chips.replaceChildren(...OUTBOX_STATUS.map(([k]) => el('button', { type: 'button', class: `chip${k === 'failed' && c.failed ? ' admf-chip-bad' : ''}`, 'aria-pressed': String(state.status === k),
      onclick: () => { if (state.status === k) return; state.status = k; setParams({ obstatus: k === 'all' ? null : k }); refresh(); } }, labels[k])));
    const failedRows = data.rows.filter(r => r.status === 'failed');
    retryAll.replaceChildren(...[S.adm.can.manage && failedRows.length ? button(`ניסיון חוזר ל־${failedRows.length} שנכשלו`, () => retry(failedRows.map(r => r.id)), { size: 'sm', variant: 'quiet', iconName: 'refresh' }) : null].filter(Boolean));
  }
  async function retry(ids) {
    try { const r = await api('POST', '/api/admissions/message/retry', { ids }); toast(r.sent ? `נשלחו שוב ${r.sent}${r.failed ? `, ${r.failed} נכשלו שוב` : ''}` : `${r.failed} נכשלו שוב`, { kind: r.failed && !r.sent ? 'error' : 'ok' }); refresh(); }
    catch (e) { toast(e.message, { kind: 'error' }); }
  }
  async function refresh() {
    try { data = await api('GET', href('/api/admissions/message/outbox', { status: state.status === 'all' ? null : state.status })); }
    catch (error) { list.replaceChildren(errorState(error, refresh)); return; }
    paintChips();
    if (!data.rows.length) { list.replaceChildren(el('div', { class: 'card' }, emptyState('send', 'אין הודעות להצגה', state.status === 'failed' ? 'אין הודעות שנכשלו.' : 'עוד לא נשלחו הודעות.'))); return; }
    list.replaceChildren(...data.rows.map(m => outboxRow(m, retry)));
  }
  refresh();
}

function outboxRow(m, retry) {
  const manage = !!S.adm.can.manage;
  const statusCls = m.status === 'failed' ? 'bad' : m.status === 'queued' ? 'queued' : 'ok';
  return el('div', { class: `card admf-ob-row admf-ob-${statusCls}` },
    el('div', { class: 'admf-ob-head' },
      channelIcon(m.channel, 15),
      el('a', { class: 'admf-ob-name', href: href(`/admissions/a/${encodeURIComponent(m.applicantId)}`) }, m.name || '—', m.no ? el('span', { class: 'adm-sub' }, ` מס׳ ${m.no}`) : null),
      el('span', { class: `admf-ob-status admf-ob-status-${statusCls}` }, m.status === 'failed' ? 'נכשלה' : m.status === 'queued' ? 'בשליחה' : 'נשלח'),
      m.at ? el('span', { class: 'adm-sub admf-ob-time' }, hebrewDateTime(m.at)) : null),
    el('div', { class: 'admf-ob-sub' }, m.address ? el('span', { class: 'ltr' }, m.address) : null,
      m.by ? el('span', {}, m.by) : null, m.template ? el('span', { class: 'admf-tag' }, m.template) : null),
    m.subject ? el('div', { class: 'admf-ob-subject' }, m.subject) : null,
    el('div', { class: 'admf-ob-text' }, snippet(m.text, 240)),
    m.status === 'failed' ? el('div', { class: 'admf-msg-error', role: 'alert' }, icon('alert', { size: 14 }),
      el('span', {}, `${m.uncertain ? '' : 'הסיבה: '}${m.error || 'תקלה בשליחה'}`),
      manage ? button('ניסיון חוזר', () => retry([m.id]), { size: 'sm', variant: 'quiet', iconName: 'refresh' }) : null) : null);
}

// ===== תבניות =====
async function drawTemplates() {
  const body = S.body;
  S.active = { tab: 'templates', apply: p => { const id = p.get('tpl'); if (id && data) { const t = data.templates.find(x => x.id === id); if (t) openTemplateEditor(t, refresh); } return Promise.resolve(); } };
  let data = null;
  body.replaceChildren(skeleton(6));
  const refresh = async () => {
    try { data = await loadMsgMeta({ fresh: true }); } catch (error) { body.replaceChildren(errorState(error, drawTemplates)); return; }
    render();
  };
  function render() {
    const manage = !!S.adm.can.manage;
    const head = el('div', { class: 'admf-tpl-head' },
      el('p', { class: 'muted' }, 'התבניות שההנהלה שולחת בכל שלב. אפשר לערוך, לכבות, ולראות תצוגה מקדימה על מועמד לדוגמה.'),
      el('div', { class: 'admf-tpl-head-acts' },
        manage && data.missingDefaults ? button(`החזרת ${data.missingDefaults} תבניות ברירת מחדל`, async () => { try { const r = await api('POST', '/api/admissions/templates/defaults'); toast(r.added ? `הוחזרו ${r.added} תבניות` : 'אין מה להחזיר'); refresh(); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'undo' }) : null,
        manage ? button('תבנית חדשה', () => openTemplateEditor(null, refresh), { size: 'sm', variant: 'primary', iconName: 'plus' }) : null));
    const rows = data.templates.map(t => {
      const trig = (data.triggers.find(x => x.key === (t.trigger ?? '')) ?? {}).label ?? '';
      return el('div', { class: `card admf-tpl${t.active ? '' : ' is-off'}` },
        el('div', { class: 'admf-tpl-main' },
          el('div', { class: 'admf-tpl-title' }, el('strong', {}, t.title),
            t.auto ? el('span', { class: 'admf-tag admf-tag-auto', title: 'נשלחת אוטומטית כשהאירוע קורה' }, 'אוטומטי') : null,
            !t.active ? el('span', { class: 'admf-tag' }, 'כבויה') : null,
            t.builtIn ? el('span', { class: 'adm-sub' }, 'ברירת מחדל') : null),
          el('div', { class: 'admf-tpl-sub' }, trig ? el('span', {}, trig) : null,
            el('span', { class: 'admf-tpl-ch' }, (t.channels ?? []).map(ch => el('span', { class: 'admf-tpl-chip', title: channelLabel(ch) }, channelIcon(ch, 13))))),
          el('div', { class: 'admf-tpl-body' }, snippet(t.body, 160))),
        el('div', { class: 'admf-tpl-acts' }, manage ? button('עריכה', () => openTemplateEditor(t, refresh), { size: 'sm', variant: 'quiet', iconName: 'edit' }) : button('תצוגה', () => openTemplateEditor(t, refresh), { size: 'sm', variant: 'quiet' })));
    });
    body.replaceChildren(el('div', { class: 'admf-templates' }, head, el('div', { class: 'admf-tpl-list' }, rows)));
    const open = param('tpl');
    if (open) { const t = data.templates.find(x => x.id === open); if (t) openTemplateEditor(t, refresh); }
  }
  await refresh();
}

function openTemplateEditor(tpl, onDone) {
  const meta = metaSync();
  const manage = !!S.adm.can.manage;
  const triggers = meta?.triggers ?? [{ key: '', label: 'כללית', auto: false }];
  const fields = meta?.fields ?? [];
  const channels = (meta?.channels ?? [{ key: 'email', label: 'מייל' }, { key: 'sms', label: 'SMS' }, { key: 'whatsapp', label: 'וואטסאפ' }]);
  const title = input({ maxlength: 80, value: tpl?.title ?? '', disabled: !manage });
  const trigger = select(triggers.map(t => [t.key, t.label]), { value: tpl?.trigger ?? '', disabled: !manage });
  const subject = input({ maxlength: 250, value: tpl?.subject ?? '', placeholder: 'נושא (למייל)', disabled: !manage });
  const bodyEl = textarea({ rows: 7, maxlength: 5000, value: tpl?.body ?? '', disabled: !manage });
  let lastField = bodyEl;
  subject.addEventListener('focus', () => { lastField = subject; });
  bodyEl.addEventListener('focus', () => { lastField = bodyEl; });
  const chBoxes = channels.map(c => { const box = el('input', { type: 'checkbox', value: c.key, checked: (tpl?.channels ?? ['email']).includes(c.key), disabled: !manage }); return { key: c.key, label: c.label, box }; });
  const chRow = el('div', { class: 'admf-ch-row' }, chBoxes.map(c => el('label', { class: 'check' }, c.box, el('span', {}, c.label))));
  const autoBox = el('input', { type: 'checkbox', checked: !!tpl?.auto, disabled: !manage });
  const activeBox = el('input', { type: 'checkbox', checked: tpl ? !!tpl.active : true, disabled: !manage });
  const tokens = el('div', { class: 'admf-tokens' }, el('span', { class: 'admf-tokens-label' }, 'הוספת שדה:'),
    fields.map(f => el('button', { type: 'button', class: 'admf-token', title: f.label, disabled: !manage, onclick: () => insertInto(lastField === subject ? subject : bodyEl, f.token) }, f.token)));
  const err = el('p', { class: 'field-error', role: 'alert' });

  // תצוגה מקדימה על מועמד לדוגמה
  const sampleWrap = el('div', { class: 'admf-sample' });
  const samplePreview = el('div', { class: 'admf-preview' }, el('p', { class: 'muted' }, 'בחר מועמד כדי לראות את הנוסח אחרי מילוי השדות.'));
  let sampleId = null;
  const sampleSearch = input({ type: 'search', placeholder: 'חיפוש מועמד לדוגמה', 'aria-label': 'מועמד לדוגמה' });
  const sampleList = el('div', { class: 'admf-sample-list', hidden: true });
  let st = null;
  sampleSearch.addEventListener('input', () => { clearTimeout(st); st = setTimeout(async () => {
    const q = sampleSearch.value.trim(); if (q.length < 2) { sampleList.hidden = true; return; }
    try { const r = await api('GET', href('/api/admissions/message/people', { q })); sampleList.hidden = !r.rows.length;
      sampleList.replaceChildren(...r.rows.slice(0, 8).map(a => el('button', { type: 'button', class: 'admf-sample-opt', onclick: () => { sampleId = a.id; sampleSearch.value = applicantName(a); sampleList.hidden = true; runSample(); } }, applicantName(a), el('span', { class: 'adm-sub' }, [a.no ? `מס׳ ${a.no}` : null, a.yeshiva].filter(Boolean).join(' · '))))); }
    catch { sampleList.hidden = true; }
  }, 280); });
  async function runSample() {
    if (!sampleId) return;
    samplePreview.replaceChildren(skeleton(2));
    try {
      const r = await api('POST', '/api/admissions/message/preview', { ids: [sampleId], channel: 'auto', to: 'reach', subject: subject.value, body: bodyEl.value });
      const row = r.rows?.[0];
      put(samplePreview,
        (r.problems ?? []).map(p => el('p', { class: 'field-error' }, p)),
        row?.text ? el('div', { class: 'admf-preview-text' }, row.text) : el('p', { class: 'muted' }, 'אין טקסט להצגה.'),
        row?.deliveries?.length ? el('p', { class: 'admf-preview-note' }, `ילך אל: ${row.deliveries.map(d => `${whoText(d.who)} (${channelLabel(d.channel)})`).join(' · ')}`) : (row?.skipped ? el('p', { class: 'admf-preview-skip' }, row.skipped) : null));
    } catch (error) { samplePreview.replaceChildren(el('p', { class: 'field-error' }, error.message)); }
  }
  const reSample = () => { clearTimeout(st); if (sampleId) runSample(); };
  subject.addEventListener('input', reSample); bodyEl.addEventListener('input', reSample);
  sampleWrap.append(field('מועמד לדוגמה', el('div', { class: 'admf-sample-pick' }, sampleSearch, sampleList)), el('div', { class: 'admf-preview-wrap' }, el('span', { class: 'admf-preview-label' }, 'תצוגה מקדימה:'), samplePreview));

  setParams({ tpl: tpl?.id || 'new' }, { push: true });
  const actions = [];
  if (manage) actions.push(button('שמירה', save, { variant: 'primary', iconName: 'check' }));
  if (manage && tpl && !tpl.builtIn) actions.push(button('מחיקה', remove, { variant: 'quiet', iconName: 'trash' }));
  actions.push(button('סגירה', () => d.close(), { variant: 'quiet' }));
  const d = dialog({ title: tpl ? (manage ? 'עריכת תבנית' : tpl.title) : 'תבנית חדשה', size: 'lg', onClose: () => setParams({ tpl: null }),
    body: el('div', { class: 'adm-form admf-editor' },
      el('div', { class: 'admf-editor-grid' }, field('שם התבנית', title), field('שלב', trigger)),
      field('נושא (למייל)', subject),
      field('נוסח ההודעה', bodyEl), tokens,
      field('ערוצים שהתבנית מתאימה להם', chRow),
      el('div', { class: 'admf-editor-flags' },
        el('label', { class: 'check' }, autoBox, el('span', {}, 'שליחה אוטומטית כשהאירוע קורה')),
        el('label', { class: 'check' }, activeBox, el('span', {}, 'פעילה'))),
      el('p', { class: 'field-hint' }, 'שליחה אוטומטית אפשרית רק בשלב שיש לו אירוע, ובלי מקום למילוי בסוגריים מרובעים.'),
      sampleWrap, err),
    actions });

  function insertInto(fieldEl, token) {
    fieldEl.focus();
    const s = fieldEl.selectionStart ?? fieldEl.value.length; const e = fieldEl.selectionEnd ?? fieldEl.value.length;
    fieldEl.value = fieldEl.value.slice(0, s) + token + fieldEl.value.slice(e);
    const pos = s + token.length; try { fieldEl.setSelectionRange(pos, pos); } catch { /* ללא בחירה */ }
    reSample();
  }
  async function save() {
    err.textContent = '';
    const payload = { id: tpl?.id, title: title.value.trim(), trigger: trigger.value, subject: subject.value, body: bodyEl.value,
      channels: chBoxes.filter(c => c.box.checked).map(c => c.key), auto: autoBox.checked, active: activeBox.checked };
    try { await api('POST', '/api/admissions/templates/save', payload); clearMsgMeta(); d.close(); toast('התבנית נשמרה'); await onDone?.(); }
    catch (error) { err.textContent = error.message; }
  }
  async function remove() {
    if (!await confirmDialog({ title: 'מחיקת תבנית', message: `למחוק את "${tpl.title}"?`, confirmLabel: 'מחיקה', danger: true })) return;
    try { await api('POST', '/api/admissions/templates/delete', { id: tpl.id }); clearMsgMeta(); d.close(); toast('התבנית נמחקה'); await onDone?.(); }
    catch (error) { err.textContent = error.message; }
  }
  return d;
}
let metaMem = null;
loadMsgMeta().then(m => { metaMem = m; }).catch(() => {});
const metaSync = () => metaMem;

// ===== הגדרות התכתובת (מנהל) =====
async function openSettings() {
  const bodyWrap = el('div', { class: 'adm-form' }, skeleton(4));
  const err = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: 'הגדרות התכתובת', size: 'md', body: bodyWrap, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  let cfg;
  try { cfg = await api('GET', '/api/admissions/message/config'); } catch (error) { bodyWrap.replaceChildren(el('p', { class: 'field-error' }, error.message)); return; }
  const waList = (cfg.whatsapp.templates ?? []).filter(t => t.usable);
  const waSel = select([['', 'בלי תבנית (אי אפשר לפתוח שיחת וואטסאפ מחוץ ל־24 שעות)'], ...waList.map(t => [t.name, `${t.name} (${t.params} משתנים)`])], { value: cfg.whatsapp.template?.name ?? '' });
  const slaBoxes = (cfg.staff ?? []).map(u => { const box = el('input', { type: 'checkbox', value: u.id, checked: (cfg.slaUsers ?? []).includes(u.id) }); return { id: u.id, name: u.name, box }; });
  const slaList = el('div', { class: 'admf-sla-list' }, slaBoxes.length ? slaBoxes.map(u => el('label', { class: 'check' }, u.box, el('span', {}, u.name))) : el('p', { class: 'muted' }, 'אין אנשי צוות.'));
  const saveWa = button('שמירת תבנית הוואטסאפ', async () => { err.textContent = ''; try { await api('POST', '/api/admissions/message/config', { waTemplate: waSel.value ? { name: waSel.value, language: 'he' } : null }); toast('נשמר'); } catch (e) { err.textContent = e.message; } }, { size: 'sm' });
  const saveSla = button('שמירת האחראים', async () => { err.textContent = ''; try { await api('POST', '/api/admissions/message/config', { slaUsers: slaBoxes.filter(u => u.box.checked).map(u => u.id) }); toast('נשמר'); } catch (e) { err.textContent = e.message; } }, { size: 'sm' });
  const remind = button('הרצת תזכורת ההמתנה עכשיו', async () => { try { const r = await api('POST', '/api/admissions/message/remind'); toast(r.ran ? `נשלחו תזכורות ל־${r.users} אחראים (${r.applicants} מועמדים)` : 'אין מה לשלוח כרגע'); } catch (e) { toast(e.message, { kind: 'error' }); } }, { size: 'sm', variant: 'quiet', iconName: 'bell' });
  const status = el('ul', { class: 'admf-conn plain-list' },
    el('li', {}, icon(cfg.email.configured ? 'check' : 'x', { size: 15 }), `מייל: ${cfg.email.mailbox ? `תיבת ${cfg.email.mailbox}` : cfg.email.configured ? 'דרך השרת' : 'לא מוגדר'}`),
    el('li', {}, icon(cfg.whatsapp.connected ? 'check' : 'x', { size: 15 }), `וואטסאפ: ${cfg.whatsapp.connected ? (cfg.whatsapp.usable ? 'מחובר, תבנית מוגדרת' : 'מחובר, בלי תבנית פתיחה') : 'לא מחובר'}`),
    el('li', {}, icon(cfg.sms.configured ? 'check' : 'x', { size: 15 }), `SMS: ${cfg.sms.configured ? (cfg.sms.israel ? 'מוגדר (כולל ישראל)' : 'מוגדר (ארה״ב)') : 'לא מוגדר'}`));
  put(bodyWrap,
    el('section', { class: 'admf-set-sec' }, el('h3', {}, 'חיבורי השליחה'), status),
    el('section', { class: 'admf-set-sec' }, el('h3', {}, 'תבנית וואטסאפ לפתיחת שיחה'),
      el('p', { class: 'field-hint' }, 'הודעה ראשונה בוואטסאפ (מחוץ לחלון 24 השעות) יכולה לצאת רק בתבנית מאושרת של Meta.'),
      cfg.whatsapp.connected ? el('div', {}, field('התבנית', waSel), saveWa) : el('p', { class: 'muted' }, 'וואטסאפ אינו מחובר.')),
    el('section', { class: 'admf-set-sec' }, el('h3', {}, 'אחראים לתזכורת היומית'),
      el('p', { class: 'field-hint' }, 'למי תגיע כל יום משימה עם המועמדים שממתינים לתשובה יותר מדי. בלי בחירה: לכל מנהלי הקבלה.'),
      slaList, el('div', { class: 'admf-set-foot' }, saveSla, remind)),
    err);
}

// ===== פעולות משותפות שחלק C מייבא =====
/** הודעה למועמד אחד (מכרטיס המועמד או מהרשימה). */
export async function openMessage(applicant, { adm = S?.adm, onDone } = {}) {
  const bodyWrap = el('div', { class: 'admf-answer' }, skeleton(4));
  const d = dialog({ title: `הודעה ל${applicantName(applicant)}`, size: 'lg', body: bodyWrap, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  let data, meta;
  try { [data, meta] = await Promise.all([api('GET', `/api/admissions/thread?id=${encodeURIComponent(applicant.id)}`), loadMsgMeta().catch(() => null)]); }
  catch (error) { bodyWrap.replaceChildren(el('p', { class: 'field-error' }, error.message)); return d; }
  if (!adm?.can?.manage || !data.can?.send) { bodyWrap.replaceChildren(el('p', { class: 'muted' }, 'כתיבת הודעה דורשת הרשאת ניהול של הקבלה.')); return d; }
  bodyWrap.replaceChildren(buildComposer({ applicant, adm, channels: data.channels, meta, onSent: () => { onDone?.(); } }));
  return d;
}

/** שליחה לרבים (מהרשימה, עם המזהים שנבחרו). טבלת מקבלים, ספירה ברורה, ושליחה עם אישור. */
export async function openBulkMessage(ids, { adm = S?.adm, onDone } = {}) {
  ids = [...new Set((ids ?? []).filter(Boolean))];
  const err = el('p', { class: 'field-error', role: 'alert' });
  if (!ids.length) { toast('לא נבחרו מועמדים', { kind: 'error' }); return null; }
  const bodyWrap = el('div', { class: 'adm-form admf-bulk' }, skeleton(4));
  const d = dialog({ title: `הודעה ל־${ids.length} מועמדים`, size: 'lg', body: bodyWrap, actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  let meta;
  try { meta = await loadMsgMeta(); } catch (error) { bodyWrap.replaceChildren(el('p', { class: 'field-error' }, error.message)); return d; }
  if (!adm?.can?.manage) { bodyWrap.replaceChildren(el('p', { class: 'muted' }, 'שליחת הודעות דורשת הרשאת ניהול של הקבלה.')); return d; }
  const templates = (meta.templates ?? []).filter(t => t.active);
  const fields = meta.fields ?? [];
  const exclude = new Set();
  let batchId = newKey();

  const tplSel = select([['', 'בלי תבנית'], ...templates.map(t => [t.id, t.title])], { 'aria-label': 'תבנית' });
  const chSel = select([['auto', 'הערוץ הטוב ביותר'], ['email', 'מייל'], ['whatsapp', 'וואטסאפ'], ['sms', 'SMS']], { 'aria-label': 'ערוץ' });
  const toSel = select(AUDIENCES, { value: 'reach', 'aria-label': 'אל מי' });
  const subject = input({ maxlength: 250, placeholder: 'נושא (למייל)' });
  const bodyEl = textarea({ rows: 5, maxlength: 5000, placeholder: 'כתיבת ההודעה…' });
  const skipEmpty = el('input', { type: 'checkbox' });
  let lastField = bodyEl; subject.addEventListener('focus', () => { lastField = subject; }); bodyEl.addEventListener('focus', () => { lastField = bodyEl; });
  let currentTpl = null;
  tplSel.addEventListener('change', () => { currentTpl = templates.find(t => t.id === tplSel.value) ?? null; if (currentTpl) { bodyEl.value = currentTpl.body ?? ''; subject.value = currentTpl.subject ?? ''; } schedule(); });
  const tokens = el('div', { class: 'admf-tokens' }, el('span', { class: 'admf-tokens-label' }, 'הוספת שדה:'),
    fields.map(f => el('button', { type: 'button', class: 'admf-token', title: f.label, onclick: () => { const t = lastField === subject ? subject : bodyEl; t.focus(); const s = t.selectionStart ?? t.value.length, e = t.selectionEnd ?? t.value.length; t.value = t.value.slice(0, s) + f.token + t.value.slice(e); schedule(); } }, f.token)));

  const summary = el('div', { class: 'admf-bulk-sum', 'aria-live': 'polite' });
  const table = el('div', { class: 'admf-bulk-table' });
  const requestBody = (extra = {}) => {
    const b = { ids, channel: chSel.value, to: toSel.value, skipEmpty: skipEmpty.checked, ...extra };
    if (exclude.size) b.exclude = [...exclude];
    if (tplSel.value) b.templateId = tplSel.value;
    const bodyChanged = !currentTpl || bodyEl.value !== (currentTpl.body ?? '');
    if (bodyChanged) b.body = bodyEl.value;
    const subjChanged = !currentTpl || subject.value !== (currentTpl.subject ?? '');
    if (subjChanged && subject.value.trim()) b.subject = subject.value;
    return b;
  };
  let timer = null, seq = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(runPreview, 400); };
  chSel.addEventListener('change', schedule); toSel.addEventListener('change', schedule); bodyEl.addEventListener('input', schedule); subject.addEventListener('input', schedule); skipEmpty.addEventListener('change', schedule);
  async function runPreview() {
    if (!bodyEl.value.trim() && !tplSel.value) { summary.replaceChildren(el('p', { class: 'muted' }, 'כתוב הודעה כדי לראות את טבלת המקבלים.')); table.replaceChildren(); sendBtn.disabled = true; return; }
    const mine = ++seq;
    table.replaceChildren(skeleton(3));
    try {
      const r = await api('POST', '/api/admissions/message/preview', requestBody());
      if (mine !== seq) return;
      renderPreview(r);
    } catch (error) { if (mine === seq) { table.replaceChildren(el('p', { class: 'field-error' }, error.message)); sendBtn.disabled = true; } }
  }
  function renderPreview(r) {
    const c = r.counts;
    const byCh = Object.entries(c.byChannel).filter(([, n]) => n).map(([ch, n]) => `${n} ${channelLabel(ch)}`).join(' · ');
    summary.replaceChildren(
      ...(r.problems ?? []).map(p => el('p', { class: 'field-error' }, p)),
      el('div', { class: 'admf-bulk-counts' },
        el('span', { class: 'admf-bulk-count-ok' }, `${c.recipients} יקבלו`),
        el('span', {}, `${c.messages} הודעות${byCh ? ` (${byCh})` : ''}`),
        c.skipped ? el('span', { class: 'admf-bulk-count-skip' }, `${c.skipped} מדולגים`) : null,
        c.waTemplate ? el('span', { class: 'admf-tag' }, `${c.waTemplate} בתבנית וואטסאפ`) : null,
        c.waiting ? el('span', { class: 'admf-tag', title: 'ממתינים לתשובה שלנו' }, `${c.waiting} ממתינים` ) : null,
        c.emptyFields ? el('span', { class: 'admf-bulk-count-skip', title: 'שדה מיזוג ריק אצלם' }, `${c.emptyFields} עם שדה ריק`) : null));
    table.replaceChildren(el('div', { class: 'admf-bulk-rows' }, r.rows.map(row => bulkRow(row))));
    sendBtn.disabled = !r.canSend;
    sendBtn.querySelector('.btn-label').textContent = c.recipients ? `שליחה ל־${c.recipients} מקבלים (${c.messages} הודעות)` : 'שליחה';
  }
  function bulkRow(row) {
    const a = row.applicant;
    const dest = row.deliveries?.length
      ? el('span', { class: 'admf-bulk-dest' }, row.deliveries.map(dv => el('span', { class: 'admf-preview-chip' }, channelIcon(dv.channel, 12), `${whoText(dv.who) || ''} · ${dv.address}`, dv.via === 'template' ? el('span', { class: 'admf-tag' }, 'תבנית') : null)))
      : el('span', { class: 'admf-bulk-skip' }, icon('alert', { size: 13 }), row.skipped || 'מדולג');
    return el('div', { class: `admf-bulk-row${row.deliveries?.length ? '' : ' is-skip'}` },
      el('span', { class: 'admf-bulk-who' }, applicantName(a), a.no ? el('span', { class: 'adm-sub' }, ` מס׳ ${a.no}`) : null),
      dest,
      row.emptyFields?.length ? el('span', { class: 'admf-bulk-empty adm-sub' }, `ריק: ${row.emptyFields.join(', ')}`) : null,
      el('button', { type: 'button', class: 'admf-bulk-x icon-btn', 'aria-label': `הסרת ${applicantName(a)} מהרשימה`, title: 'הסרה מהרשימה', onclick: () => { exclude.add(a.id); runPreview(); } }, icon('x', { size: 15 })));
  }

  const progress = el('div', { class: 'admf-bulk-progress', role: 'status', hidden: true });
  async function send() {
    err.textContent = '';
    sendBtn.disabled = true;
    progress.hidden = false; progress.textContent = 'שולח…';
    try {
      let r = await api('POST', '/api/admissions/message/send', requestBody({ batchId }));
      while (r.sending) {
        await new Promise(res => setTimeout(res, 1200));
        r = await api('GET', href('/api/admissions/message/batch', { id: batchId }));
        progress.textContent = `נשלחו ${r.sent} מתוך ${r.total}${r.failed ? ` · ${r.failed} נכשלו` : ''}…`;
      }
      progress.hidden = true;
      finishReport(r);
      batchId = newKey();
    } catch (error) { progress.hidden = true; err.textContent = error.message; sendBtn.disabled = false; }
  }
  function finishReport(r) {
    const skipped = r.skipped ?? [];
    put(bodyWrap,
      el('div', { class: 'admf-bulk-done' },
        icon(r.failed ? 'alert' : 'checkCircle', { size: 28 }),
        el('h3', {}, r.failed ? `נשלחו ${r.sent} הודעות, ${r.failed} נכשלו` : `נשלחו ${r.sent} הודעות`),
        skipped.length ? el('div', { class: 'admf-bulk-skiplist' }, el('p', { class: 'muted' }, `${skipped.length} דולגו:`),
          el('ul', { class: 'plain-list' }, skipped.slice(0, 40).map(s => el('li', {}, el('strong', {}, s.name || s.applicantId), `: ${s.reason}`)))) : null,
        r.results?.some(x => x.status === 'failed') ? el('div', { class: 'admf-bulk-skiplist' }, el('p', { class: 'muted' }, 'נכשלו:'),
          el('ul', { class: 'plain-list' }, r.results.filter(x => x.status === 'failed').slice(0, 40).map(x => el('li', {}, el('strong', {}, x.name || x.applicantId), `: ${x.error || 'תקלה'}`)))) : null,
        el('div', { class: 'admf-set-foot' },
          r.failed ? el('a', { class: 'btn btn-quiet btn-sm', href: href('/admissions/messages', { tab: 'outbox', obstatus: 'failed' }) }, 'למסך היוצאות') : null,
          button('סגירה', () => d.close(), { variant: 'primary' }))));
    onDone?.();
  }
  const sendBtn = button('שליחה', send, { variant: 'primary', iconName: 'send' });
  sendBtn.disabled = true;
  d.root.querySelector('.dialog-foot')?.prepend(sendBtn);

  put(bodyWrap,
    el('p', { class: 'muted small' }, 'לכל מועמד הודעה אחת, בערוץ המתאים לו. עברו על טבלת המקבלים לפני השליחה.'),
    el('div', { class: 'admf-composer-row' }, field('תבנית', tplSel), field('ערוץ', chSel), field('אל מי', toSel)),
    field('נושא (למייל)', subject),
    field('הודעה', bodyEl), tokens,
    el('label', { class: 'check admf-bulk-skipempty' }, skipEmpty, el('span', {}, 'לדלג על מי שחסר לו שדה מיזוג')),
    summary, el('div', { class: 'admf-bulk-table-wrap' }, table), progress, err);
  return d;
}
