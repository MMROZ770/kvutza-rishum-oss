// קבלת תלמידים: תיק מועמד. כותרת, שבעת שלבי התהליך, פרטים (לעריכה), תנאים, בקשות השלמה, הטפסים,
// החלקים של שאר המודול (דירוג ואסיפה, התאמות, תכתובת, משרד) וההיסטוריה. פעולות מהירות דרך החלוניות המשותפות (adm-actions).
import { el, api, icon, button, menuButton, dialog, toast, field, input, select, textarea, errorState, skeleton, hebrewDate, phoneLink } from '../ui.mjs';
import { hebrewDateTime } from '../hebrew.mjs';
import { ctx } from '../ctx.mjs';
import { go, href, param } from '../nav.mjs';
import { DECISIONS, TRACKS, decisionLabel, trackLabel, applicantName } from '../adm-shared.mjs';
import * as admUi from '../adm-ui.mjs';
import { stageChip, gradeChip, missingChips, waitingBadge, applicantPhoto, conditionChip, eventText, eventActor } from '../adm-ui.mjs';
import { openDecision, openByGrade, openCondition, openRequest, openMilestone, openAssign, openTags, openTrack, openNote, openStage } from '../adm-actions.mjs';

const CARD_SECTIONS = [['flow', '../adm-card-flow.mjs'], ['match', '../adm-card-match.mjs'], ['thread', '../adm-card-thread.mjs'], ['office', '../adm-card-office.mjs']];
const DETAIL_FIELDS = [
  ['lastName', 'שם משפחה', 'text'], ['firstName', 'שם פרטי', 'text'], ['nickname', 'כינוי', 'text'], ['birthDate', 'תאריך לידה (לועזי)', 'date'],
  ['phone', 'טלפון התלמיד', 'tel'], ['email', 'מייל התלמיד', 'email'], ['city', 'עיר', 'text'], ['country', 'מדינה', 'text'],
  ['yeshiva', 'ישיבה', 'text'], ['fatherName', 'שם האב', 'text'], ['fatherPhone', 'טלפון האב', 'tel'], ['fatherEmail', 'מייל האב', 'email'],
  ['motherName', 'שם האם', 'text'], ['motherPhone', 'טלפון האם', 'tel'], ['motherEmail', 'מייל האם', 'email'], ['track', 'מסלול לינה ותשלום', 'track'],
];
const STEP_STATE = {
  done: { cls: 'done', mark: 'check', label: 'הושלם' }, part: { cls: 'part', mark: 'clock', label: 'חלקי' },
  wait: { cls: 'wait', mark: 'clock', label: 'ממתין' }, blocked: { cls: 'blocked', mark: 'lock', label: 'מעוכב' },
  skip: { cls: 'skip', mark: 'minus', label: 'לא רלוונטי' }, out: { cls: 'out', mark: 'x', label: '' },
};
const dayIso = v => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(v));
const hebDay = v => (v ? hebrewDate(dayIso(v)) : '');
const put = (node, ...kids) => node.replaceChildren(...kids.flat(Infinity).filter(c => c != null && c !== false && c !== ''));

let S = null;

export async function render(host, { segments, adm }) {
  S?.abort?.abort();
  const id = segments[0];
  S = { host, adm, id, data: null, names: {}, abort: new AbortController() };
  host.replaceChildren(el('div', { class: 'adm-cardpage' }, skeleton(8)));
  await load();
}

/** אותו מסך עם מועמד אחר (קודם / הבא): טוען מחדש במקום */
export async function update({ segments, adm }) {
  if (!S || !S.host.isConnected) return false;
  const id = segments[0];
  if (!id) return false;
  S.adm = adm; S.id = id;
  await load();
  return true;
}

async function load() {
  const mine = S;
  let data;
  try { data = await api('GET', `/api/admissions/applicant?id=${encodeURIComponent(S.id)}`); }
  catch (error) { if (S === mine && S.host.isConnected) S.host.replaceChildren(el('div', { class: 'adm-cardpage' }, errorState(error, () => load()))); return; }
  if (S !== mine || !S.host.isConnected) return;
  if (data.partial) { go('/admissions/grade', { a: S.id }, { replace: true }); return; }   // מי שרשאי רק לדרג: למסך הדירוג
  S.data = data;
  S.names = Object.fromEntries((data.staff ?? []).map(u => [u.id, u.name]));
  await draw();
}
const reload = () => load();

