// הודעות סמס: שיחות נכנסות, שליחה לרבים (עם סינון חכם ובחירה ידנית), היסטוריה ומעקב "קריאה למשגיח".
// כתובות: /sms?tab=inbox&conv=<איש קשר> · /sms?tab=send&students=a,b · /sms?tab=history&message=<מזהה>
import { el, api, load as cached, peek, warm, icon, button, field, input, select, textarea, tabs, toast, dialog, confirmDialog, emptyState, skeleton, pctBlock, hebrewDateTime,
  avatar, formatPhone, selectionBar, newKey, loadPref, savePref, fitViewport } from '../ui.mjs';
import { ctx } from '../ctx.mjs';
import { openFilterDialog, filterSummary, filterLookups } from '../filter-builder.mjs';
import { normalizeFilter, PERIODS } from '../filter-core.mjs';
import { screen } from './common.mjs';
import { setParams, param, paramList, href, go } from '../nav.mjs';
import { studentPicker } from './picker.mjs';
import { smsPreset } from '../sms-preset.mjs';
import { createApprovalButton } from '../approval-extras.mjs';
import { testGroupLabel } from '../ui-labels.mjs';

const TABS = [['inbox', 'שיחות סמס', 'sms.inbox'], ['wa', 'וואטסאפ', 'sms.inbox'], ['send', 'שליחה לרבים', 'messages.send'], ['history', 'הודעות לרבים שנשלחו', 'messages.send']];
const CHANNELS = [['smsStudent', 'סמס לתלמיד', 'phone'], ['smsParents', 'סמס להורים', 'parentsPhones'], ['emailStudent', 'מייל לתלמיד', 'email'], ['emailParents', 'מייל להורים', 'parentsEmails'],
  ['waStudent', 'וואטסאפ לתלמיד', 'waPhone'], ['waParents', 'וואטסאפ להורים', 'waPhones']];
const STATUS_LABEL = { sent: 'נשלח', failed: 'נכשל', uncertain: 'לא ודאי', queued: 'ממתין', sending: 'בשליחה', skipped: 'דולג', waiting: 'ממתין לאישור תבנית' };
const segments = text => (text.length <= 70 ? 1 : Math.ceil(text.length / 67));
// A saved view chosen on the send tab: its filters wait for the drawing that its own address brings (public/saved-views.mjs goes
// there right after apply). They wait in this browser tab only (sessionStorage, like public/sms-preset.mjs), are taken the moment
// they are read, and belong to that address only: a view that led elsewhere and was never used must not add its groups to
// students that came from another screen, like the dashboard's "הודעה להם". (Until round 22 they waited in a preference that
// the server keeps, so an unused one outlived the session and reached other devices.)
const PENDING_VIEW_KEY = 'sms-pending-view';
function holdPendingView(view) {
  try { sessionStorage.setItem(PENDING_VIEW_KEY, JSON.stringify(view)); } catch { /* private mode: the view's address still applies */ }
}
function takePendingView() {
  try {
    const v = JSON.parse(sessionStorage.getItem(PENDING_VIEW_KEY) ?? 'null');
    sessionStorage.removeItem(PENDING_VIEW_KEY);
    return v?.filters && typeof v.search === 'string' ? v : null;
  } catch { return null; }
}
/** the view taken on this visit to the send tab, kept for the redraws of the same visit (fresh data redraws the screen) */
let viewOfVisit = null;
/** the same address for a saved view: the same parameters, whichever tab parameter (a view saved from /sms opens the send tab) */
const sameSearch = (a, b) => {
  const norm = s => { const p = new URLSearchParams(s ?? ''); p.delete('tab'); p.sort(); return p.toString(); };
  return norm(a) === norm(b);
};

/** round 16: one wording for an SMS's delivery state, from Evant's word or ours: נמסר / בתור / לא נמסר */
const DELIVERY_LABEL = { delivered: 'נמסר', queued: 'בתור', failed: 'לא נמסר' };
function deliveryText(status) {
  const v = String(status ?? '').toLowerCase();
  if (['delivered', 'read'].includes(v)) return 'נמסר';
  if (['failed', 'undelivered', 'undeliverable', 'rejected', 'error', 'blocked', 'expired'].includes(v)) return 'לא נמסר';
  if (v === 'sent') return 'נשלח';
  if (['queued', 'accepted', 'scheduled', 'sending', 'pending', 'submitted', 'buffered'].includes(v)) return 'בתור';
  return status;
}

export function render() {
  const allowed = TABS.filter(t => ctx.can(t[2]));
  let tab = allowed.some(t => t[0] === param('tab')) ? param('tab') : (paramList('students').length ? 'send' : allowed[0]?.[0]);
  return screen('הודעות', async () => {
    const body = el('div', { class: 'page', role: 'tabpanel' });
    const nav = tabs(allowed.map(([k, label]) => [k, label]), tab, key => go('/sms', { tab: key }));
    await ({ inbox, wa: whatsapp, send, history }[tab])(body);
    return el('div', { class: 'page' }, el('header', { class: 'page-head page-head-tight' }, el('div', {}, el('h1', { class: 'page-title', tabindex: '-1' }, 'הודעות'),
      el('p', { class: 'page-sub' }, 'שיחות סמס ווואטסאפ עם תלמידים והורים, ושליחת הודעות לקבוצות. הודעה לתלמיד אחד נוח לכתוב גם מתוך הכרטיס שלו.'))), nav, body);
  });
}

