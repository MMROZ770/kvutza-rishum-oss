// קבלת תלמידים, חלק F: התכתובת עם המועמד בתוך תיק המועמד (cardSection), ורכיבי התכתובת המשותפים:
//   CHANNEL / whoText            שם הערוץ והסמל, ומי כתב (התלמיד / האב / האם / אנחנו)
//   loadMsgMeta()                התבניות, שדות המיזוג, הערוצים והנמענים (נטען פעם אחת, מתרענן אחרי עריכה)
//   threadItem(item)             בועת הודעה אחת בשרשור (נכנסת / יוצאת / נכשלה / הערה פנימית)
//   buildComposer(...)           תיבת כתיבה: ערוץ, נמען, תבנית, שדות מיזוג, תצוגה מקדימה של הנוסח, שליחה
//   cardSection(...)             החלק בתיק: השרשור כצ׳אט, תג ההמתנה עם "לא דורש תשובה", ותיבת הכתיבה
// הכל בעברית, מימין לשמאל, בלי style= בתוך מחרוזות HTML ובלי סקריפט מוטבע (CSP): el() עם אובייקט style או מחלקות.
import { el, api, icon, button, dialog, toast, field, input, select, textarea, skeleton, hebrewDateTime, phoneLink, newKey } from './ui.mjs';
import { href } from './nav.mjs';
import { applicantName } from './adm-shared.mjs';
import { applicantPhoto, waitingBadge } from './adm-ui.mjs';

// ===== ערוצים ומי כתב =====
export const CHANNEL = {
  email: { label: 'מייל', icon: 'mail' },
  sms: { label: 'SMS', icon: 'message' },
  whatsapp: { label: 'וואטסאפ', icon: 'chat' },
  site: { label: 'האזור האישי', icon: 'home' },
  note: { label: 'הערה פנימית', icon: 'edit' },
};
export const channelLabel = ch => CHANNEL[ch]?.label ?? ch;
export const channelIcon = (ch, size = 15) => icon(CHANNEL[ch]?.icon ?? 'message', { size });
const WHO = { student: 'התלמיד', father: 'האב', mother: 'האם', other: 'פרט קשר בתיק', unknown: 'כתובת שאינה בתיק', us: 'אנחנו', note: 'הערה פנימית' };
export const whoText = w => WHO[w] ?? '';

const AUDIENCES = [
  ['reach', 'התלמיד, ואם אין לו כתובת: ההורים'], ['student', 'התלמיד בלבד'],
  ['parents', 'ההורים'], ['all', 'התלמיד וההורים'], ['verified', 'רק פרטי קשר שאומתו בקוד'],
];
function channelOptions(channels = {}) {
  return [
    ['auto', 'הערוץ הטוב ביותר'],
    ['email', channels.email?.configured ? 'מייל' : 'מייל (לא מוגדר בשרת)'],
    ['whatsapp', channels.whatsapp?.connected ? 'וואטסאפ' : 'וואטסאפ (לא מחובר)'],
    ['sms', channels.sms?.configured ? 'SMS' : 'SMS (לא מוגדר בשרת)'],
  ];
}

// ===== התבניות ושדות המיזוג =====
let metaCache = { at: 0, p: null };
/** התבניות, שדות המיזוג, הערוצים והנמענים. fresh אחרי עריכת תבנית. */
export function loadMsgMeta({ fresh = false } = {}) {
  if (fresh || !metaCache.p || Date.now() - metaCache.at > 20_000) {
    metaCache = { at: Date.now(), p: api('GET', '/api/admissions/templates').catch(error => { metaCache.p = null; throw error; }) };
  }
  return metaCache.p;
}
export const clearMsgMeta = () => { metaCache = { at: 0, p: null }; };

// ===== בועת הודעה בשרשור =====
const snippet = (s, n = 400) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const STATUS_WORD = { queued: 'בשליחה…', failed: 'נכשלה', sent: 'נשלח', received: '' };
const DELIVERY_WORD = { delivered: 'נמסר', read: 'נקרא' };