async function draw() {
  const { data } = S;
  const a = data.applicant;
  const page = el('div', { class: 'adm-cardpage' }, headerCard(a, data), stepsCard(data.steps ?? []), detailsCard(a),
    conditionsCard(a), requestsCard(a), formsCard(data), el('div', { class: 'adm-parts' }), historyCard(data));
  S.host.replaceChildren(page);
  if (data.mergedInto) page.prepend(el('div', { class: 'adm-banner' }, icon('info', { size: 16 }),
    el('span', {}, 'התיק מוזג לתיק ', el('a', { href: href(`/admissions/a/${data.mergedInto.id}`) }, `${data.mergedInto.name} (מס׳ ${data.mergedInto.no})`), '. השינויים נעשים שם.')));
  // החלקים של שאר המודול (דירוג ואסיפה, התאמות, תכתובת, משרד) — כל חלק טוען את עצמו
  const parts = page.querySelector('.adm-parts');
  for (const [, path] of CARD_SECTIONS) {
    try {
      const mod = await import(path);
      if (typeof mod.cardSection !== 'function') continue;
      const node = await mod.cardSection({ applicant: a, adm: S.adm, reload });
      if (node) parts.append(node);
    } catch (error) { console.error('adm card section', path, error); }
  }
}

// ===== כותרת =====
function headerCard(a, data) {
  const manage = !!S.adm.can.manage;
  const name = applicantName(a);
  const sub = [a.no ? `מס׳ ${a.no}` : null, a.yeshiva, a.city].filter(Boolean).join(' · ');
  const chips = [stageChip(a.stage, { manual: a.stageManual }), gradeChip(a.grade) ?? (a.gradeHint ? gradeChip(a.gradeHint, { hint: true }) : null),
    waitingBadge(a, { slaDays: data.slaDays ?? S.adm.settings.slaDays }),
    a.hold ? el('span', { class: 'adm-chip adm-cond-open adm-cond-blocks', title: a.holdNote || 'נעצר ידנית' }, icon('lock', { size: 12 }), 'נעצר ידנית') : null,
    data.student ? el('a', { class: 'adm-chip adm-stage-approved', href: `/students/${data.student.id}`, title: 'התלמיד נפתח במסד התלמידים' }, icon('user', { size: 12 }), data.student.name ?? 'תלמיד') : null].filter(Boolean);
  const miss = missingChips(a);
  return el('section', { class: 'card adm-chead' },
    el('div', { class: 'adm-chead-top' }, backNav(a)),
    el('div', { class: 'adm-chead-main' },
      applicantPhoto(a, { size: 72, className: 'adm-chead-photo' }),
      el('div', { class: 'adm-chead-id' },
        el('h2', { class: 'adm-chead-name' }, name, a.nickname ? el('span', { class: 'adm-sub' }, ` (${a.nickname})`) : null),
        el('p', { class: 'adm-chead-sub' }, sub),
        el('div', { class: 'adm-chips adm-chead-chips' }, chips),
        a.phone ? el('p', { class: 'adm-chead-contact' }, phoneLink(a.phone), a.email ? el('span', {}, ` · ${a.email}`) : null) : null,
        miss ? el('div', { class: 'adm-chead-missing' }, el('span', { class: 'adm-sub' }, 'חסר בתיק: '), miss) : null)),
    manage ? el('div', { class: 'adm-chead-acts toolbar' }, ...actions(a)) : null);
}
function backNav(a) {
  const nav = navIds();
  const i = nav ? nav.ids.indexOf(a.id) : -1;
  return el('div', { class: 'adm-cardnav' },
    el('a', { class: 'btn btn-quiet btn-sm', href: '/admissions' }, icon('chevronRight', { size: 16 }), el('span', { class: 'btn-label' }, 'לרשימה')),
    i > 0 ? el('a', { class: 'btn btn-quiet btn-sm', href: href(`/admissions/a/${nav.ids[i - 1]}`), title: 'הקודם ברשימה' }, icon('chevronRight', { size: 16 }), el('span', { class: 'btn-label' }, 'הקודם')) : null,
    i >= 0 && nav && i < nav.ids.length - 1 ? el('a', { class: 'btn btn-quiet btn-sm', href: href(`/admissions/a/${nav.ids[i + 1]}`), title: 'הבא ברשימה' }, el('span', { class: 'btn-label' }, 'הבא'), icon('chevronLeft', { size: 16 })) : null,
    i >= 0 && nav ? el('span', { class: 'adm-sub adm-cardnav-pos' }, `${i + 1} מתוך ${nav.ids.length}`) : null);
}
function navIds() {
  try { const raw = JSON.parse(sessionStorage.getItem('admListIds') ?? 'null'); return raw && Array.isArray(raw.ids) && raw.ids.includes(S.id) ? raw : null; } catch { return null; }
}
function actions(a) {
  const id = [a.id];
  const done = () => reload();
  const decisionItems = [...DECISIONS.map(d => [d.label, () => openDecision(id, { decision: d.key, current: a.decision, labelOf: () => applicantName(a), onDone: done })]),
    a.decision ? ['ביטול ההחלטה', () => clearDecision(a)] : null].filter(Boolean);
  return [
    menuButton('החלטה', decisionItems, { iconName: 'checkCircle', variant: 'primary', className: 'btn-sm' }),
    button('לפי הדרגה', () => openByGrade(id, { labelOf: () => applicantName(a), onDone: done }), { size: 'sm', iconName: 'sparkles', title: 'ההחלטה שהכללים מציעים לפי הדרגה' }),
    button('הודעה', () => message(a), { size: 'sm', iconName: 'send' }),
    menuButton('עוד', [
      ['תנאי קבלה', () => openCondition(id, { labelOf: () => applicantName(a), onDone: done }), 'lock'],
      ['בקשת השלמה', () => openRequest(id, { labelOf: () => applicantName(a), onDone: done }), 'reply'],
      ['אחראי', () => openAssign(id, { staff: S.data.staff, me: ctx.me?.id, current: a.assignedTo, labelOf: () => applicantName(a), onDone: done }), 'user'],
      ['תגיות', () => openTags(id, { known: [], present: a.tags ?? [], labelOf: () => applicantName(a), onDone: done }), 'star'],
      ['מסלול לינה ותשלום', () => openTrack(id, { current: a.track, labelOf: () => applicantName(a), onDone: done }), 'layout'],
      ['סימון: הגיע', () => openMilestone(id, 'arrived', { value: !a.arrivedAt, labelOf: () => applicantName(a), onDone: done }), 'check'],
      ['סימון: השתתף באסיפה', () => openMilestone(id, 'assembly', { value: !a.assemblyAt, labelOf: () => applicantName(a), onDone: done }), 'users'],
      ['עצירה ידנית של האישור לשיבוץ', () => openMilestone(id, 'hold', { value: !a.hold, labelOf: () => applicantName(a), onDone: done }), 'pause'],
      ['קביעת שלב ידנית', () => openStage(id, { current: a.stage, manual: a.stageManual, labelOf: () => applicantName(a), onDone: done }), 'edit'],
      ['הערה בתיק', () => openNote(id, { labelOf: () => applicantName(a), onDone: done }), 'edit'],
    ], { iconName: 'sliders', variant: 'quiet', className: 'btn-sm' }),
  ];
}
async function clearDecision(a) {
  try { await api('POST', '/api/admissions/decision', { ids: [a.id], decision: null }); toast('ההחלטה בוטלה'); reload(); }
  catch (e) { toast(e.message, { kind: 'error' }); }
}
async function message(a) {
  try {
    const m = await import('./adm-messages.mjs');
    if (typeof m.openMessage !== 'function') throw new Error('missing');
    await m.openMessage(a, { adm: S.adm, onDone: () => reload() });
  } catch (error) { if (error.message !== 'missing') console.error(error); go('/admissions/messages', { a: a.id }); }
}