// ===== שיחות =====
async function inbox(body) {
  const listHost = el('div', { class: 'conv-list', role: 'list' });
  const view = el('section', { class: 'conv-view', 'aria-live': 'polite' });
  const q = input({ type: 'search', placeholder: 'חיפוש בשיחות…', 'aria-label': 'חיפוש בשיחות', value: param('q') ?? '' });
  let current = param('conv');
  let data = null;
  const convUrl = userId => `/api/sms/conversation?user=${encodeURIComponent(userId)}`;
  async function load(fresh = false) {
    const url = `/api/sms/inbox${q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ''}`;
    if (fresh === true || !peek(url)) listHost.replaceChildren(skeleton(5));
    // הרשימה מוצגת מיד מהעותק השמור, ומתעדכנת במקום כשהשרת עונה. "רענון" תמיד פונה לשרת.
    try { data = await cached(url, { fresh: fresh === true, onFresh: next => { data = next; drawList(); } }); }
    catch (err) { listHost.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את השיחות', err.message, button('נסה שוב', load, { variant: 'primary' }))); return; }
    drawList();
  }
  function drawList() {
    if (!data.conversations.length) { listHost.replaceChildren(emptyState('inbox', 'אין שיחות להצגה', null)); return; }
    // הזמן הוא של ההודעה הנכנסת האחרונה (לפיו הסדר, מהחדש לישן). כשההודעה האחרונה בשיחה יוצאת, היא מוצגת עם "אנחנו:"
    listHost.replaceChildren(...data.conversations.map(c => el('button', { type: 'button', role: 'listitem', class: `conv-item${String(c.contact.id) === String(current) ? ' active' : ''}${c.isNew ? ' unread' : ''}`,
      onclick: () => open(c.contact.id), onpointerenter: () => warm(convUrl(c.contact.id)) },
      el('span', { class: 'conv-top' }, el('strong', {}, c.students[0]?.name ?? (c.contact.name || formatPhone(c.contact.phone))), el('time', { class: 'muted', title: c.outgoing && c.lastAt ? `ההודעה האחרונה נשלחה מאיתנו: ${hebrewDateTime(c.lastAt)}` : 'ההודעה הנכנסת האחרונה' }, c.at ? hebrewDateTime(c.at) : '')),
      el('span', { class: 'conv-sub' }, c.students.length ? `${c.students[0].who} · ${formatPhone(c.contact.phone)}` : formatPhone(c.contact.phone)),
      el('span', { class: 'conv-text' }, c.isNew ? el('span', { class: 'dot-new', 'aria-label': 'הודעה חדשה' }) : null, c.outgoing ? el('span', { class: 'muted' }, 'אנחנו: ') : null, c.text))));
  }
  let pushedConv = false;
  async function open(userId) {
    pushedConv = param('conv') !== String(userId);
    current = userId; setParams({ tab: 'inbox', conv: userId }, { push: true });
    body.querySelector('.conv-layout')?.classList.add('m-reading');        // בטלפון: השיחה על כל המסך
    drawList();
    if (!peek(convUrl(userId))) view.replaceChildren(skeleton(6));
    let conv;
    try { conv = await cached(convUrl(userId), { onFresh: () => { if (String(current) === String(userId) && !view.querySelector('textarea')?.value) open(userId); } }); }
    catch (err) { view.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את השיחה', err.message, button('נסה שוב', () => open(userId), { variant: 'primary' }))); return; }
    if (String(current) !== String(userId)) return;
    // פתיחת שיחה מסמנת אותה כנקראה
    const item = data?.conversations.find(c => String(c.contact.id) === String(userId));
    if (item?.isNew) { item.isNew = false; drawList(); api('POST', '/api/sms/mark', { user: userId, read: true }).catch(() => {}); }
    const markUnread = async () => {
      try { await api('POST', '/api/sms/mark', { user: userId, read: false }); } catch (err) { toast(err.message, { kind: 'error' }); return; }
      if (item) item.isNew = true;
      current = null; setParams({ conv: null }); body.querySelector('.conv-layout')?.classList.remove('m-reading'); drawList();
      view.replaceChildren(emptyState('message', 'בחר שיחה מהרשימה', 'השיחה סומנה כלא נקראה.'));
    };
    const thread = el('div', { class: 'bubbles' }, conv.messages.map(m => el('div', { class: `bubble ${m.incoming ? 'in' : 'out'}` }, el('p', {}, m.text),
      el('span', { class: 'bubble-meta' }, m.at ? hebrewDateTime(m.at) : '', !m.incoming && m.status ? ` · ${deliveryText(m.status)}` : ''))));
    const reply = textarea({ rows: 2, maxlength: 1500, placeholder: 'כתיבת תשובה…', 'aria-label': 'תשובה' });
    // טיוטת תשובה שהבוט ניסח להודעה האחרונה של איש הקשר (אם יש): אפשר להעביר אותה לתיבת התשובה, לערוך ולשלוח
    const draftBox = el('div', { class: 'bot-draft', hidden: true });
    api('GET', '/api/sms/incoming?limit=60').then(r => {
      const d = r.messages.find(m => String(m.contactId) === String(userId) && m.draftState === 'ready' && m.draft);
      if (!d || String(current) !== String(userId)) return;
      const settle = state => { draftBox.hidden = true; api('POST', '/api/bot/draft', { id: d.id, state }).catch(() => {}); };
      draftBox.hidden = false;
      draftBox.replaceChildren(el('div', { class: 'bot-draft-head' }, icon('sparkles', { size: 16 }), el('strong', {}, 'טיוטת תשובה של הבוט'), el('span', { class: 'muted' }, 'לא נשלחה')),
        el('p', { class: 'tpl-body', dir: 'auto' }, d.draft),
        el('div', { class: 'row-actions' }, button('להעביר לתיבת התשובה', () => { reply.value = d.draft; reply.focus(); settle('sent'); }, { size: 'sm', variant: 'primary' }), button('לא להשתמש', () => settle('dismissed'), { size: 'sm', variant: 'quiet' })));
    }, () => {});
    let key = newKey();
    const sendBtn = button('שליחה', async () => {
      if (!reply.value.trim()) return;
      try {
        const sentText = reply.value;
        await api('POST', '/api/sms/reply', { phone: conv.contact.phone, text: sentText, idempotencyKey: key, userId });
        // the sent message joins the conversation in place: no redraw of the screen (it used to reload the whole conversation)
        key = newKey(); reply.value = ''; toast('ההודעה נשלחה');
        const at = new Date().toISOString();
        conv.messages.push({ incoming: false, text: sentText, at });
        thread.append(el('div', { class: 'bubble out' }, el('p', {}, sentText), el('span', { class: 'bubble-meta' }, hebrewDateTime(at))));
        thread.scrollTop = thread.scrollHeight;
        if (item) { item.text = sentText; item.outgoing = true; item.lastAt = at; drawList(); }
      } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
    }, { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' });
    view.replaceChildren(
      el('header', { class: 'conv-head' }, el('div', {}, el('h2', {}, conv.students[0]?.name ?? (conv.contact.name || 'איש קשר')),
        el('p', { class: 'muted', style: { margin: 0 } }, el('a', { class: 'ltr contact-link', dir: 'ltr', href: `tel:${conv.contact.phone}` }, formatPhone(conv.contact.phone)), conv.contact.name && conv.students.length ? ` · ${conv.contact.name}` : '')),
        el('div', { class: 'row-actions' }, el('span', { class: 'm-only' }, button('חזרה לרשימה', () => {
            if (pushedConv) { history.back(); return; }
            current = null; setParams({ conv: null }); body.querySelector('.conv-layout')?.classList.remove('m-reading'); drawList();
          }, { variant: 'secondary', size: 'sm', iconName: 'chevronRight' })),
          conv.students.map(s => el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(s.id)}`) }, icon('user', { size: 16 }), `${s.name} (${s.who})`)),
          button('סמן כלא נקרא', markUnread, { variant: 'quiet', size: 'sm', iconName: 'mail' }),
          ctx.remindButton?.({ type: 'sms', userId, phone: conv.contact.phone, label: conv.students[0]?.name ?? (conv.contact.name || formatPhone(conv.contact.phone)) }),
          // round 10: an approval from the last messages of the sender (student and dates filled in, the user checks and saves)
          createApprovalButton(() => { const inc = conv.messages.filter(m => m.incoming).slice(-3); return inc.length ? { text: inc.map(m => m.text).join('\n'), at: inc.at(-1).at, phone: conv.contact.phone, studentIds: conv.students.map(s => s.id), channel: 'sms', from: conv.contact.name || formatPhone(conv.contact.phone) } : null; }),
          ctx.can('ai.use') ? button('הצע תשובה', () => ctx.openAssistant({ context: { screen: 'שיחת סמס', studentIds: conv.students.map(s => s.id) },
            prompt: `זו שיחת סמס עם ${conv.students[0]?.name ?? conv.contact.name ?? 'איש קשר'}. הצע תשובה קצרה ועניינית להודעה האחרונה.\n\n${conv.messages.slice(-8).map(m => `${m.incoming ? 'הוא' : 'אנחנו'}: ${m.text}`).join('\n')}`, autoSend: true }), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null)),
      thread, draftBox,
      conv.canReply ? el('div', { class: 'conv-reply' }, reply, sendBtn) : el('p', { class: 'muted' }, 'אין לך הרשאה לשלוח הודעות.'));
    thread.scrollTop = thread.scrollHeight;
  }
  let timer = null;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { setParams({ q: q.value.trim() || null }); load(); }, 350); });
  body.append(el('div', { class: 'conv-layout' },
    el('aside', { class: 'card conv-side' }, el('div', { class: 'conv-tools' }, el('div', { class: 'search' }, icon('search'), q), button('', async () => { await load(true); if (current) open(current); }, { iconName: 'refresh', ariaLabel: 'רענון', title: 'רענון', variant: 'quiet' }),
      button('', async () => { try { await api('POST', '/api/sms/mark', { all: true }); for (const c of data?.conversations ?? []) c.isNew = false; drawList(); toast('כל השיחות סומנו כנקראו'); } catch (err) { toast(err.message, { kind: 'error' }); } }, { iconName: 'checkCircle', ariaLabel: 'סימון כל השיחות כנקראו', title: 'סימון כל השיחות כנקראו', variant: 'quiet' })), listHost),
    el('div', { class: 'card conv-main' }, view)));
  view.replaceChildren(emptyState('message', 'בחר שיחה מהרשימה', 'ההודעות הנכנסות מתלמידים ומהורים מופיעות כאן.'));
  fitViewport(body.querySelector('.conv-side'), { min: 300, exact: true });
  fitViewport(body.querySelector('.conv-main'), { min: 300, exact: true });
  await load();
  if (current) open(current);
}

// ===== וואטסאפ =====
// שיחות דרך המספר העסקי הרשמי של הישיבה. לפי כללי וואטסאפ, הודעה חופשית אפשר לשלוח עד 24 שעות אחרי ההודעה האחרונה
// של הנמען; אחרי זה, או בפנייה ראשונה, שולחים תבנית מאושרת.
async function whatsapp(body) {
  const listHost = el('div', { class: 'conv-list', role: 'list' });
  const view = el('section', { class: 'conv-view', 'aria-live': 'polite' });
  const q = input({ type: 'search', placeholder: 'חיפוש בשיחות…', 'aria-label': 'חיפוש בשיחות וואטסאפ' });
  let current = param('conv');
  let data = null;
  async function load() {
    try { data = await api('GET', `/api/wa/inbox${q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ''}`); }
    catch (err) { listHost.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את השיחות', err.message, button('נסה שוב', load, { variant: 'primary' }))); return; }
    drawList();
  }
  function drawList() {
    if (!data.configured) { listHost.replaceChildren(emptyState('chat', 'וואטסאפ עדיין לא חובר', 'החיבור נעשה בניהול ← חיבורים ← וואטסאפ. בינתיים אפשר להכין תבניות.')); return; }
    if (!data.conversations.length) { listHost.replaceChildren(emptyState('inbox', 'אין שיחות להצגה', 'הודעות שיתקבלו במספר הוואטסאפ של הישיבה יופיעו כאן.')); return; }
    listHost.replaceChildren(...data.conversations.map(c => el('button', { type: 'button', role: 'listitem', class: `conv-item${c.phone === current ? ' active' : ''}${c.unread ? ' unread' : ''}`, onclick: () => open(c.phone) },
      el('span', { class: 'conv-top' }, el('strong', {}, c.students[0]?.name ?? c.profile ?? formatPhone(c.phone)), el('time', { class: 'muted' }, c.at ? hebrewDateTime(c.at) : '')),
      el('span', { class: 'conv-sub' }, c.students.length ? `${c.students[0].who} · ${formatPhone(c.phone)}` : formatPhone(c.phone)),
      el('span', { class: 'conv-text' }, c.unread ? el('span', { class: 'dot-new', 'aria-label': `${c.unread} הודעות חדשות` }) : null, c.incoming ? '' : 'אנחנו: ', c.text))));
  }
  async function open(phone) {
    current = phone; setParams({ tab: 'wa', conv: phone }, { push: true });
    if (data) { const c = data.conversations.find(x => x.phone === phone); if (c) c.unread = 0; drawList(); }
    view.replaceChildren(skeleton(6));
    let conv;
    try { conv = await api('GET', `/api/wa/conversation?phone=${encodeURIComponent(phone)}`); }
    catch (err) { view.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את השיחה', err.message, button('נסה שוב', () => open(phone), { variant: 'primary' }))); return; }
    if (current !== phone) return;
    const STATUS = { sending: 'נשלחת…', uncertain: 'לא ודאי' };
    const thread = el('div', { class: 'bubbles' }, conv.messages.length ? conv.messages.map(m => el('div', { class: `bubble ${m.incoming ? 'in' : 'out'}${m.status === 'failed' ? ' failed' : ''}` }, el('p', { dir: 'auto' }, m.text),
      el('span', { class: 'bubble-meta' }, m.at ? hebrewDateTime(m.at) : '', !m.incoming && m.status ? ` · ${STATUS[m.status] ?? deliveryText(m.status)}` : '', m.error ? ` · ${m.error}` : ''))) : el('p', { class: 'muted' }, 'עדיין אין הודעות בשיחה הזו.'));
    view.replaceChildren(
      el('header', { class: 'conv-head' }, el('div', {}, el('h2', {}, conv.students[0]?.name ?? conv.profile ?? 'איש קשר'),
        el('p', { class: 'muted', style: { margin: 0 } }, el('span', { class: 'ltr', dir: 'ltr' }, formatPhone(conv.phone)), conv.profile && conv.students.length ? ` · ${conv.profile}` : '')),
        el('div', { class: 'row-actions' }, conv.students.map(s => el('a', { class: 'btn btn-quiet btn-sm', href: href(`/student/${encodeURIComponent(s.id)}/mail`, { ch: 'wa' }) }, icon('user', { size: 16 }), `${s.name} (${s.who})`)),
          ctx.remindButton?.({ type: 'wa', phone: conv.phone, label: conv.students[0]?.name ?? conv.profile ?? formatPhone(conv.phone) }),
          createApprovalButton(() => { const inc = conv.messages.filter(m => m.incoming).slice(-3); return inc.length ? { text: inc.map(m => m.text).join('\n'), at: inc.at(-1).at, phone: conv.phone, studentIds: conv.students.map(s => s.id), channel: 'whatsapp', from: conv.profile || formatPhone(conv.phone) } : null; }))),
      thread,
      conv.optedOut ? el('p', { class: 'notice notice-warn', style: { margin: '8px 12px' } }, icon('alert'), 'המספר ביקש להפסיק לקבל הודעות בוואטסאפ (שלח "הסר"). אפשר לשלוח אליו שוב רק אחרי שיכתוב "התחל".')
        : conv.canReply ? waReplyBox(conv, sentText => {
          // the sent message joins the conversation in place (no redraw); a template send without text reloads as before
          if (!sentText) { open(phone); return; }
          thread.querySelector(':scope > p.muted')?.remove();
          thread.append(el('div', { class: 'bubble out' }, el('p', {}, sentText), el('span', { class: 'bubble-meta' }, `${hebrewDateTime(new Date().toISOString())} · ${STATUS.sent}`)));
          thread.scrollTop = thread.scrollHeight;
        }) : el('p', { class: 'muted' }, 'אין לך הרשאה לשלוח הודעות.'));
    thread.scrollTop = thread.scrollHeight;
  }
  let timer = null;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 350); });
  const newChat = button('שיחה חדשה', () => {
    const phone = input({ type: 'tel', dir: 'ltr', placeholder: '+1 929 555 0100', autocomplete: 'off' });
    const d = dialog({ title: 'שיחת וואטסאפ חדשה', size: 'sm', body: el('div', { style: { display: 'grid', gap: '10px' } }, field('מספר טלפון, עם קידומת מדינה', phone, { hint: 'פנייה ראשונה נשלחת כתבנית מאושרת (כלל של וואטסאפ).' })),
      actions: [button('פתיחה', () => { const v = phone.value.trim(); if (!v) return; d.close(); open(v.startsWith('+') ? v.replace(/[^+\d]/g, '') : `+${v.replace(/\D/g, '').replace(/^(\d{10})$/, '1$1')}`); }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }, { iconName: 'plus', size: 'sm' });
  body.append(el('div', { class: 'conv-layout' },
    el('aside', { class: 'card conv-side' }, el('div', { class: 'conv-tools' }, ctx.can('messages.send') ? newChat : null,
      ctx.can('messages.send') ? button('תבניות', async () => { const m = await import('./wa-templates.mjs'); m.openTemplates(); }, { iconName: 'file', size: 'sm', variant: 'quiet', title: 'תבניות מאושרות, טיוטות ושליחה לאישור' }) : null,
      el('div', { class: 'search' }, icon('search'), q),
      button('', async () => { await load(); if (current) open(current); }, { iconName: 'refresh', ariaLabel: 'רענון', title: 'רענון', variant: 'quiet' })), listHost),
    el('div', { class: 'card conv-main' }, view)));
  view.replaceChildren(emptyState('chat', 'בחר שיחה מהרשימה', 'הודעות וואטסאפ מתלמידים ומהורים מופיעות כאן.'));
  fitViewport(body.querySelector('.conv-side'), { min: 300, exact: true });
  fitViewport(body.querySelector('.conv-main'), { min: 300, exact: true });
  await load();
  if (current) open(current);
}

/** תיבת המענה בוואטסאפ: טקסט חופשי כשהחלון פתוח, אחרת בחירת תבנית מאושרת ומילוי המשתנים שלה. */
export function waReplyBox(conv, onSent) {
  let key = newKey();
  const done = text => { key = newKey(); toast('ההודעה נשלחה'); onSent?.(text); };
  if (conv.open) {
    const reply = textarea({ rows: 2, maxlength: 4000, placeholder: 'כתיבת תשובה…', 'aria-label': 'תשובה בוואטסאפ' });
    return el('div', { class: 'conv-reply' }, reply, button('שליחה', async () => {
      if (!reply.value.trim()) return;
      try { const sent = reply.value; await api('POST', '/api/wa/send', { phone: conv.phone, text: sent, idempotencyKey: key }); reply.value = ''; done(sent); } catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
    }, { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' }));
  }
  const host = el('div', { class: 'wa-template' }, el('p', { class: 'notice notice-info', style: { margin: 0 } }, icon('info'), 'עברו יותר מ־24 שעות מההודעה האחרונה של הנמען (או שעוד לא כתב אלינו). לפי כללי וואטסאפ אפשר לשלוח עכשיו רק תבנית מאושרת. אחרי שיענה, אפשר יהיה לכתוב חופשי.'));
  api('GET', '/api/wa/templates').then(({ templates }) => {
    if (!templates.length) { host.append(el('p', { class: 'muted', style: { margin: 0 } }, 'אין תבניות מאושרות בחשבון הוואטסאפ העסקי. מוסיפים תבנית במסך הניהול של וואטסאפ אצל Meta, והיא מופיעה כאן אחרי האישור.')); return; }
    const pick = select(templates.map((t, i) => [i, `${t.name} (${t.language})`]), { 'aria-label': 'תבנית' });
    const fields = el('div', { style: { display: 'grid', gap: '8px' } });
    const preview = el('p', { class: 'muted', style: { margin: 0, whiteSpace: 'pre-wrap' } });
    const draw = () => {
      const t = templates[Number(pick.value)];
      fields.replaceChildren(...Array.from({ length: t.params }, (_, i) => field(`משתנה ${i + 1}`, input({ maxlength: 500, oninput: show }))));
      show();
    };
    const values = () => [...fields.querySelectorAll('input')].map(x => x.value.trim());
    function show() { const t = templates[Number(pick.value)]; preview.textContent = t.body.replace(/\{\{(\d+)\}\}/g, (_, n) => values()[Number(n) - 1] || `{{${n}}}`); }
    pick.addEventListener('change', draw);
    host.append(field('תבנית', pick), fields, preview, el('div', {}, button('שליחת התבנית', async () => {
      const t = templates[Number(pick.value)];
      if (values().some(v => !v)) { toast('צריך למלא את כל המשתנים של התבנית', { kind: 'error' }); return; }
      try { await api('POST', '/api/wa/send', { phone: conv.phone, template: t.name, language: t.language, params: values(), text: preview.textContent, idempotencyKey: key }); done(); }
      catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
    }, { variant: 'primary', iconName: 'send', busyLabel: 'שולח…' })));
    draw();
  }, err => host.append(el('p', { class: 'field-error' }, err.message)));
  return host;
}

/** The confirmation before a send to many: the sentence with the numbers, and the students' names in a list that scrolls inside the dialog. */
function confirmSend({ message, names, confirmLabel }) {
  return new Promise(resolve => {
    let answered = false;
    const d = dialog({
      title: 'שליחת ההודעה', size: 'md',
      body: el('div', { class: 'confirm-send' }, el('p', { class: 'confirm-text' }, message),
        el('p', { class: 'confirm-names-title' }, `התלמידים (${names.length}):`),
        el('ol', { class: 'confirm-names', tabindex: '0', 'aria-label': `שמות התלמידים (${names.length})` }, names.map(name => el('li', {}, name)))),
      actions: [
        button(confirmLabel, () => { answered = true; d.close(); resolve(true); }, { variant: 'primary' }),
        button('ביטול', () => d.close(), { variant: 'quiet' }),
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

// ===== שליחה =====
async function send(body) {
  // the saved view, before anything is awaited: a slow load must not let it slip. A new visit takes it from this tab (or has none);
  // a redraw of the same visit (fresh data, ctx.refreshing) keeps the one it took, as long as the address is still the view's.
  const taken = takePendingView();
  if (taken) viewOfVisit = taken;
  else if (!ctx.refreshing) viewOfVisit = null;
  const pendingView = viewOfVisit && sameSearch(viewOfVisit.search, location.search) ? viewOfVisit : null;
  // the old place, a preference the server keeps (until round 22): no longer read, cleared once where it is still there
  if (loadPref('smsPendingView', null) != null) savePref('smsPendingView', null);
  const [{ templates, placeholders }, look] = await Promise.all([cached('/api/message-templates'), cached('/api/lookups')]);
  const S = {
    filters: { groups: paramList('groups'), yeshivot: [], statuses: [], attendance: {}, absentStreak: null }, manual: new Set(paramList('students')), excluded: new Set(),
    students: [], choices: new Map(), parentSms: look.parentSmsEnabled, key: newKey(), defaults: loadPref('smsChannels', { smsStudent: true }),
    picks: new Map(),     // סימון ידני של יעד: תלמיד → { ערוץ: Map(כתובת → מסומן) }. בלי סימון ידני: ברירת המחדל של השרת
    extra: new Map(),     // יעדים שנוספו ביד: תלמיד → { ערוץ: [כתובות] }
    open: new Set(),      // שורות שהמשולש שלהן פתוח (היעדים מתחת לתיבות הסימון של הערוצים)
    openBefore: null,     // מה היה פתוח לפני "פתיחת הכל", כדי לחזור אליו
    adding: null,         // שדה ההוספה הפתוח: `${תלמיד}|${ערוץ}`
    smsIsrael: false,
  };
  if (pendingView) S.filters = { ...S.filters, ...pendingView.filters, groups: pendingView.filters.groups ?? S.filters.groups, attendance: pendingView.filters.attendance ?? {} };
  // round 22: a saved view never brings a test group's students (src/test-groups.mjs). Its test-group chips come unpressed, and the
  // students it names go as fromView: the server leaves the test students among them out, and the answer names them to drop here.
  if (pendingView) {
    const testGroups = new Set(look.groups.filter(g => g.isTest).map(g => g.id));
    if (S.filters.groups.some(g => testGroups.has(g))) { S.filters.groups = S.filters.groups.filter(g => !testGroups.has(g)); setParams({ groups: S.filters.groups }); }
    S.fromView = { students: [...S.manual] };
  }
  const recHost = el('div', {});
  const previewHost = el('div', { class: 'preview-list' });
  const sendBar = el('div', { class: 'send-bar' });
  const text = textarea({ rows: 5, maxlength: 1500, 'aria-label': 'נוסח ההודעה', placeholder: 'נוסח ההודעה. אפשר לשלב שדות אישיים, למשל {שם פרטי}.' });
  const subject = input({ maxlength: 150, placeholder: 'נושא המייל' });
  const subjectField = field('נושא (למייל)', subject);
  const counter = el('p', { class: 'field-hint', 'aria-live': 'polite' });
  // מייל: נפרד לכל אחד (אפשר שדות אישיים) או אחד לכולם בעותק מוסתר; עותק לתלמיד כשהמייל להורים; כתובות עותק נוספות
  const emailMode = select([['personal', 'מייל נפרד לכל נמען (אפשר שדות אישיים)'], ['bcc', 'מייל אחד לכולם, בעותק מוסתר (נוסח אחיד)']], { value: loadPref('smsEmailMode', 'personal'), 'aria-label': 'אופן שליחת המייל', onchange: e => savePref('smsEmailMode', e.target.value) });
  const ccStudent = el('input', { type: 'checkbox', checked: !!loadPref('smsCcStudent', false), onchange: e => savePref('smsCcStudent', e.target.checked) });
  const ccMore = input({ type: 'text', dir: 'ltr', placeholder: 'name@example.com, ...', 'aria-label': 'כתובות לעותק' });
  const mailOpts = el('fieldset', { class: 'form-section', hidden: true }, el('legend', {}, 'מייל'),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'המייל יוצא מתיבת ההנהלה (hanhala@school.example).'),
    field('אופן השליחה', emailMode), el('label', { class: 'check' }, ccStudent, 'מייל להורים: התלמיד מקבל עותק של אותו מייל'), field('עותק גם אל', ccMore, { hint: 'כמה כתובות מפרידים בפסיק' }));
  // וואטסאפ לרבים: בתבנית מאושרת בלבד. השדות של התבנית מתמלאים לכל נמען (אפשר לשלב שדות אישיים)
  let waTemplates = null;
  const waPick = select([['', 'בחירת תבנית מאושרת…']], { 'aria-label': 'תבנית וואטסאפ' });
  const waParams = el('div', { style: { display: 'grid', gap: '8px' } });
  const waPreview = el('p', { class: 'tpl-body', dir: 'auto', hidden: true });
  const waOpts = el('fieldset', { class: 'form-section', hidden: true }, el('legend', {}, 'וואטסאפ'),
    el('p', { class: 'field-hint', style: { margin: 0 } }, 'וואטסאפ לרבים נשלח רק בתבנית ש־Meta אישרה. בלי תבנית מאושרת, הנמענים בוואטסאפ ממתינים, וההודעה יוצאת אליהם לבד כשהתבנית מאושרת. שאר הערוצים נשלחים מיד.'),
    field('תבנית', waPick), waParams, waPreview,
    el('div', {}, button('שליחת הנוסח לאישור כתבנית וואטסאפ', () => submitAsTemplate(), { variant: 'quiet', size: 'sm', iconName: 'send' })));
  const drawWaParams = () => {
    const t = waTemplates?.find(x => `${x.name}|${x.language}` === waPick.value);
    if (!t) { waParams.replaceChildren(); waPreview.hidden = true; return; }
    const n = t.params ?? 0;
    const keep = [...waParams.querySelectorAll('input')].map(i => i.value);
    waParams.replaceChildren(...Array.from({ length: n }, (_, i) => field(`שדה {{${i + 1}}}`, input({ maxlength: 500, value: keep[i] ?? (i === 0 ? '{שם פרטי}' : ''), oninput: showWa, placeholder: 'טקסט, או שדה אישי כמו {שם פרטי}' }))));
    showWa();
  };
  const showWa = () => {
    const t = waTemplates?.find(x => `${x.name}|${x.language}` === waPick.value);
    if (!t) return;
    const vals = [...waParams.querySelectorAll('input')].map(i => i.value);
    waPreview.hidden = false;
    waPreview.textContent = String(t.body ?? '').replace(/\{\{(\d+)\}\}/g, (_, k) => vals[Number(k) - 1] || `{{${k}}}`);
  };
  waPick.addEventListener('change', drawWaParams);
  async function loadWaTemplates() {
    if (waTemplates) return;
    try { waTemplates = (await api('GET', '/api/wa/templates/manage')).templates ?? []; } catch { waTemplates = []; }
    const ok = waTemplates.filter(t => t.status === 'APPROVED');
    waPick.replaceChildren(el('option', { value: '' }, ok.length ? 'בחירת תבנית מאושרת…' : 'אין עדיין תבניות מאושרות'), ...ok.map(t => el('option', { value: `${t.name}|${t.language}` }, `${t.name} · ${String(t.body ?? '').slice(0, 50)}`)));
  }
  /** הנוסח הנוכחי הופך לתבנית: כל שדה אישי הופך ל־{{n}}, ואפשר לאשר את הנוסח ואת השדות לפני השליחה ל־Meta */
  async function submitAsTemplate() {
    const raw = text.value.trim();
    if (!raw) { toast('אין נוסח', { kind: 'error' }); return; }
    const fields = [];
    const bodyText = raw.replace(/\{[^{}]{1,30}\}/g, m => { if (!fields.includes(m)) fields.push(m); return `{{${fields.indexOf(m) + 1}}}`; });
    const name = input({ value: `msg_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${Math.random().toString(36).slice(2, 6)}`, dir: 'ltr', maxlength: 60 });
    const bodyBox = textarea({ rows: 5, value: bodyText, maxlength: 1024 });
    const cat = select([['UTILITY', 'עדכון או שירות'], ['MARKETING', 'שיווק']], { value: 'UTILITY' });
    const d = dialog({ title: 'שליחת הנוסח לאישור Meta', size: 'md', body: el('div', { style: { display: 'grid', gap: '10px' } },
      el('p', { class: 'muted', style: { margin: 0 } }, fields.length ? `השדות בתבנית: ${fields.map((f, i) => `{{${i + 1}}} = ${f}`).join(' · ')}` : 'אין שדות אישיים בנוסח.'),
      field('שם התבנית (אותיות לטיניות, ספרות וקו תחתון)', name), field('נוסח', bodyBox), field('סוג', cat)),
      actions: [button('שמירה ושליחה לאישור', async () => {
        try {
          const saved = await api('POST', '/api/wa/templates/save', { name: name.value, language: 'he', category: cat.value, body: bodyBox.value, examples: fields.map(f => (S.students[0] ? f.replace(/[{}]/g, '') : 'דוגמה')) });
          if (ctx.can('settings.manage')) await api('POST', '/api/wa/templates/submit', { id: saved.id });
          d.close();
          waTemplates = null; await loadWaTemplates();
          S.waPending = { template: name.value.trim().toLowerCase(), language: 'he', params: fields };
          toast(ctx.can('settings.manage') ? 'התבנית נשלחה לאישור. הנמענים בוואטסאפ ימתינו לאישור, ויקבלו את ההודעה לבד.' : 'התבנית נשמרה. מנהל המערכת צריך לשלוח אותה לאישור.', { duration: 9000 });
        } catch (err) { toast(err.message, { kind: 'error', duration: 10_000 }); }
      }, { variant: 'primary' }), button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }
  const summonsBox = el('input', { type: 'checkbox' });
  const summonsTitle = input({ value: 'נקראו לגשת למשגיח', maxlength: 120 });

  // --- נמענים: כל שינוי בסינון טוען מחדש את הרשימה מיד
  let loadTimer = null; let loadSeq = 0;
  const reload = () => { clearTimeout(loadTimer); loadTimer = setTimeout(loadRecipients, 250); };
  async function loadRecipients() {
    const seq = ++loadSeq;
    const f = S.filters;
    const hasFilter = f.groups.length || f.yeshivot.length || f.absentStreak || f.attendance.max != null || f.attendance.min != null || normalizeFilter(f.advanced);
    if (!hasFilter && !S.manual.size) { S.students = []; drawRecipients(); return; }
    recHost.setAttribute('aria-busy', 'true');
    try {
      const r = await api('POST', '/api/messages/recipients', { filters: f, manualIds: [...S.manual], excludeIds: [], ...(S.fromView?.students.length ? { fromView: S.fromView } : {}) });
      if (seq !== loadSeq) return;
      if (r.blockedTest?.length) {                // round 22: test students a saved view named: out of the list and of the address
        for (const id of r.blockedTest) S.manual.delete(id);
        S.fromView.students = S.fromView.students.filter(id => !r.blockedTest.includes(id));
        setParams({ students: [...S.manual].slice(0, 80) });
      }
      S.students = r.students; S.parentSms = r.parentSmsEnabled; S.smsIsrael = !!r.smsIsrael;
      for (const s of S.students) if (!S.choices.has(s.id)) S.choices.set(s.id, { ...S.defaults });
      drawRecipients();
    } catch (err) { if (seq === loadSeq) recHost.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון את הנמענים', err.message, button('נסה שוב', loadRecipients, { variant: 'primary' }))); }
    finally { recHost.removeAttribute('aria-busy'); }
  }
  // היעדים של ערוץ לתלמיד (מהשרת: כל המספרים והכתובות, מה מסומן כברירת מחדל ולמה מספר לא נתמך), ומה שנוסף ביד
  const candidates = (s, key) => {
    const base = s.destinations?.[key] ?? (() => { const v = s[CHANNELS.find(c => c[0] === key)[2]]; return (Array.isArray(v) ? v : v ? [v] : []).map(a => ({ address: a, who: '', ok: true, on: true })); })();
    const added = (S.extra.get(s.id)?.[key] ?? []).filter(a => !base.some(d => d.address === a)).map(a => ({ address: a, who: 'נוסף ביד', ok: true, on: true, extra: true }));
    return [...base, ...added];
  };
  const isOn = (s, key, d) => { const m = S.picks.get(s.id)?.[key]; return d.ok && (m?.has(d.address) ? m.get(d.address) : d.on); };
  const setPick = (s, key, address, on) => {
    const cur = S.picks.get(s.id) ?? {};
    if (!cur[key]) cur[key] = new Map();
    cur[key].set(address, on);
    S.picks.set(s.id, cur);
  };
  // מה שמסומן הוא בדיוק מה שנשלח
  const addressesOf = (s, key) => candidates(s, key).filter(d => isOn(s, key, d)).map(d => d.address);
  const usable = (s, key) => (key === 'smsParents' && !S.parentSms ? false : candidates(s, key).some(d => d.ok));
  // למה אי אפשר: אין פרטי קשר, או מספר לא נתמך (רק ישראלי נייד או אמריקאי), או נייח
  const whyNot = (s, key) => {
    if (key === 'smsParents' && !S.parentSms) return 'סמס להורים עדיין לא זמין';
    const bad = candidates(s, key).filter(d => !d.ok && d.reason);
    return bad.length ? bad.map(d => `${d.raw ?? d.address}: ${d.reason}`).join(' · ') : 'אין פרטי קשר';
  };
  const edited = s => S.picks.has(s.id) || S.extra.has(s.id);
  // היעדים שנשלחים לשרת: לכל תלמיד ולכל ערוץ מסומן, הרשימה המדויקת
  const allAddresses = () => Object.fromEntries(included().map(s => [s.id, Object.fromEntries(CHANNELS.filter(([key]) => S.choices.get(s.id)?.[key] && usable(s, key)).map(([key]) => [key, addressesOf(s, key)]))]));
  // בדיקה מקומית של יעד שנוסף ביד (השרת בודק שוב)
  const digitsOf = v => String(v ?? '').replace(/\D/g, '');
  const checkAdded = (key, v) => {
    const raw = String(v ?? '').trim();
    if (!raw) return { error: 'ריק' };
    if (key.startsWith('email')) return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw) ? { address: raw.toLowerCase() } : { error: 'כתובת מייל לא תקינה' };
    const d = digitsOf(raw);
    const il = d.startsWith('972') ? `0${d.slice(3)}` : d.startsWith('0') ? d : null;
    if (il && /^0[2-4689]\d{7}$/.test(il)) return { error: key.startsWith('wa') ? 'מספר נייח: אין בו וואטסאפ' : 'מספר נייח: אי אפשר לשלוח אליו סמס' };
    if (key.startsWith('sms')) {
      if (d.length === 10 && !d.startsWith('0') || d.length === 11 && d.startsWith('1')) return { address: d.slice(-10) };
      if (il && /^05\d{8}$/.test(il)) return S.smsIsrael ? { address: `+972${il.slice(1)}` } : { error: 'מספר ישראלי, וספק הסמס הישראלי לא מחובר' };
      return { error: 'סמס נשלח רק למספר אמריקאי או ישראלי נייד' };
    }
    if (d.length === 10 && !d.startsWith('0')) return { address: `+1${d}` };
    if (il && /^05\d{8}$/.test(il)) return { address: `+972${il.slice(1)}` };
    return d.length >= 8 && (raw.startsWith('+') || d.length >= 11) ? { address: `+${d}` } : { error: 'צריך מספר עם קידומת מדינה' };
  };
  const showAddr = (key, a) => (key.startsWith('email') ? a : formatPhone(a));
  const included = () => S.students.filter(s => !S.excluded.has(s.id));
  function recipientsCount() {
    let n = 0;
    for (const s of included()) for (const [key] of CHANNELS) if (S.choices.get(s.id)?.[key] && usable(s, key)) n += addressesOf(s, key).length;
    return n;
  }
  function drawRecipients() {
    if (!S.students.length) {
      recHost.replaceChildren(emptyState('users', 'עדיין לא נבחרו נמענים', 'בחר קבוצה או סינון למעלה, או הוסף תלמידים ידנית.'));
      drawSend(); return;
    }
    const chanHead = CHANNELS.map(([key, label]) => {
      const off = key === 'smsParents' && !S.parentSms;
      const allOn = !off && included().filter(s => usable(s, key)).every(s => S.choices.get(s.id)?.[key]);
      return el('th', { scope: 'col', class: 'chan-col' }, el('label', { class: `chan-head${off ? ' is-off' : ''}`, title: off ? 'סמס להורים עדיין לא זמין' : `סימון "${label}" לכל הנמענים` },
        el('input', { type: 'checkbox', checked: allOn, disabled: off, onchange: e => { for (const s of included()) if (usable(s, key)) S.choices.get(s.id)[key] = e.target.checked; S.defaults = { ...S.defaults, [key]: e.target.checked }; savePref('smsChannels', S.defaults); drawRecipients(); } }), label));
    });
    // שורת היעדים: מתחת לכל תיבת סימון של ערוץ, המספרים והכתובות שאליהם זה יישלח, כל אחד עם תיבת סימון משלו
    const destCell = (s, key, label) => {
      if (key === 'smsParents' && !S.parentSms) return el('td', { class: 'chan-col' }, el('span', { class: 'dest-none' }, 'לא זמין'));
      const list = candidates(s, key);
      const chanOn = !!S.choices.get(s.id)?.[key];
      const items = list.map(d => {
        const on = isOn(s, key, d);
        const box = el('input', { type: 'checkbox', checked: on && chanOn, disabled: !d.ok || S.excluded.has(s.id), 'aria-label': `${label}: ${showAddr(key, d.address)}${d.who ? ` (${d.who})` : ''}${d.ok ? '' : ` · ${d.reason}`}`,
          onchange: e => {
            // ערוץ כבוי שמסמנים בו יעד אחד: נדלק רק לאותו יעד (שאר היעדים נשארים לא מסומנים)
            if (e.target.checked && !chanOn) for (const other of list) if (other.address !== d.address && other.ok) setPick(s, key, other.address, false);
            setPick(s, key, d.address, e.target.checked);
            // סימון יעד מדליק את הערוץ; הורדת הסימון מהיעד האחרון מכבה אותו
            if (e.target.checked) S.choices.get(s.id)[key] = true;
            else if (!addressesOf(s, key).length) S.choices.get(s.id)[key] = false;
            drawRecipients();
          } });
        return el('label', { class: `dest${d.ok ? '' : ' is-off'}${d.extra ? ' is-extra' : ''}`, title: d.ok ? (d.wa?.at ? `בוואטסאפ · נבדק ${hebrewDateTime(d.wa.at)}` : '') : d.reason },
          box, el('span', { class: 'dest-addr' }, showAddr(key, d.raw && !d.ok ? d.raw : d.address)), d.who ? el('span', { class: 'dest-who' }, d.who) : null,
          d.wa?.at && key.startsWith('wa') ? el('span', { class: 'wa-on', title: `הודעת וואטסאפ למספר הזה נמסרה. נבדק ${hebrewDateTime(d.wa.at)}` }, 'בוואטסאפ') : null);
      });
      const formKey = `${s.id}|${key}`;
      let addUi;
      if (S.adding === formKey) {
        const box = input({ dir: 'ltr', placeholder: key.startsWith('email') ? 'name@example.com' : '+1-929-555-0123', 'aria-label': `הוספת יעד ל${label} של ${s.name}` });
        const err = el('span', { class: 'dest-error', role: 'alert' });
        const add = () => {
          const r = checkAdded(key, box.value);
          if (r.error) { err.textContent = r.error; box.focus(); return; }
          const cur = S.extra.get(s.id) ?? {};
          cur[key] = [...new Set([...(cur[key] ?? []), r.address])];
          S.extra.set(s.id, cur);
          setPick(s, key, r.address, true);
          S.choices.get(s.id)[key] = true;
          S.adding = null; drawRecipients();
        };
        box.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } if (e.key === 'Escape') { S.adding = null; drawRecipients(); } });
        addUi = el('div', { class: 'dest-add-form' }, box, button('', add, { size: 'sm', variant: 'primary', iconName: 'check', ariaLabel: 'הוספה' }), err);
        queueMicrotask(() => box.focus());
      } else addUi = el('button', { type: 'button', class: 'dest-add', disabled: S.excluded.has(s.id), onclick: () => { S.adding = formKey; drawRecipients(); } }, key.startsWith('email') ? '+ כתובת' : '+ מספר');
      return el('td', { class: 'chan-col' }, el('div', { class: 'dest-list' }, items.length ? items : el('span', { class: 'dest-none' }, 'אין'), addUi));
    };
    const destRow = s => el('tr', { class: 'dest-row' },
      el('td', { class: 'check-col' }),
      el('td', { colspan: 3 }, el('span', { class: 'dest-label' }, 'יישלח בדיוק למה שמסומן'),
        edited(s) ? el('div', {}, button('חזרה לברירת המחדל', () => { S.picks.delete(s.id); S.extra.delete(s.id); drawRecipients(); }, { size: 'sm', variant: 'quiet', iconName: 'undo' })) : null),
      CHANNELS.map(([key, label]) => destCell(s, key, label)));
    const rows = S.students.flatMap(s => {
      const on = !S.excluded.has(s.id);
      const opened = S.open.has(s.id);
      const row = el('tr', { class: on ? '' : 'row-muted' },
        el('td', { class: 'check-col' }, el('input', { type: 'checkbox', checked: on, 'aria-label': `הכללת ${s.name}`, onchange: e => { if (e.target.checked) S.excluded.delete(s.id); else S.excluded.add(s.id); drawRecipients(); } })),
        el('th', { scope: 'row' }, el('button', { type: 'button', class: `disclose${opened ? ' open' : ''}`, 'aria-expanded': String(opened), title: opened ? 'הסתרת המספרים והכתובות' : 'לאילו מספרים וכתובות זה יישלח (אפשר לבחור ולהוסיף)',
            'aria-label': `המספרים והכתובות של ${s.name}`, onclick: () => { if (opened) S.open.delete(s.id); else S.open.add(s.id); drawRecipients(); } }, '◂'),
          el('a', { class: 'name-cell', href: href(`/student/${encodeURIComponent(s.id)}`), target: '_blank' }, el('span', {}, s.name)), s.manual ? el('span', { class: 'tag' }, 'נוסף ידנית') : null,
          edited(s) ? el('span', { class: 'tag' }, 'יעדים שנבחרו ביד') : null),
        el('td', {}, s.group ?? ''), el('td', {}, pctBlock({ primary: s.overall, color: s.overallColor })),
        CHANNELS.map(([key, label]) => {
          const ok = usable(s, key);
          const why = ok ? null : whyNot(s, key);
          const n = ok && S.choices.get(s.id)?.[key] ? addressesOf(s, key).length : 0;
          return el('td', { class: 'chan-col' }, el('input', { type: 'checkbox', disabled: !ok || !on, checked: ok && !!S.choices.get(s.id)?.[key], title: ok ? `${label}: ${addressesOf(s, key).map(a => showAddr(key, a)).join(', ') || 'לא סומן אף יעד'}` : why,
            'aria-label': `${label} עבור ${s.name}${ok ? '' : ` (${why})`}`, onchange: e => {
              S.choices.get(s.id)[key] = e.target.checked;
              // ערוץ שנדלק בלי אף יעד מסומן: היעד התקין הראשון מסומן
              if (e.target.checked && !addressesOf(s, key).length) { const first = candidates(s, key).find(d => d.ok); if (first) setPick(s, key, first.address, true); }
              if (S.open.has(s.id)) drawRecipients(); else drawSend();
            } }),
            n > 1 ? el('span', { class: 'chan-count', title: `${n} יעדים` }, String(n)) : null,
            // מספר שקיים אבל לא נתמך (נייח, או לא ישראלי ולא אמריקאי): מסומן באפור, והסיבה מופיעה בריחוף
            !ok && !key.startsWith('email') && why && why !== 'אין פרטי קשר' && why !== 'סמס להורים עדיין לא זמין' ? el('span', { class: 'unsupported-mark', title: why, 'aria-hidden': 'true' }, '!') : null);
        }));
      return opened ? [row, destRow(s)] : [row];
    });
    // המשולש העליון: פתיחת הכל, סגירת הכל, וחזרה למה שהיה פתוח קודם
    const allOpen = S.students.length > 0 && S.students.every(s => S.open.has(s.id));
    const mixed = S.open.size > 0 && !allOpen;
    const next = allOpen ? 'close' : !S.open.size && S.openBefore?.size ? 'restore' : 'open';
    const NEXT_LABEL = { open: 'פתיחת כל השורות: המספרים והכתובות של כולם', close: 'סגירת כל השורות', restore: 'חזרה לשורות שהיו פתוחות קודם' };
    const discloseAll = el('button', { type: 'button', class: `disclose disclose-all${allOpen ? ' open' : ''}${mixed ? ' mixed' : ''}`, 'aria-expanded': String(allOpen), title: NEXT_LABEL[next], 'aria-label': NEXT_LABEL[next],
      onclick: () => {
        if (next === 'open') { S.openBefore = mixed ? new Set(S.open) : S.openBefore; S.open = new Set(S.students.map(s => s.id)); }
        else if (next === 'close') S.open = new Set();
        else { S.open = new Set([...S.openBefore].filter(id => S.students.some(s => s.id === id))); S.openBefore = null; }
        drawRecipients();
      } }, '◂');
    recHost.replaceChildren(
      selectionBar({ count: included().length, total: S.students.length, onAll: on => { if (on) S.excluded.clear(); else for (const s of S.students) S.excluded.add(s.id); drawRecipients(); } }),
      !S.parentSms ? el('p', { class: 'field-hint' }, icon('info', { size: 14 }), ' סמס להורים עדיין לא זמין, ולכן העמודה אפורה. אפשר לשלוח להורים במייל.') : null,
      el('div', { class: 'table-wrap recipients-table' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, el('th', { class: 'check-col', scope: 'col' }, el('span', { class: 'sr-only' }, 'הכללה')), el('th', { scope: 'col' }, discloseAll, 'שם'), el('th', { scope: 'col' }, 'קבוצה'), el('th', { scope: 'col' }, 'נוכחות'), chanHead)),
        el('tbody', {}, rows))));
    drawSend();
  }

  // --- סינון
  const groupChips = el('div', { class: 'chips', role: 'group', 'aria-label': 'קבוצות' }, look.groups.map(g => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(S.filters.groups.includes(g.id)), onclick: e => {
    const on = !S.filters.groups.includes(g.id);
    S.filters.groups = on ? [...S.filters.groups, g.id] : S.filters.groups.filter(x => x !== g.id);
    e.currentTarget.setAttribute('aria-pressed', String(on)); setParams({ groups: S.filters.groups }); reload();
  } }, g.isTest ? testGroupLabel(g.name) : g.name)));   // round 22: a test group says so
  const yeshiva = select([['', 'כל הישיבות'], ...look.yeshivot.map(y => [y.id, y.name])], { 'aria-label': 'ישיבה', onchange: e => { S.filters.yeshivot = e.target.value ? [e.target.value] : []; reload(); } });
  const maxPct = input({ type: 'number', min: 0, max: 100, placeholder: 'למשל 60', 'aria-label': 'נוכחות עד אחוז', oninput: e => { S.filters.attendance = { ...S.filters.attendance, max: e.target.value === '' ? null : Number(e.target.value) }; reload(); } });
  const minPct = input({ type: 'number', min: 0, max: 100, placeholder: 'למשל 30', 'aria-label': 'נוכחות מאחוז', oninput: e => { S.filters.attendance = { ...S.filters.attendance, min: e.target.value === '' ? null : Number(e.target.value) }; reload(); } });
  // תקופה דינמית: "שבוע שעבר", "החודש" וכו' מחושבים מחדש בכל שליחה; לטווחים מיוחדים: הסינון המתקדם
  const daysN = input({ type: 'number', min: 1, max: 400, value: 14, 'aria-label': 'מספר ימים', style: { width: '80px' }, hidden: true, oninput: e => { S.filters.attendance = { ...S.filters.attendance, period: { kind: 'days', days: Number(e.target.value) || 14 } }; reload(); } });
  const days = select(PERIODS.filter(p => p[0] !== 'ranges'), { 'aria-label': 'תקופה', onchange: e => {
    daysN.hidden = e.target.value !== 'days';
    S.filters.attendance = { ...S.filters.attendance, days: null, period: e.target.value === 'days' ? { kind: 'days', days: Number(daysN.value) || 14 } : { kind: e.target.value } }; reload(); } });
  // כמה סדרים יחד (למשל חסידות בוקר וחסידות ערב); בלי בחירה: כל הסדרים
  const seder = el('div', { class: 'chips', role: 'group', 'aria-label': 'סדרים' }, look.sedarim.map(sd => el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: e => {
    const ids = new Set(S.filters.attendance.sederIds ?? []);
    if (ids.has(sd.id)) ids.delete(sd.id); else ids.add(sd.id);
    e.currentTarget.setAttribute('aria-pressed', String(ids.has(sd.id)));
    S.filters.attendance = { ...S.filters.attendance, sederIds: [...ids] }; reload(); } }, sd.name)));
  const advHost = el('div', {});
  const drawAdv = async () => {
    const lk = normalizeFilter(S.filters.advanced) ? await filterLookups().catch(() => ({})) : {};
    advHost.replaceChildren(filterSummary(S.filters.advanced, lk, { onEdit: editAdv, onClear: () => { S.filters.advanced = null; drawAdv(); reload(); } }),
      normalizeFilter(S.filters.advanced) ? el('p', { class: 'field-hint', style: { margin: '4px 0 0' } }, 'כשיש סינון מתקדם, הוא קובע את הנמענים (הסינון הרגיל למעלה לא חל). תלמידים שנוספו ידנית נשארים.') : '');
    advBtn.classList.toggle('chip-on', !!normalizeFilter(S.filters.advanced));
  };
  const editAdv = () => openFilterDialog({ value: S.filters.advanced, hint: 'למשל: נוכחות בין 30% ל־45% וגם חסידות עד 20%, או דירוג מכשיר 80 ומעלה.', onApply: f => { S.filters.advanced = f; drawAdv(); reload(); } });
  const advBtn = el('button', { class: 'chip', type: 'button', onclick: editAdv }, icon('sliders', { size: 16 }), 'סינון מתקדם');
  const streak = select([['', 'בלי'], ['2', '2 ומעלה'], ['3', '3 ומעלה'], ['5', '5 ומעלה']], { 'aria-label': 'רצף חיסורים', onchange: e => { S.filters.absentStreak = e.target.value ? Number(e.target.value) : null; reload(); } });
  const addManual = button('הוספת תלמידים ידנית', async () => {
    let all;
    try { all = (await cached('/api/students')).students; } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const chosen = new Set(S.manual);
    const d = dialog({ title: 'הוספת תלמידים', size: 'lg', body: studentPicker({ all, chosen }), actions: [
      button('אישור', () => { S.manual = chosen; for (const id of chosen) S.excluded.delete(id); setParams({ students: [...chosen].slice(0, 80) }); d.close(); loadRecipients(); }, { variant: 'primary' }),
      button('ביטול', () => d.close(), { variant: 'quiet' })] });
  }, { iconName: 'plus' });

  // --- ניסוח
  const insert = token => { const a = text.selectionStart ?? text.value.length; text.value = text.value.slice(0, a) + token + text.value.slice(text.selectionEnd ?? a); text.focus(); text.selectionStart = text.selectionEnd = a + token.length; onText(); };
  const tplSel = select([['', 'בחירת תבנית…'], ...templates.map(t => [t.id, t.name])], { 'aria-label': 'תבנית', onchange: e => { const t = templates.find(x => x.id === e.target.value); if (t) { text.value = t.body; onText(); } } });
  let previewTimer = null;
  function onText() {
    const n = text.value.length;
    counter.textContent = n ? `${n} תווים · כ־${segments(text.value)} חלקי סמס לכל נמען (שדות אישיים עשויים לשנות מעט)` : '';
    clearTimeout(previewTimer); previewTimer = setTimeout(drawPreview, 400);
    drawSend();
  }
  async function drawPreview() {
    const choices = currentChoices();
    if (!text.value.trim() || !Object.keys(choices).length) { previewHost.replaceChildren(); return; }
    try {
      const r = await api('POST', '/api/messages/preview', { body: text.value, subject: subject.value, choices, addresses: allAddresses() });
      previewHost.replaceChildren(el('h3', { class: 'mini-title' }, 'תצוגה מקדימה'), ...r.samples.map(x => el('div', { class: 'preview-sms' }, el('strong', {}, x.name), el('p', {}, x.text))));
    } catch { /* תצוגה מקדימה בלבד */ }
  }
  text.addEventListener('input', onText);
  const currentChoices = () => Object.fromEntries(included().map(s => [s.id, Object.fromEntries(CHANNELS.filter(([key]) => S.choices.get(s.id)?.[key] && usable(s, key)).map(([key]) => [key, true]))]).filter(([, c]) => Object.keys(c).length));
  const hasEmail = () => Object.values(currentChoices()).some(c => c.emailStudent || c.emailParents);
  const hasWa = () => Object.values(currentChoices()).some(c => c.waStudent || c.waParents);

  // --- שליחה
  function drawSend() {
    const n = recipientsCount();
    subjectField.hidden = !hasEmail();
    sendBar.replaceChildren(el('span', { class: 'send-summary', 'aria-live': 'polite' }, n ? `${Object.keys(currentChoices()).length} תלמידים · ${n} הודעות` : 'אין נמענים עם ערוץ מסומן'),
      button(n ? `שליחה ל־${n} נמענים` : 'שליחה', doSend, { variant: 'primary', iconName: 'send', size: 'lg', busyLabel: 'שולח…' }));
  }
  async function doSend() {
    const choices = currentChoices();
    const waChosen = waTemplates?.find(x => `${x.name}|${x.language}` === waPick.value);
    const whatsapp = hasWa() ? (waChosen ? { template: waChosen.name, language: waChosen.language, params: [...waParams.querySelectorAll('input')].map(i => i.value) } : S.waPending ?? null) : null;
    if (hasWa() && !whatsapp && !(await confirmDialog({ title: 'וואטסאפ בלי תבנית', message: 'לא נבחרה תבנית מאושרת. הנמענים בוואטסאפ ימתינו עד שתיבחר תבנית ותאושר. שאר הערוצים יישלחו עכשיו. להמשיך?', confirmLabel: 'להמשיך' }))) return;
    const n = recipientsCount();
    if (!n) { toast('צריך לבחור לפחות נמען אחד עם ערוץ מסומן', { kind: 'error' }); return; }
    if (!text.value.trim()) { toast('ההודעה ריקה', { kind: 'error' }); text.focus(); return; }
    if (hasEmail() && !subject.value.trim()) { toast('צריך נושא למייל', { kind: 'error' }); subject.focus(); return; }
    // the number and every student's name, in the table's order: exactly the students the message goes to (or to their parents)
    const names = included().filter(s => choices[s.id]).map(s => s.name);
    const ok = await confirmSend({ message: `ההודעה תישלח עכשיו ל־${n} נמענים (${names.length} תלמידים). אי אפשר לבטל אחרי השליחה.`, names, confirmLabel: `שליחה ל־${n} נמענים` });
    if (!ok) return;
    try {
      const r = await api('POST', '/api/messages/send', { body: text.value, subject: subject.value, choices, filters: S.filters, idempotencyKey: S.key, addresses: allAddresses(),
        emailMode: emailMode.value, ccStudent: ccStudent.checked, cc: ccMore.value.split(/[,;\s]+/).filter(Boolean), whatsapp,
        ...(summonsBox.checked ? { summons: { title: summonsTitle.value, columns: [] } } : {}) });
      S.key = newKey();
      go('/sms', { tab: 'history', message: r.id });
    } catch (err) { toast(err.message, { kind: 'error', duration: 9000 }); }
  }

  body.append(
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, '1. למי שולחים'), el('div', { class: 'card-actions' }, ctx.savedViews?.({ screen: 'messages', label: 'רשימות שמורות', filter: () => normalizeFilter(S.filters.advanced), extra: () => ({ filters: { ...S.filters, advanced: null } }), apply: v => holdPendingView({ filters: { ...(v.extra?.filters ?? {}), advanced: v.filter ?? null }, search: v.search ?? '' }) }), addManual)),
      el('div', { class: 'card-body', style: { display: 'grid', gap: '12px' } },
        el('div', { class: 'filter-row' }, el('span', { class: 'filter-label' }, 'קבוצה'), groupChips),
        el('details', { class: 'filters' }, el('summary', {}, icon('filter', { size: 16 }), 'סינון נוסף: ישיבה, נוכחות ורצף חיסורים'),
          el('div', { class: 'form-grid', style: { marginTop: '10px' } }, field('ישיבה', yeshiva), field('נוכחות מ־(אחוז)', minPct), field('נוכחות עד (אחוז)', maxPct),
            field('בתקופה', el('div', { class: 'inline-row', style: { gap: '6px' } }, days, daysN)), field('רצף חיסורים נוכחי', streak)),
          field('בסדרים', seder, { hint: 'בלי בחירה: כל הסדרים. אפשר לבחור כמה.' })),
        el('div', { class: 'toolbar' }, advBtn), advHost,
        recHost)),
    el('section', { class: 'card' }, el('header', { class: 'card-head' }, el('h2', {}, '2. מה שולחים')),
      el('div', { class: 'card-body compose-grid' },
        el('div', { style: { display: 'grid', gap: '10px', alignContent: 'start' } },
          el('div', { class: 'toolbar' }, tplSel, button('שמירה כתבנית', () => {
            if (!text.value.trim()) { toast('אין נוסח לשמור', { kind: 'error' }); return; }
            const name = input({ maxlength: 80 });
            const d = dialog({ title: 'שמירת תבנית', size: 'sm', body: field('שם התבנית', name, { required: true }), actions: [button('שמירה', async () => {
              try { await api('POST', '/api/message-templates', { name: name.value, body: text.value }); d.close(); toast('התבנית נשמרה'); } catch (err) { toast(err.message, { kind: 'error' }); }
            }, { variant: 'primary' })] });
          }, { variant: 'quiet', size: 'sm' }),
          ctx.can('ai.use') ? button('שיפור ניסוח', () => ctx.openAssistant({ context: { screen: 'ניסוח סמס' }, prompt: `שפר את הניסוח של הודעת הסמס הבאה: קצר, ברור ומכבד. שמור על השדות בסוגריים מסולסלים כמות שהם. החזר רק את הנוסח המשופר.\n\n${text.value}`, autoSend: !!text.value.trim() }), { variant: 'quiet', size: 'sm', iconName: 'sparkles' }) : null),
          subjectField, text, counter, mailOpts, waOpts,
          el('div', { class: 'chips', role: 'group', 'aria-label': 'שדות אישיים' }, Object.entries(placeholders).map(([ph, label]) => el('button', { type: 'button', class: 'chip', title: `הוספת השדה: ${label}`, onclick: () => insert(ph) }, ph))),
          el('label', { class: 'check' }, summonsBox, 'זו קריאה לגשת למשגיח (ייפתח מעקב "ניגש?" לכל תלמיד)'),
          el('div', { hidden: true, id: 'summons-title' }, field('כותרת המעקב', summonsTitle))),
        previewHost)),
    el('section', { class: 'card send-card' }, el('div', { class: 'card-body' }, sendBar)));
  summonsBox.addEventListener('change', () => { body.querySelector('#summons-title').hidden = !summonsBox.checked; });
  // הצגת אפשרויות המייל והוואטסאפ רק כשהערוץ נבחר
  const syncOpts = () => { mailOpts.hidden = !hasEmail(); waOpts.hidden = !hasWa(); if (hasWa()) loadWaTemplates(); };
  body.addEventListener('change', syncOpts);
  // אותה רשימה כמו בהודעה קודמת
  try {
    const { messages } = await cached('/api/messages');
    if (messages?.length) {
      const prev = select([['', 'רשימה של הודעה קודמת…'], ...messages.slice(0, 40).map(m => [m.id, `${String(m.body ?? '').slice(0, 40)} (${m.recipients ?? m.total ?? ''})`])], { 'aria-label': 'רשימה של הודעה קודמת',
        onchange: async e => { if (!e.target.value) return; try { const r = await api('GET', `/api/messages/list-of?id=${encodeURIComponent(e.target.value)}`); for (const id of r.studentIds) S.manual.add(id); e.target.value = ''; reload(); toast(`נוספו ${r.studentIds.length} תלמידים מההודעה הקודמת`); } catch (err) { toast(err.message, { kind: 'error' }); } } });
      body.querySelector('.filter-row')?.after(el('div', { class: 'filter-row' }, el('span', { class: 'filter-label' }, 'רשימה קודמת'), prev));
    }
  } catch { /* בלי היסטוריה */ }
  drawSend();
  syncOpts();
  // a ready list and text from another screen (meetings and exams): /sms?tab=send&preset=<id> (public/sms-preset.mjs)
  const preset = smsPreset(param('preset'));
  if (preset) {
    for (const id of preset.studentIds) S.manual.add(String(id));
    // a list from the dashboard with more students than it carries names for: its filter, as the advanced filter here
    if (normalizeFilter(preset.filter)) S.filters.advanced = preset.filter;
    if (preset.channels) S.defaults = { ...preset.channels };
    if (preset.text) { text.value = preset.text; onText(); }
    if (preset.subject) subject.value = preset.subject;
  }
  await loadRecipients();
  drawAdv();
}

// ===== היסטוריה =====
async function history(body) {
  const { messages } = await cached('/api/messages');
  const host = el('div', {});
  const openId = param('message');
  if (!messages.length) { body.append(el('div', { class: 'card' }, emptyState('send', 'עדיין לא נשלחו מכאן הודעות לרבים', 'כאן מופיעות ההודעות שנשלחו ב"שליחה לרבים" (סמס, מייל או וואטסאפ לכמה תלמידים או הורים), עם מעקב מי קיבל. שיחות אישיות נמצאות בלשוניות "שיחות סמס" ו"וואטסאפ".', button('שליחת הודעה לרבים', () => go('/sms', { tab: 'send' }), { variant: 'primary' })))); return; }
  host.append(el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
    el('thead', {}, el('tr', {}, ['נשלח', 'נוסח', 'נמענים', 'מצב', 'שולח'].map(h => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, messages.map(m => el('tr', {},
      el('td', {}, hebrewDateTime(m.created_at)),
      el('th', { scope: 'row' }, el('a', { href: href('/sms', { tab: 'history', message: m.id }) }, m.kind === 'summons' ? el('span', { class: 'tag' }, 'קריאה למשגיח') : null, ' ', m.body.length > 90 ? `${m.body.slice(0, 90)}…` : m.body)),
      el('td', { class: 'num' }, String(m.total)),
      el('td', {}, m.status === 'sending' ? el('span', { class: 'pill pill-late' }, 'בשליחה…') : m.problems ? el('span', { class: 'pill pill-absent' }, `${m.problems} לא נשלחו`) : el('span', { class: 'pill pill-present' }, 'נשלח')),
      el('td', {}, m.by_name ?? '')))))));
  body.append(host);
  if (openId) openMessage(openId);
}

async function openMessage(id) {
  const content = el('div', { style: { display: 'grid', gap: '14px' } }, skeleton(5));
  let timer = null;
  const d = dialog({ title: 'פרטי ההודעה', size: 'lg', body: content, onClose: () => { clearTimeout(timer); setParams({ message: null }); } });
  async function load() {
    let r;
    try { r = await api('GET', `/api/message?id=${encodeURIComponent(id)}`); } catch (err) { content.replaceChildren(emptyState('alert', 'לא הצלחנו לטעון', err.message)); return; }
    const done = r.recipients.filter(x => x.status !== 'queued').length;
    const sending = r.message.status === 'sending';
    const problems = r.recipients.filter(x => x.status === 'failed' || x.status === 'uncertain');
    content.replaceChildren(
      sending ? el('div', { class: 'notice notice-info', role: 'status' }, icon('send'), `שולח… ${done} מתוך ${r.recipients.length}`,
        el('span', { class: 'att-bar', style: { flex: '1' } }, el('span', { style: { width: `${r.recipients.length ? Math.round((done / r.recipients.length) * 100) : 0}%` } })))
        : el('div', { class: `notice ${problems.length ? '' : 'notice-info'}`, role: 'status' }, icon(problems.length ? 'alert' : 'checkCircle'),
          problems.length ? `${r.recipients.length - problems.length} נשלחו, ${problems.length} לא נשלחו או לא ודאיים. הפירוט בטבלה.` : `ההודעה נשלחה לכל ${r.recipients.length} הנמענים.`),
      el('div', { class: 'preview-sms' }, el('p', {}, r.message.body)),
      r.summons ? summonsTable(r) : null,
      el('div', { class: 'table-wrap', style: { maxHeight: '320px' } }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ['תלמיד', 'ערוץ', 'אל', 'מצב', 'מסירה'].map(h => el('th', { scope: 'col' }, h)))),
        el('tbody', {}, r.recipients.map(x => el('tr', {}, el('th', { scope: 'row' }, x.name ?? ''), el('td', {}, `${x.channel === 'sms' ? 'סמס' : 'מייל'} · ${x.audience === 'student' ? 'תלמיד' : 'הורים'}`),
          el('td', { class: 'ltr', dir: 'ltr' }, x.channel === 'sms' ? formatPhone(x.address) : x.address),
          el('td', {}, el('span', { class: `pill ${x.status === 'sent' ? 'pill-present' : x.status === 'queued' ? 'pill-none' : 'pill-absent'}` }, STATUS_LABEL[x.status] ?? x.status), x.error ? el('div', { class: 'muted' }, x.error) : null),
          el('td', {}, x.channel !== 'sms' || !x.delivery ? el('span', { class: 'muted' }, '—') : el('span', { class: `pill ${x.delivery === 'delivered' ? 'pill-present' : x.delivery === 'failed' ? 'pill-absent' : 'pill-none'}` }, DELIVERY_LABEL[x.delivery]))))))));
    if (sending && d.root.isConnected) timer = setTimeout(load, 2000);
  }
  function summonsTable(r) {
    return el('section', {}, el('h3', { class: 'mini-title' }, r.summons.title), el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ['תלמיד', 'ניגש?', 'סיכום / המלצה'].map(h => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, r.summonsStudents.map(x => {
        const appeared = select([['', 'טרם'], ['yes', 'ניגש'], ['no', 'לא ניגש']], { value: x.appeared == null ? '' : x.appeared ? 'yes' : 'no', 'aria-label': `האם ${x.name} ניגש` });
        const rec = input({ value: x.recommendation ?? '', maxlength: 1000, 'aria-label': `סיכום עבור ${x.name}` });
        const save = async () => {
          try { await api('POST', '/api/summons/update', { summonsId: r.summons.id, studentId: x.student_id, appeared: appeared.value === '' ? null : appeared.value === 'yes', recommendation: rec.value }); toast('נשמר', { duration: 1500 }); }
          catch (err) { toast(err.message, { kind: 'error' }); }
        };
        appeared.addEventListener('change', save); rec.addEventListener('change', save);
        return el('tr', {}, el('th', { scope: 'row' }, x.name ?? ''), el('td', {}, appeared), el('td', {}, rec));
      })))));
  }
  await load();
}