/** בועת הודעה אחת. onRetry(id): ניסיון חוזר להודעה שנכשלה (רק אם יש הרשאת ניהול). */
export function threadItem(m, { onRetry = null } = {}) {
  if (m.channel === 'note') {
    return el('div', { class: 'admf-msg admf-msg-note' },
      el('div', { class: 'admf-note-body' }, icon('edit', { size: 14 }), el('span', {}, snippet(m.body, 1500))),
      el('div', { class: 'admf-msg-meta' }, [m.by, m.at ? hebrewDateTime(m.at) : null].filter(Boolean).join(' · ')));
  }
  const inbound = m.direction === 'in';
  const failed = m.status === 'failed';
  const who = inbound ? whoText(m.who) : m.by || whoText('us');
  const head = el('div', { class: 'admf-msg-head' },
    channelIcon(m.channel),
    el('span', { class: 'admf-msg-who' }, who || whoText(inbound ? 'unknown' : 'us')),
    m.auto ? el('span', { class: 'admf-tag' }, 'אוטומטי') : null,
    m.template ? el('span', { class: 'admf-tag', title: 'נשלח מתבנית' }, m.template) : null);
  const body = el('div', { class: 'admf-msg-text' },
    m.subject && m.channel === 'email' ? el('div', { class: 'admf-msg-subject' }, m.subject) : null,
    el('div', { class: 'admf-msg-body' }, snippet(m.body, 4000) || el('span', { class: 'muted' }, '(אין טקסט)')));
  const meta = el('div', { class: 'admf-msg-meta' },
    m.at ? el('span', {}, hebrewDateTime(m.at)) : null,
    m.address ? el('span', { class: 'ltr admf-msg-addr' }, m.address) : null,
    !inbound && !failed && m.delivery ? el('span', { class: 'admf-deliv' }, DELIVERY_WORD[m.delivery]) : null,
    !inbound && m.status === 'queued' ? el('span', { class: 'admf-queued' }, STATUS_WORD.queued) : null,
    m.link ? el('a', { class: 'admf-msg-link', href: m.link }, icon('external', { size: 13 }), 'לשרשור המייל') : null);
  const err = failed ? el('div', { class: 'admf-msg-error', role: 'alert' },
    icon('alert', { size: 14 }), el('span', {}, `ההודעה לא נשלחה: ${m.error || 'תקלה בשליחה'}`),
    onRetry ? button('ניסיון חוזר', () => onRetry(m.id), { size: 'sm', variant: 'quiet', iconName: 'refresh' }) : null) : null;
  return el('div', { class: `admf-msg ${inbound ? 'admf-msg-in' : 'admf-msg-out'}${failed ? ' admf-msg-failed' : ''}` }, head, body, meta, err);
}