// ===== שבעת השלבים =====
function stepsCard(steps) {
  const items = steps.map(step => {
    const st = STEP_STATE[step.state] ?? STEP_STATE.wait;
    const when = step.at ? `${hebDay(step.at)}${step.by && S.names[step.by] ? ` · ${S.names[step.by]}` : ''}` : '';
    const lines = (step.lines ?? []).map(l => el('li', { class: `adm-step-line ${l.done ? 'is-done' : l.waived ? 'is-waived' : l.blocks ? 'is-blocking' : 'is-open'}` },
      icon(l.done ? 'check' : l.waived ? 'minus' : l.blocks ? 'lock' : 'clock', { size: 13 }),
      el('span', {}, l.label, l.at ? el('span', { class: 'adm-sub' }, ` · ${hebDay(l.at)}${l.by && S.names[l.by] ? ` · ${S.names[l.by]}` : ''}`) : null)));
    return el('li', { class: `adm-step adm-step-${st.cls}` },
      el('span', { class: 'adm-step-dot', title: st.label, 'aria-label': st.label }, icon(st.mark, { size: 14 })),
      el('div', { class: 'adm-step-body' },
        el('div', { class: 'adm-step-head' }, el('strong', {}, step.label), when ? el('span', { class: 'adm-sub' }, when) : null),
        step.note ? el('p', { class: 'adm-step-note' }, step.note) : null,
        lines.length ? el('ul', { class: 'adm-step-lines plain-list' }, lines) : null));
  });
  return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'שלבי התהליך')),
    el('ol', { class: 'card-body adm-steps plain-list' }, items));
}