// ===== תיבת הכתיבה =====
function insertToken(fieldEl, token) {
  fieldEl.focus();
  const s = fieldEl.selectionStart ?? fieldEl.value.length;
  const e = fieldEl.selectionEnd ?? fieldEl.value.length;
  fieldEl.value = fieldEl.value.slice(0, s) + token + fieldEl.value.slice(e);
  const pos = s + token.length;
  try { fieldEl.setSelectionRange(pos, pos); } catch { /* ללא בחירה */ }
  fieldEl.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * תיבת כתיבה למועמד אחד: בחירת ערוץ ונמען, תבנית, שדות מיזוג, תצוגה מקדימה של הנוסח המדויק שיישלח, ושליחה.
 * @param {object} applicant brief של המועמד (id, firstName…)
 * @param {object} adm { can: { manage } }
 * @param {object} data { contacts, channels, replies } מתוך /thread · meta מתוך loadMsgMeta
 * @param {{ defaults?: { channel, to }, onSent?: (result) => void, autoPreview?: boolean }} options
 * @returns {HTMLElement}
 */
export function buildComposer({ applicant, adm, channels = {}, meta, defaults = {}, onSent, autoPreview = true } = {}) {
  const templates = (meta?.templates ?? []).filter(t => t.active);
  const fields = meta?.fields ?? [];
  let batchId = newKey();
  let lastField = null;

  const tplSel = select([['', 'בלי תבנית'], ...templates.map(t => [t.id, t.title])], { 'aria-label': 'תבנית' });
  const chSel = select(channelOptions(channels), { value: defaults.channel ?? 'auto', 'aria-label': 'ערוץ' });
  const toSel = select(AUDIENCES, { value: defaults.to ?? 'reach', 'aria-label': 'אל מי' });
  const subject = input({ maxlength: 250, placeholder: 'נושא (למייל)', 'aria-label': 'נושא ההודעה למייל' });
  const bodyEl = textarea({ rows: 5, maxlength: 5000, placeholder: 'כתיבת ההודעה…', 'aria-label': 'נוסח ההודעה' });
  subject.addEventListener('focus', () => { lastField = subject; });
  bodyEl.addEventListener('focus', () => { lastField = bodyEl; });

  let currentTpl = null;
  const applyTemplate = () => {
    currentTpl = templates.find(t => t.id === tplSel.value) ?? null;
    if (currentTpl) { bodyEl.value = currentTpl.body ?? ''; subject.value = currentTpl.subject ?? ''; }
    schedulePreview();
  };
  tplSel.addEventListener('change', applyTemplate);

  const tokens = el('div', { class: 'admf-tokens' }, el('span', { class: 'admf-tokens-label' }, 'הוספת שדה:'),
    fields.map(f => el('button', { type: 'button', class: 'admf-token', title: f.label,
      onclick: () => insertToken(lastField === subject ? subject : bodyEl, f.token) }, f.token)));

  const preview = el('div', { class: 'admf-preview', 'aria-live': 'polite' });
  const err = el('p', { class: 'field-error', role: 'alert' });

  const requestBody = (extra = {}) => {
    const b = { ids: [applicant.id], channel: chSel.value, to: toSel.value, ...extra };
    if (tplSel.value) b.templateId = tplSel.value;
    const bodyChanged = !currentTpl || bodyEl.value !== (currentTpl.body ?? '');
    if (bodyChanged) b.body = bodyEl.value;
    const subjChanged = !currentTpl || subject.value !== (currentTpl.subject ?? '');
    if (subjChanged && subject.value.trim()) b.subject = subject.value;
    return b;
  };

  const switchChannel = ch => { chSel.value = ch; schedulePreview(); };
  const renderPreview = r => {
    const row = r.rows?.[0];
    const kids = [];
    for (const p of r.problems ?? []) kids.push(el('p', { class: 'field-error' }, p));
    if (row && row.deliveries?.length) {
      kids.push(el('div', { class: 'admf-preview-to' }, row.deliveries.map(d => el('span', { class: 'admf-preview-chip' },
        channelIcon(d.channel, 13), `${whoText(d.who) || ''} · ${d.address}`,
        d.via === 'template' ? el('span', { class: 'admf-tag' }, 'תבנית וואטסאפ') : null,
        d.oneWay ? el('span', { class: 'admf-tag', title: 'מספר ישראלי: הודעה בכיוון אחד' }, 'כיוון אחד') : null))));
      kids.push(el('div', { class: 'admf-preview-text' }, row.text || el('span', { class: 'muted' }, '(אחרי מילוי השדות לא נשאר טקסט)')));
      if (row.emptyFields?.length) kids.push(el('p', { class: 'admf-preview-note' }, `שדות ריקים אצלו: ${row.emptyFields.join(', ')}`));
    } else if (row) {
      kids.push(el('p', { class: 'admf-preview-skip' }, icon('alert', { size: 14 }), row.skipped || 'אין כתובת שאפשר לשלוח אליה'));
    }
    for (const n of row?.notes ?? []) kids.push(el('p', { class: 'admf-preview-note' }, n));
    // מחוץ לחלון 24 השעות של וואטסאפ: רק תבנית יכולה לצאת. מציעים SMS או מייל.
    const waWindow = chSel.value === 'whatsapp' && (row?.deliveries?.some(d => d.via === 'template') || /24 השעות|תבנית מאושרת/.test(row?.skipped ?? '') || (row?.notes ?? []).some(n => /24 השעות|תבנית מאושרת/.test(n)));
    if (waWindow) kids.push(el('div', { class: 'admf-wa-window' },
      el('span', {}, 'מחוץ לחלון 24 השעות של וואטסאפ: רק תבנית מאושרת יכולה לצאת.'),
      channels.sms?.configured ? button('לשלוח ב־SMS', () => switchChannel('sms'), { size: 'sm', variant: 'quiet' }) : null,
      channels.email?.configured ? button('לשלוח במייל', () => switchChannel('email'), { size: 'sm', variant: 'quiet' }) : null));
    preview.replaceChildren(kids.length ? el('div', {}, kids) : el('p', { class: 'muted' }, 'כתוב הודעה כדי לראות לאן היא תלך ומה בדיוק ייכתב.'));
    sendBtn.disabled = !(r.canSend);
  };

  let timer = null;
  let seq = 0;
  async function runPreview() {
    if (!bodyEl.value.trim() && !tplSel.value) { preview.replaceChildren(el('p', { class: 'muted' }, 'כתוב הודעה כדי לראות לאן היא תלך ומה בדיוק ייכתב.')); sendBtn.disabled = true; return; }
    const mine = ++seq;
    preview.classList.add('is-loading');
    try {
      const r = await api('POST', '/api/admissions/message/preview', requestBody());
      if (mine !== seq) return;
      renderPreview(r);
    } catch (error) { if (mine === seq) preview.replaceChildren(el('p', { class: 'field-error' }, error.message)); }
    finally { if (mine === seq) preview.classList.remove('is-loading'); }
  }
  const schedulePreview = () => { if (!autoPreview) return; clearTimeout(timer); timer = setTimeout(runPreview, 400); };
  chSel.addEventListener('change', schedulePreview);
  toSel.addEventListener('change', schedulePreview);
  bodyEl.addEventListener('input', schedulePreview);
  subject.addEventListener('input', schedulePreview);

  const send = async () => {
    err.textContent = '';
    try {
      const r = await api('POST', '/api/admissions/message/send', requestBody({ batchId }));
      const first = r.results?.[0] ?? null;
      if (!first) { err.textContent = r.skipped?.[0]?.reason ?? 'לא יצאה הודעה'; return; }
      if (first.status === 'failed') { err.textContent = `ההודעה לא נשלחה: ${first.error ?? 'תקלה'}`; onSent?.(r); return; }
      toast(r.sent > 1 ? `נשלחו ${r.sent} הודעות` : 'ההודעה נשלחה');
      bodyEl.value = ''; subject.value = ''; tplSel.value = ''; currentTpl = null; batchId = newKey();
      preview.replaceChildren(); sendBtn.disabled = true;
      onSent?.(r);
    } catch (error) { err.textContent = error.message; }
  };
  const sendBtn = button('שליחה', send, { variant: 'primary', iconName: 'send' });
  sendBtn.disabled = true;

  if (autoPreview) runPreview();
  return el('div', { class: 'admf-composer' },
    el('div', { class: 'admf-composer-row' }, field('תבנית', tplSel), field('ערוץ', chSel), field('אל מי', toSel)),
    field('נושא (למייל)', subject),
    field('הודעה', bodyEl),
    tokens,
    el('div', { class: 'admf-preview-wrap' }, el('span', { class: 'admf-preview-label' }, 'כך תיראה ההודעה אצל המועמד:'), preview),
    err,
    el('div', { class: 'admf-composer-foot' }, sendBtn));
}

// ===== החלק בתיק המועמד =====
/**
 * התכתובת של המועמד כצ׳אט: מי כתב, סמל הערוץ, הזמן (תאריך עברי ושעה), נכנסת מול יוצאת, נכשלת עם הסיבה,
 * תיבת כתיבה עם בחירת ערוץ, תבנית ותצוגה מקדימה, ותג "ממתין לתשובה" עם "לא דורש תשובה".
 * @param {{ applicant: object, adm: object, reload: () => Promise<void> }} context
 * @returns {Promise<HTMLElement | null>}
 */
export async function cardSection({ applicant, adm, reload }) {
  const root = el('section', { class: 'card adm-sec admf-thread' });
  const manage = !!adm?.can?.manage;

  const act = async (fn) => { try { await fn(); } catch (error) { toast(error.message, { kind: 'error' }); } };
  const retry = id => act(async () => { await api('POST', '/api/admissions/message/retry', { id }); toast('נשלח שוב'); await draw(); });

  async function draw() {
    let data, meta;
    try { [data, meta] = await Promise.all([api('GET', `/api/admissions/thread?id=${encodeURIComponent(applicant.id)}`), loadMsgMeta().catch(() => null)]); }
    catch (error) { root.replaceChildren(el('header', { class: 'card-head' }, el('h2', {}, 'תכתובת')), el('div', { class: 'card-body' }, el('p', { class: 'field-error', role: 'alert' }, error.message))); return; }

    const waiting = data.waitingSince
      ? el('div', { class: 'admf-waiting' }, waitingBadge({ waitingSince: data.waitingSince }, { slaDays: data.slaDays }),
        manage ? button('לא דורש תשובה', () => act(async () => { await api('POST', '/api/admissions/message/handled', { applicantId: applicant.id }); toast('סומן שאינו דורש תשובה'); await reload?.(); }), { size: 'sm', variant: 'quiet', iconName: 'check' }) : null)
      : (manage ? el('div', { class: 'admf-waiting' }, el('span', { class: 'muted small' }, 'לא ממתין לתשובה'),
        button('סימון ממתין לתשובה', () => act(async () => { await api('POST', '/api/admissions/message/waiting', { applicantId: applicant.id }); toast('סומן כממתין לתשובה'); await reload?.(); }), { size: 'sm', variant: 'quiet', iconName: 'clock' })) : null);

    const items = data.items ?? [];
    const chat = items.length
      ? el('div', { class: 'admf-chat' }, items.map(m => threadItem(m, { onRetry: manage ? retry : null })))
      : el('p', { class: 'muted admf-chat-empty' }, 'עוד לא התקבלה או נשלחה הודעה בתיק הזה.');

    const notes = (data.notes ?? []).length ? el('p', { class: 'admf-notes' }, icon('info', { size: 14 }), el('span', {}, data.notes.join(' · '))) : null;

    const composer = manage && data.can?.send
      ? buildComposer({ applicant, adm, channels: data.channels, meta, onSent: () => reload?.() })
      : (!manage ? el('p', { class: 'muted small' }, 'כתיבת הודעה דורשת הרשאת ניהול של הקבלה.') : null);

    root.replaceChildren(
      el('header', { class: 'card-head' }, el('h2', {}, 'תכתובת'),
        el('div', { class: 'card-actions' },
          el('a', { class: 'btn btn-quiet btn-sm', href: href('/admissions/messages', { tab: 'waiting' }) }, icon('maximize', { size: 16 }), el('span', { class: 'btn-label' }, 'מסך התכתובת')),
          button('רענון', () => act(draw), { size: 'sm', variant: 'quiet', iconName: 'refresh' }))),
      el('div', { class: 'card-body admf-thread-body' }, waiting, notes, chat, composer));
  }

  await draw();
  return root;
}