// ===== פרטים =====
function detailsCard(a) {
  const manage = !!S.adm.can.manage;
  const row = (label, value) => (value == null || value === '' ? null : el('div', { class: 'adm-detail' }, el('dt', {}, label), el('dd', {}, value)));
  const grid = el('dl', { class: 'adm-detail-grid' },
    row('שם מלא', applicantName(a)), row('כינוי', a.nickname),
    row('תאריך לידה', a.birthDate ? `${a.birthDate} (${hebrewDate(a.birthDate)})` : null),
    row('טלפון התלמיד', a.phone ? phoneLink(a.phone) : null), row('מייל התלמיד', a.email),
    row('עיר', a.city), row('מדינה', a.country), row('ישיבה', a.yeshiva), row('מסלול לינה ותשלום', a.track ? trackLabel(a.track) : null),
    row('שם האב', a.fatherName), row('טלפון האב', a.fatherPhone ? phoneLink(a.fatherPhone) : null), row('מייל האב', a.fatherEmail),
    row('שם האם', a.motherName), row('טלפון האם', a.motherPhone ? phoneLink(a.motherPhone) : null), row('מייל האם', a.motherEmail),
    row('אחראי', S.names[a.assignedTo]), (a.tags ?? []).length ? el('div', { class: 'adm-detail' }, el('dt', {}, 'תגיות'), el('dd', {}, el('span', { class: 'chips' }, a.tags.map(t => el('span', { class: 'tag' }, t))))) : null,
    a.note ? el('div', { class: 'adm-detail adm-detail-wide' }, el('dt', {}, 'הערה'), el('dd', {}, a.note)) : null);
  return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'פרטים'),
      manage ? el('div', { class: 'card-actions' }, button('עריכה', () => editDetails(a), { size: 'sm', variant: 'quiet', iconName: 'edit' })) : null),
    el('div', { class: 'card-body' }, grid));
}
function editDetails(a) {
  const nodes = {};
  const inputs = DETAIL_FIELDS.map(([key, label, type]) => {
    const node = type === 'track' ? select([['', 'לא ידוע'], ...TRACKS.map(t => [t.key, t.label])], { value: a[key] ?? '' })
      : type === 'date' ? input({ type: 'date', dir: 'ltr', value: a[key] ?? '' })
        : input({ type: type === 'tel' ? 'tel' : type === 'email' ? 'email' : 'text', dir: type === 'tel' || type === 'email' ? 'ltr' : null, value: a[key] ?? '', maxlength: 120 });
    nodes[key] = node;
    return field(label, node);
  });
  const note = textarea({ rows: 3, maxlength: 4000, value: a.note ?? '' });
  const err = el('p', { class: 'field-error', role: 'alert' });
  const d = dialog({ title: 'עריכת פרטים', size: 'lg',
    body: el('div', { class: 'adm-form' }, el('div', { class: 'form-grid' }, inputs), field('הערה בתיק', note), err),
    actions: [button('שמירה', async () => {
      err.textContent = '';
      const fields = {};
      for (const [key] of DETAIL_FIELDS) { const v = nodes[key].value.trim(); if (v !== (a[key] ?? '')) fields[key] = v; }
      if ((note.value.trim()) !== (a.note ?? '')) fields.note = note.value.trim();
      if (!Object.keys(fields).length) { d.close(); return; }
      try { await api('POST', '/api/admissions/applicant/save', { id: a.id, fields }); d.close(); toast('הפרטים עודכנו'); reload(); }
      catch (e) { err.textContent = e.message; }
    }, { variant: 'primary', iconName: 'check' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  return d;
}

// ===== תנאים =====
// חתימה באתר: "תנאים" (או "תנאי אחר" שסומן לחתימה) עם נוסח נחתמים באזור האישי של המועמד. משכון לא נחתם באתר.
const signableOnline = c => !!c && c.kind !== 'deposit' && (c.kind === 'terms' || c.signable === true) && !!String(c.terms ?? '').trim();
const SIGN_ROLE = { parent: 'הורה', student: 'תלמיד' };
const signedLine = s => `נחתם על ידי ${s.name} (${SIGN_ROLE[s.role] ?? 'הורה'}), ${hebrewDateTime(s.at)}`;
// משכון: הסכום והמטבע (₪ או $)
const MONEY = { ILS: '₪', USD: '$' };
const moneyText = (amount, currency) => (amount == null ? '' : `${MONEY[currency] ?? '₪'}${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
const baseText = kind => admUi.EVENT_TEXTS?.[kind] ?? (() => '');
const addedText = baseText('condition.added');
const doneText = baseText('condition.done');
const changedText = baseText('condition.changed');
admUi.registerEventTexts?.({
  'condition.signed': d => `${d.text ? `"${d.text}": ` : ''}נחתם באתר על ידי ${d.name ?? ''} (${SIGN_ROLE[d.role] ?? 'הורה'})${d.contact ? `, אומת דרך ${d.contact}` : ''}`,
  'condition.added': (d, e, o) => `${addedText(d, e, o)}${d.online ? (d.signer === 'student' ? ' · לחתימת התלמיד באתר' : ' · לחתימת ההורים באתר') : d.amount != null ? ` · ${moneyText(d.amount, d.currency)}` : ''}`,
  'condition.done': (d, e, o) => `${doneText(d, e, o)}${d.amount != null ? ` (${moneyText(d.amount, d.currency)})` : ''}`,
  'condition.changed': (d, e, o) => `${changedText(d, e, o)}${d.signatureCleared ? ' · החתימה הקודמת נשמרה, ונדרשת חתימה חדשה באתר' : d.termsChanged ? ' · נוסח התנאים לחתימה עודכן' : ''}${d.amount !== undefined ? ` · סכום המשכון: ${moneyText(d.amount, d.currency) || 'נמחק'}` : ''}`,
});
/** מצב התנאי מתחת לשורה: משכון (הסכום ומתי ניתן), או החתימה באתר: ממתין לחתימה, או מי חתם ומתי עם הנוסח שנחתם (וחתימות קודמות) */
function signState(a, c) {
  const rows = [];
  if (c.kind === 'deposit') {
    const given = c.status === 'done';
    if (c.amount != null || given) rows.push(el('div', { class: `adm-cond-sign${given ? ' is-signed' : ''}` }, icon(given ? 'check' : 'clock', { size: 14 }),
      el('span', {}, [`משכון${c.amount != null ? `: ${moneyText(c.amount, c.currency)}` : ''}`, given ? (c.doneAt ? `ניתן ב־${hebDay(c.doneAt)}` : 'ניתן') : c.status === 'open' ? 'עוד לא ניתן' : null].filter(Boolean).join(' · '))));
  } else if (c.signed) {
    rows.push(el('div', { class: 'adm-cond-sign is-signed' }, icon('check', { size: 14 }), el('span', {}, signedLine(c.signed)),
      button('הנוסח שנחתם', () => showSigned(a, c, c.signed, c.termsSnapshot), { size: 'sm', variant: 'quiet', iconName: 'file' })));
  } else if (c.status === 'open' && signableOnline(c)) {
    rows.push(el('div', { class: 'adm-cond-sign' }, icon('clock', { size: 14 }),
      el('span', {}, c.signer === 'student' ? 'ממתין לחתימת התלמיד באזור האישי באתר' : 'ממתין לחתימת ההורים באזור האישי באתר')));
  }
  for (const old of (c.signedBefore ?? []).slice().reverse()) {
    rows.push(el('div', { class: 'adm-cond-sign is-old' }, icon('minus', { size: 14 }), el('span', {}, `חתימה קודמת: ${signedLine(old)}`),
      button('הנוסח', () => showSigned(a, c, old, old.termsSnapshot), { size: 'sm', variant: 'quiet', iconName: 'file' })));
  }
  return rows.length ? el('div', { class: 'adm-cond-signs' }, rows) : null;
}
/** הנוסח המדויק שנחתם, עם מי, מתי, דרך איזה פרט קשר ומאיזו כתובת */
function showSigned(a, c, sig, text) {
  const via = sig.contact?.value ? (sig.contact.kind === 'phone' ? phoneLink(sig.contact.value) : sig.contact.value) : null;
  const row = (label, value) => (value ? el('div', { class: 'adm-detail' }, el('dt', {}, label), el('dd', {}, value)) : null);
  const d = dialog({ title: 'הנוסח שנחתם', size: 'lg',
    body: el('div', { class: 'adm-form' },
      el('p', { class: 'adm-who' }, icon('user', { size: 16 }), el('span', {}, `${applicantName(a)} · ${c.text || 'תנאים'}`)),
      el('dl', { class: 'adm-detail-grid' }, row('החותם/ת', sig.name), row('חתם/ה בתור', SIGN_ROLE[sig.role] ?? 'הורה'), row('מתי', hebrewDateTime(sig.at)),
        row('אומת דרך', via), row('כתובת IP', sig.ip ? el('span', { dir: 'ltr' }, sig.ip) : null)),
      el('div', { class: 'adm-signed-text', tabindex: '0', role: 'region', 'aria-label': 'הנוסח שנחתם' }, text ?? ''),
      sig === c.signed && (c.terms ?? '') !== (text ?? '') ? el('p', { class: 'field-hint' }, icon('info', { size: 14 }), ' הנוסח שבתנאי השתנה מאז החתימה. החתימה נשארת על הנוסח שלמעלה.') : null),
    actions: [button('סגירה', () => d.close(), { variant: 'quiet' })] });
  return d;
}
function conditionsCard(a) {
  const conds = a.conditions ?? [];
  const manage = !!S.adm.can.manage;
  if (!conds.length && a.decision !== 'conditional' && !manage) return null;
  const list = conds.length ? el('ul', { class: 'plain-list adm-cond-list' }, conds.map(c => el('li', { class: 'adm-cond-row' },
    conditionChip(c), c.note ? el('span', { class: 'adm-sub' }, c.note) : null,
    manage ? button('עריכה', () => openCondition([a.id], { condition: c, labelOf: () => applicantName(a), onDone: () => reload() }), { size: 'sm', variant: 'quiet' }) : null,
    signState(a, c))))
    : el('p', { class: 'muted' }, a.decision === 'conditional' ? 'התקבל בתנאי, ועוד לא נרשם תנאי.' : 'אין תנאים.');
  if (!conds.length && a.decision !== 'conditional') return null;
  return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'תנאי קבלה'),
      manage ? el('div', { class: 'card-actions' }, button('תנאי חדש', () => openCondition([a.id], { labelOf: () => applicantName(a), onDone: () => reload() }), { size: 'sm', variant: 'quiet', iconName: 'plus' })) : null),
    el('div', { class: 'card-body' }, list));
}

// ===== בקשות השלמה =====
function requestsCard(a) {
  const reqs = a.requests ?? [];
  if (!reqs.length) return null;
  const manage = !!S.adm.can.manage;
  const open = reqs.filter(r => !r.doneAt);
  const list = el('ul', { class: 'plain-list adm-req-list' }, reqs.map(r => el('li', { class: `adm-req ${r.doneAt ? 'is-done' : 'is-open'}` },
    icon(r.doneAt ? 'check' : 'clock', { size: 14 }),
    el('div', {}, el('span', {}, r.text || 'השלמת שאלות מהטופס'),
      el('span', { class: 'adm-sub' }, `${hebDay(r.at)}${r.doneAt ? ` · התקבל ${hebDay(r.doneAt)}` : ''}`)),
    manage && !r.doneAt ? button('סמן שהתקבל', () => markRequestDone(a.id, r.id), { size: 'sm', variant: 'quiet' }) : null)));
  return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, `בקשות השלמה${open.length ? ` (${open.length} פתוחות)` : ''}`)),
    el('div', { class: 'card-body' }, list));
}
async function markRequestDone(id, requestId) {
  try { await api('POST', '/api/admissions/request/done', { id, requestId }); toast('הבקשה סומנה כהושלמה'); reload(); }
  catch (e) { toast(e.message, { kind: 'error' }); }
}

// ===== הטפסים =====
const SUB_KIND = { applicant: 'שאלון', recommendation: 'המלצה' };
const LINK_STATE = { auto: 'שויך אוטומטית', pending: 'ממתין לאישור התאמה', unmatched: 'לא שויך', manual: 'שויך ידנית', invite: 'מהזמנה' };
function formsCard(data) {
  const subs = data.submissions ?? [];
  if (!subs.length) return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'טפסים')),
    el('div', { class: 'card-body' }, el('p', { class: 'muted' }, 'עוד לא התקבל שאלון או המלצה בתיק.')));
  const rows = subs.map(s => {
    const body = el('div', { class: 'adm-sub-answers', hidden: true });
    let loaded = false;
    const head = el('button', { type: 'button', class: 'adm-sub-head', 'aria-expanded': 'false', onclick: async () => {
      body.hidden = !body.hidden; head.setAttribute('aria-expanded', String(!body.hidden));
      if (!body.hidden && !loaded) { loaded = true; await loadSubmission(s.id, body); }
    } },
      icon('chevronDown', { size: 16 }),
      el('span', { class: 'adm-sub-title' }, el('strong', {}, s.formTitle || SUB_KIND[s.kind] || 'טופס'),
        el('span', { class: 'adm-sub' }, [SUB_KIND[s.kind] ?? s.kind, s.submittedAt ? hebDay(s.submittedAt) : 'טיוטה', s.by ? `מאת ${s.by}` : null].filter(Boolean).join(' · '))),
      el('span', { class: 'adm-chips' },
        s.verified ? el('span', { class: 'adm-chip adm-cond-done', title: 'פרט קשר אומת בקוד' }, icon('check', { size: 12 }), 'מאומת') : null,
        s.linkState && s.linkState !== 'auto' ? el('span', { class: 'adm-chip adm-miss' }, LINK_STATE[s.linkState] ?? s.linkState) : null));
    return el('div', { class: 'adm-sub-row' }, head, body);
  });
  return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'טפסים'),
      subs.filter(s => s.kind === 'applicant' && s.status === 'submitted').length > 1 ? el('span', { class: 'adm-chip adm-miss' }, 'מולא יותר מפעם אחת') : null),
    el('div', { class: 'card-body adm-subs' }, rows));
}
async function loadSubmission(id, body) {
  body.replaceChildren(skeleton(3));
  try {
    const r = await api('GET', `/api/admissions/submission?id=${encodeURIComponent(id)}`);
    const answers = r.answers ?? [];
    if (!answers.length) { body.replaceChildren(el('p', { class: 'muted' }, 'אין תשובות להצגה.')); return; }
    put(body, el('dl', { class: 'adm-detail-grid adm-ans-grid' }, answers.map(x => el('div', { class: 'adm-detail' },
      el('dt', {}, x.label ?? x.id), el('dd', {}, x.hidden ? el('span', { class: 'muted' }, 'מוסתר') : (x.text ?? ''))))),
      (r.files ?? []).length ? el('p', { class: 'adm-sub' }, `קבצים מצורפים: ${r.files.length}`) : null);
  } catch (error) { body.replaceChildren(el('p', { class: 'field-error' }, error.message)); }
}

// ===== היסטוריה =====
function historyCard(data) {
  const events = data.events ?? [];
  const items = events.map(e => {
    const who = eventActor(e, S.names);
    return el('li', { class: 'adm-ev' },
      el('span', { class: 'adm-ev-dot', 'aria-hidden': 'true' }),
      el('div', { class: 'adm-ev-body' },
        el('span', { class: 'adm-ev-text' }, eventText(e, { names: S.names })),
        el('span', { class: 'adm-sub' }, [hebrewDateTime(e.at), who].filter(Boolean).join(' · '))));
  });
  return el('section', { class: 'card adm-sec' },
    el('header', { class: 'card-head' }, el('h2', {}, 'היסטוריה')),
    el('div', { class: 'card-body' }, events.length ? el('ol', { class: 'plain-list adm-events' }, items) : el('p', { class: 'muted' }, 'אין עדיין רישומים.')));
}
